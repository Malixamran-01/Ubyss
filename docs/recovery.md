# Object storage and recovery

Local remains the default, with no subscription quota. Existing workspace limits and upload safety checks still apply. Cloud retains its organisation quotas. The standard Compose backup saves PostgreSQL and the master key locally. It cannot recover external objects.

## Store files in R2

Use a private, dedicated bucket or prefix. Set UBYSS_S3_ACCESS_KEY_ID and UBYSS_S3_SECRET_ACCESS_KEY in the deployment environment. Allow reads, writes, deletes and listing in the file location. Use these [R2 S3 API settings](https://developers.cloudflare.com/r2/api/s3/api/) on every API and worker.

```ini
UBYSS_EDITION=cloud
UBYSS_FILES=s3
UBYSS_S3_ENDPOINT=https://ACCOUNT_ID.r2.cloudflarestorage.com
UBYSS_S3_REGION=auto
UBYSS_S3_PATH_STYLE=true
UBYSS_S3_BUCKET=ubyss-files
UBYSS_S3_PREFIX=production
```

Existing database and /data/files rows stay readable when switching to S3. Moving existing S3 rows requires copying and verifying the objects before changing the bucket or prefix. Connected drives retain their own content.

## Enable encrypted off-site backups

Use a separate S3 account and a Restic repository dedicated to this deployment. Set UBYSS_BACKUP_REPOSITORY to `s3:https://HOST/BUCKET/REPOSITORY` and set the backup region, access key and secret in [.env.example](../.env.example). Generate an independent UBYSS_BACKUP_PASSWORD. Keep it, provider recovery details and deployment configuration in a separate vault. Losing the password prevents recovery of the master key. Restic needs list, read, write and delete access for retention. Maintain a second immutable copy outside those credentials' reach. See [CISA's recovery guidance](https://www.cisa.gov/stopransomware/ransomware-guide).

Include the overlay on every deployment command. Add your usual hosting and scaling files before it. It replaces the local backup job. Retain previous dumps securely until recovery is proven.

```sh
ops() { docker compose -f compose.yaml -f compose.recovery.yaml "$@"; }
ops build backup
ops run --rm --no-deps backup init  # once per new repository
ops up -d --build
ops logs -f backup
ops run --rm --no-deps backup list
ops run --rm --no-deps backup verify SNAPSHOT_ID
```

The scheduler catches up at startup, runs daily at UBYSS_BACKUP_AT (03:15 UTC by default) and retries failures after 15 minutes. UBYSS_BACKUP_KEEP_DAYS defaults to 14. A verified backup precedes pruning. Run `ops run --rm --no-deps backup backup` for an extra snapshot. Monitor container health and logs. Owners see the latest verified snapshot time, failures and delays beyond 36 hours in Settings → Plan and usage. An absent report means this service has recorded no result.

The dump and file inventory share a [PostgreSQL snapshot](https://www.postgresql.org/docs/17/app-pgdump.html). The service copies referenced disk and bucket files, /data/master.key, modules and knowledge directories. It restores the encrypted snapshot to scratch space and checks file hashes and the dump catalogue. Missing or truncated objects fail the attempt. Pause module and knowledge edits during backup. Use encrypted host storage with space for a complete plaintext staging copy and Restic working space. Clean up stopped containers after interruptions. The service expects the standard Compose key file and paths. Back up external drives, custom mounts, Git repositories, model downloads and deployment secrets separately.

## Move existing files

Verify a backup first, pause API and worker writes and configure the new bucket.

```sh
ops run --rm --no-deps backup migrate
ops run --rm --no-deps backup migrate --apply
ops run --rm --no-deps backup audit
```

The first command counts eligible rows and bytes. Applying copies one file at a time and checks its contents before switching the row. Retry interrupted moves with the same destination. Original disk copies remain for manual retirement. Audit compares object keys and sizes against database rows. Let pending deletions finish and investigate differences before retiring storage. Restart all services with the new configuration and take a fresh snapshot.

## Restore onto an isolated host

Use the same release on a fresh host with an empty project, PostgreSQL volume, data volume and file prefix. Block outbound workflow actions. Keep the backup credentials and password but change the primary storage destination. Leave API processes and workers stopped. The restore overlay allows writing the data volume.

```sh
recover() { docker compose -p recovered -f compose.yaml -f compose.recovery.yaml -f compose.restore.yaml "$@"; }
recover build backup
recover up -d --wait postgres
recover run --rm --no-deps --user root --entrypoint chown backup 1000:1000 /data
recover run --rm --no-deps backup list
recover run --rm --no-deps backup restore SNAPSHOT_ID --apply
recover run --rm --no-deps backup audit  # S3 only
```

Retry a failed restore on fresh empty targets. Check users, encrypted connections, file previews and downloads. Compare task history with external providers before enabling schedules. Restoring a database cannot undo messages, charges or other external actions.

For cutover, stop old writers. Start the recovered project with the normal recovery overlay, without compose.restore.yaml. Only one installation should write to the repository. Keep the scheduler stopped during drills. Restore clears the previous backup status.

Recovery targets a verified snapshot. Daily backups can lose up to a day of changes, or more after missed backups. This service does not replay PostgreSQL WAL. Measure recovery time with regular drills.

## Regression drill

Run `sh deploy/test-recovery.sh` with Docker Compose and project dependencies installed. It uses disposable PostgreSQL, Moto S3 and Restic, checks a missing object, restores into a second database, rejects overwrite, migrates files twice and checks the resulting inventory. Verify provider permissions separately before launch.


# Cloud pilot operations

Phase 9.7.1 uses migration `0066_cloud_hardening`. Local remains the default.
Schedule the migration during a quiet period. It locks file and admission writes
while backfilling counters. Drain old API and worker processes first. An old
cleanup worker can still remove exhausted deletion records.

## Capacity

Cloud allows two queued or running editor tests per organisation and 30 starts
in a rolling hour. Test runs have a 30-minute deadline checked between steps
and at wake-up. Four independent steps can start in one round. Provider calls
already in progress have their own timeouts. Local keeps its existing controls.

Free allows 25 MiB per file. Plus and Team allow 50 MiB during the pilot.
Four simultaneous request bodies can occupy the file upload routes of each
Cloud API process. Budget separately for copies, generated files and previews.
See the [larger transfer release criteria](research/phase-9-subscriptions.md).
Do not advertise 250 MiB or 1 GiB transfers yet.

Check storage counters against the underlying records after migrations and restores.
This query should return zero rows.

```sql
with inventory as (
  select workspace_id, sum(bytes) total,
    coalesce(sum(bytes) filter(where store <> 'connection'),0) hosted, count(*) files
  from files group by workspace_id
)
select workspace_id from inventory i full join storage_totals s using(workspace_id)
where (coalesce(i.total,0),coalesce(i.hosted,0),coalesce(i.files,0))
   <> (coalesce(s.bytes,0),coalesce(s.hosted,0),coalesce(s.files,0));
```

For admission reconciliation compare UTC days with the retained ledger.

```sql
with ledger as (
  select org_id,date_trunc('day',started_at,'UTC') day,count(*) actual
  from run_usage where not test group by 1,2
)
select org_id,day from ledger full join run_days using(org_id,day)
where coalesce(actual,0) <> coalesce(used,0);
```

The cleanup worker claims one deletion at a time for ten minutes. After 20
failures, inspect the object and credentials before replaying. If a connected
drive never returned an ID the recorded path is for investigation only.
Verify the provider ID, ownership and absence of live references before
resetting attempts to zero and setting due to now for that individual record.
Never replay a whole drive blindly.

## Billing

The [billing policy](billing.md) governs downgrades. Scheduled cancellation
ends paid access at the agreed boundary. Failed renewal has seven days of
grace. Existing files stay readable. New growth above the effective limit
is blocked. Allow a 90-second operation lease to expire after a crash.
Reconcile ambiguous provider outcomes before initiating another purchase.

## Optional continuous PostgreSQL recovery

Keep the [encrypted recovery service](recovery.md) for objects and keys.
The PostgreSQL 17 overlay adds physical backups and WAL. For managed databases
use the host's native recovery service instead.

1. Provision a dedicated, encrypted, replicated filesystem for this cluster.
   Create empty `wal` and `base` directories writable only by the container's
   postgres user. Set `UBYSS_PITR_ROOT` to their parent. Never share an archive
   across unrelated clusters. Set an explicit database password.
2. Include `-f compose.pitr.yaml` in the Cloud Compose invocation. Enabling
   archiving restarts PostgreSQL. Confirm replication access for the backup
   container and a successful verified base backup before accepting writes.
3. Monitor `pg_stat_archiver`, free space, replication lag and the last verified
   base backup. A failed archive can fill the database disk. The five-minute
   archive timeout is a target for active writes, not a recovery guarantee.
   Archive storage grows until the operator expires old chains. Keep every
   WAL segment required by the oldest retained backup. Never prune by age alone.
4. Enable object versioning or immutable object copies with retention at least
   as long as the database recovery window. Restore the matching key and
   object versions. A physical database backup alone cannot recover file bytes.
5. Restore a verified base to a fresh isolated PostgreSQL 17 data directory,
   configure `restore_command` and one recovery target, then create
   `recovery.signal`. Verify the recovered inventory, entitlement ledger,
   provider state and pending work before permitting external deliveries.
   See [PostgreSQL continuous archiving](https://www.postgresql.org/docs/17/continuous-archiving.html).

The CI drill in `deploy/test-pitr.sh` uses a named restore point between two
commits. Repeat on staging with the actual archive, files and keys. Record
the measured data loss and recovery duration before launch.

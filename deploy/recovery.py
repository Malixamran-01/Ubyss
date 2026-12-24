"""Encrypted, off-host snapshots for one Ubyss deployment per Restic repository."""
import argparse
import base64
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
from contextlib import closing

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
import psycopg2

env = os.environ
DATA = Path("/data")
BUCKET = env.get("UBYSS_S3_BUCKET")
PREFIX = env.get("UBYSS_S3_PREFIX", "").strip("/")
PREFIX = PREFIX + "/" if PREFIX else ""
TAG = "ubyss-v1"
DIRECTORIES = ("modules", "knowledge")


def copy_assets(source, target):
    for name in DIRECTORIES:
        folder = source / name
        if folder.exists():
            require(not folder.is_symlink() and not any(p.is_symlink() for p in folder.rglob("*")),
                    "Move symlinks outside the managed directories before backup")
            shutil.copytree(folder, target / name, symlinks=True)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def bucket():
    require(BUCKET and env.get("UBYSS_FILES") == "s3", "Configure the server file bucket")
    require(env.get("UBYSS_S3_ACCESS_KEY_ID") and env.get("UBYSS_S3_SECRET_ACCESS_KEY"),
            "File credentials must be separate from the backup client")
    style = "path" if env.get("UBYSS_S3_PATH_STYLE", "true") in ("true", "1") else "virtual"
    return boto3.client("s3", endpoint_url=env.get("UBYSS_S3_ENDPOINT") or None,
                        region_name=env.get("UBYSS_S3_REGION") or "us-east-1",
                        aws_access_key_id=env["UBYSS_S3_ACCESS_KEY_ID"],
                        aws_secret_access_key=env["UBYSS_S3_SECRET_ACCESS_KEY"],
                        config=Config(signature_version="s3v4", s3={"addressing_style": style}))


def location(root, key):
    require(key and all(p not in ("", ".", "..") for p in key.split("/")), "Invalid file key")
    path = root / key
    require(path.resolve().is_relative_to(root.resolve()), "File outside data directory")
    return path


def read(store, key, client):
    if store == "disk":
        return location(DATA / "files", key).read_bytes()
    require(store == "s3", "Unknown file store")
    with closing(client.get_object(Bucket=BUCKET, Key=PREFIX + key)["Body"]) as body:
        return body.read()


def upload(client, key, payload, mime):
    # Offline maintenance only. A retry may reuse an identical copy.
    try:
        existing = read("s3", key, client)
    except ClientError as exc:
        if exc.response["Error"]["Code"] != "NoSuchKey":
            raise
        client.put_object(Bucket=BUCKET, Key=PREFIX + key, Body=payload, ContentType=mime)
        existing = read("s3", key, client)
    require(existing == payload, "Target object differs from source")


def restic(*args):
    return subprocess.check_output(["restic", "--no-cache", *args], text=True)


def stage(db, root):
    client = bucket() if env.get("UBYSS_FILES") == "s3" else None
    key = (DATA / "master.key").read_bytes().strip()
    require(len(base64.b64decode(key, validate=True)) == 32, "Invalid master key")
    (root / "master.key").write_bytes(key)
    copy_assets(DATA, root)
    with db, db.cursor() as cur:
        cur.execute("set transaction isolation level repeatable read, read only")
        cur.execute("select pg_export_snapshot(), current_timestamp")
        snapshot, started = cur.fetchone()
        subprocess.run(["pg_dump", "-Fc", "--snapshot", snapshot, "-f", root / "database.dump"], check=True)
        with db.cursor("file_inventory") as rows, (root / "inventory").open("w") as inventory:
            rows.execute("select store,store_key,bytes,mime_type from files where store <> 'db' and store <> 'connection'")
            for store, name, size, mime in rows:
                payload = read(store, name, client)
                require(len(payload) == size, "File size mismatch")
                dest = location(root / store, name)
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(payload)
                print(json.dumps([store, name, mime, hashlib.sha256(payload).hexdigest()]), file=inventory)
    (root / "snapshot").write_text(started.isoformat())
    return started


def extract(snapshot, target):
    require(re.fullmatch("[0-9a-f]{8,64}", snapshot), "Use an explicit snapshot ID")
    restic("restore", snapshot, "--verify", "--target", str(target))
    root = target / "snapshot"
    subprocess.run(["pg_restore", "--list", root / "database.dump"], stdout=subprocess.DEVNULL, check=True)
    require(len(base64.b64decode((root / "master.key").read_bytes(), validate=True)) == 32, "Invalid key")
    with (root / "inventory").open() as inventory:
        for line in inventory:
            store, name, _, digest = json.loads(line)
            require(store in ("disk", "s3"), "Unknown storage")
            require(hashlib.sha256(location(root / store, name).read_bytes()).hexdigest() == digest,
                    "Damaged file")
    return root


def backup(db):
    with db, db.cursor() as cur:
        cur.execute("select pg_try_advisory_lock(950062)")
        require(cur.fetchone()[0], "Backup already running")
    try:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "snapshot"
            root.mkdir()
            started = stage(db, root)
            output = subprocess.check_output(["restic", "--no-cache", "backup", "--json", "--host",
                                              "ubyss", "--tag", TAG, "snapshot"], cwd=tmp, text=True)
            snapshot = json.loads(output.splitlines()[-1])["snapshot_id"]
            shutil.rmtree(root)
            extract(snapshot, Path(tmp))
            print("Verified", snapshot, flush=True)
        with db, db.cursor() as cur:
            cur.execute("""insert into recovery_status(last_snapshot) values (%s)
                on conflict(singleton) do update set last_snapshot=excluded.last_snapshot, failed=false""", (started,))
        keep = int(env.get("UBYSS_BACKUP_KEEP_DAYS", "14"))
        require(keep >= 1, "Invalid retention")
        restic("forget", "--host", "ubyss", "--tag", TAG, "--keep-within", f"{keep}d", "--keep-last", "1", "--prune")
    except Exception:
        db.rollback()
        with db, db.cursor() as cur:
            cur.execute("""insert into recovery_status(failed) values(true)
                on conflict(singleton) do update set failed=true""")
        raise
    finally:
        with db, db.cursor() as cur:
            cur.execute("select pg_advisory_unlock(950062)")


def restore(db, root):
    with db, db.cursor() as cur:
        cur.execute("select count(*) from pg_tables where schemaname not in ('pg_catalog','information_schema')")
        require(cur.fetchone()[0] == 0, "Restore requires an empty database")
    require(not any(DATA.iterdir()), "Restore requires an empty volume")
    client = None
    if (root / "s3").exists():
        client = bucket()
        require(not client.list_objects_v2(Bucket=BUCKET, Prefix=PREFIX, MaxKeys=1).get("Contents"),
                "Restore requires an empty bucket prefix")
    with (root / "inventory").open() as inventory:
        for line in inventory:
            store, name, mime, _ = json.loads(line)
            if store == "s3":
                upload(client, name, location(root / store, name).read_bytes(), mime)
    if (root / "disk").exists():
        shutil.copytree(root / "disk", DATA / "files")
    copy_assets(root, DATA)
    with (DATA / "master.key").open("xb") as out:
        out.write((root / "master.key").read_bytes())
    subprocess.run(["pg_restore", "--single-transaction", "--no-owner", "--no-acl",
                    "-d", env["PGDATABASE"], root / "database.dump"], check=True)
    with db, db.cursor() as cur:
        cur.execute("delete from recovery_status")
    print("Restored", (root / "snapshot").read_text(), flush=True)


def migrate(db, apply):
    if not apply:
        with db.cursor() as cur:
            cur.execute("select count(*),coalesce(sum(bytes),0) from files where store in ('db','disk')")
            count, size = cur.fetchone()
            print("Eligible", count, "Bytes", size)
        return
    client = bucket()
    count = 0
    last = None
    with db.cursor() as cur:
        while True:
            cur.execute("""select id,workspace_id,store,store_key,bytes,mime_type,data from files
                           where store in ('db','disk') and (%s is null or id>%s)
                           order by id limit 1 for update""", (last, last))
            row = cur.fetchone()
            if not row:
                break
            last, workspace, store, key, size, mime, data = row
            payload = bytes(data) if store == "db" else read(store, key, client)
            require(len(payload) == size, "Source size mismatch")
            name = f"{workspace}/import/{last}"
            upload(client, name, payload, mime)
            cur.execute("update files set store='s3', store_key=%s, data=null where id=%s", (name, last))
            db.commit()
            count += 1
    print("Migrated", count)


def audit(db):
    client = bucket()
    missing = extra = 0
    with db, db.cursor() as cur:
        cur.execute("select store_key, bytes from files where store='s3'")
        expected = dict(cur)
        for page in client.get_paginator("list_objects_v2").paginate(Bucket=BUCKET, Prefix=PREFIX):
            for obj in page.get("Contents", []):
                size = expected.pop(obj["Key"][len(PREFIX):], None)
                if size is None:
                    extra += 1
                elif size != obj["Size"]:
                    missing += 1
    print("Missing or wrong size:", missing + len(expected), "Unreferenced:", extra)
    require(not (expected or missing or extra), "Review bucket inventory. No objects deleted.")


def run(args):
    if args.command == "verify":
        with tempfile.TemporaryDirectory() as tmp:
            extract(args.snapshot or "", Path(tmp))
        print("Verified", args.snapshot)
        return
    with closing(psycopg2.connect("")) as db:
        if args.command == "restore":
            require(args.apply, "Restore requires --apply")
            with tempfile.TemporaryDirectory() as tmp:
                restore(db, extract(args.snapshot or "", Path(tmp)))
        elif args.command == "migrate":
            migrate(db, args.apply)
        elif args.command == "audit":
            audit(db)
        else:
            backup(db)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["schedule", "backup", "restore", "verify", "audit", "migrate", "init", "list"])
    parser.add_argument("snapshot", nargs="?")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if args.command in ("init", "list"):
        print(restic("init" if args.command == "init" else "snapshots"))
    elif args.command != "schedule":
        run(args)
    else:
        at = dt.time.fromisoformat(env.get("UBYSS_BACKUP_AT", "03:15"))
        while True:
            try:
                now = dt.datetime.utcnow()
                due = dt.datetime.combine(now.date(), at)
                if due > now:
                    due -= dt.timedelta(days=1)
                with closing(psycopg2.connect("")) as db, db.cursor() as cur:
                    cur.execute("select last_snapshot, failed from recovery_status")
                    status = cur.fetchone()
                    db.commit()
                    if not status or status[1] or not status[0] or status[0].timestamp() < due.replace(tzinfo=dt.timezone.utc).timestamp():
                        backup(db)
                time.sleep(60)
            except Exception as exc:
                print("Backup failed:", type(exc).__name__, "retrying in 15 minutes", flush=True)
                time.sleep(900)


if __name__ == "__main__":
    main()

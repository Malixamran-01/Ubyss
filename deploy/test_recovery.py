"""Run in the recovery image on a disposable PostgreSQL + Moto network only."""
import os
import secrets
import tempfile
from pathlib import Path
from uuid import uuid4
import base64
import json
import psycopg2
import recovery as r
from botocore.exceptions import ClientError

assert os.environ["PGHOST"] == "ubyss95-db" and os.environ["UBYSS_S3_ENDPOINT"] == "http://ubyss95-moto:5000"
token = uuid4().hex[:12]
client = r.bucket()
r.BUCKET = "files-" + token
archive = "backup-" + token
for b in (archive, r.BUCKET):
    client.create_bucket(Bucket=b)
os.environ.update(RESTIC_REPOSITORY="s3:http://ubyss95-moto:5000/" + archive,
                  RESTIC_PASSWORD=secrets.token_hex(32))
r.restic("init")
admin = psycopg2.connect(dbname="postgres")
admin.autocommit = True
source, target = "source_" + token, "target_" + token
admin.cursor().execute("create database " + source + " template fixture")
admin.cursor().execute("create database " + target)
os.environ["PGDATABASE"] = source
db = psycopg2.connect("")
org, workspace = str(uuid4()), str(uuid4())
with tempfile.TemporaryDirectory() as tmp:
    r.DATA = Path(tmp)
    secret = base64.b64encode(os.urandom(32))
    (r.DATA / "master.key").write_bytes(secret)
    (r.DATA / "knowledge").mkdir()
    (r.DATA / "knowledge" / "guide.txt").write_bytes(b"guide")
    (r.DATA / "files").mkdir()
    (r.DATA / "files" / "old").write_bytes(b"disk")
    r.upload(client, "new", b"file", "text/plain")
    with db, db.cursor() as cur:
        cur.execute("insert into orgs(id,name) values(%s,'Fixture')", (org,))
        cur.execute("insert into workspaces(id,org_id,name,budget_task_usd,budget_month_usd) values(%s,%s,'QA',1,2)", (workspace, org))
        for store, key, data in [("s3","new",None),("db",None,b"data"),("disk","old",None),("connection","remote",None)]:
            cur.execute("""insert into files(id,org_id,workspace_id,kind,mime_type,name,bytes,data,store,store_key)
                values(gen_random_uuid(),%s,%s,'text','text/plain','QA',4,%s,%s,%s)""", (org,workspace,data,store,key))
    r.audit(db)
    r.backup(db)
    snapshot = json.loads(r.restic("snapshots","--json"))[0]["id"]
    client.delete_object(Bucket=r.BUCKET, Key=r.PREFIX+"new")
    try:
        r.backup(db)
        raise AssertionError("Missing object accepted")
    except ClientError:
        with db.cursor() as cur:
            cur.execute("select failed,last_snapshot from recovery_status")
            failed, last = cur.fetchone()
            assert failed and last
    os.environ["PGDATABASE"] = target
    dest = psycopg2.connect("")
    with tempfile.TemporaryDirectory() as folder, tempfile.TemporaryDirectory() as data:
        root = r.extract(snapshot, Path(folder))
        r.DATA = Path(data)
        r.PREFIX = "restored/"
        r.restore(dest, root)
        assert (r.DATA/"master.key").read_bytes() == secret
        assert (r.DATA/"knowledge"/"guide.txt").read_bytes() == b"guide"
        assert r.read("disk","old",client) == b"disk"
        assert r.read("s3","new",client) == b"file"
        try:
            r.restore(dest, root)
            raise AssertionError("Overwrite accepted")
        except ValueError as exc:
            assert "empty database" in str(exc)
        r.migrate(dest,False)
        r.migrate(dest,True)
        r.migrate(dest,True)
        r.audit(dest)
        with dest.cursor() as cur:
            cur.execute("select store_key from files where store='s3'")
            assert sorted(r.read("s3",key,client) for key, in cur) == [b"data",b"disk",b"file"]
            cur.execute("select store_key from files where store='connection'")
            assert cur.fetchall() == [("remote",)]
    print("Recovery drill passed")

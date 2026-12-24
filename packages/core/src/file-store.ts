import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { StoragePortV1 } from "@ubyss/contract";
import type { Queryable } from "@ubyss/db";
import { S3Client, type S3Config } from "@ubyss/module-sdk/s3";
import { UbyssError } from "./errors";

/**
 * Where file bytes live (MVP item 10).
 *
 * The files table is always the index (name, type, size, who owns it); the bytes go to one of:
 * - `db`: the row's own data column. The default: one place to back up, fine for a few gigabytes.
 * - `disk` or `s3`: the server's own storage, chosen by the admin (UBYSS_FILES).
 * - `connection`: a workspace's own cloud storage (a bucket, Google Drive, Dropbox, OneDrive, WebDAV, MEGA),
 *   reached through a connection's storage port.
 * A file stays where it was written, so changing a workspace's storage never strands old files. Every write
 * checks the workspace's size limit first; deleting a row leaves a tombstone, and the hourly sweep removes the
 * bytes outside the database.
 */
export interface BlobStore {
  kind: "disk" | "s3";
  /** For people: "a folder on the server", "the files bucket". */
  label: string;
  put(key: string, data: Uint8Array, mimeType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

/** Files in a folder on the server. Keys are relative paths that never leave the folder. */
export class DiskStore implements BlobStore {
  readonly kind = "disk" as const;
  readonly label = "A folder on the server";
  private readonly root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }
  private path(key: string): string {
    const p = resolve(this.root, ...key.split("/"));
    if (!p.startsWith(this.root + sep)) throw new UbyssError(400, "Bad file key", "A file key points outside the storage folder.");
    return p;
  }
  async put(key: string, data: Uint8Array): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, p);
  }
  async get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }
  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}

/** Files in an S3-compatible bucket (AWS, R2, B2, Wasabi, MinIO), under an optional prefix. */
export class BucketStore implements BlobStore {
  readonly kind = "s3" as const;
  readonly label: string;
  private readonly client: S3Client;
  constructor(
    cfg: S3Config & { prefix?: string },
    fetchImpl: typeof fetch = fetch,
    private readonly prefix = (cfg.prefix ?? "").replace(/^\/+|\/+$/g, ""),
  ) {
    this.client = new S3Client(cfg, fetchImpl);
    this.label = `The ${cfg.bucket} bucket`;
  }
  private key(k: string) {
    return this.prefix ? `${this.prefix}/${k}` : k;
  }
  put(key: string, data: Uint8Array, mimeType: string) {
    return this.client.put(this.key(key), data, mimeType);
  }
  get(key: string) {
    return this.client.get(this.key(key));
  }
  delete(key: string) {
    return this.client.delete(this.key(key));
  }
}

/** The default size limit per workspace, when the admin sets none: 200 MB, the MVP's base. Paid plans come later. */
export const DEFAULT_WORKSPACE_LIMIT = 200 * 1024 ** 2;

interface Config {
  disk?: BlobStore | undefined;
  server: BlobStore | null;
  defaultLimit: number;
  /** A connection's storage port, for the organisation that owns it. */
  connection: ((orgId: string, connectionId: string, tx?: Queryable) => Promise<StoragePortV1>) | null;
}
let cfg: Config = { server: null, defaultLimit: DEFAULT_WORKSPACE_LIMIT, connection: null };

/** Set once at start. */
export function configureFileStore(next: Partial<Config>): void {
  cfg = { ...cfg, ...next };
}
export const serverStore = () => cfg.server;
export const defaultLimit = () => cfg.defaultLimit;

/** Where a row's bytes are. */
export interface StoredRow {
  org_id: string;
  store: string;
  store_key: string | null;
  connection_id: string | null;
  data: Buffer | Uint8Array | null;
}

/** The columns every read of file bytes selects, with `f.` or without. */
export const BYTE_COLUMNS = "org_id, store, store_key, connection_id, data";

const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`);

/** A file's bytes, wherever they are. */
export async function bytesOf(row: StoredRow): Promise<Buffer> {
  if (row.store === "db") return Buffer.from(row.data ?? new Uint8Array());
  if (!row.store_key) throw new UbyssError(500, "File lost", "This file has no place recorded.");
  try {
    if (row.store === "connection") {
      if (!row.connection_id || !cfg.connection) throw new Error("no connection");
      return Buffer.from(await (await cfg.connection(row.org_id, row.connection_id)).get(row.store_key));
    }
    if (row.store === "disk" && cfg.disk) return await cfg.disk.get(row.store_key);
    if (!cfg.server || cfg.server.kind !== row.store) throw new Error(`this server no longer uses ${row.store} storage`);
    return await cfg.server.get(row.store_key);
  } catch (e) {
    if (e instanceof UbyssError) throw e;
    throw new UbyssError(502, "File not reachable", `This file's storage did not give it back: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The bytes of many rows, read a few at a time. */
export async function bytesOfAll<T extends StoredRow>(rows: T[]): Promise<Map<T, Buffer>> {
  const out = new Map<T, Buffer>();
  for (let i = 0; i < rows.length; i += 4) {
    const part = rows.slice(i, i + 4);
    const got = await Promise.all(part.map(bytesOf));
    part.forEach((r, j) => out.set(r, got[j]!));
  }
  return out;
}

/** What a workspace holds and may hold, in bytes. */
export async function usageOf(q: Queryable, workspaceId: string): Promise<{ used: number; files: number; limit: number }> {
  const [w] = await q.query<{ storage_limit_bytes: string | number | null }>(`select storage_limit_bytes from workspaces where id = $1`, [workspaceId]);
  const [u] = await q.query<{ used: string | number | null; files: number }>(`select bytes as used,files::int from storage_totals where workspace_id=$1`, [workspaceId]);
  return { used: Number(u?.used ?? 0), files: u?.files ?? 0, limit: w?.storage_limit_bytes == null ? cfg.defaultLimit : Number(w.storage_limit_bytes) };
}

/** Where a new file's bytes went: the columns to insert. */
export interface Placed {
  store: string;
  store_key: string | null;
  connection_id: string | null;
  data: Buffer | null;
}

/**
 * Put a new file's bytes where its workspace keeps files, after checking the workspace has room. The row is the
 * caller's to insert, with these columns.
 */
export async function placeBytes(
  q: Queryable,
  where: { plans: import("./plans").Plans; orgId: string; workspaceId: string },
  file: { id: string; name: string; mimeType: string; data: Uint8Array },
  alsoComing = 0,
  reserve = false,
): Promise<Placed> {
  const [ws] = await q.query<{ storage_connection_id: string | null }>(`select storage_connection_id from workspaces where id = $1 and org_id=$2 for update`, [where.workspaceId,where.orgId]);
  if(!ws) throw new UbyssError(404,"Workspace unavailable");
  const { used, limit } = await usageOf(q, where.workspaceId);
  const size = file.data.byteLength;
  await where.plans.requireRoom(q, where.orgId, "storage", ws?.storage_connection_id && cfg.connection ? 0 : size + alsoComing, undefined, size);
  const [pending] = await q.query<{bytes:string}>("select coalesce(sum(bytes),0) bytes from upload_reservations where workspace_id=$1",[where.workspaceId]);
  if (used + size + alsoComing + Number(pending!.bytes) > limit)
    throw new UbyssError(413, "Workspace storage is full", `${mb(used)} of ${mb(limit)} used. Delete old tasks, or raise the limit in workspace settings.`);
  const month = new Date().toISOString().slice(0, 7);
  const safe = file.name.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "file";
  const path = `${where.workspaceId}/${month}/${file.id}-${safe}`;
  try {
    if (ws?.storage_connection_id && cfg.connection) {
      if(reserve){
        await q.query(`insert into upload_reservations(id,org_id,workspace_id,bytes,store,store_key,connection_id)
          values($1,$2,$3,$4,'connection',$5,$6)`,[file.id,where.orgId,where.workspaceId,size,path,ws.storage_connection_id]);
        return {store:"connection",store_key:path,connection_id:ws.storage_connection_id,data:null};
      }
      const port = await cfg.connection(where.orgId, ws.storage_connection_id, q);
      const { key } = await port.put(path, file.data, file.mimeType);
      return { store: "connection", store_key: key, connection_id: ws.storage_connection_id, data: null };
    }
    if (cfg.server) {
      if(reserve) await q.query(`insert into upload_reservations(id,org_id,workspace_id,bytes,store,store_key)
        values($1,$2,$3,$4,$5,$6)`,[file.id,where.orgId,where.workspaceId,size,cfg.server.kind,path]);
      else await cfg.server.put(path, file.data, file.mimeType);
      return { store: cfg.server.kind, store_key: path, connection_id: null, data: null };
    }
  } catch (e) {
    if (e instanceof UbyssError) throw e;
    throw new UbyssError(502, "Storage refused the file", `The workspace's storage did not take ${file.name}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { store: "db", store_key: null, connection_id: null, data: Buffer.from(file.data) };
}

/** Write only after the reservation transaction commits. Drive IDs may differ from upload paths. */
export async function writeReserved(db:Queryable,org:string,id:string,at:Placed,data:Uint8Array,mime:string){
  if(at.store==="connection" && at.connection_id && cfg.connection){
    const port=await cfg.connection(org,at.connection_id);
    const {key}=await port.put(at.store_key!,data,mime);
    at.store_key=key;
    const rows=await db.query("update upload_reservations set provider_key=$2 where id=$1 returning id",[id,key]);
    if(!rows.length){
      await db.query("insert into file_tombstones(store,store_key,connection_id,org_id) values('connection',$1,$2,$3)",[key,at.connection_id,org]);
      throw new UbyssError(409,"Upload expired");
    }
  }else if(cfg.server && at.store===cfg.server.kind){
    await cfg.server.put(at.store_key!,data,mime);
  }else throw new UbyssError(409,"Storage changed");
}

export async function sweepTombstones(q: Queryable, batch = 200): Promise<{ removed: number; failed: number }> {
  await q.query(`with expired as (delete from upload_reservations where expires<=now() returning *)
    insert into file_tombstones(store,store_key,org_id,connection_id,attempts)
    select store,coalesce(provider_key,store_key),org_id,connection_id,case when store='connection' and provider_key is null then 20 else 0 end from expired`);
  let removed = 0;
  let failed = 0;
  for(let i=0;i<batch;i++){
    const lease=randomUUID();
    const [t]=await q.query<{id:string;store:string;store_key:string;connection_id:string|null;org_id:string}>(`
      update file_tombstones set lease=$1,due=now()+interval '10 minutes'
      where id=(select id from file_tombstones where due<=now() and attempts<20 order by due,id limit 1 for update skip locked)
      returning *`,[lease]);
    if(!t) break;
    try {
      if (t.store === "connection") {
        if (!t.connection_id || !cfg.connection) throw new Error("no connection");
        await (await cfg.connection(t.org_id, t.connection_id)).delete(t.store_key);
      } else if (t.store === "disk" && cfg.disk) await cfg.disk.delete(t.store_key);
      else if (cfg.server?.kind === t.store) await cfg.server.delete(t.store_key);
      else throw new Error("store not configured");
      await q.query(`delete from file_tombstones where id=$1 and lease=$2`, [t.id,lease]);
      removed++;
    } catch {
      failed++;
      await q.query(`update file_tombstones set attempts=attempts+1,lease=null,due=now()+interval '1 minute'*least(1440,power(2,attempts)) where id=$1 and lease=$2`, [t.id,lease]);
    }
  }
  // Exhausted entries remain visible for repair and replay.
  return { removed, failed };
}

/** The server's storage from its settings: UBYSS_FILES = db | disk | s3. */
export function serverStoreFrom(env: Record<string, string | undefined>, dataDir: string, fetchImpl: typeof fetch = fetch): BlobStore | null {
  const kind = (env.UBYSS_FILES ?? "db").toLowerCase();
  if (kind === "db") return null;
  if (kind === "disk") return new DiskStore(env.UBYSS_FILES_DIR || join(dataDir, "files"));
  if (kind === "s3") {
    const need = ["UBYSS_S3_BUCKET", "UBYSS_S3_ACCESS_KEY_ID", "UBYSS_S3_SECRET_ACCESS_KEY"].filter((k) => !env[k]);
    if (need.length) throw new Error(`UBYSS_FILES=s3 needs ${need.join(", ")}`);
    return new BucketStore(
      {
        bucket: env.UBYSS_S3_BUCKET!,
        region: env.UBYSS_S3_REGION || "us-east-1",
        accessKeyId: env.UBYSS_S3_ACCESS_KEY_ID!,
        secretAccessKey: env.UBYSS_S3_SECRET_ACCESS_KEY!,
        ...(env.UBYSS_S3_ENDPOINT ? { endpoint: env.UBYSS_S3_ENDPOINT } : {}),
        pathStyle: env.UBYSS_S3_PATH_STYLE === "true" || env.UBYSS_S3_PATH_STYLE === "1",
        ...(env.UBYSS_S3_PREFIX ? { prefix: env.UBYSS_S3_PREFIX } : {}),
      },
      fetchImpl,
    );
  }
  throw new Error(`UBYSS_FILES must be db, disk or s3, not "${kind}"`);
}

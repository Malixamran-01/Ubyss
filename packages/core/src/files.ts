import { newId, type FileDto, type MediaFile } from "@ubyss/contract";
import { Plans } from "./plans";
import type { Db, Queryable } from "@ubyss/db";
import { UbyssError, notFound } from "./errors";
import { BYTE_COLUMNS, bytesOf, bytesOfAll, placeBytes, serverStore, writeReserved, type StoredRow } from "./file-store";

/**
 * Files steps make (images, videos, sounds). The bytes are kept in the
 * database, next to the task, so a backup or an export holds them too and
 * deleting a workspace deletes them. People reach them at /v1/files/:id,
 * which checks that they can see the task's workspace.
 */

/** The most one file may weigh. A model that returns more fails the step rather than filling the database. */
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** What a step row and a run row keep about each file: everything but the bytes. */
export type FileRef = Omit<FileDto, "url">;

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/ogg": "ogg",
  "audio/aac": "aac",
  "audio/flac": "flac",
  "audio/mp4": "m4a",
  "video/quicktime": "mov",
};

export function kindOf(mimeType: string): FileDto["kind"] {
  const top = mimeType.split("/")[0];
  return top === "image" || top === "video" || top === "audio" ? top : "file";
}

/** A file's address in the API. */
export const fileUrl = (id: string) => `/v1/files/${id}`;

export function toFileDtos(refs: FileRef[] | null | undefined): FileDto[] | undefined {
  if (!refs?.length) return undefined;
  return refs.map((r) => ({ ...r, url: fileUrl(r.id) }));
}

/** Store what a step made; returns what the step row keeps. */
type Staged = {id:string;at:import("./file-store").Placed};

// Reserve each output first. A cancelled step or failed commit leaves a
// recoverable reservation, never a public file row without its step.
export async function stageOutputs(db:Db, plans:Plans, run:{org_id:string;workspace_id:string}, files?:MediaFile[]){
  const store=serverStore();
  if(!files?.length)return;
  const where={orgId:run.org_id,workspaceId:run.workspace_id,plans};
  const staged=await db.tx(async q=>{
    const [ws]=await q.query("select storage_connection_id from workspaces where id=$1 and org_id=$2 for update",[where.workspaceId,where.orgId]);
    if(!ws || (!store && !ws.storage_connection_id))return;
    const pending:Staged[]=[];
    for(const f of files){
      if(f.data.byteLength>MAX_FILE_BYTES)throw new UbyssError(413,"File too large");
      const id=newId();
      const at=await placeBytes(q,where,{...f,id,name:f.name||"output"},0,true);
      pending.push({id,at});
    }
    return pending;
  });
  if(!staged)return;
  try{
    for(const [i,f] of files.entries())await writeReserved(db,where.orgId,staged[i]!.id,staged[i]!.at,f.data,f.mimeType);
    return staged;
  }catch{
    await db.query("update upload_reservations set expires=now() where id=any($1::uuid[])",[staged.map(s=>s.id)]);
    throw new UbyssError(502,"Storage refused the file","Try again when storage is available.");
  }
}

export async function saveFiles(
  q: Queryable,
  where: { plans: Plans; orgId: string; workspaceId: string; runId: string; stepId: string; stepKey: string },
  files: MediaFile[],
  staged?:Staged[],
): Promise<FileRef[]> {
  if(staged){
    const [ws]=await q.query("select 1 from workspaces where id=$1 and org_id=$2 and storage_connection_id is not distinct from $3::uuid for update",[where.workspaceId,where.orgId,staged[0]?.at.connection_id]);
    const claimed=await q.query("delete from upload_reservations where id=any($1::uuid[]) and workspace_id=$2 and expires>now() returning id",[staged.map(s=>s.id),where.workspaceId]);
    if(!ws||claimed.length!==files.length)throw new UbyssError(409,"Storage changed","Retry the step.");
  }
  const refs: FileRef[] = [];
  for (const [i, f] of files.entries()) {
    if (f.data.byteLength > MAX_FILE_BYTES) {
      throw new UbyssError(413, "File too large", `The model returned a ${Math.round(f.data.byteLength / 1024 / 1024)} MB file; the most a step may keep is ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
    }
    const id = staged?.[i]?.id ?? newId();
    const ext = EXT[f.mimeType] ?? "bin";
    const name = (f.name?.replace(/[\\/:*?"<>|]+/g, "-").trim() || `${where.stepKey}${files.length > 1 ? `-${i + 1}` : ""}.${ext}`).slice(0, 120);
    const ref: FileRef = {
      id,
      kind: kindOf(f.mimeType),
      mimeType: f.mimeType,
      name,
      bytes: f.data.byteLength,
      ...(f.width ? { width: f.width } : {}),
      ...(f.height ? { height: f.height } : {}),
      ...(f.seconds ? { seconds: f.seconds } : {}),
    };
    const rest = staged ? 0 : files.slice(i + 1).reduce((n, g) => n + g.data.byteLength, 0);
    const at = staged?.[i]?.at ?? await placeBytes(q, where, { id, name, mimeType: f.mimeType, data: f.data }, rest);
    await q.query(
      `insert into files (id, org_id, workspace_id, run_id, step_id, kind, mime_type, name, bytes, width, height, seconds, data, store, store_key, connection_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [id, where.orgId, where.workspaceId, where.runId, where.stepId, ref.kind, f.mimeType, name, ref.bytes, f.width ?? null, f.height ?? null, f.seconds ?? null, at.data, at.store, at.store_key, at.connection_id],
    );
    refs.push(ref);
  }
  return refs;
}

/** What a person may upload as a file field of a brief: what a model step can read, plus sound and video for later steps. */
export function validateUpload(file:{mimeType:string;data:Uint8Array}){
  const mimeType=file.mimeType.split(";")[0]!.trim().toLowerCase();
  if (!UPLOAD_TYPES.test(mimeType)) throw new UbyssError(415, "File type not taken", `${mimeType || "This type"} can't be used in a task. Choose an image, a PDF, a text, CSV or JSON file, a sound or a video.`);
  if (file.data.byteLength === 0) throw new UbyssError(400, "Empty file", "The file is empty.");
  if (file.data.byteLength > MAX_FILE_BYTES) throw new UbyssError(413, "File too large", `The most a file may weigh is ${MAX_FILE_BYTES / 1024 / 1024} MB.`);
  return mimeType;
}

const UPLOAD_TYPES = /^(image\/(png|jpeg|webp|gif)|application\/(pdf|json|xml|x-ndjson)|text\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+|video\/(mp4|webm|quicktime))$/;

/**
 * A file a person chooses for a brief's file field (MVP item 6). It belongs to the workspace and to no task yet; the
 * task that uses it claims it when it starts, so deleting that task deletes the file too.
 */
export async function saveUpload(q: Queryable, where: { plans?: import("./plans").Plans; orgId: string; workspaceId: string }, file: { name: string; mimeType: string; data: Uint8Array }, staged?: Staged): Promise<FileDto> {
  const db = "tx" in q ? q as Db : undefined;
  const plans = db ? Plans.forDatabase(db) : where.plans;
  if (!plans) throw new Error("Uploads in a transaction require organisation plans");
  const mimeType=validateUpload(file);
  const id=staged?.id ?? newId();
  const name = (file.name.replace(/[\\/:*?"<>|]+/g, "-").trim() || `file.${EXT[mimeType] ?? "bin"}`).slice(0, 120);
  const kind = kindOf(mimeType);
  const insert = async (q:Queryable,at:import("./file-store").Placed) => {
  await q.query(
    `insert into files (id, org_id, workspace_id, kind, mime_type, name, bytes, data, store, store_key, connection_id) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, where.orgId, where.workspaceId, kind, mimeType, name, file.data.byteLength, at.data, at.store, at.store_key, at.connection_id],
  );
  return { id, kind, mimeType, name, bytes: file.data.byteLength, url: fileUrl(id) };
  };
  const input={id,name,mimeType,data:file.data};
  const target={...where,plans};
  if(staged){
    const [ws]=await q.query("select 1 from workspaces where id=$1 and org_id=$2 and storage_connection_id is not distinct from $3::uuid for update",[where.workspaceId,where.orgId,staged.at.connection_id]);
    if(!ws||!(await q.query("delete from upload_reservations where id=$1 and workspace_id=$2 and expires>now() returning id",[id,where.workspaceId])).length)
      throw new UbyssError(409,"Storage changed","Retry the upload.");
    return insert(q,staged.at);
  }
  if(!db) return insert(q,await placeBytes(q,target,input));
  const result=await db.tx(async tx=>{
    const at=await placeBytes(tx,target,input,0,true);
    if(at.store!=="db") return {at};
    return {saved:await insert(tx,at)};
  });
  if(result.saved) return result.saved;
  const at=result.at!;
  try {
    await writeReserved(db,where.orgId,id,at,file.data,mimeType);
    return await db.tx(async tx=>{
      const [ws]=await tx.query("select 1 from workspaces where id=$1 and org_id=$2 and storage_connection_id is not distinct from $3::uuid for update",[where.workspaceId,where.orgId,at.connection_id]);
      if(!ws || !(await tx.query("delete from upload_reservations where id=$1 and expires>now() returning id",[id])).length)
        throw new UbyssError(409,"Storage changed","Try the upload again.");
      return insert(tx,at);
    });
  } catch(error) {
    await db.query("update upload_reservations set expires=now() where id=$1",[id]);
    if(error instanceof UbyssError) throw error;
    throw new UbyssError(502,"Storage refused the file","Try the upload again.");
  }
}

/** The file ids in a brief's file fields, refused unless each is a file of this workspace. Claims unclaimed uploads for the run. */
export async function claimBriefFiles(q: Queryable, where: { orgId: string; workspaceId: string; runId: string }, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const rows = await q.query<{ id: string; run_id: string | null }>(`select id, run_id from files where org_id = $1 and workspace_id = $2 and id = any($3::uuid[])`, [where.orgId, where.workspaceId, ids]);
  if (rows.length !== new Set(ids).size) throw new UbyssError(400, "File not found", "A file in the brief is not in this workspace. Choose it again.");
  await q.query(`update files set run_id = $1 where id = any($2::uuid[]) and run_id is null`, [where.runId, ids]);
}

/** How long an upload waits for a task to claim it before the sweep deletes it. */
export const UPLOAD_KEEP_MS = 24 * 60 * 60_000;

/**
 * Delete uploads no task claimed within a day: chosen for a brief and then never started, say. A task that
 * starts later with that link is refused with "not in this workspace", which asks for the file again.
 */
export async function sweepUploads(q: Queryable, olderThanMs = UPLOAD_KEEP_MS): Promise<number> {
  const rows = await q.query(`delete from files where run_id is null and created_at < now() - make_interval(secs => $1) returning id`, [olderThanMs / 1000]);
  return rows.length;
}

/** Read files back to hand them to a later step (an image to edit). */
export async function loadFiles(q: Queryable, ids: string[]): Promise<MediaFile[]> {
  if (!ids.length) return [];
  const rows = await q.query<StoredRow & { id: string; mime_type: string; name: string; width: number | null; height: number | null }>(
    `select id, mime_type, name, width, height, ${BYTE_COLUMNS} from files where id = any($1::uuid[])`,
    [ids],
  );
  const bytes = await bytesOfAll(rows);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids
    .map((id) => byId.get(id))
    .filter((r): r is NonNullable<typeof r> => !!r)
    .map((r) => ({ mimeType: r.mime_type, name: r.name, data: new Uint8Array(bytes.get(r)!), ...(r.width ? { width: r.width } : {}), ...(r.height ? { height: r.height } : {}) }));
}

/** One file with its bytes, for /v1/files/:id. The caller has already been checked against `workspaceId`. */
export async function readFile(q: Queryable, orgId: string, id: string): Promise<{ workspaceId: string; mimeType: string; name: string; data: Buffer }> {
  const [row] = await q.query<StoredRow & { workspace_id: string; mime_type: string; name: string }>(
    `select workspace_id, mime_type, name, ${BYTE_COLUMNS} from files where id = $1 and org_id = $2`,
    [id, orgId],
  );
  if (!row) throw notFound("File");
  return { workspaceId: row.workspace_id, mimeType: row.mime_type, name: row.name, data: await bytesOf(row) };
}

/** The workspace a file belongs to, for the route guard. */
export async function workspaceOfFile(q: Queryable, orgId: string, id: string): Promise<string> {
  const [row] = await q.query<{ workspace_id: string }>(`select workspace_id from files where id = $1 and org_id = $2`, [id, orgId]);
  if (!row) throw notFound("File");
  return row.workspace_id;
}

import type { FileInput, FileReads, MediaFile, ModelInfo } from "@ubyss/contract";
import { BYTE_COLUMNS, bytesOfAll, type StoredRow } from "./file-store";
import type { Queryable } from "@ubyss/db";

/** A file link in rendered text: /v1/files/<id>, whole URL or path. */
const LINK = /\/v1\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;

/** The file ids named in rendered attach entries, each once, in order. */
export function fileIdsIn(rendered: string[]): string[] {
  const ids: string[] = [];
  for (const text of rendered) for (const m of text.matchAll(LINK)) if (!ids.includes(m[1]!.toLowerCase())) ids.push(m[1]!.toLowerCase());
  return ids;
}

const TEXT_TYPES = /^(text\/|application\/(json|xml|x-ndjson|csv|x-yaml|yaml|javascript|typescript|sql|markdown))/;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
/** The most text one attached text file adds to a prompt. */
const MAX_TEXT_CHARS = 200_000;
/** The most a step may attach, in total: providers cap a request near 32 MB (Anthropic) and 50 MB (OpenAI). */
const MAX_ATTACH_BYTES = 30 * 1024 * 1024;

export interface Attached {
  /** Images and PDFs, for the model to read as files. */
  files: MediaFile[];
  /** Text files, written into the prompt. */
  text: string;
  /** What the model must read, for the capability check. */
  needs: { image: boolean; pdf: boolean };
  names: string[];
}

/**
 * The files a step attaches (MVP item 6), read from the links its attach templates render to. Only files of this
 * organisation are read. Images and PDFs go to the model as files; text-like files go in the prompt, so every model
 * reads them. Anything else (sound, video, archives) is refused in words, before anything is spent.
 */
export async function readAttached(q: Queryable, orgId: string, rendered: string[]): Promise<Attached | string> {
  const ids = fileIdsIn(rendered);
  const out: Attached = { files: [], text: "", needs: { image: false, pdf: false }, names: [] };
  if (!ids.length) return out;
  const found = await q.query<StoredRow & { id: string; mime_type: string; name: string; bytes: number; width: number | null; height: number | null }>(
    `select id, mime_type, name, bytes, width, height, ${BYTE_COLUMNS} from files where org_id = $1 and id = any($2::uuid[])`,
    [orgId, ids],
  );
  if (found.reduce((n, r) => n + r.bytes, 0) > MAX_ATTACH_BYTES) return `The attached files come to more than ${MAX_ATTACH_BYTES / 1024 / 1024} MB, more than a model takes in one call. Attach fewer.`;
  const loaded = await bytesOfAll(found);
  const rows = found.map((r) => ({ ...r, data: loaded.get(r)! }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  let total = 0;
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) return `An attached file (${id}) is not there any more.`;
    total += r.bytes;
    if (total > MAX_ATTACH_BYTES) return `The attached files come to more than ${MAX_ATTACH_BYTES / 1024 / 1024} MB, more than a model takes in one call. Attach fewer.`;
    const mime = r.mime_type.toLowerCase();
    out.names.push(r.name);
    if (IMAGE_TYPES.has(mime)) {
      out.needs.image = true;
      out.files.push({ mimeType: mime, name: r.name, data: new Uint8Array(r.data), ...(r.width ? { width: r.width } : {}), ...(r.height ? { height: r.height } : {}) });
    } else if (mime === "application/pdf") {
      out.needs.pdf = true;
      out.files.push({ mimeType: mime, name: r.name, data: new Uint8Array(r.data) });
    } else if (TEXT_TYPES.test(mime)) {
      const body = Buffer.from(r.data).toString("utf8");
      const cut = body.length > MAX_TEXT_CHARS ? `${body.slice(0, MAX_TEXT_CHARS)}\n… (cut at ${MAX_TEXT_CHARS.toLocaleString("en")} characters)` : body;
      out.text += `\n\n---\nAttached file ${r.name}:\n\`\`\`\n${cut}\n\`\`\``;
    } else {
      return `${r.name} is ${mime}, which a model step cannot read. Attach images, PDFs, or text, CSV and JSON files.`;
    }
  }
  return out;
}

/**
 * Why this model cannot read what is attached, or null. The module must carry files at all (its port's `reads`),
 * and a model the catalog marks as not reading images or PDFs is refused; one the catalog does not know is tried.
 */
export function cannotRead(needs: Attached["needs"], reads: FileReads | undefined, info: ModelInfo | undefined, label: string): string | null {
  if (needs.image && (!reads?.image || info?.supports?.vision === false)) return `${label} can't read images. In the role, choose a model that can, such as Claude, GPT or Gemini.`;
  if (needs.pdf && (!reads?.pdf || info?.supports?.pdf === false)) return `${label} can't read PDFs. In the role, choose a model that can, such as Claude or GPT.`;
  return null;
}

/** What a model port reads, whether it says so at once or asks its module process (CMP). */
export async function readsOf(reads: FileReads | (() => Promise<FileReads>) | undefined): Promise<FileReads | undefined> {
  return typeof reads === "function" ? reads().catch(() => undefined) : reads;
}

/** Whether an agent port takes files, asked the same way. */
export async function takesFilesOf(takes: boolean | (() => Promise<boolean>) | undefined): Promise<boolean> {
  return typeof takes === "function" ? takes().catch(() => false) : !!takes;
}

/**
 * The files rendered templates name, as JSON-safe file inputs for agents, tools and outside workflows. Any type
 * goes (they decide what they read); only files of this organisation are read, 30 MB at most in all.
 */
export async function readFileInputs(q: Queryable, orgId: string, rendered: string[]): Promise<FileInput[] | string> {
  const ids = fileIdsIn(rendered);
  if (!ids.length) return [];
  const found = await q.query<StoredRow & { id: string; mime_type: string; name: string; bytes: number }>(
    `select id, mime_type, name, bytes, ${BYTE_COLUMNS} from files where org_id = $1 and id = any($2::uuid[])`,
    [orgId, ids],
  );
  if (found.reduce((n, r) => n + r.bytes, 0) > MAX_ATTACH_BYTES) return `The attached files come to more than ${MAX_ATTACH_BYTES / 1024 / 1024} MB, more than one call may carry. Attach fewer.`;
  const loaded = await bytesOfAll(found);
  const rows = found.map((r) => ({ ...r, data: loaded.get(r)! }));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: FileInput[] = [];
  let total = 0;
  for (const id of ids) {
    const r = byId.get(id);
    if (!r) return `An attached file (${id}) is not there any more.`;
    total += r.bytes;
    if (total > MAX_ATTACH_BYTES) return `The attached files come to more than ${MAX_ATTACH_BYTES / 1024 / 1024} MB, more than one call may carry. Attach fewer.`;
    out.push({ name: r.name, mimeType: r.mime_type, data: Buffer.from(r.data).toString("base64"), bytes: r.bytes });
  }
  return out;
}

/** The files a template links to, as bytes, for steps that work on them on the server (media). Org-scoped; a total cap. */
export async function readFileBytes(q: Queryable, orgId: string, rendered: string[], maxBytes: number): Promise<{ name: string; mimeType: string; data: Buffer }[] | string> {
  const ids = fileIdsIn(rendered);
  if (!ids.length) return [];
  const sizes = await q.query<{ id: string; bytes: number }>(`select id, bytes from files where org_id = $1 and id = any($2::uuid[])`, [orgId, ids]);
  const size = new Map(sizes.map((r) => [r.id, r.bytes]));
  let total = 0;
  for (const id of ids) {
    if (!size.has(id)) return `A file (${id}) is not there any more.`;
    total += size.get(id)!;
  }
  if (total > maxBytes) return `Its files come to ${Math.round(total / 1024 / 1024)} MB; it takes at most ${Math.round(maxBytes / 1024 / 1024)} MB.`;
  const rows = await q.query<StoredRow & { id: string; mime_type: string; name: string }>(
    `select id, mime_type, name, ${BYTE_COLUMNS} from files where org_id = $1 and id = any($2::uuid[])`,
    [orgId, ids],
  );
  const loaded = await bytesOfAll(rows);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => {
    const r = byId.get(id)!;
    return { name: r.name, mimeType: r.mime_type, data: loaded.get(r)! };
  });
}

type Schema = { type?: string | string[]; format?: string; contentEncoding?: string; contentMediaType?: string; items?: Schema; properties?: Record<string, Schema> };

/** One file in the form one schema asks for. */
function oneFile(f: FileInput, s: Schema | undefined): unknown {
  const type = Array.isArray(s?.type) ? s!.type.find((t) => t !== "null") : s?.type;
  if (type === "string") {
    // A URL field takes a data URL; anything else a plain base64 string (contentEncoding: base64, format: byte).
    const url = s?.format === "uri" || s?.format === "uri-reference" || s?.format === "data-url";
    return url ? `data:${f.mimeType};base64,${f.data}` : f.data;
  }
  if (type === "object" && s?.properties) {
    // Fill the object's own field names where they are the usual ones.
    const p = s.properties;
    const pick = (...names: string[]) => names.find((n) => n in p);
    const out: Record<string, unknown> = {};
    const dataKey = pick("data", "base64", "content", "bytes", "raw", "file_data", "fileData") ?? "data";
    out[dataKey] = f.data;
    const nameKey = pick("name", "filename", "fileName", "file_name");
    if (nameKey) out[nameKey] = f.name;
    const typeKey = pick("mimeType", "mime_type", "mediaType", "media_type", "contentType", "content_type", "type");
    if (typeKey) out[typeKey] = f.mimeType;
    if (!nameKey && !typeKey && Object.keys(p).length === 1) return out;
    if (!nameKey) out.name = f.name;
    if (!typeKey) out.mimeType = f.mimeType;
    return out;
  }
  return { name: f.name, mimeType: f.mimeType, data: f.data, bytes: f.bytes };
}

/**
 * Files for one argument, in the form its JSON Schema asks for (MVP item 6): a list when it is an array, else the
 * first file. With no schema, { name, mimeType, data, bytes } objects. Ubyss fills these itself, so a model never
 * has to copy base64.
 */
export function shapeFiles(files: FileInput[], schema: unknown): unknown {
  const s = schema as Schema | undefined;
  const type = Array.isArray(s?.type) ? s!.type.find((t) => t !== "null") : s?.type;
  if (type === "array") return files.map((f) => oneFile(f, s?.items));
  if (!s || !type) return files.length === 1 ? oneFile(files[0]!, undefined) : files.map((f) => oneFile(f, undefined));
  return files[0] ? oneFile(files[0], s) : undefined;
}

/** What a step's kept input shows of a file argument: the names, never the bytes. */
export const fileNote = (files: FileInput[]) => files.map((f) => `[file ${f.name}, ${f.mimeType}, ${f.bytes} bytes]`).join(" ");

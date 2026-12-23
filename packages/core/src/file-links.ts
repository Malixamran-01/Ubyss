import { createHmac, timingSafeEqual } from "node:crypto";
import { newId, type FileLinkDto } from "@ubyss/contract";
import type { Db, Queryable } from "@ubyss/db";
import { audit } from "./connections";
import { notFound, UbyssError, type Actor } from "./errors";
import { bytesOf, type StoredRow } from "./file-store";

/**
 * Public links to task files (MVP item 9). Off until a workspace turns them on.
 *
 * A link is a row (who made it, which file, when it ends, whether it was revoked, how often it was opened)
 * and its address carries the row's id plus an HMAC of it under a key derived from the master key. The token
 * itself is never stored: a copy of the database alone cannot open any file, and a forged or mistyped address is
 * refused before the database is asked. Revoking a link, or turning links off for the workspace (which revokes
 * them all), stops it at once; nothing caches the bytes for long.
 */

/** How long a link may live. */
export const LINK_EXPIRY = { "1h": 3_600, "1d": 86_400, "7d": 7 * 86_400, "30d": 30 * 86_400 } as const;
export type LinkExpiry = keyof typeof LINK_EXPIRY;
/** Links a task makes through {{steps.<key>.links}} last this long. */
export const TASK_LINK_EXPIRY: LinkExpiry = "7d";
/** Active links one workspace may hold, so a loop cannot fill the table. */
export const MAX_ACTIVE_LINKS = 1_000;

let key: Buffer | null = null;
let base = "http://localhost:8787";

/** Set once at start: the signing key and the address links begin with. */
export function configureFileLinks(opts: { key: Buffer; publicUrl: string }): void {
  key = opts.key;
  base = opts.publicUrl.replace(/\/+$/, "");
}

const sign = (id: Buffer) => createHmac("sha256", key!).update("file-link:").update(id).digest().subarray(0, 16);

/** The token in a link's address: the link's id and its signature, 44 characters. */
export function linkToken(id: string): string {
  if (!key) throw new Error("File links are not configured");
  const raw = Buffer.from(id.replace(/-/g, ""), "hex");
  return Buffer.concat([raw, sign(raw)]).toString("base64url");
}

/** The link id a token names, when its signature is genuine. */
export function readLinkToken(token: string): string | null {
  if (!key || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const buf = Buffer.from(token, "base64url");
  if (buf.length !== 32) return null;
  const raw = buf.subarray(0, 16);
  if (!timingSafeEqual(sign(raw), buf.subarray(16))) return null;
  const hex = raw.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A link's full address; the file name on the end is only for whoever opens it. */
export const linkUrl = (id: string, name: string) => `${base}/p/${linkToken(id)}/${encodeURIComponent(name)}`;

interface LinkRow {
  id: string;
  workspace_id: string;
  file_id: string;
  run_id: string | null;
  created_by: string | null;
  creator: string | null;
  name: string;
  mime_type: string;
  bytes: number;
  expires_at: Date;
  opens: number;
  last_opened_at: Date | null;
  created_at: Date;
}

const SELECT = `select l.id, l.workspace_id, l.file_id, l.run_id, l.created_by, u.name as creator, f.name, f.mime_type, f.bytes,
                       l.expires_at, l.opens, l.last_opened_at, l.created_at
                  from file_links l join files f on f.id = l.file_id left join users u on u.id = l.created_by`;
const ACTIVE = `l.revoked_at is null and l.expires_at > now()`;

const toDto = (r: LinkRow): FileLinkDto => ({
  id: r.id,
  url: linkUrl(r.id, r.name),
  fileId: r.file_id,
  fileName: r.name,
  mimeType: r.mime_type,
  bytes: r.bytes,
  taskId: r.run_id,
  createdBy: r.creator ?? (r.run_id ? "A task" : "Someone"),
  expiresAt: new Date(r.expires_at).toISOString(),
  opens: r.opens,
  lastOpenedAt: r.last_opened_at ? new Date(r.last_opened_at).toISOString() : null,
  createdAt: new Date(r.created_at).toISOString(),
});

const off = () => new UbyssError(409, "Public links are off", "Turn on public links in this workspace's settings first.");

async function enabled(q: Queryable, workspaceId: string): Promise<boolean> {
  const [w] = await q.query<{ public_links: boolean }>(`select public_links from workspaces where id = $1`, [workspaceId]);
  return !!w?.public_links;
}

async function roomFor(q: Queryable, workspaceId: string, adding: number): Promise<void> {
  const [n] = await q.query<{ n: number }>(`select count(*)::int as n from file_links l where l.workspace_id = $1 and ${ACTIVE}`, [workspaceId]);
  if ((n?.n ?? 0) + adding > MAX_ACTIVE_LINKS)
    throw new UbyssError(429, "Too many public links", `A workspace may have ${MAX_ACTIVE_LINKS} links open at once. Revoke some first.`);
}

export class FileLinks {
  constructor(private readonly db: Db, private readonly plans: import("./plans").Plans) {}

  /** A person makes a link to a file in a workspace they can run tasks in. */
  async create(actor: Actor, fileId: string, expiresIn: LinkExpiry): Promise<FileLinkDto> {
    return this.db.tx(async (q) => {
      const [file] = await q.query<{ workspace_id: string; name: string }>(`select workspace_id, name from files where id = $1 and org_id = $2`, [fileId, actor.orgId]);
      if (!file) throw notFound("File");
      const [ws] = await q.query<{ public_links: boolean }>(`select public_links from workspaces where id = $1 for update`, [file.workspace_id]);
      if (!ws?.public_links) throw off();
      await roomFor(q, file.workspace_id, 1);
      await this.plans.requireRoom(q, actor.orgId, "links");
      const id = newId();
      await q.query(
        `insert into file_links (id, org_id, workspace_id, file_id, created_by, expires_at) values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
        [id, actor.orgId, file.workspace_id, fileId, actor.userId, LINK_EXPIRY[expiresIn]],
      );
      await audit(q, actor, "file_link.create", fileId, { link: id, file: file.name, expiresIn });
      const [row] = await q.query<LinkRow>(`${SELECT} where l.id = $1`, [id]);
      return toDto(row!);
    });
  }

  /** Links still open in a workspace, or to one file; newest first. */
  async list(orgId: string, where: { workspaceId: string } | { fileId: string }): Promise<FileLinkDto[]> {
    const [col, val] = "workspaceId" in where ? ["l.workspace_id", where.workspaceId] : ["l.file_id", where.fileId];
    const rows = await this.db.query<LinkRow>(`${SELECT} where l.org_id = $1 and ${col} = $2 and ${ACTIVE} order by l.created_at desc limit 500`, [orgId, val]);
    return rows.map(toDto);
  }

  /** The workspace a link belongs to, for the permission check. */
  async workspaceOf(orgId: string, linkId: string): Promise<string> {
    const [r] = await this.db.query<{ workspace_id: string }>(`select workspace_id from file_links where id = $1 and org_id = $2`, [linkId, orgId]);
    if (!r) throw notFound("Link");
    return r.workspace_id;
  }

  /** Stop a link working now. */
  async revoke(actor: Actor, linkId: string): Promise<void> {
    await this.db.tx(async (q) => {
      const [r] = await q.query<{ file_id: string }>(`update file_links set revoked_at = now() where id = $1 and org_id = $2 and revoked_at is null returning file_id`, [linkId, actor.orgId]);
      if (r) await audit(q, actor, "file_link.revoke", r.file_id, { link: linkId });
    });
  }

  /** Turn links on or off for a workspace. Off revokes every open link; returns how many. */
  async setEnabled(actor: Actor, workspaceId: string, on: boolean): Promise<{ enabled: boolean; revoked: number }> {
    return this.db.tx(async (q) => {
      await q.query(`update workspaces set public_links = $2 where id = $1`, [workspaceId, on]);
      const gone = on ? [] : await q.query(`update file_links set revoked_at = now() where workspace_id = $1 and revoked_at is null and expires_at > now() returning id`, [workspaceId]);
      await audit(q, actor, on ? "file_links.enable" : "file_links.disable", workspaceId, on ? {} : { revoked: gone.length });
      return { enabled: on, revoked: gone.length };
    });
  }

  /** Someone outside opens a link: the file, or null for anything that is not a live link (never which). */
  async open(token: string, count = true): Promise<{ name: string; mimeType: string; data: Buffer; expiresAt: Date } | null> {
    const id = readLinkToken(token);
    if (!id) return null;
    const [r] = await this.db.query<StoredRow & { name: string; mime_type: string; expires_at: Date }>(
      `update file_links l set opens = opens + $2, last_opened_at = case when $2 > 0 then now() else last_opened_at end
         from files f, workspaces w
        where l.id = $1 and f.id = l.file_id and w.id = l.workspace_id and w.public_links and ${ACTIVE}
        returning f.name, f.mime_type, f.org_id, f.store, f.store_key, f.connection_id, f.data, l.expires_at`,
      [id, count ? 1 : 0],
    );
    return r ? { name: r.name, mimeType: r.mime_type, data: await bytesOf(r), expiresAt: new Date(r.expires_at) } : null;
  }
}

/**
 * Links a task makes for {{steps.<key>.links}}: one per file and task, reused while it lasts. Returns
 * file id -> address, or "off" when the workspace has public links turned off.
 */
export async function taskLinks(q: Queryable, run: { id: string; org_id: string; workspace_id: string }, files: { id: string; name: string }[], plans: import("./plans").Plans): Promise<Map<string, string> | "off"> {
  if (!(await enabled(q, run.workspace_id))) return "off";
  const out = new Map<string, string>();
  if (!files.length) return out;
  const ids = files.map((f) => f.id);
  const have = await q.query<{ id: string; file_id: string }>(`select l.id, l.file_id from file_links l where l.run_id = $1 and l.file_id = any($2::uuid[]) and ${ACTIVE}`, [run.id, ids]);
  const byFile = new Map(have.map((h) => [h.file_id, h.id]));
  const missing = files.filter((f) => !byFile.has(f.id));
  if (missing.length) {
    await roomFor(q, run.workspace_id, missing.length);
    await plans.requireRoom(q, run.org_id, "links", missing.length);
  }
  for (const f of missing) {
    const id = newId();
    const [made] = await q.query<{ id: string }>(
      `insert into file_links (id, org_id, workspace_id, file_id, run_id, expires_at) values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))
       on conflict (file_id, run_id) where run_id is not null and revoked_at is null do nothing returning id`,
      [id, run.org_id, run.workspace_id, f.id, run.id, LINK_EXPIRY[TASK_LINK_EXPIRY]],
    );
    if (made) byFile.set(f.id, made.id);
    else {
      const [again] = await q.query<{ id: string }>(`select id from file_links where run_id = $1 and file_id = $2 and revoked_at is null`, [run.id, f.id]);
      if (again) byFile.set(f.id, again.id);
    }
  }
  for (const f of files) {
    const id = byFile.get(f.id);
    if (id) out.set(f.id, linkUrl(id, f.name));
  }
  return out;
}

/** Steps whose links a step reads: {{steps.<key>.links}} in a template, or steps.<key>.links in code. */
export function linkedSteps(templates: string[]): Set<string> {
  const keys = new Set<string>();
  for (const t of templates) for (const m of t.matchAll(/\bsteps\.([A-Za-z0-9_-]+)\.links\b/gi)) keys.add(m[1]!);
  return keys;
}

/** Drop links that ended more than 30 days ago; the audit log keeps their history. */
export async function sweepLinks(q: Queryable): Promise<void> {
  await q.query(`delete from file_links where coalesce(revoked_at, expires_at) < now() - interval '30 days'`);
}

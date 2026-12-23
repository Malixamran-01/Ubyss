import { createHash, createHmac, createSign } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { newId, SECRET_STORE_KINDS, SECRET_STORE_REF, type SecretStoreDto, type SecretStoreKind } from "@ubyss/contract";
import { iso, json, type Db, type Queryable } from "@ubyss/db";
import { z } from "zod";
import { audit } from "./connections";
import { invalid, notFound, UbyssError, type Actor } from "./errors";
import { isPrivateAddress } from "./public-fetch";
import type { SecretVault } from "./secrets";

/**
 * Outside secret stores (MVP item 47): HashiCorp Vault, AWS Secrets Manager, Azure Key Vault, Google Cloud Secret
 * Manager, Infisical and 1Password Connect. A connection's or saved credential's secret value can say
 * `{{secret:<store>.<name>#<field>}}`; the value is read from the store when the connection is built, kept in this
 * process's memory only, and read again every few minutes so a rotation reaches every connection. Nothing read from a
 * store is written to the database. Each store is reached over its REST API, so no vendor SDK is needed.
 */

const DEFAULT_REFRESH_SECONDS = 300;
/** A value nobody asked for in this long is forgotten; the next connection built reads it again. */
const FORGET_AFTER_MS = 60 * 60 * 1000;
const TIMEOUT_MS = 15_000;
/** After a failed read, wait this long before trying the store again. */
const RETRY_MS = 30_000;

const keyRe = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const secretStoreInputSchema = z.object({
  key: z.string().trim().toLowerCase().regex(keyRe, "Lower-case letters, digits and dashes, starting with a letter or digit"),
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["vault", "aws", "azure", "gcp", "infisical", "onepassword"]),
  config: z.record(z.string(), z.string().trim().max(500)).default({}),
  secret: z.string().max(20_000).optional(),
  /** Who may point connections and credentials at it. Owners only unless they open it to editors. */
  usableBy: z.enum(["owners", "editors"]).default("owners"),
});
// No defaults here: a field left out stays as it is.
export const secretStorePatchSchema = secretStoreInputSchema
  .omit({ kind: true, key: true })
  .extend({ config: z.record(z.string(), z.string().trim().max(500)).optional(), usableBy: z.enum(["owners", "editors"]).optional() })
  .partial();
export type SecretStoreInput = z.input<typeof secretStoreInputSchema>;

interface Row {
  id: string;
  org_id: string;
  key: string;
  name: string;
  kind: SecretStoreKind;
  config: Record<string, string>;
  secret_id: string | null;
  last_checked_at: Date | null;
  last_error: string | null;
  created_at: Date;
  used_by?: number;
  usable_by: "owners" | "editors";
}

/** Owners, and the server itself (tasks, triggers), may use any store; others only stores opened to editors. */
const ownerLike = (actor: Actor) => {
  const role = (actor as { role?: string }).role;
  return role === undefined || role === "owner";
};

const toDto = (r: Row, actor: Actor): SecretStoreDto => ({
  id: r.id,
  key: r.key,
  name: r.name,
  kind: r.kind,
  config: r.config,
  hasSecret: !!r.secret_id,
  lastCheckedAt: iso(r.last_checked_at),
  lastError: r.last_error,
  usedBy: Number(r.used_by ?? 0),
  usableBy: r.usable_by,
  canUse: ownerLike(actor) || r.usable_by === "editors",
  createdAt: iso(r.created_at)!,
});

/** Every store reference in a set of values. */
export function secretStoreRefs(values: Record<string, string>): { store: string; name: string; field: string | null }[] {
  const out: { store: string; name: string; field: string | null }[] = [];
  for (const v of Object.values(values)) for (const m of String(v).matchAll(SECRET_STORE_REF)) out.push({ store: m[1]!, name: m[2]!, field: m[3] ?? null });
  return out;
}

// ---- AWS Signature Version 4 ----

const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const hmac = (key: string | Buffer, s: string) => createHmac("sha256", key).update(s).digest();

/** Sign a request for AWS (Signature Version 4). Returns the headers to send, with Authorization. */
export function signAws(req: { method: string; url: string; body: string; headers: Record<string, string>; region: string; service: string; accessKeyId: string; secretAccessKey: string; sessionToken?: string; now?: Date }): Record<string, string> {
  const u = new URL(req.url);
  const amzDate = (req.now ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...req.headers, host: u.host, "x-amz-date": amzDate, ...(req.sessionToken ? { "x-amz-security-token": req.sessionToken } : {}) };
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, " ")]));
  const names = Object.keys(lower).sort();
  const query = [...u.searchParams.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)] as const)
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonical = [req.method, u.pathname || "/", query, names.map((n) => `${n}:${lower[n]}\n`).join(""), names.join(";"), sha256(req.body)].join("\n");
  const scope = `${date}/${req.region}/${req.service}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${req.secretAccessKey}`, date), req.region), req.service), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return { ...headers, Authorization: `AWS4-HMAC-SHA256 Credential=${req.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

/** A Google service account's signed assertion, traded for an access token. */
export function googleAssertion(key: { client_email: string; private_key: string; token_uri?: string }, now = Date.now()): string {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const iat = Math.floor(now / 1000);
  const body = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iss: key.client_email, scope: "https://www.googleapis.com/auth/cloud-platform", aud: key.token_uri ?? "https://oauth2.googleapis.com/token", iat, exp: iat + 3600 })}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(key.private_key).toString("base64url")}`;
}

/** Pick `field` out of a value; a JSON object without a field gives its only value, or `value`. */
function pick(raw: unknown, field: string | null, what: string): string {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    if (!field) return raw;
    try {
      obj = JSON.parse(raw);
    } catch {
      throw new Error(`${what} is not JSON, so it has no field ${field}.`);
    }
  }
  if (obj && typeof obj === "object") {
    const rec = obj as Record<string, unknown>;
    if (field) {
      if (!(field in rec)) throw new Error(`${what} has no field ${field}.`);
      return String(rec[field]);
    }
    const keys = Object.keys(rec);
    if (keys.length === 1) return String(rec[keys[0]!]);
    if ("value" in rec) return String(rec.value);
    throw new Error(`${what} has several fields: name one, as ${what}#${keys[0]}.`);
  }
  return String(obj);
}

interface Store {
  row: Row;
  secret: string;
}

const notUsable = (name: string) =>
  new UbyssError(403, "Owners only", `${name} is a secret store only owners may point things at. An owner can change that in Settings, Secret stores.`);

export class SecretStores {
  private readonly cache = new Map<string, { value: string; at: number; used: number; orgId: string; storeId: string; ref: { name: string; field: string | null } }>();
  private readonly tokens = new Map<string, { token: string; until: number }>();
  /** Bumped per organisation when a value read again differs, or a store changes: live connections rebuild. */
  private readonly generations = new Map<string, number>();
  private readonly privateHosts: Set<string>;
  private readonly refreshMs: number;
  private readonly fetch: typeof fetch;

  constructor(
    private readonly db: Db,
    private readonly vault: SecretVault,
    opts: { fetch?: typeof fetch; privateHosts?: string[]; refreshSeconds?: number } = {},
  ) {
    this.fetch = opts.fetch ?? fetch;
    this.privateHosts = new Set((opts.privateHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean));
    this.refreshMs = (opts.refreshSeconds ?? DEFAULT_REFRESH_SECONDS) * 1000;
  }

  generation(orgId: string): number {
    return this.generations.get(orgId) ?? 0;
  }

  private bump(orgId: string) {
    this.generations.set(orgId, this.generation(orgId) + 1);
  }

  // ---- managing stores ----

  async list(actor: Actor): Promise<SecretStoreDto[]> {
    const rows = await this.db.query<Row>(
      `select s.*, (select count(*) from secret_store_links l where l.store_id = s.id) as used_by from secret_stores s where s.org_id = $1 order by s.name`,
      [actor.orgId],
    );
    return rows.map((r) => toDto(r, actor));
  }

  private async row(q: Queryable, orgId: string, id: string): Promise<Row> {
    const [r] = await q.query<Row>(`select s.*, (select count(*) from secret_store_links l where l.store_id = s.id) as used_by from secret_stores s where s.id = $1 and s.org_id = $2`, [id, orgId]);
    if (!r) throw notFound("Secret store");
    return r;
  }

  private check(kind: SecretStoreKind, config: Record<string, string>, hasSecret: boolean): Record<string, string> {
    const spec = SECRET_STORE_KINDS.find((k) => k.kind === kind)!;
    const out: Record<string, string> = {};
    const errors: string[] = [];
    for (const f of spec.fields) {
      const v = (config[f.key] ?? "").trim();
      if (!v) {
        if (!f.optional && !(kind === "vault" && f.key === "roleId")) errors.push(`${f.label} is needed.`);
        continue;
      }
      if (f.options && !f.options.some((o) => o.value === v)) errors.push(`${f.label} must be one of ${f.options.map((o) => o.label).join(", ")}.`);
      out[f.key] = v;
    }
    if (kind === "vault" && out.authMethod === "approle" && !out.roleId) errors.push("Role ID is needed for AppRole.");
    for (const k of ["address", "siteUrl", "connectUrl"]) {
      if (!out[k]) continue;
      try {
        const u = new URL(out[k]!);
        if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
        // The store's sign-in secret travels with every call: http only to hosts the server admin allows.
        if (u.protocol === "http:" && !this.privateHosts.has("*") && !this.privateHosts.has(u.hostname.toLowerCase())) {
          errors.push(`${u.host} must be reached over https. The server admin can allow http for it with UBYSS_SECRET_STORE_PRIVATE_HOSTS.`);
          continue;
        }
        out[k] = u.origin + u.pathname.replace(/\/+$/, "");
      } catch {
        errors.push(`${k === "connectUrl" ? "Connect server address" : "Address"} must be an http or https address.`);
      }
    }
    if (kind === "aws" && out.region && !/^[a-z]{2}(-[a-z]+)+-\d$/.test(out.region)) errors.push("Region looks like eu-west-1.");
    if (kind === "azure" && out.vaultName && !/^[a-zA-Z][a-zA-Z0-9-]{2,23}$/.test(out.vaultName)) errors.push("Vault name is 3 to 24 letters, digits and dashes.");
    if (!hasSecret) errors.push(`${spec.secret.label} is needed.`);
    if (errors.length) throw invalid(errors);
    return out;
  }

  private checkSecret(kind: SecretStoreKind, secret: string) {
    if (kind !== "gcp") return;
    try {
      const k = JSON.parse(secret) as { client_email?: string; private_key?: string };
      if (!k.client_email || !k.private_key) throw new Error();
    } catch {
      throw invalid(["Paste the whole service account key file: JSON with client_email and private_key."]);
    }
  }

  async create(actor: Actor, input: SecretStoreInput): Promise<SecretStoreDto> {
    const s = secretStoreInputSchema.parse(input);
    const config = this.check(s.kind, s.config, !!s.secret?.trim());
    this.checkSecret(s.kind, s.secret!.trim());
    const id = newId();
    await this.db.tx(async (q) => {
      const [dup] = await q.query(`select 1 from secret_stores where org_id = $1 and key = $2`, [actor.orgId, s.key]);
      if (dup) throw invalid([`A store called ${s.key} already exists.`]);
      const secretId = await this.vault.store(q, actor.orgId, { value: s.secret!.trim() });
      await q.query(`insert into secret_stores (id, org_id, key, name, kind, config, secret_id, created_by, usable_by) values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)`, [
        id,
        actor.orgId,
        s.key,
        s.name,
        s.kind,
        json(config),
        secretId,
        actor.userId,
        s.usableBy,
      ]);
      await audit(q, actor, "secret_store.created", id, { kind: s.kind, key: s.key, usableBy: s.usableBy });
    });
    return this.get(actor, id);
  }

  async get(actor: Actor, id: string): Promise<SecretStoreDto> {
    return toDto(await this.row(this.db, actor.orgId, id), actor);
  }

  async update(actor: Actor, id: string, input: z.input<typeof secretStorePatchSchema>): Promise<SecretStoreDto> {
    const p = secretStorePatchSchema.parse(input);
    await this.db.tx(async (q) => {
      const row = await this.row(q, actor.orgId, id);
      const secret = p.secret?.trim();
      const config = p.config ? this.check(row.kind, p.config, !!secret || !!row.secret_id) : row.config;
      if (secret) {
        this.checkSecret(row.kind, secret);
        if (row.secret_id) await this.vault.replace(q, row.secret_id, { value: secret });
        else await q.query(`update secret_stores set secret_id = $2 where id = $1`, [id, await this.vault.store(q, actor.orgId, { value: secret })]);
      }
      await q.query(`update secret_stores set name = coalesce($2, name), config = $3::jsonb, last_error = null, usable_by = coalesce($4, usable_by) where id = $1`, [id, p.name ?? null, json(config), p.usableBy ?? null]);
      await audit(q, actor, "secret_store.updated", id, { secret: !!secret, ...(p.usableBy ? { usableBy: p.usableBy } : {}) });
    });
    this.forgetStore(id);
    this.bump(actor.orgId);
    return this.get(actor, id);
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.db.tx(async (q) => {
      const row = await this.row(q, actor.orgId, id);
      if (Number(row.used_by)) throw new UbyssError(409, "This store is in use", `${row.used_by} connection${Number(row.used_by) === 1 ? "" : "s"} or credential${Number(row.used_by) === 1 ? "" : "s"} read from it. Point them elsewhere first.`);
      await q.query(`delete from secret_stores where id = $1`, [id]);
      await audit(q, actor, "secret_store.deleted", id, { key: row.key });
    });
    this.forgetStore(id);
  }

  private forgetStore(id: string) {
    this.tokens.delete(id);
    for (const [k, v] of this.cache) if (v.storeId === id) this.cache.delete(k);
  }

  /** Sign in and list names, to prove the settings work and to offer them in a picker. */
  async names(actor: Actor, id: string): Promise<{ names: string[] }> {
    const row = await this.row(this.db, actor.orgId, id);
    if (!ownerLike(actor) && row.usable_by !== "editors") throw notUsable(row.name);
    try {
      const names = await this.listNames(await this.open(row));
      await this.db.query(`update secret_stores set last_checked_at = now(), last_error = null where id = $1`, [id]);
      return { names: names.slice(0, 500).sort((a, b) => a.localeCompare(b)) };
    } catch (e) {
      const message = (e as Error).message.slice(0, 400);
      await this.db.query(`update secret_stores set last_checked_at = now(), last_error = $2 where id = $1`, [id, message]);
      throw new UbyssError(502, `${row.name} could not be read`, message);
    }
  }

  // ---- references ----

  /**
   * Check the references in some values: each store must be this organisation's, and one the caller may use
   * (owners: any; editors: stores opened to editors). Returns the store ids.
   */
  async checkRefs(q: Queryable, actor: Actor, values: Record<string, string>): Promise<string[]> {
    const refs = secretStoreRefs(values);
    if (!refs.length) return [];
    const keys = [...new Set(refs.map((r) => r.store))];
    const rows = await q.query<{ id: string; key: string; name: string; usable_by: string }>(`select id, key, name, usable_by from secret_stores where org_id = $1 and key = any($2::text[])`, [actor.orgId, keys]);
    const missing = keys.filter((k) => !rows.some((r) => r.key === k));
    if (missing.length) throw invalid([`No secret store called ${missing.join(", ")}. Add it in Settings, Secret stores.`]);
    const closed = ownerLike(actor) ? undefined : rows.find((r) => r.usable_by !== "editors");
    if (closed) throw notUsable(closed.name);
    return rows.map((r) => r.id);
  }

  /**
   * Refuse a change to something that already reads from a store the caller may not use: changing its address or
   * its other values could send the store's secret somewhere new.
   */
  async assertMayChange(q: Queryable, actor: Actor, owner: { connectionId?: string; credentialId?: string }): Promise<void> {
    if (ownerLike(actor)) return;
    const col = owner.connectionId ? "connection_id" : "credential_id";
    const [closed] = await q.query<{ name: string }>(
      `select s.name from secret_store_links l join secret_stores s on s.id = l.store_id where l.${col} = $1 and s.usable_by <> 'editors' limit 1`,
      [owner.connectionId ?? owner.credentialId],
    );
    if (closed) throw notUsable(closed.name);
  }

  /** Record which stores a connection or a credential reads from. */
  async link(q: Queryable, owner: { connectionId?: string; credentialId?: string }, storeIds: string[]): Promise<void> {
    const col = owner.connectionId ? "connection_id" : "credential_id";
    const id = owner.connectionId ?? owner.credentialId!;
    await q.query(`delete from secret_store_links where ${col} = $1`, [id]);
    for (const s of new Set(storeIds)) await q.query(`insert into secret_store_links (store_id, ${col}) values ($1, $2)`, [s, id]);
  }

  /** Swap each reference for the value it names. */
  async resolve(q: Queryable, orgId: string, values: Record<string, string>): Promise<Record<string, string>> {
    const refs = secretStoreRefs(values);
    if (!refs.length) return values;
    const read = new Map<string, string>();
    for (const r of refs) {
      const k = `${orgId}|${r.store}|${r.name}#${r.field ?? ""}`;
      if (read.has(k)) continue;
      const hit = this.cache.get(k);
      if (hit && Date.now() - hit.at < this.refreshMs) {
        hit.used = Date.now();
        read.set(k, hit.value);
        continue;
      }
      const [row] = await q.query<Row>(`select * from secret_stores where org_id = $1 and key = $2`, [orgId, r.store]);
      if (!row) throw new UbyssError(409, "A secret store is missing", `No secret store called ${r.store}. A connection points at it.`);
      try {
        const value = await this.read(await this.open(row), r.name, r.field);
        this.cache.set(k, { value, at: Date.now(), used: Date.now(), orgId, storeId: row.id, ref: { name: r.name, field: r.field } });
        read.set(k, value);
      } catch (e) {
        // A store that is briefly down keeps serving the value read last (as n8n does), and is tried again in
        // half a minute rather than on every call.
        if (hit) {
          hit.at = Date.now() - this.refreshMs + RETRY_MS;
          read.set(k, hit.value);
          continue;
        }
        throw new UbyssError(502, `${row.name} could not be read`, `${r.name}: ${(e as Error).message}`.slice(0, 400));
      }
    }
    const out: Record<string, string> = {};
    for (const [field, v] of Object.entries(values)) {
      out[field] = String(v).replace(SECRET_STORE_REF, (_m, store: string, name: string, f?: string) => read.get(`${orgId}|${store}|${name}#${f ?? ""}`) ?? "");
    }
    return out;
  }

  /** Read again every value older than the refresh interval; a changed one rebuilds its organisation's connections. */
  async refresh(): Promise<number> {
    let changed = 0;
    for (const [k, hit] of [...this.cache]) {
      if (Date.now() - hit.used > FORGET_AFTER_MS) {
        this.cache.delete(k);
        continue;
      }
      if (Date.now() - hit.at < this.refreshMs) continue;
      const [row] = await this.db.query<Row>(`select * from secret_stores where id = $1`, [hit.storeId]);
      if (!row) {
        this.cache.delete(k);
        continue;
      }
      try {
        const value = await this.read(await this.open(row), hit.ref.name, hit.ref.field);
        if (value !== hit.value) {
          changed++;
          this.bump(hit.orgId);
        }
        this.cache.set(k, { ...hit, value, at: Date.now() });
      } catch (e) {
        hit.at = Date.now() - this.refreshMs + RETRY_MS;
        await this.db.query(`update secret_stores set last_error = $2, last_checked_at = now() where id = $1`, [row.id, (e as Error).message.slice(0, 400)]);
      }
    }
    return changed;
  }

  // ---- talking to the stores ----

  private async open(row: Row): Promise<Store> {
    if (!row.secret_id) throw new Error("It has no sign-in secret.");
    return { row, secret: (await this.vault.reveal(this.db, row.secret_id)).value ?? "" };
  }

  private async assertReachable(url: string) {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    if (this.privateHosts.has("*") || this.privateHosts.has(host.toLowerCase())) return;
    const addresses = isIP(host) ? [host] : await lookup(host, { all: true }).then((r) => r.map((a) => a.address)).catch(() => []);
    if (!addresses.length) throw new Error(`${host} could not be found.`);
    if (addresses.some(isPrivateAddress)) throw new Error(`${host} is on a private network. The server admin can allow it with UBYSS_SECRET_STORE_PRIVATE_HOSTS.`);
  }

  private async call(url: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<unknown> {
    await this.assertReachable(url);
    const res = await this.fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try {
        const j = JSON.parse(text) as { errors?: unknown[]; message?: string; error?: { message?: string } | string; Message?: string };
        detail = String(j.message ?? j.Message ?? (typeof j.error === "string" ? j.error : j.error?.message) ?? j.errors?.join(" ") ?? detail);
      } catch {
        // Not JSON: keep the start of the text.
      }
      throw new Error(res.status === 404 ? "Not found." : res.status === 401 || res.status === 403 ? `Refused (${res.status}): ${detail}` : `${res.status}: ${detail}`);
    }
    return text ? JSON.parse(text) : {};
  }

  private async cachedToken(id: string, get: () => Promise<{ token: string; seconds: number }>): Promise<string> {
    const t = this.tokens.get(id);
    if (t && t.until > Date.now()) return t.token;
    const fresh = await get();
    this.tokens.set(id, { token: fresh.token, until: Date.now() + Math.max(30, fresh.seconds - 60) * 1000 });
    return fresh.token;
  }

  private async vaultToken(s: Store): Promise<string> {
    const c = s.row.config;
    if (c.authMethod !== "approle") return s.secret;
    return this.cachedToken(s.row.id, async () => {
      const r = (await this.call(`${c.address}/v1/auth/approle/login`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(c.namespace ? { "X-Vault-Namespace": c.namespace } : {}) },
        body: JSON.stringify({ role_id: c.roleId, secret_id: s.secret }),
      })) as { auth?: { client_token?: string; lease_duration?: number } };
      if (!r.auth?.client_token) throw new Error("AppRole sign-in returned no token.");
      return { token: r.auth.client_token, seconds: r.auth.lease_duration || 3600 };
    });
  }

  private async vaultHeaders(s: Store) {
    return { "X-Vault-Token": await this.vaultToken(s), ...(s.row.config.namespace ? { "X-Vault-Namespace": s.row.config.namespace } : {}) };
  }

  private async aws(s: Store, target: string, body: object): Promise<unknown> {
    const url = `https://secretsmanager.${s.row.config.region}.amazonaws.com/`;
    const payload = JSON.stringify(body);
    const headers = signAws({
      method: "POST",
      url,
      body: payload,
      headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `secretsmanager.${target}` },
      region: s.row.config.region!,
      service: "secretsmanager",
      accessKeyId: s.row.config.accessKeyId!,
      secretAccessKey: s.secret,
    });
    delete headers.host;
    return this.call(url, { method: "POST", headers, body: payload });
  }

  private async azureToken(s: Store): Promise<string> {
    const c = s.row.config;
    return this.cachedToken(s.row.id, async () => {
      const r = (await this.call(`https://login.microsoftonline.com/${encodeURIComponent(c.tenantId!)}/oauth2/v2.0/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.clientId!, client_secret: s.secret, scope: "https://vault.azure.net/.default" }).toString(),
      })) as { access_token?: string; expires_in?: number };
      if (!r.access_token) throw new Error("Microsoft sign-in returned no token.");
      return { token: r.access_token, seconds: r.expires_in ?? 3600 };
    });
  }

  private async googleToken(s: Store): Promise<string> {
    return this.cachedToken(s.row.id, async () => {
      const key = JSON.parse(s.secret) as { client_email: string; private_key: string; token_uri?: string };
      const r = (await this.call(key.token_uri ?? "https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: googleAssertion(key) }).toString(),
      })) as { access_token?: string; expires_in?: number };
      if (!r.access_token) throw new Error("Google sign-in returned no token.");
      return { token: r.access_token, seconds: r.expires_in ?? 3600 };
    });
  }

  private infisicalBase(s: Store) {
    return s.row.config.siteUrl || "https://app.infisical.com";
  }

  private async infisicalToken(s: Store): Promise<string> {
    return this.cachedToken(s.row.id, async () => {
      const r = (await this.call(`${this.infisicalBase(s)}/api/v1/auth/universal-auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientId: s.row.config.clientId, clientSecret: s.secret }),
      })) as { accessToken?: string; expiresIn?: number };
      if (!r.accessToken) throw new Error("Infisical sign-in returned no token.");
      return { token: r.accessToken, seconds: r.expiresIn ?? 3600 };
    });
  }

  private infisicalQuery(s: Store) {
    const c = s.row.config;
    return new URLSearchParams({ workspaceId: c.projectId!, environment: c.environment || "prod", secretPath: c.secretPath || "/" }).toString();
  }

  private async listNames(s: Store): Promise<string[]> {
    const c = s.row.config;
    switch (s.row.kind) {
      case "vault": {
        const r = (await this.call(`${c.address}/v1/${c.mount || "secret"}/metadata/?list=true`, { headers: await this.vaultHeaders(s) }).catch((e: Error) => {
          if (e.message === "Not found.") return { data: { keys: [] } };
          throw e;
        })) as { data?: { keys?: string[] } };
        return r.data?.keys ?? [];
      }
      case "aws":
        return (((await this.aws(s, "ListSecrets", { MaxResults: 100 })) as { SecretList?: { Name: string }[] }).SecretList ?? []).map((x) => x.Name);
      case "azure": {
        const r = (await this.call(`https://${c.vaultName}.vault.azure.net/secrets?api-version=7.4`, { headers: { Authorization: `Bearer ${await this.azureToken(s)}` } })) as { value?: { id: string }[] };
        return (r.value ?? []).map((x) => x.id.split("/").at(-1)!);
      }
      case "gcp": {
        const r = (await this.call(`https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(c.projectId!)}/secrets?pageSize=250`, { headers: { Authorization: `Bearer ${await this.googleToken(s)}` } })) as { secrets?: { name: string }[] };
        return (r.secrets ?? []).map((x) => x.name.split("/").at(-1)!);
      }
      case "infisical": {
        const r = (await this.call(`${this.infisicalBase(s)}/api/v3/secrets/raw?${this.infisicalQuery(s)}`, { headers: { Authorization: `Bearer ${await this.infisicalToken(s)}` } })) as { secrets?: { secretKey: string }[] };
        return (r.secrets ?? []).map((x) => x.secretKey);
      }
      case "onepassword": {
        const r = (await this.call(`${c.connectUrl}/v1/vaults/${encodeURIComponent(c.vaultId!)}/items`, { headers: { Authorization: `Bearer ${s.secret}` } })) as { title: string }[];
        return (Array.isArray(r) ? r : []).map((x) => x.title);
      }
    }
  }

  private async read(s: Store, name: string, field: string | null): Promise<string> {
    const c = s.row.config;
    switch (s.row.kind) {
      case "vault": {
        const path = name.split("/").map(encodeURIComponent).join("/");
        const r = (await this.call(`${c.address}/v1/${c.mount || "secret"}/data/${path}`, { headers: await this.vaultHeaders(s) })) as { data?: { data?: Record<string, unknown> } };
        if (!r.data?.data) throw new Error("Not found.");
        return pick(r.data.data, field, name);
      }
      case "aws": {
        const r = (await this.aws(s, "GetSecretValue", { SecretId: name })) as { SecretString?: string; SecretBinary?: string };
        const v = r.SecretString ?? (r.SecretBinary ? Buffer.from(r.SecretBinary, "base64").toString("utf8") : undefined);
        if (v === undefined) throw new Error("It has no value.");
        return pick(v, field, name);
      }
      case "azure": {
        const r = (await this.call(`https://${c.vaultName}.vault.azure.net/secrets/${encodeURIComponent(name)}?api-version=7.4`, { headers: { Authorization: `Bearer ${await this.azureToken(s)}` } })) as { value?: string };
        return pick(r.value ?? "", field, name);
      }
      case "gcp": {
        const r = (await this.call(`https://secretmanager.googleapis.com/v1/projects/${encodeURIComponent(c.projectId!)}/secrets/${encodeURIComponent(name)}/versions/latest:access`, {
          headers: { Authorization: `Bearer ${await this.googleToken(s)}` },
        })) as { payload?: { data?: string } };
        return pick(Buffer.from(r.payload?.data ?? "", "base64").toString("utf8"), field, name);
      }
      case "infisical": {
        const r = (await this.call(`${this.infisicalBase(s)}/api/v3/secrets/raw/${encodeURIComponent(name)}?${this.infisicalQuery(s)}`, { headers: { Authorization: `Bearer ${await this.infisicalToken(s)}` } })) as {
          secret?: { secretValue?: string };
        };
        if (r.secret?.secretValue === undefined) throw new Error("Not found.");
        return pick(r.secret.secretValue, field, name);
      }
      case "onepassword": {
        const auth = { Authorization: `Bearer ${s.secret}` };
        const base = `${c.connectUrl}/v1/vaults/${encodeURIComponent(c.vaultId!)}/items`;
        const found = (await this.call(`${base}?filter=${encodeURIComponent(`title eq "${name.replace(/"/g, '\\"')}"`)}`, { headers: auth })) as { id: string }[];
        if (!Array.isArray(found) || !found[0]) throw new Error("Not found.");
        const item = (await this.call(`${base}/${found[0].id}`, { headers: auth })) as { fields?: { id?: string; label?: string; purpose?: string; value?: string }[] };
        const fields = item.fields ?? [];
        const f = field
          ? fields.find((x) => x.label === field || x.id === field)
          : (fields.find((x) => x.purpose === "PASSWORD") ?? fields.find((x) => x.id === "credential" || x.label === "credential"));
        if (!f || f.value === undefined) throw new Error(field ? `It has no field ${field}.` : "It has no password or credential field: name one, as Item#field.");
        return f.value;
      }
    }
  }
}

import { CREDENTIAL_PARTS, CREDENTIAL_REF, CREDENTIAL_SERVICES, hostAllowed, newId, type CredentialDto, type CredentialKind } from "@ubyss/contract";
import { iso, json, type Db, type Queryable } from "@ubyss/db";
import { z } from "zod";
import { audit } from "./connections";
import { UbyssError, invalid, notFound, type Actor } from "./errors";
import type { SecretStores } from "./secret-stores";
import { allowedHosts, type ModuleRegistry } from "./modules";
import type { SecretVault } from "./secrets";

/**
 * Saved credentials. Each is stored once, encrypted, and used by connections through references in their secret
 * fields (`{{credential:<id>.<part>}}`), so rotating it reaches every connection that uses it. A credential may be
 * limited to hosts: a connection that would send it anywhere else is refused, when it is made and when it runs.
 */

const hostSchema = z.string().trim().toLowerCase().regex(/^(\*|(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*)$/, "A host such as api.example.com, *.example.com or *");

export const credentialInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["key", "basic", "header", "oauth-app"]),
  service: z.string().max(60).nullable().optional(),
  values: z.record(z.string(), z.string().max(20_000)).default({}),
  allowedHosts: z.array(hostSchema).max(20).nullable().optional(),
});
export type CredentialInput = z.infer<typeof credentialInputSchema>;
export const credentialPatchSchema = credentialInputSchema.omit({ kind: true }).partial();

interface Row {
  id: string;
  org_id: string;
  name: string;
  kind: CredentialKind;
  service: string | null;
  config: Record<string, string>;
  secret_id: string | null;
  secret_parts: string[];
  allowed_hosts: string[] | null;
  revision: number;
  created_by_name: string | null;
  created_at: Date;
  updated_at: Date;
  used_by: { id: string; name: string }[] | null;
}

const SELECT = `select c.*, (select u.name from users u where u.id = c.created_by) as created_by_name,
  (select json_agg(json_build_object('id', k.id, 'name', k.name) order by k.name) from connection_credentials l join connections k on k.id = l.connection_id where l.credential_id = c.id) as used_by
  from credentials c`;

const toDto = (r: Row): CredentialDto => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  service: r.service,
  config: r.config,
  secretParts: r.secret_parts,
  allowedHosts: r.allowed_hosts,
  usedBy: r.used_by ?? [],
  createdBy: r.created_by_name,
  createdAt: iso(r.created_at)!,
  updatedAt: iso(r.updated_at)!,
});

/** Every credential a set of secret values points at. */
export function credentialRefs(secrets: Record<string, string>): { field: string; id: string; part: string }[] {
  const out: { field: string; id: string; part: string }[] = [];
  for (const [field, v] of Object.entries(secrets)) {
    const m = CREDENTIAL_REF.exec(String(v).trim());
    if (m) out.push({ field, id: m[1]!, part: m[2]! });
  }
  return out;
}

export class Credentials {
  constructor(
    private readonly db: Db,
    private readonly vault: SecretVault,
    private readonly registry: ModuleRegistry,
    /** Drops live module instances of connections that use a credential that changed. */
    private readonly onChanged: (connectionIds: string[]) => void,
  ) {}

  /** Outside secret stores: a credential's value may itself be {{secret:store.name}}. */
  secretStores?: SecretStores;

  async list(actor: Actor): Promise<CredentialDto[]> {
    const rows = await this.db.query<Row>(`${SELECT} where c.org_id = $1 order by lower(c.name)`, [actor.orgId]);
    return rows.map(toDto);
  }

  private async row(q: Queryable, actor: Actor, id: string): Promise<Row> {
    const [r] = await q.query<Row>(`${SELECT} where c.id = $1 and c.org_id = $2`, [id, actor.orgId]);
    if (!r) throw notFound("Credential");
    return r;
  }

  async get(actor: Actor, id: string): Promise<CredentialDto> {
    return toDto(await this.row(this.db, actor, id));
  }

  /** Split values into the kind's parts: secret parts to the vault, the rest kept readable. */
  private split(kind: CredentialKind, values: Record<string, string>, partial: boolean) {
    const parts = CREDENTIAL_PARTS[kind];
    const known = new Set(parts.map((p) => p.key));
    const errors: string[] = [];
    for (const k of Object.keys(values)) if (!known.has(k)) errors.push(`Unknown part "${k}".`);
    const config: Record<string, string> = {};
    const secrets: Record<string, string> = {};
    for (const p of parts) {
      const v = values[p.key]?.trim();
      if (!v) {
        if (!partial) errors.push(`${p.label} is required.`);
        continue;
      }
      if (CREDENTIAL_REF.test(v)) errors.push(`${p.label} must be the value itself.`);
      if (p.secret) secrets[p.key] = v;
      else config[p.key] = v;
    }
    if (errors.length) throw invalid(errors);
    return { config, secrets };
  }

  private hostsFor(service: string | null | undefined, given: string[] | null | undefined): string[] | null {
    if (given !== undefined) return given && given.length ? [...new Set(given)] : null;
    // A known service's key goes only to that service, unless the person says otherwise.
    const s = CREDENTIAL_SERVICES.find((x) => x.id === service);
    return s ? s.hosts : null;
  }

  async create(actor: Actor, input: CredentialInput): Promise<CredentialDto> {
    const { config, secrets } = this.split(input.kind, input.values, false);
    const id = newId();
    await this.db.tx(async (q) => {
      const [dup] = await q.query(`select 1 from credentials where org_id = $1 and lower(name) = lower($2)`, [actor.orgId, input.name]);
      if (dup) throw invalid([`A credential called "${input.name}" already exists.`]);
      const storeIds = this.secretStores ? await this.secretStores.checkRefs(q, actor, secrets) : [];
      // A value read from a secret store goes only to hosts named here, so nobody can point it elsewhere.
      if (storeIds.length && !this.hostsFor(input.service, input.allowedHosts)?.length) throw invalid(["A credential that reads from a secret store needs the hosts it may be sent to."]);
      const secretId = Object.keys(secrets).length ? await this.vault.store(q, actor.orgId, secrets) : null;
      await q.query(
        `insert into credentials (id, org_id, name, kind, service, config, secret_id, secret_parts, allowed_hosts, created_by)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9::jsonb, $10)`,
        [id, actor.orgId, input.name, input.kind, input.service ?? null, json(config), secretId, json(Object.keys(secrets)), json(this.hostsFor(input.service, input.allowedHosts)), actor.userId],
      );
      if (storeIds.length) await this.secretStores!.link(q, { credentialId: id }, storeIds);
      await audit(q, actor, "credential.created", id, { kind: input.kind, service: input.service ?? null });
    });
    return this.get(actor, id);
  }

  /** Rename, rotate (only the parts given change) or change where it may be sent. */
  async update(actor: Actor, id: string, patch: z.infer<typeof credentialPatchSchema>): Promise<CredentialDto> {
    let users: string[] = [];
    await this.db.tx(async (q) => {
      const row = await this.row(q, actor, id);
      if (patch.name && patch.name.toLowerCase() !== row.name.toLowerCase()) {
        const [dup] = await q.query(`select 1 from credentials where org_id = $1 and lower(name) = lower($2) and id <> $3`, [actor.orgId, patch.name, id]);
        if (dup) throw invalid([`A credential called "${patch.name}" already exists.`]);
      }
      if (patch.values !== undefined || patch.allowedHosts !== undefined) await this.secretStores?.assertMayChange(q, actor, { credentialId: id });
      const { config, secrets } = this.split(row.kind, patch.values ?? {}, true);
      let secretId = row.secret_id;
      let parts = row.secret_parts;
      if (Object.keys(secrets).length) {
        const next = { ...(secretId ? await this.vault.reveal(q, secretId) : {}), ...secrets };
        if (this.secretStores) await this.secretStores.link(q, { credentialId: id }, await this.secretStores.checkRefs(q, actor, next));
        if (secretId) await this.vault.replace(q, secretId, next);
        else secretId = await this.vault.store(q, actor.orgId, next);
        parts = Object.keys(next);
      }
      const hosts = patch.allowedHosts !== undefined ? (patch.allowedHosts?.length ? patch.allowedHosts : null) : row.allowed_hosts;
      if (!hosts?.length) {
        const [linked] = await q.query(`select 1 from secret_store_links where credential_id = $1`, [id]);
        if (linked) throw invalid(["A credential that reads from a secret store needs the hosts it may be sent to."]);
      }
      users = (row.used_by ?? []).map((u) => u.id);
      // A narrower list must still cover every connection that uses it.
      if (patch.allowedHosts !== undefined) for (const c of users) await this.checkHosts(q, actor, c, [{ id, name: patch.name ?? row.name, hosts }]);
      await q.query(
        `update credentials set name = $2, config = $3::jsonb, secret_id = $4, secret_parts = $5::jsonb, allowed_hosts = $6::jsonb, revision = revision + 1, updated_at = now() where id = $1`,
        [id, patch.name ?? row.name, json({ ...row.config, ...config }), secretId, json(parts), json(hosts)],
      );
      await audit(q, actor, "credential.updated", id, { rotated: Object.keys(secrets), hosts: patch.allowedHosts !== undefined });
    });
    this.onChanged(users);
    return this.get(actor, id);
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.db.tx(async (q) => {
      const row = await this.row(q, actor, id);
      const used = row.used_by ?? [];
      if (used.length) {
        throw new UbyssError(409, "This credential is in use", `${used.map((u) => u.name).join(", ")} ${used.length === 1 ? "uses" : "use"} it. Give ${used.length === 1 ? "that connection" : "those connections"} another key first.`);
      }
      await q.query(`delete from credentials where id = $1`, [id]);
      if (row.secret_id) await q.query(`delete from secrets where id = $1`, [row.secret_id]).catch(() => {});
      await audit(q, actor, "credential.deleted", id, { name: row.name });
    });
  }

  /** Refuse a connection that would send a credential to a host it is not allowed to reach. */
  private async checkHosts(q: Queryable, actor: Actor, connectionId: string, creds: { id: string; name: string; hosts: string[] | null }[]): Promise<void> {
    const [c] = await q.query<{ module_id: string; config: Record<string, unknown>; name: string }>(`select module_id, config, name from connections where id = $1 and org_id = $2`, [connectionId, actor.orgId]);
    if (!c || !this.registry.has(c.module_id)) return;
    this.assertHosts(c.module_id, c.config, creds, c.name);
  }

  assertHosts(moduleId: string, config: Record<string, unknown>, creds: { name: string; hosts: string[] | null }[], connectionName?: string): void {
    const reach = [...allowedHosts(this.registry.get(moduleId).manifest, config)].map((h) => h.replace(/:\d+$/, ""));
    for (const cr of creds) {
      const outside = reach.filter((h) => !hostAllowed(h, cr.hosts));
      if (outside.length) {
        throw invalid([`${cr.name} may only be sent to ${cr.hosts!.join(", ")}${connectionName ? `, and ${connectionName}` : ", and this connection"} reaches ${outside.join(", ")}.`]);
      }
    }
  }

  /**
   * Check the references in a connection's secret values: each credential must be this organisation's and have the
   * part named, and may be sent where the connection goes. Returns the credential ids to link.
   */
  async check(q: Queryable, actor: Actor, moduleId: string, config: Record<string, unknown>, secrets: Record<string, string>): Promise<string[]> {
    const refs = credentialRefs(secrets);
    if (!refs.length) return [];
    const ids = [...new Set(refs.map((r) => r.id))];
    const rows = await q.query<{ id: string; name: string; secret_parts: string[]; config: Record<string, string>; allowed_hosts: string[] | null }>(
      `select id, name, secret_parts, config, allowed_hosts from credentials where org_id = $1 and id = any($2::uuid[])`,
      [actor.orgId, ids],
    );
    for (const r of refs) {
      const cred = rows.find((x) => x.id === r.id);
      if (!cred) throw invalid(["That saved credential no longer exists. Choose another."]);
      if (!cred.secret_parts.includes(r.part) && !(r.part in cred.config)) throw invalid([`${cred.name} has no ${r.part}.`]);
    }
    this.assertHosts(moduleId, config, rows.map((r) => ({ name: r.name, hosts: r.allowed_hosts })));
    return ids;
  }

  /** Record which credentials a connection uses, so they show as in use and cannot be deleted. */
  async link(q: Queryable, connectionId: string, ids: string[]): Promise<void> {
    await q.query(`delete from connection_credentials where connection_id = $1`, [connectionId]);
    for (const id of ids) await q.query(`insert into connection_credentials (connection_id, credential_id) values ($1, $2) on conflict do nothing`, [connectionId, id]);
  }

  /**
   * Swap references for the values they point at, just before a module instance is built. The host limits are
   * checked again here, so a changed address can never carry a key elsewhere.
   */
  async resolve(q: Queryable, orgId: string, moduleId: string, config: Record<string, unknown>, secrets: Record<string, string>): Promise<Record<string, string>> {
    const refs = credentialRefs(secrets);
    if (!refs.length) return secrets;
    const ids = [...new Set(refs.map((r) => r.id))];
    const rows = await q.query<{ id: string; name: string; secret_id: string | null; config: Record<string, string>; allowed_hosts: string[] | null }>(
      `select id, name, secret_id, config, allowed_hosts from credentials where org_id = $1 and id = any($2::uuid[])`,
      [orgId, ids],
    );
    this.assertHosts(moduleId, config, rows.map((r) => ({ name: r.name, hosts: r.allowed_hosts })));
    const values = new Map<string, Record<string, string>>();
    for (const r of rows) values.set(r.id, { ...r.config, ...(r.secret_id ? await this.vault.reveal(q, r.secret_id) : {}) });
    const out = { ...secrets };
    for (const r of refs) {
      const v = values.get(r.id)?.[r.part];
      if (v === undefined) throw new UbyssError(409, "A saved credential is missing", "The credential this connection uses was deleted or changed. Choose another key in its settings.");
      out[r.field] = v;
    }
    return out;
  }
}

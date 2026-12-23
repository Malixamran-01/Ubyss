import { newId, withHttpPreset, type AgentSkill, type ConnectionDto, type ConnectionStatus, type ConnectionTestDto, type ModelInfo, type PortRef, type ToolInfo, type ToolOption, type KnowledgeSource, type WorkflowInfo, type StoragePortV1, type ConnectionAccess, type ConnectionSharingDto, type ShareLevel } from "@ubyss/contract";
/** The user id for work no person asked for (file storage reads, writes and sweeps). */
const SYSTEM_USER = "00000000-0000-0000-0000-000000000000";
import { iso, json, num, type Db, type Queryable } from "@ubyss/db";
import type { DockedModuleInfo, ModuleInstance } from "@ubyss/module-sdk";
import { UbyssError, invalid, notFound, type Actor } from "./errors";
import type { SecretStores } from "./secret-stores";
import { egressFetch, ModuleRuntime, type EgressPolicy, type ModuleRegistry } from "./modules";
import type { OAuthFlows } from "./oauth";
import type { SecretVault } from "./secrets";
import type { Credentials } from "./credentials";
import { FEATURED } from "./plugins/featured";
import { connectionLogo } from "./plugins/logos";

interface ConnectionRow {
  id: string;
  org_id: string;
  name: string;
  module_id: string;
  module_version: string;
  dock: string;
  config: Record<string, string | number>;
  calls_per_minute: number | null;
  config_revision: number;
  secret_id: string | null;
  secret_keys: string[];
  status: ConnectionStatus;
  status_detail: string | null;
  spend_limit_usd: string | number | null;
  last_checked_at: Date | null;
  disabled_at: Date | null;
  created_at: Date;
  /** Docks only: the ports and manifest of the module behind the dock, from the last test. */
  ports: string[] | null;
  remote_manifest: DockedModuleInfo | null;
  plugin_id: string | null;
  personal_user_id: string | null;
  starter_key: string | null;
  access: "org" | "restricted";
  created_by: string | null;
  share_count?: number;
  /** The saved credentials it uses, and their revisions: a rotated key rebuilds the instance. */
  cred_list: { id: string; name: string; revision: number }[] | null;
  starter_allowance: string | null;
  starter_spent: string | null;
  personal_name?: string | null;
  month_spend?: string | number;
  used_by?: { workspaceId: string; workspaceName: string }[] | null;
}

/** Monthly spend and the workspaces whose roles use each connection. */
const CONNECTION_SELECT = `select c.*,
  (select json_agg(json_build_object('id', k.id, 'name', k.name, 'revision', k.revision) order by k.name) from connection_credentials l join credentials k on k.id = l.credential_id where l.connection_id = c.id) as cred_list,
  coalesce((select sum(u.cost_usd) from usage_ledger u where u.connection_id = c.id and u.at >= date_trunc('month', now())), 0) as month_spend,
  (select coalesce(jsonb_agg(distinct jsonb_build_object('workspaceId', w.id, 'workspaceName', w.name)), '[]'::jsonb)
     from roles r join workspaces w on w.id = r.workspace_id where r.connection_id = c.id and w.archived_at is null) as used_by,
  (select u.name from users u where u.id = c.personal_user_id) as personal_name,
  (select count(*)::int from connection_shares s where s.connection_id = c.id) as share_count,
  case when c.starter_key is null then null else (select o.starter_allowance_usd from orgs o where o.id = c.org_id) end as starter_allowance,
  case when c.starter_key is null then null else (select coalesce(sum(u.cost_usd), 0) from usage_ledger u join connections k on k.id = u.connection_id where k.org_id = c.org_id and k.starter_key is not null) end as starter_spent
  from connections c`;

export interface ConnectionInput {
  callsPerMinute?: number | null;
  moduleId: string;
  name: string;
  /** Config values; fields typed "secret" are split off and encrypted. */
  values: Record<string, unknown>;
  spendLimitUsd?: number | null;
  /** The catalogue entry it was made from. */
  pluginId?: string | null;
}

/** OAuth connections: MCP servers signed in with OAuth, and REST APIs with oauth2 signing. */
const usesOAuth = (config: Record<string, unknown>) => config.auth === "oauth" || config.authType === "oauth2";
/** Modules that always sign in with OAuth. */
const OAUTH_MODULES = new Set(["ubyss/gmail", "ubyss/google-drive", "ubyss/dropbox", "ubyss/onedrive", "ubyss/google-sheets", "ubyss/google-drive-files"]);

/** A connection's logo: its catalogue entry's, else one for the address it calls. */
function logoOfConnection(row: ConnectionRow): string | undefined {
  const featured = row.plugin_id ? FEATURED.find((p) => p.id === row.plugin_id) : undefined;
  return connectionLogo(row.module_id, (row.config ?? {}) as Record<string, unknown>, featured?.logo);
}

function toDto(row: ConnectionRow, registry?: ModuleRegistry): ConnectionDto {
  const declared = registry?.has(row.module_id) ? registry.get(row.module_id).manifest.ports : [];
  return {
    ports: (row.ports ?? declared) as PortRef[],
    ...(row.remote_manifest ? { docked: row.remote_manifest } : {}),
    monthSpendUsd: num(row.month_spend),
    usedBy: row.used_by ?? [],
    id: row.id,
    name: row.name,
    moduleId: row.module_id,
    moduleVersion: row.module_version,
    dock: row.dock,
    config: row.config,
    secretKeys: row.secret_keys,
    ...(row.disabled_at ? { disabled: true } : {}),
    status: row.disabled_at ? "unreachable" : row.status,
    statusDetail: row.disabled_at ? "Disabled by the kill switch." : row.status_detail,
    callsPerMinute: row.calls_per_minute,
    spendLimitUsd: row.spend_limit_usd === null ? null : num(row.spend_limit_usd),
    lastCheckedAt: iso(row.last_checked_at),
    createdAt: iso(row.created_at)!,
    pluginId: row.plugin_id ?? null,
    ...(logoOfConnection(row) ? { logo: logoOfConnection(row)! } : {}),
    ...((OAUTH_MODULES.has(row.module_id) || usesOAuth(row.config)) ? { oauth: { signedIn: row.secret_keys.includes("oauth"), expiresAt: null } } : {}),
    ...(row.personal_user_id ? { personal: { userId: row.personal_user_id, name: row.personal_name ?? "its owner" } } : {}),
    ...(row.cred_list?.length ? { credentials: row.cred_list.map((k) => ({ id: k.id, name: k.name })) } : {}),
    ...(row.starter_key ? { starter: { allowanceUsd: num(row.starter_allowance), spentUsd: num(row.starter_spent) } } : {}),
    ...(row.access === "restricted" ? { sharing: { access: "restricted" as const, count: Number(row.share_count ?? 0) } } : {}),
  };
}

/** Connections that run on one person's own plan. */
export const PLAN_MODULE = "ubyss/chatgpt-plan";
const isPlanBridge = (moduleId: string, config: Record<string, unknown>) => moduleId === "ubyss/bridge" && (config.plan === "yes" || config.plan === true);

const starterLocked = (name: string) =>
  new UbyssError(403, "Kept by the server", `${name} is a starter connection. Its key and address can't be changed or removed; turn it off, or add your own key as a new connection.`);

/**
 * Callers that are not a person with a role (tasks, triggers and the server itself) and owners see every
 * connection; access to restricted ones is checked by workspace when a task uses them.
 */
const trusted = (actor: Actor) => {
  const role = (actor as { role?: string }).role;
  return role === undefined || role === "owner";
};

/** Open to the organisation, or shared with the caller, directly or through a workspace they can see. */
const VISIBLE = `(c.access = 'org' or $2::boolean or c.created_by::text = $3 or exists (
  select 1 from connection_shares s where s.connection_id = c.id and (s.user_id::text = $3 or s.workspace_id in (
    select w.id from workspaces w where w.org_id = c.org_id and w.archived_at is null and (not w.private or w.created_by::text = $3)))))`;

const ownerOnly = (name: string) =>
  new UbyssError(403, "Not allowed", `${name} is personal. Only its owner can use its credentials.`);

export class Connections {
  readonly runtime = new ModuleRuntime();
  private readonly db: Db;
  private readonly registry: ModuleRegistry;
  private readonly vault: SecretVault;
  private readonly baseFetch: typeof fetch;
  /** Bumped when secrets change in place, so instances are rebuilt with them. */
  private readonly secretStamp = new Map<string, number>();
  /** Set by Ubyss: renews OAuth tokens before they run out. */
  oauth: OAuthFlows | null = null;

  /** Saved credentials, set once both exist: connections resolve references to them. */
  credentials?: Credentials;
  /** Which private addresses connections may reach; unset in tests that fake the outside world. */
  egress?: EgressPolicy;
  /** Outside secret stores (MVP item 47): values like {{secret:vault.path#field}} are read from them. */
  secretStores?: SecretStores;

  constructor(db: Db, registry: ModuleRegistry, vault: SecretVault, baseFetch: typeof fetch = fetch) {
    this.db = db;
    this.registry = registry;
    this.vault = vault;
    this.baseFetch = baseFetch;
  }

  async list(actor: Actor): Promise<ConnectionDto[]> {
    const rows = await this.db.query<ConnectionRow>(`${CONNECTION_SELECT} where c.org_id = $1 and ${VISIBLE} order by c.created_at`, [actor.orgId, trusted(actor), actor.userId]);
    return rows.map((r) => toDto(r, this.registry));
  }

  private async row(q: Queryable, actor: Actor, id: string): Promise<ConnectionRow> {
    const rows = await q.query<ConnectionRow>(`${CONNECTION_SELECT} where c.org_id = $1 and ${VISIBLE} and c.id = $4`, [actor.orgId, trusted(actor), actor.userId, id]);
    const row = rows[0];
    if (!row) throw notFound("Connection");
    return row;
  }

  /**
   * Who may change a connection (MVP item 49). One open to the organisation follows the role (connection:manage);
   * a restricted one, only owners, the person who added it, and people it is shared with to edit.
   */
  private async assertEdit(q: Queryable, actor: Actor, row: ConnectionRow): Promise<void> {
    if (row.access !== "restricted" || trusted(actor) || row.created_by === actor.userId) return;
    const [s] = await q.query(`select 1 from connection_shares where connection_id = $1 and user_id::text = $2 and level = 'edit'`, [row.id, actor.userId]);
    if (!s) throw new UbyssError(403, "Not shared with you to edit", `${row.name} is shared with you to use only. Ask whoever added it to share it with you to edit.`);
  }

  /** Whether a workspace may use a connection: it is open to the organisation, or shared with that workspace. */
  async usableIn(q: Queryable, connectionId: string, workspaceId: string): Promise<boolean> {
    const [r] = await q.query<{ ok: boolean }>(
      `select c.access <> 'restricted' or exists (select 1 from connection_shares s where s.connection_id = c.id and s.workspace_id = $2) as ok from connections c where c.id = $1`,
      [connectionId, workspaceId],
    );
    return !!r?.ok;
  }

  /**
   * Whether a workspace may use a connection in its roles, tasks, triggers and channels. Someone it is shared with
   * to edit (or who added it, or an owner) can bring it into a workspace they edit: it is then shared with that
   * workspace. Sharing to use lets you use it where it already is, not take it further.
   */
  async allowInWorkspace(q: Queryable, actor: Actor, connectionId: string, workspaceId: string): Promise<void> {
    const row = await this.row(q, actor, connectionId);
    if (row.access !== "restricted") return;
    const [ws] = await q.query(`select 1 from connection_shares where connection_id = $1 and workspace_id = $2`, [row.id, workspaceId]);
    if (ws) return;
    const [mine] = await q.query(`select 1 from connection_shares where connection_id = $1 and user_id::text = $2 and level = 'edit'`, [row.id, actor.userId]);
    if (!trusted(actor) && row.created_by !== actor.userId && !mine) throw new UbyssError(403, "Not shared with this workspace", `${row.name} isn't shared with this workspace. Someone it is shared with to edit can share it here.`);
    await q.query(`insert into connection_shares (connection_id, workspace_id, level) values ($1, $2, 'use') on conflict do nothing`, [row.id, workspaceId]);
    await audit(q, actor, "connection.shared", row.id, { workspace: workspaceId, level: "use", by: "assigned to a role" });
  }

  async sharing(actor: Actor, id: string): Promise<ConnectionSharingDto> {
    const row = await this.row(this.db, actor, id);
    const shares = await this.db.query<{ user_id: string | null; workspace_id: string | null; level: ShareLevel; name: string }>(
      `select s.user_id, s.workspace_id, s.level, coalesce(u.name, w.name) as name
         from connection_shares s left join users u on u.id = s.user_id left join workspaces w on w.id = s.workspace_id
        where s.connection_id = $1 order by s.workspace_id is not null, name`,
      [id],
    );
    const [creator] = row.created_by ? await this.db.query<{ name: string }>(`select name from users where id = $1`, [row.created_by]) : [];
    let canEdit = true;
    await this.assertEdit(this.db, actor, row).catch(() => (canEdit = false));
    return {
      access: row.access,
      createdBy: row.created_by && creator ? { id: row.created_by, name: creator.name } : null,
      shares: shares.map((s) => ({ kind: s.user_id ? "user" : "workspace", id: (s.user_id ?? s.workspace_id)!, name: s.name, level: s.level })),
      canEdit,
    };
  }

  /** Open a connection to the organisation, or restrict it to the people and workspaces listed. */
  async setSharing(actor: Actor, id: string, input: { access: ConnectionAccess; shares: { kind: "user" | "workspace"; id: string; level: ShareLevel }[] }): Promise<ConnectionSharingDto> {
    await this.db.tx(async (q) => {
      const row = await this.row(q, actor, id);
      await this.assertEdit(q, actor, row);
      const users = input.shares.filter((s) => s.kind === "user").map((s) => s.id);
      const spaces = input.shares.filter((s) => s.kind === "workspace").map((s) => s.id);
      const okUsers = users.length ? await q.query<{ user_id: string }>(`select user_id from memberships where org_id = $1 and user_id = any($2::uuid[])`, [actor.orgId, users]) : [];
      const okSpaces = spaces.length ? await q.query<{ id: string }>(`select id from workspaces where org_id = $1 and id = any($2::uuid[]) and archived_at is null`, [actor.orgId, spaces]) : [];
      if (okUsers.length !== new Set(users).size || okSpaces.length !== new Set(spaces).size) throw invalid(["Share only with people and workspaces of this organisation."]);
      // Whoever restricts it keeps the right to change it, so nobody locks themselves out by accident.
      const keepSelf = input.access === "restricted" && !trusted(actor) && row.created_by !== actor.userId && !input.shares.some((s) => s.kind === "user" && s.id === actor.userId && s.level === "edit");
      await q.query(`update connections set access = $2 where id = $1`, [id, input.access]);
      await q.query(`delete from connection_shares where connection_id = $1`, [id]);
      for (const s of input.shares) {
        await q.query(`insert into connection_shares (connection_id, ${s.kind === "user" ? "user_id" : "workspace_id"}, level) values ($1, $2, $3) on conflict do nothing`, [id, s.id, s.level]);
      }
      if (keepSelf) await q.query(`insert into connection_shares (connection_id, user_id, level) values ($1, $2, 'edit') on conflict (connection_id, user_id) where user_id is not null do update set level = 'edit'`, [id, actor.userId]);
      await audit(q, actor, "connection.sharing", id, { access: input.access, people: users.length, workspaces: spaces.length });
    });
    this.runtime.evict(id);
    return this.sharing(actor, id);
  }

  async get(actor: Actor, id: string): Promise<ConnectionDto> {
    return toDto(await this.row(this.db, actor, id), this.registry);
  }

  /** Split and validate values against the module's config schema. */
  private parseValues(moduleId: string, values: Record<string, unknown>, partial: boolean) {
    const manifest = this.registry.get(moduleId).manifest;
    const config: Record<string, string | number> = {};
    const secrets: Record<string, string> = {};
    const errors: string[] = [];
    const known = new Set(manifest.config.map((f) => f.key));
    for (const key of Object.keys(values)) if (!known.has(key)) errors.push(`Unknown setting "${key}".`);

    for (const field of manifest.config) {
      const raw = values[field.key];
      const empty = raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && raw.length === 0);
      // Unticking every choice is a value of its own, so it clears the setting instead of keeping the old one.
      if (field.type === "choices" && empty && raw !== undefined && raw !== null) {
        config[field.key] = "";
        continue;
      }
      if (empty) {
        if (field.required && !partial) errors.push(`${field.label} is required.`);
        else if (!partial && field.default !== undefined && field.type !== "secret") config[field.key] = field.default;
        continue;
      }
      if (field.type === "number") {
        const n = Number(raw);
        if (!Number.isFinite(n)) errors.push(`${field.label} must be a number.`);
        else config[field.key] = n;
      } else if (field.type === "url") {
        try {
          const url = new URL(String(raw));
          if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
          config[field.key] = String(raw).trim();
        } catch {
          errors.push(`${field.label} must be an http or https URL.`);
        }
      } else if (field.type === "choices") {
        const picked = [...new Set((Array.isArray(raw) ? raw.map(String) : String(raw).split(",")).map((v) => v.trim()).filter(Boolean))];
        const known = new Set((field.options ?? []).map((o) => o.value));
        const unknown = picked.filter((v) => !known.has(v));
        if (unknown.length) errors.push(`${field.label} has no option ${unknown.map((v) => `"${v}"`).join(", ")}.`);
        else config[field.key] = picked.join(",");
      } else if (field.type === "select") {
        const v = String(raw).trim();
        if (!(field.options ?? []).some((o) => o.value === v)) errors.push(`${field.label} has no option "${v.slice(0, 60)}".`);
        else config[field.key] = v;
      } else if (field.type === "secret") {
        secrets[field.key] = String(raw);
      } else {
        config[field.key] = String(raw).trim();
      }
    }
    if (errors.length > 0) throw invalid(errors);
    // A REST API preset fills what the connection leaves empty, kept so egress rules and sign-in read real values (MVP item 36).
    if (manifest.id === "ubyss/http-api" && !partial) {
      const filled = withHttpPreset(config);
      for (const k of Object.keys(filled)) if (known.has(k)) config[k] = filled[k] as string | number;
      if (!String(config.baseUrl ?? "").trim()) throw invalid(["Base URL is required, or choose a service."]);
    }
    return { manifest, config, secrets };
  }

  async create(actor: Actor, input: ConnectionInput): Promise<ConnectionDto> {
    if (!input.name?.trim()) throw invalid(["Name is required."]);
    if (input.pluginId?.startsWith("mcp:") || input.pluginId?.startsWith("oas:")) {
      const [blocked]=await this.db.query(`select 1 from integration_catalogue c
        left join integration_reviews r on r.id=c.id and r.org_id=$2
        where c.id=$1 and c.pending is not null and r.approved is distinct from c.pending`,[input.pluginId,actor.orgId]);
      if (blocked) throw invalid(["An administrator must review the changed integration first."]);
    }
    if (!this.registry.has(input.moduleId)) throw invalid([`Module "${input.moduleId}" is not installed.`]);
    const { manifest, config, secrets } = this.parseValues(input.moduleId, input.values ?? {}, false);
    const id = newId();
    // A plan connection belongs to one person: whoever signs in with ChatGPT, or whoever owns the computer the tool runs on.
    const personalProvider = manifest.id === "ubyss/model-studio-media" || FEATURED.some(p => p.id === input.pluginId && p.moduleId === manifest.id && (p.freeTier || p.id === "xai"));
    let personal: string | null = (personalProvider || manifest.id === PLAN_MODULE || manifest.id === "ubyss/gmail" || manifest.ports.includes("speech@1")) ? actor.userId : null;
    if (isPlanBridge(manifest.id, config)) {
      const [device] = await this.db.query<{ user_id: string }>(
        `select user_id from bridge_devices where org_id = $1 and name = $2 and revoked_at is null order by created_at desc limit 1`,
        [actor.orgId, String(config.device ?? "")],
      );
      if (!device) throw invalid([`There is no paired device called "${String(config.device ?? "")}". Pair it in Settings, Devices.`]);
      if (device.user_id !== actor.userId) throw invalid(["Only the person whose computer this is can use their own plan on it."]);
      personal = actor.userId;
    }
    await this.db.tx(async (q) => {
      const credIds = this.credentials ? await this.credentials.check(q, actor, manifest.id, config, secrets) : [];
      const storeIds = this.secretStores ? await this.secretStores.checkRefs(q, actor, secrets) : [];
      const secretId = Object.keys(secrets).length > 0 ? await this.vault.store(q, actor.orgId, secrets) : null;
      await q.query(
        `insert into connections (id, org_id, name, module_id, module_version, dock, config, secret_id, secret_keys, spend_limit_usd, plugin_id, personal_user_id, created_by)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11, $12, (select u.id from users u where u.id::text = $13))`,
        [
          id,
          actor.orgId,
          input.name.trim(),
          manifest.id,
          manifest.version,
          manifest.docks[0],
          json(config),
          secretId,
          json(Object.keys(secrets)),
          input.spendLimitUsd ?? null,
          input.pluginId?.slice(0, 200) ?? null,
          personal,
          actor.userId,
        ],
      );
      if (credIds.length) await this.credentials!.link(q, id, credIds);
      if (storeIds.length) await this.secretStores!.link(q, { connectionId: id }, storeIds);
      await audit(q, actor, "connection.created", id, { module: manifest.id });
    });
    return this.get(actor, id);
  }

  async update(actor: Actor, id: string, patch: Partial<ConnectionInput>, opts: { system?: boolean } = {}): Promise<ConnectionDto> {
    await this.db.tx(async (q) => {
      const row = await this.row(q, actor, id);
      // A starter connection's key and address are the server's (MVP item 40): changing the address would send its key elsewhere.
      if (row.starter_key && patch.values && !opts.system) throw starterLocked(row.name);
      if (row.personal_user_id && row.personal_user_id !== actor.userId && patch.values) throw ownerOnly(row.name);
      await this.assertEdit(q, actor, row);
      if (patch.values) {
        // One that reads an owners-only secret store changes only by an owner: a new address would carry the secret.
        if (this.secretStores) await this.secretStores.assertMayChange(q, actor, { connectionId: id });
        const { config, secrets } = this.parseValues(row.module_id, patch.values, true);
        const merged = { ...row.config, ...config };
        let secretId = row.secret_id;
        let secretKeys = row.secret_keys;
        const current = secretId ? await this.vault.reveal(q, secretId) : {};
        const next = { ...current, ...secrets };
        if (Object.keys(secrets).length > 0) {
          if (secretId) await this.vault.replace(q, secretId, next);
          else secretId = await this.vault.store(q, actor.orgId, next);
          secretKeys = Object.keys(next);
        }
        // A changed address or key is checked against the saved credentials it points at.
        if (this.credentials) await this.credentials.link(q, id, await this.credentials.check(q, actor, row.module_id, merged, next));
        if (this.secretStores) await this.secretStores.link(q, { connectionId: id }, await this.secretStores.checkRefs(q, actor, next));
        await q.query(`update connections set config = $2::jsonb, secret_id = $3, secret_keys = $4::jsonb, config_revision = config_revision + 1, status = 'unknown', status_detail = null, last_checked_at = null where id = $1`, [
          id,
          json(merged),
          secretId,
          json(secretKeys),
        ]);
      }
      if (patch.name !== undefined) await q.query(`update connections set name = $2 where id = $1`, [id, patch.name.trim()]);
      if (patch.callsPerMinute !== undefined) await q.query("update connections set calls_per_minute=$2, next_call_at=null where id=$1 and calls_per_minute is distinct from $2", [id, patch.callsPerMinute]);
      if (patch.spendLimitUsd !== undefined) await q.query(`update connections set spend_limit_usd = $2 where id = $1`, [id, patch.spendLimitUsd]);
      await audit(q, actor, "connection.updated", id, {});
    });
    this.runtime.evict(id);
    return this.get(actor, id);
  }

  /**
   * Store secrets the module does not declare, such as OAuth tokens, and merge
   * config. Only core calls this: people's values go through update().
   */
  async writeSecrets(actor: Actor, id: string, secrets: Record<string, string>, config: Record<string, string | number>, tx?: Queryable): Promise<void> {
    const write = async (q: Queryable) => {
      const row = await this.row(q, actor, id);
      if (row.starter_key) throw starterLocked(row.name);
      const current = row.secret_id ? await this.vault.reveal(q, row.secret_id) : {};
      const next = { ...current, ...secrets };
      let secretId = row.secret_id;
      if (secretId) await this.vault.replace(q, secretId, next);
      else secretId = await this.vault.store(q, actor.orgId, next);
      await q.query(`update connections set config = $2::jsonb, secret_id = $3, secret_keys = $4::jsonb where id = $1`, [id, json({ ...row.config, ...config }), secretId, json(Object.keys(next))]);
      if (this.credentials) await this.credentials.link(q, id, await this.credentials.check(q, actor, row.module_id, { ...row.config, ...config }, next));
      // Core writes these (OAuth tokens): its references were checked when people set them.
      if (this.secretStores) await this.secretStores.link(q, { connectionId: id }, await this.secretStores.checkRefs(q, { orgId: actor.orgId, userId: actor.userId }, next));
    };
    if (tx) await write(tx);
    else await this.db.tx(write);
    this.secretStamp.set(id, (this.secretStamp.get(id) ?? 0) + 1);
    this.runtime.evict(id);
  }

  /** What signing in with OAuth needs: the module, config and secrets. Core only. */
  async oauthTarget(actor: Actor, id: string): Promise<{ moduleId: string; config: Record<string, unknown>; secrets: Record<string, string> }> {
    const row = await this.row(this.db, actor, id);
    if (row.personal_user_id && row.personal_user_id !== actor.userId) throw ownerOnly(row.name);
    await this.assertEdit(this.db, actor, row);
    return { moduleId: row.module_id, config: row.config, secrets: await this.secretsOf(row) };
  }

  /** A connection's secrets, with saved credentials it points at filled in. */
  private async secretsOf(row: ConnectionRow, q: Queryable = this.db): Promise<Record<string, string>> {
    const own = row.secret_id ? await this.vault.reveal(q, row.secret_id) : {};
    const filled = this.credentials ? await this.credentials.resolve(q, row.org_id, row.module_id, row.config, own) : own;
    return this.secretStores ? this.secretStores.resolve(q, row.org_id, filled) : filled;
  }

  /** Kill switch (CON-009): new calls stop at once; steps fail over or pause. */
  async setDisabled(actor: Actor, id: string, disabled: boolean): Promise<ConnectionDto> {
    await this.db.tx(async (q) => {
      await this.assertEdit(q, actor, await this.row(q, actor, id));
      await q.query(`update connections set disabled_at = ${disabled ? "now()" : "null"} where id = $1`, [id]);
      await audit(q, actor, disabled ? "connection.disabled" : "connection.enabled", id, {});
    });
    this.runtime.evict(id);
    return this.get(actor, id);
  }

  async remove(actor: Actor, id: string, opts: { system?: boolean } = {}): Promise<void> {
    await this.db.tx(async (q) => {
      const row = await this.row(q, actor, id);
      await this.assertEdit(q, actor, row);
      if (row.starter_key && !opts.system) throw starterLocked(row.name);
      const [held] = await q.query<{ n: number }>(`select count(*)::int as n from files where connection_id = $1`, [id]);
      if (held?.n)
        throw new UbyssError(409, "It still holds files", `${held.n} task ${held.n === 1 ? "file is" : "files are"} kept in this storage. Delete those tasks, or the workspace, first.`);
      await q.query(`update workspaces set storage_connection_id = null where storage_connection_id = $1`, [id]);
      await q.query(`update roles set connection_id = null where connection_id = $1`, [id]);
      await q.query(`delete from connections where id = $1`, [id]);
      await audit(q, actor, "connection.deleted", id, {});
    });
    this.runtime.evict(id);
  }

  /** A connection's storage port, for file storage (no person is asking: reads, writes and the sweep). */
  async storagePort(orgId: string, id: string, tx?: Queryable): Promise<StoragePortV1> {
    const { instance, row } = await this.instance({ orgId, userId: SYSTEM_USER }, id, tx);
    if (!instance.ports.storage) throw new UbyssError(400, "Not storage", `${row.name} can't keep files.`);
    return instance.ports.storage;
  }

  /** A live instance for one call. Secrets are decrypted here and stay inside the instance (MOD-009). */
  async instance(actor: Actor, id: string, tx?: Queryable): Promise<{ instance: ModuleInstance; row: ConnectionDto; revision: number }> {
    const q = tx ?? this.db;
    let row = await this.row(q, actor, id);
    // A task uses a restricted connection only in a workspace it is shared with (MVP item 49).
    if (row.access === "restricted" && actor.workspaceId) {
      const [ok] = await q.query(`select 1 from connection_shares where connection_id = $1 and workspace_id = $2`, [id, actor.workspaceId]);
      if (!ok) throw new UbyssError(403, "Not shared with this workspace", `${row.name} isn't shared with this workspace. Share it in Connections, or choose another connection for the role.`);
    }
    if ((row.module_id === "ubyss/gmail" || row.module_id === "ubyss/model-studio-media" || (row.module_id === "ubyss/openai-compatible" && row.personal_user_id) || this.registry.get(row.module_id).manifest.ports.includes("speech@1")) && row.personal_user_id !== actor.userId) throw ownerOnly(row.name);
    if (this.oauth && (OAUTH_MODULES.has(row.module_id) || usesOAuth(row.config)) && row.secret_id && row.secret_keys.includes("oauth")) {
      const fresh = await this.oauth.refreshIfDue(await this.secretsOf(row,q)).catch(() => null);
      if (fresh) {
        await this.writeSecrets(actor, id, fresh, {}, tx);
        row = await this.row(q, actor, id);
      }
    }
    const stamp = `${row.config_revision}:${row.module_version}:${JSON.stringify(row.config)}:${row.secret_id ?? ""}:${row.secret_keys.join(",")}:${this.secretStamp.get(id) ?? 0}:${(row.cred_list ?? []).map((k) => `${k.id}@${k.revision}`).join(",")}:${this.secretStores?.generation(row.org_id) ?? 0}`;
    const mod = this.registry.get(row.module_id);
    this.runtime.hint(id, { moduleId: row.module_id, config: row.config });
    // A live instance for the same settings needs no secrets read: only building one does.
    const secrets = this.runtime.has(id, stamp) ? {} : await this.secretsOf(row,q);
    const instance = this.runtime.get(id, stamp, () =>
      mod.create({
        config: row.config,
        secrets,
        fetch: egressFetch(mod.manifest, row.config, this.baseFetch, this.egress),
        connection: { id: row.id, orgId: row.org_id },
        log: {
          info: (msg, data) => console.info(`[module ${mod.manifest.id}] ${msg}`, data ?? ""),
          warn: (msg, data) => console.warn(`[module ${mod.manifest.id}] ${msg}`, data ?? ""),
        },
      }),
    );
    return { instance, row: toDto(row, this.registry), revision: row.config_revision };
  }

  async models(actor: Actor, id: string): Promise<ModelInfo[]> {
    const { instance } = await this.instance(actor, id);
    return this.runtime.models(id, instance);
  }

  async tools(actor: Actor, id: string): Promise<ToolInfo[]> {
    const { instance } = await this.instance(actor, id);
    return this.runtime.tools(id, instance);
  }

  /** Live choices for a typed tool field (MVP item 35): channels, repositories, labels. */
  async toolOptions(actor: Actor, id: string, tool: string, field: string, values: Record<string, string>): Promise<ToolOption[]> {
    const { instance } = await this.instance(actor, id);
    const port = instance.ports.tool;
    if (!port?.options) return [];
    const got = await port.options(tool, field, values, { signal: AbortSignal.timeout(20_000) });
    return got.slice(0, 1_000).map((o) => ({ value: String(o.value).slice(0, 500), label: String(o.label).slice(0, 200) }));
  }

  /** An agent connection's skills (Agent port). */
  async skills(actor: Actor, id: string): Promise<AgentSkill[]> {
    const { instance } = await this.instance(actor, id);
    return this.runtime.skills(id, instance);
  }

  /** A workflow engine connection's workflows (Workflow port). */
  async workflows(actor: Actor, id: string): Promise<WorkflowInfo[]> {
    const { instance } = await this.instance(actor, id);
    return this.runtime.workflows(id, instance);
  }

  /** A knowledge connection's sources (Knowledge port). */
  async sources(actor: Actor, id: string): Promise<KnowledgeSource[]> {
    const { instance } = await this.instance(actor, id);
    return this.runtime.sources(id, instance);
  }

  /** "Test" action (CON-003): checks auth and lists discovered capabilities. */
  async test(actor: Actor, id: string): Promise<ConnectionTestDto> {
    const target = await this.get(actor, id);
    if (target.personal && target.personal.userId !== actor.userId) throw ownerOnly(target.name);
    let result: ConnectionTestDto;
    try {
      const { instance } = await this.instance(actor, id);
      const health = await instance.health(AbortSignal.timeout(20_000));
      // A configuration check cannot verify credentials or overwrite real dictation results.
      if (target.ports.includes("speech@1") && health.status === "unknown") {
        return { ok: target.status === "working", status: target.status, detail: target.statusDetail || health.detail, capabilities: {} };
      }
      const capabilities = health.status === "working" && instance.discover ? await instance.discover(AbortSignal.timeout(20_000)) : {};
      let detail = health.detail;
      // A dock learns what its module provides; a changed version is said out loud (MOD-011).
      if (health.status === "working" && instance.dockedModule) {
        const docked = await instance.dockedModule(AbortSignal.timeout(20_000));
        const [before] = await this.db.query<{ remote_manifest: DockedModuleInfo | null }>(`select remote_manifest from connections where id = $1`, [id]);
        const was = before?.remote_manifest;
        if (was && (was.id !== docked.id || was.version !== docked.version)) detail += ` The module changed from ${was.id} ${was.version} to ${docked.id} ${docked.version}.`;
        const wider = docked.permissions.egress.filter((h) => !(was?.permissions.egress ?? []).includes(h));
        if (was && wider.length) detail += ` It now asks to reach ${wider.join(", ")}.`;
        await this.db.query(`update connections set ports = $2::jsonb, remote_manifest = $3::jsonb where id = $1`, [id, json(docked.ports), json(docked)]);
        this.runtime.forgetLists(id);
      }
      const extra = {
        ...(capabilities.skills ? { skills: capabilities.skills } : {}),
        ...(capabilities.workflows ? { workflows: capabilities.workflows } : {}),
        ...(capabilities.sources ? { sources: capabilities.sources } : {}),
      };
      result = {
        ok: health.status === "working",
        status: health.status,
        detail,
        capabilities: { ...(capabilities.models ? { models: capabilities.models } : {}), ...(capabilities.tools ? { tools: capabilities.tools } : {}), ...extra },
      };
    } catch (err) {
      result = { ok: false, status: "unreachable", detail: err instanceof Error ? err.message : String(err), capabilities: {} };
    }
    await this.db.query(`update connections set status = $2, status_detail = $3, last_checked_at = now() where id = $1`, [
      id,
      result.status,
      result.detail.slice(0, 500),
    ]);
    return result;
  }

  /** Periodic health check across an org (CON-005). */
  async checkAll(actor: Actor): Promise<void> {
    for (const c of await this.list(actor)) {
      if (c.statusDetail === "Disabled by the kill switch." || (c.personal && c.personal.userId !== actor.userId)) continue;
      await this.test(actor, c.id).catch(() => {});
    }
  }
}

export async function audit(q: Queryable, actor: Actor, action: string, target: string, detail: Record<string, unknown>): Promise<void> {
  await q.query(`insert into audit_log (id, org_id, actor, action, target, detail) values ($1, $2, $3, $4, $5, $6::jsonb)`, [
    newId(),
    actor.orgId,
    actor.userId,
    action,
    target,
    json(detail),
  ]);
}

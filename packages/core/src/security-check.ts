import type { SecurityFindingDto, SecurityReportDto, SecuritySeverity } from "@ubyss/contract";
import type { Db } from "@ubyss/db";
import type { Actor } from "./errors";

/** What the server knows about itself, for the instance part of the check (from its environment). */
export interface InstanceFacts {
  publicUrl?: string;
  moduleUploads?: boolean;
  sidecars?: string[];
  cliAgents?: string[];
  metricsToken?: string | null;
  signupDomains?: string[];
}

const UNUSED_DAYS = 90;
const isLocal = (host: string) => /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i.test(host) || host.endsWith(".localhost");
const plainHttp = (v: unknown) => {
  if (typeof v !== "string" || !/^http:\/\//i.test(v)) return false;
  try {
    return !isLocal(new URL(v).hostname);
  } catch {
    return false;
  }
};

/**
 * The security check (MVP item 50): risky connections, webhooks that only their address protects, wide or stale
 * access tokens, unused credentials, people without a second factor, workflows that write outside without an
 * approval, and the server's own settings. Read-only: it changes nothing and names where to fix each thing.
 */
export class SecurityCheck {
  constructor(
    private readonly db: Db,
    private readonly instance: InstanceFacts = {},
  ) {}

  async run(actor: Actor): Promise<SecurityReportDto> {
    const findings: SecurityFindingDto[] = [];
    const add = (f: Omit<SecurityFindingDto, "id">) => findings.push({ ...f, id: `${f.area}:${f.title}:${f.subject}` });
    const org = actor.orgId;

    // Connections: plain-http addresses carry keys in the clear; restricted ones nobody can reach; unused ones.
    const conns = await this.db.query<{ id: string; name: string; dock: string; config: Record<string, unknown>; secret_keys: string[]; used: boolean; spent: boolean; created_at: Date }>(
      `select c.id, c.name, c.dock, c.config, c.secret_keys, c.created_at, c.access,
              exists (select 1 from roles r join workspaces w on w.id = r.workspace_id where r.connection_id = c.id and w.archived_at is null) as used,
              exists (select 1 from usage_ledger u where u.connection_id = c.id and u.at > now() - interval '${UNUSED_DAYS} days') as spent,
              (select count(*)::int from connection_shares s where s.connection_id = c.id) as shares
         from connections c where c.org_id = $1 and c.starter_key is null`,
      [org],
    );
    for (const c of conns) {
      const href = "/connections";
      if (c.secret_keys.length && Object.values(c.config).some(plainHttp))
        add({ area: "connections", severity: "high", title: "Key sent over plain http", subject: c.name, detail: "Its address starts with http://, so its key crosses the network unencrypted. Use the https address.", href });
      if (c.dock === "sidecar")
        add({ area: "connections", severity: "medium", title: "Runs a program on the server", subject: c.name, detail: "A sidecar starts a process on this server with the server's own access. Keep it only if you trust the program.", href });
      if (!c.used && !c.spent && Date.now() - c.created_at.getTime() > UNUSED_DAYS * 86_400_000)
        add({ area: "connections", severity: "low", title: `Unused for ${UNUSED_DAYS} days`, subject: c.name, detail: "No role uses it and it spent nothing. Remove it if nobody needs it, so its key isn't kept for nothing.", href });
    }

    // Saved credentials: unused, or allowed to go to any host.
    const creds = await this.db.query<{ id: string; name: string; used: boolean; any_host: boolean }>(
      `select k.id, k.name, exists (select 1 from connection_credentials l where l.credential_id = k.id) as used, k.allowed_hosts is null as any_host from credentials k where k.org_id = $1`,
      [org],
    );
    for (const k of creds) {
      if (!k.used) add({ area: "credentials", severity: "low", title: "Not used by any connection", subject: k.name, detail: "Delete it if nothing will use it.", href: "/connections" });
      else if (k.any_host) add({ area: "credentials", severity: "medium", title: "May be sent to any host", subject: k.name, detail: "Limit it to the hosts it belongs to, so a changed address can never carry it elsewhere.", href: "/connections" });
    }

    // Triggers: webhooks only their address protects, and public forms.
    const triggers = await this.db.query<{ id: string; name: string; kind: string; options: { webhook?: { auth?: string } }; enabled: boolean; workspace_id: string; workspace: string }>(
      `select t.id, t.name, t.kind, t.options, t.enabled, t.workspace_id, w.name as workspace from triggers t join workspaces w on w.id = t.workspace_id
        where t.org_id = $1 and t.enabled and w.archived_at is null and t.kind in ('webhook', 'form', 'chat')`,
      [org],
    );
    for (const t of triggers) {
      const href = `/workspaces/${t.workspace_id}/settings`;
      if (t.kind === "webhook" && (t.options?.webhook?.auth ?? "url") === "url")
        add({ area: "triggers", severity: "medium", title: "Webhook protected by its address only", subject: `${t.workspace} · ${t.name}`, detail: "Anyone who learns the address can start tasks that spend the budget. Require a header, basic sign-in or a signed token.", href });
      if (t.kind === "form" || t.kind === "chat")
        add({ area: "triggers", severity: "low", title: t.kind === "form" ? "Public form" : "Public chat", subject: `${t.workspace} · ${t.name}`, detail: "Anyone with the link can start tasks. Check the workspace's budget per task and per month.", href });
    }

    // Access tokens: no expiry, every permission, or unused.
    const tokens = await this.db.query<{ id: string; name: string; owner: string; scopes: string[] | null; expires_at: Date | null; last_used_at: Date | null; created_at: Date }>(
      `select t.id, t.name, u.name as owner, t.scopes, t.expires_at, t.last_used_at, t.created_at from api_tokens t join users u on u.id = t.user_id
        where t.org_id = $1 and t.revoked_at is null and (t.expires_at is null or t.expires_at > now())`,
      [org],
    );
    for (const t of tokens) {
      const subject = `${t.name} (${t.owner})`;
      if (!t.scopes || t.scopes.includes("org:manage") || t.scopes.includes("member:manage"))
        add({ area: "tokens", severity: "medium", title: "Can manage the organisation", subject, detail: "A leaked token with these permissions can change members and settings. Give it only what its job needs.", href: "/settings?tab=tokens" });
      if (!t.expires_at) add({ area: "tokens", severity: "low", title: "Never expires", subject, detail: "Make tokens that end, and replace them, so a forgotten one stops working on its own.", href: "/settings?tab=tokens" });
      const idle = (t.last_used_at ?? t.created_at).getTime();
      if (Date.now() - idle > UNUSED_DAYS * 86_400_000)
        add({ area: "tokens", severity: "low", title: `Unused for ${UNUSED_DAYS} days`, subject, detail: "Revoke it if nothing uses it.", href: "/settings?tab=tokens" });
    }

    // Members: owners and editors without a second factor.
    const people = await this.db.query<{ name: string; role: string }>(
      `select u.name, m.role from memberships m join users u on u.id = m.user_id
        where m.org_id = $1 and m.role in ('owner', 'editor')
          and not exists (select 1 from user_totp t where t.user_id = u.id and t.enabled_at is not null)
          and not exists (select 1 from passkeys p where p.user_id = u.id)`,
      [org],
    );
    for (const p of people)
      add({
        area: "members",
        severity: p.role === "owner" ? "high" : "medium",
        title: "No second factor",
        subject: `${p.name} (${p.role})`,
        detail: "A stolen password is enough to sign in as them. Ask them to add an authenticator app or a passkey in Settings, Security.",
        href: "/settings?tab=members",
      });

    // Workflows that write to the outside with no approval anywhere in them.
    const types = await this.db.query<{ name: string; workspace: string; workspace_id: string; key: string; workflow: { steps?: { kind: string; http?: { method?: string } }[] } }>(
      `select t.name, t.key, t.workflow, w.name as workspace, w.id as workspace_id from task_types t join workspaces w on w.id = t.workspace_id
        where w.org_id = $1 and w.archived_at is null and t.archived_at is null`,
      [org],
    );
    for (const t of types) {
      const steps = t.workflow?.steps ?? [];
      const writes = steps.filter((s) => s.kind === "tool" && s.http?.method && s.http.method !== "GET").length;
      if (writes && !steps.some((s) => s.kind === "approval"))
        add({
          area: "workflows",
          severity: "medium",
          title: "Writes outside with no approval",
          subject: `${t.workspace} · ${t.name}`,
          detail: `${writes} HTTP step${writes === 1 ? "" : "s"} change things elsewhere, and nobody approves first. Add an approval step before ${writes === 1 ? "it" : "them"} unless it should run on its own.`,
          href: `/workspaces/${t.workspace_id}/workflows/${t.key}`,
        });
    }

    // Log streams that send the audit trail in the clear.
    const streams = await this.db.query<{ name: string; config: { url?: string; protocol?: string } ; kind: string }>(`select name, config, kind from log_streams where org_id = $1 and enabled`, [org]);
    for (const s of streams) {
      if ((s.kind === "webhook" && plainHttp(s.config.url)) || (s.kind === "syslog" && s.config.protocol && s.config.protocol !== "tls"))
        add({ area: "instance", severity: "medium", title: "Audit trail sent unencrypted", subject: s.name, detail: "Use https for a webhook, or TLS for syslog.", href: "/settings?tab=operations" });
    }

    // The server's own settings.
    const i = this.instance;
    if (i.publicUrl && plainHttp(i.publicUrl))
      add({ area: "instance", severity: "high", title: "Served over plain http", subject: i.publicUrl, detail: "Passwords and sessions cross the network unencrypted. Put it behind HTTPS (compose.hosted.yaml does it with Caddy).", href: null });
    if (i.sidecars?.includes("*"))
      add({ area: "instance", severity: "medium", title: "Any command may run as a sidecar", subject: "UBYSS_SIDECARS=*", detail: "Anyone who can add connections can start any program on the server. List the exact commands instead.", href: null });
    if (i.cliAgents?.includes("*"))
      add({ area: "instance", severity: "medium", title: "Any command may run as an agent", subject: "UBYSS_CLI_AGENTS=*", detail: "List the agents allowed (claude-code, codex) instead of any command.", href: null });
    if (i.moduleUploads)
      add({ area: "instance", severity: "low", title: "Owners may install modules from files", subject: "UBYSS_MODULE_UPLOADS=on", detail: "Each uploaded module runs code on this server. Turn it off when you aren't installing one.", href: "/connections" });
    if (i.metricsToken && i.metricsToken.length < 24)
      add({ area: "instance", severity: "low", title: "Short metrics token", subject: "UBYSS_METRICS_TOKEN", detail: "Use at least 24 random characters.", href: null });

    const order: Record<SecuritySeverity, number> = { high: 0, medium: 1, low: 2 };
    findings.sort((a, b) => order[a.severity] - order[b.severity] || a.area.localeCompare(b.area) || a.subject.localeCompare(b.subject));
    return {
      at: new Date().toISOString(),
      findings,
      counts: { high: findings.filter((f) => f.severity === "high").length, medium: findings.filter((f) => f.severity === "medium").length, low: findings.filter((f) => f.severity === "low").length },
    };
  }
}

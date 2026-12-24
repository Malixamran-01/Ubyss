import { createHmac, randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createSocket } from "node:dgram";
import { isIP, connect as tcpConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { newId, type LogEvent, type LogStreamConfig, type LogStreamDto, type LogStreamEvents, type LogStreamKind } from "@ubyss/contract";
import { iso, json, num, type Db, type Queryable } from "@ubyss/db";
import { z } from "zod";
import { audit } from "./connections";
import { invalid, notFound, UbyssError, type Actor } from "./errors";
import { isPrivateAddress } from "./public-fetch";
import type { SecretVault } from "./secrets";

/**
 * Log streaming (MVP item 46): the audit trail and task outcomes of an organisation, sent as they happen to a
 * webhook, a syslog server or Sentry. Each stream keeps its own place in both, so a destination that is down
 * gets everything once it is back, in order. Task events carry the task type, workspace, cost, time and error:
 * never the title (it is the brief's first field), the brief, the result or a step's contents.
 */

const NIL = "00000000-0000-0000-0000-000000000000";
const BATCH = 100;
/** Entries this recent are left for the next pass, so one committed a moment late is not skipped. */
const SETTLE = "3 seconds";
/** Sentry takes one event per request, so its passes are smaller. */
const SENTRY_BATCH = 25;

export const logStreamInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["webhook", "syslog", "sentry"]),
  events: z.enum(["all", "audit", "tasks", "failures"]).default("all"),
  config: z
    .object({
      url: z.string().max(2000).optional(),
      host: z.string().trim().max(253).optional(),
      port: z.number().int().min(1).max(65_535).optional(),
      protocol: z.enum(["tcp", "tls", "udp"]).optional(),
      appName: z.string().regex(/^[\x21-\x7e]{1,48}$/, "One word, letters and symbols only").optional(),
    })
    .default({}),
  /** A webhook's signing secret, or a Sentry DSN. Never returned. */
  secret: z.string().max(2000).optional(),
  enabled: z.boolean().optional(),
});
export const logStreamPatchSchema = logStreamInputSchema.partial().omit({ kind: true });
export type LogStreamInput = z.infer<typeof logStreamInputSchema>;

interface StreamRow {
  id: string;
  org_id: string;
  name: string;
  kind: LogStreamKind;
  events: LogStreamEvents;
  config: LogStreamConfig;
  secret_id: string | null;
  enabled: boolean;
  audit_at: Date;
  audit_id: string | null;
  runs_at: Date;
  runs_id: string | null;
  sent_count: string | number;
  last_sent_at: Date | null;
  last_error: string | null;
  last_error_at: Date | null;
  created_at: Date;
}

export interface LogStreamOptions {
  fetch?: typeof fetch;
  /**
   * Hosts a stream may send to even though they resolve to a private address, such as a syslog server on
   * the same network (UBYSS_LOG_STREAM_PRIVATE_HOSTS). "*" allows any.
   */
  privateHosts?: string[];
}

const toDto = (r: StreamRow): LogStreamDto => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  events: r.events,
  config: r.config,
  hasSecret: !!r.secret_id,
  enabled: r.enabled,
  sentCount: num(r.sent_count),
  lastSentAt: iso(r.last_sent_at),
  lastError: r.last_error,
  lastErrorAt: iso(r.last_error_at),
  createdAt: iso(r.created_at)!,
});

/** A Sentry DSN, read into where its events go. */
export function parseDsn(dsn: string): { endpoint: string; key: string } {
  let u: URL;
  try {
    u = new URL(dsn.trim());
  } catch {
    throw invalid(["The DSN is not a URL. Copy it from the Sentry project's Client Keys page."]);
  }
  const parts = u.pathname.split("/").filter(Boolean);
  const project = parts.pop();
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.username || !project || !/^\d+$/.test(project)) {
    throw invalid(["The DSN should look like https://<key>@<host>/<project number>."]);
  }
  const prefix = parts.length ? `/${parts.join("/")}` : "";
  return { endpoint: `${u.protocol}//${u.host}${prefix}/api/${project}/envelope/`, key: decodeURIComponent(u.username) };
}

/** RFC 5424: one line per event. local0, with warning for failures, notice for the audit trail. */
export function syslogLine(e: LogEvent, appName = "ubyss"): string {
  const severity = e.type === "task.failed" ? 4 : e.type.startsWith("audit.") ? 5 : 6;
  const pri = 16 * 8 + severity;
  const msgId = e.type.replace(/[^\x21-\x7e]/g, "").slice(0, 32) || "-";
  return `<${pri}>1 ${e.at} ubyss ${appName} - ${msgId} - ${JSON.stringify(e)}`;
}

export class LogStreams {
  private readonly fetch: typeof fetch;
  private readonly privateHosts: Set<string>;
  readonly holder = `streams-${newId().slice(-8)}`;

  constructor(
    private readonly db: Db,
    private readonly vault: SecretVault,
    opts: LogStreamOptions = {},
  ) {
    this.fetch = opts.fetch ?? fetch;
    this.privateHosts = new Set((opts.privateHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean));
  }

  /* -------------------------------------------------------------- managing them */

  async list(actor: Actor): Promise<LogStreamDto[]> {
    const rows = await this.db.query<StreamRow>(`select * from log_streams where org_id = $1 order by created_at`, [actor.orgId]);
    return rows.map(toDto);
  }

  private async row(q: Queryable, actor: Actor, id: string): Promise<StreamRow> {
    const [row] = await q.query<StreamRow>(`select * from log_streams where id = $1 and org_id = $2`, [id, actor.orgId]);
    if (!row) throw notFound("Log stream");
    return row;
  }

  /** Check a stream's settings and where it sends, before saving. */
  private async check(kind: LogStreamKind, config: LogStreamConfig, secret: string | undefined, hasSecret: boolean): Promise<LogStreamConfig> {
    if (kind === "webhook") {
      let u: URL;
      try {
        u = new URL(config.url ?? "");
      } catch {
        throw invalid(["Enter the webhook's address, starting with https://."]);
      }
      if (u.protocol !== "https:" && !(u.protocol === "http:" && this.allowedPrivate(u.hostname))) throw invalid(["The webhook's address must start with https://."]);
      if (u.username || u.password) throw invalid(["Put no name or password in the address; the signing secret proves the events are ours."]);
      await this.assertReachable(u.hostname);
      return { url: u.toString() };
    }
    if (kind === "syslog") {
      const host = (config.host ?? "").toLowerCase();
      if (!host || !/^[a-z0-9.-]+$|^[0-9a-f:]+$/.test(host)) throw invalid(["Enter the syslog server's host name or address."]);
      const protocol = config.protocol ?? "tls";
      await this.assertReachable(host);
      return { host, port: config.port ?? (protocol === "tls" ? 6514 : 514), protocol, appName: config.appName ?? "ubyss" };
    }
    if (secret !== undefined) await this.assertReachable(new URL(parseDsn(secret).endpoint).hostname);
    else if (!hasSecret) throw invalid(["Paste the Sentry project's DSN."]);
    return {};
  }

  private allowedPrivate(host: string): boolean {
    return this.privateHosts.has("*") || this.privateHosts.has(host.toLowerCase());
  }

  /** Every address the host resolves to must be public, unless the server admin allowed the host. */
  private async assertReachable(host: string): Promise<void> {
    const h = host.replace(/^\[|\]$/g, "");
    if (this.allowedPrivate(h)) return;
    const addresses = isIP(h) ? [h] : await lookup(h, { all: true }).then((r) => r.map((a) => a.address)).catch(() => []);
    if (!addresses.length) throw invalid([`${host} could not be found.`]);
    if (addresses.some(isPrivateAddress)) {
      throw new UbyssError(422, "That address is on a private network", "The server admin can allow it with UBYSS_LOG_STREAM_PRIVATE_HOSTS.");
    }
  }

  async create(actor: Actor, input: LogStreamInput): Promise<LogStreamDto> {
    const s = logStreamInputSchema.parse(input);
    if (s.kind === "sentry" && s.secret !== undefined) parseDsn(s.secret);
    const config = await this.check(s.kind, s.config, s.secret, false);
    const id = newId();
    await this.db.tx(async (q) => {
      const secretId = s.secret ? await this.vault.store(q, actor.orgId, { value: s.secret }) : null;
      // Sentry is for things going wrong: unless told otherwise, it gets failed tasks only.
      const events = s.kind === "sentry" && input.events === undefined ? "failures" : s.events;
      await q.query(
        `insert into log_streams (id, org_id, name, kind, events, config, secret_id, enabled, created_by)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)`,
        [id, actor.orgId, s.name, s.kind, events, json(config), secretId, s.enabled ?? true, actor.userId],
      );
      await audit(q, actor, "log_stream.created", id, { name: s.name, kind: s.kind, events });
    });
    return toDto(await this.row(this.db, actor, id));
  }

  async update(actor: Actor, id: string, patch: z.infer<typeof logStreamPatchSchema>): Promise<LogStreamDto> {
    const p = logStreamPatchSchema.parse(patch);
    const row = await this.row(this.db, actor, id);
    if (row.kind === "sentry" && p.secret !== undefined) parseDsn(p.secret);
    const config = p.config || p.secret !== undefined ? await this.check(row.kind, { ...row.config, ...(p.config ?? {}) }, p.secret, !!row.secret_id) : row.config;
    await this.db.tx(async (q) => {
      let secretId = row.secret_id;
      if (p.secret !== undefined) {
        if (!p.secret) secretId = null;
        else if (secretId) await this.vault.replace(q, secretId, { value: p.secret });
        else secretId = await this.vault.store(q, actor.orgId, { value: p.secret });
      }
      await q.query(
        `update log_streams set name = $2, events = $3, config = $4::jsonb, secret_id = $5, enabled = $6, updated_at = now(),
                last_error = case when $6 and not enabled then null else last_error end
          where id = $1`,
        [id, p.name ?? row.name, p.events ?? row.events, json(config), secretId, p.enabled ?? row.enabled],
      );
      await audit(q, actor, "log_stream.updated", id, { name: p.name ?? row.name, ...(p.enabled !== undefined ? { enabled: p.enabled } : {}), ...(p.secret !== undefined ? { secret: "changed" } : {}) });
    });
    return toDto(await this.row(this.db, actor, id));
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.db.tx(async (q) => {
      const row = await this.row(q, actor, id);
      await q.query(`delete from log_streams where id = $1`, [id]);
      if (row.secret_id) await q.query(`delete from secrets where id = $1`, [row.secret_id]);
      await audit(q, actor, "log_stream.deleted", id, { name: row.name });
    });
  }

  /** Send one made-up event now, to check the destination. Changes no place in the stream. */
  async test(actor: Actor, id: string): Promise<{ ok: boolean; detail: string }> {
    const row = await this.row(this.db, actor, id);
    const event: LogEvent = {
      id: newId(),
      type: "audit.log_stream.test",
      at: new Date().toISOString(),
      orgId: row.org_id,
      actor: null,
      target: row.id,
      detail: { stream: row.name, note: "A test event from Ubyss" },
    };
    try {
      await this.send(row, [event]);
      return { ok: true, detail: "Delivered" };
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
  }

  /* -------------------------------------------------------------- delivering */

  /** What a stream has not sent yet, oldest first, at most BATCH of each. */
  // Cursor timestamps must keep PostgreSQL microseconds. JS Dates are only for the public payload.
  private async pending(row: StreamRow & { audit_cursor: string; runs_cursor: string }) {
    const batch = row.kind === "sentry" ? SENTRY_BATCH : BATCH;
    const out: { events: LogEvent[]; audit: { at: string; id: string } | null; runs: { at: string; id: string } | null } = { events: [], audit: null, runs: null };
    if (row.events === "all" || row.events === "audit") {
      const rows = await this.db.query<{ id: string; cursor_at: string; at: Date; action: string; target: string | null; detail: Record<string, unknown>; actor: string | null; name: string | null; email: string | null }>(
        `select a.id, a.at, a.at::text as cursor_at, a.action, a.target, a.detail, a.actor, u.name, u.email
           from audit_log a left join users u on u.id = a.actor
          where a.org_id = $1 and (a.at, a.id) > ($2::timestamptz, $3::uuid) and a.at < now() - interval '${SETTLE}'
          order by a.at, a.id limit ${batch}`,
        [row.org_id, row.audit_cursor, row.audit_id ?? NIL],
      );
      for (const a of rows) {
        out.events.push({
          id: a.id,
          type: `audit.${a.action}`,
          at: iso(a.at)!,
          orgId: row.org_id,
          actor: a.actor && a.name ? { id: a.actor, name: a.name, email: a.email ?? "" } : null,
          target: a.target,
          detail: a.detail ?? {},
        });
      }
      const last = rows.at(-1);
      if (last) out.audit = { at: last.cursor_at, id: last.id };
    }
    if (row.events !== "audit") {
      const statuses = row.events === "failures" ? ["failed"] : ["succeeded", "failed", "cancelled"];
      const rows = await this.db.query<{
        id: string; cursor_at: string; finished_at: Date; status: string; error: string | null; cost: string; test: boolean;
        started_at: Date | null; created_at: Date; task_type: string; workspace_id: string; workspace: string;
        created_by: string | null; name: string | null; email: string | null;
      }>(
        `select r.id, r.finished_at, r.finished_at::text as cursor_at, r.status, r.error, r.test, r.started_at, r.created_at, r.workspace_id, r.created_by,
                (select coalesce(sum(x.cost_usd), 0) from runs x where x.root_run_id = r.id) as cost,
                t.name as task_type, w.name as workspace, u.name, u.email
           from runs r join task_types t on t.id = r.task_type_id join workspaces w on w.id = r.workspace_id
           left join users u on u.id = r.created_by
          where r.org_id = $1 and r.parent_run_id is null and r.finished_at is not null
            and (r.finished_at, r.id) > ($2::timestamptz, $3::uuid) and r.finished_at < now() - interval '${SETTLE}'
            and r.status = any($4::text[])
          order by r.finished_at, r.id limit ${batch}`,
        [row.org_id, row.runs_cursor, row.runs_id ?? NIL, statuses],
      );
      for (const r of rows) {
        out.events.push({
          id: r.id,
          type: `task.${r.status}`,
          at: iso(r.finished_at)!,
          orgId: row.org_id,
          actor: r.created_by && r.name ? { id: r.created_by, name: r.name, email: r.email ?? "" } : null,
          target: r.id,
          detail: {
            taskType: r.task_type,
            workspaceId: r.workspace_id,
            workspace: r.workspace,
            costUsd: num(r.cost),
            seconds: Math.round((r.finished_at.getTime() - (r.started_at ?? r.created_at).getTime()) / 1000),
            ...(r.error ? { error: r.error } : {}),
            ...(r.test ? { test: true } : {}),
          },
        });
      }
      const last = rows.at(-1);
      if (last) out.runs = { at: last.cursor_at, id: last.id };
    }
    out.events.sort((a, b) => a.at.localeCompare(b.at));
    return out;
  }

  /** One pass over every enabled stream due now. Safe to run in several processes: each stream is leased. */
  async tick(): Promise<number> {
    const claimed = await this.db.query<StreamRow & {audit_cursor:string; runs_cursor:string}>(
      `update log_streams set locked_until = now() + interval '2 minutes', locked_by = $1
        where id in (select id from log_streams where enabled and (locked_until is null or locked_until < now())
                      order by id limit 20 for update skip locked)
        returning *, audit_at::text as audit_cursor, runs_at::text as runs_cursor`,
      [this.holder],
    );
    let sent = 0;
    for (const row of claimed) {
      let failed = false;
      try {
        const { events, audit: a, runs } = await this.pending(row);
        if (events.length) {
          await this.send(row, events);
          sent += events.length;
          await this.db.query(
            `update log_streams set sent_count = sent_count + $2, last_sent_at = now(), last_error = null,
                    audit_at = coalesce($3, audit_at), audit_id = coalesce($4, audit_id),
                    runs_at = coalesce($5, runs_at), runs_id = coalesce($6, runs_id)
              where id = $1 and locked_by = $7`,
            [row.id, events.length, a?.at ?? null, a?.id ?? null, runs?.at ?? null, runs?.id ?? null, this.holder],
          );
        }
      } catch (err) {
        failed = true;
        const detail = (err instanceof Error ? err.message : String(err)).slice(0, 500);
        // Keep its place and try again in a minute; nothing is lost while a destination is down.
        await this.db.query(
          `update log_streams set last_error = $2, last_error_at = now(), locked_until = now() + interval '1 minute' where id = $1 and locked_by = $3`,
          [row.id, detail, this.holder],
        );
      }
      if (!failed) await this.db.query(`update log_streams set locked_until = null, locked_by = null where id = $1 and locked_by = $2`, [row.id, this.holder]);
    }
    return sent;
  }

  private async secretOf(row: StreamRow): Promise<string | null> {
    if (!row.secret_id) return null;
    return (await this.vault.reveal(this.db, row.secret_id)).value ?? null;
  }

  private async send(row: StreamRow, events: LogEvent[]): Promise<void> {
    if (row.kind === "webhook") return this.sendWebhook(row, events);
    if (row.kind === "syslog") return this.sendSyslog(row, events);
    return this.sendSentry(row, events);
  }

  private async sendWebhook(row: StreamRow, events: LogEvent[]): Promise<void> {
    const url = new URL(row.config.url ?? "");
    await this.assertReachable(url.hostname);
    const body = JSON.stringify({ stream: row.id, events });
    const ts = String(Math.floor(Date.now() / 1000));
    const secret = await this.secretOf(row);
    const res = await this.fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: {
        "content-type": "application/json",
        "user-agent": "Ubyss-LogStream/1",
        "x-ubyss-timestamp": ts,
        ...(secret ? { "x-ubyss-signature": `sha256=${createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex")}` } : {}),
      },
      body,
    });
    if (res.status < 200 || res.status >= 300) throw new Error(`The webhook answered ${res.status}`);
  }

  private async sendSyslog(row: StreamRow, events: LogEvent[]): Promise<void> {
    const { host = "", port = 514, protocol = "tls", appName = "ubyss" } = row.config;
    await this.assertReachable(host);
    const lines = events.map((e) => syslogLine(e, appName));
    if (protocol === "udp") {
      const sock = createSocket(isIP(host) === 6 ? "udp6" : "udp4");
      try {
        for (const line of lines) {
          // A datagram holds about 64 kB; keep well under, cutting the JSON if it must.
          const msg = Buffer.from(line).subarray(0, 8_000);
          await new Promise<void>((resolve, reject) => sock.send(msg, port, host, (err) => (err ? reject(err) : resolve())));
        }
      } finally {
        sock.close();
      }
      return;
    }
    // TCP and TLS: octet counting (RFC 6587), so a message may hold a new line.
    const payload = lines.map((l) => `${Buffer.byteLength(l)} ${l}`).join("");
    await new Promise<void>((resolve, reject) => {
      const done = (err?: Error) => {
        clearTimeout(timer);
        if (err) {
          socket.destroy();
          reject(err);
        } else resolve();
      };
      const socket: Socket =
        protocol === "tls"
          ? tlsConnect({ host, port, servername: isIP(host) ? undefined : host }, () => socket.end(payload))
          : tcpConnect({ host, port }, () => socket.end(payload));
      const timer = setTimeout(() => done(new Error(`${host}:${port} did not answer in time`)), 10_000);
      socket.on("error", (err) => done(err));
      socket.on("close", () => done());
    });
  }

  private async sendSentry(row: StreamRow, events: LogEvent[]): Promise<void> {
    const dsn = await this.secretOf(row);
    if (!dsn) throw new Error("No DSN is set");
    const { endpoint, key } = parseDsn(dsn);
    await this.assertReachable(new URL(endpoint).hostname);
    // One event per envelope; pending() keeps each pass small.
    for (const e of events) {
      const eventId = randomBytes(16).toString("hex");
      const failed = e.type === "task.failed";
      const event = {
        event_id: eventId,
        timestamp: e.at,
        platform: "other",
        level: failed ? "error" : "info",
        logger: "ubyss",
        message: { formatted: failed ? `${String(e.detail.taskType ?? "A task")} failed${e.detail.error ? ` (${String(e.detail.error)})` : ""}` : `${e.type} ${e.target ?? ""}`.trim() },
        tags: { type: e.type, ...(e.detail.taskType ? { task_type: String(e.detail.taskType) } : {}), ...(e.detail.workspace ? { workspace: String(e.detail.workspace) } : {}) },
        ...(e.actor ? { user: { id: e.actor.id, username: e.actor.name } } : {}),
        extra: { ...e.detail, id: e.id, target: e.target },
        fingerprint: failed ? ["ubyss", "task.failed", String(e.detail.taskType ?? ""), String(e.detail.error ?? "").slice(0, 80)] : ["ubyss", e.type],
      };
      const body = `${JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() })}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}\n`;
      const res = await this.fetch(endpoint, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
        headers: {
          "content-type": "application/x-sentry-envelope",
          "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${key}, sentry_client=ubyss/1`,
        },
        body,
      });
      if (res.status < 200 || res.status >= 300) throw new Error(`Sentry answered ${res.status}`);
    }
  }
}

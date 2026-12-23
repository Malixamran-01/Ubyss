import { hostname, networkInterfaces } from "node:os";
import {
  newId,
  type OrgRunSettingsDto,
  type ServerProcessDto,
  type TaskTypeInsightDto,
  type TaskTypeInsightsDto,
} from "@ubyss/contract";
import { iso, num, type Db } from "@ubyss/db";
import { z } from "zod";
import { audit } from "./connections";
import { invalid, type Actor } from "./errors";

/* ------------------------------------------------------------------ processes (MVP item 42) */

export type ServerRole = "all" | "api" | "worker";

/**
 * A named lease in Postgres: whoever holds it runs the loops that must run once across every process (channel
 * polling, schedules, sweeps). It lasts `ttlMs` and is renewed well before that; a holder that dies loses it
 * when it runs out, and another process takes over.
 */
export class Lease {
  constructor(
    private readonly db: Db,
    readonly name: string,
    readonly holder: string,
    private readonly ttlMs = 30_000,
  ) {}

  /** Take the lease if it is free or already ours; true when we hold it now. */
  async acquire(): Promise<boolean> {
    const rows = await this.db.query(
      `insert into leases (name, holder, until) values ($1, $2, now() + ($3::int * interval '1 millisecond'))
       on conflict (name) do update set holder = excluded.holder, until = excluded.until
        where leases.until < now() or leases.holder = excluded.holder
       returning holder`,
      [this.name, this.holder, this.ttlMs],
    );
    return rows.length > 0;
  }

  async release(): Promise<void> {
    await this.db.query(`delete from leases where name = $1 and holder = $2`, [this.name, this.holder]);
  }
}

/**
 * Runs `start` while this process holds the lease and `stop` when it loses it. Checks every third of the
 * lease's length, so a dead leader is replaced within about one lease.
 */
export class Leadership {
  private timer: NodeJS.Timeout | undefined;
  private leading = false;
  private stopped = false;

  constructor(
    private readonly lease: Lease,
    private readonly start: () => void,
    private readonly stop: () => Promise<void>,
    private readonly everyMs = 10_000,
  ) {}

  get isLeader(): boolean {
    return this.leading;
  }

  run(): void {
    const tick = async () => {
      if (this.stopped) return;
      let held = false;
      try {
        held = await this.lease.acquire();
      } catch (err) {
        console.error("[leader] could not renew the lease", err);
      }
      if (held && !this.leading) {
        this.leading = true;
        this.start();
      } else if (!held && this.leading) {
        this.leading = false;
        await this.stop().catch(() => {});
      }
      if (!this.stopped) {
        this.timer = setTimeout(() => void tick(), this.everyMs);
        this.timer.unref?.();
      }
    };
    void tick();
  }

  async end(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.leading) {
      this.leading = false;
      await this.stop().catch(() => {});
      await this.lease.release().catch(() => {});
    }
  }
}

/** How other processes reach this one: UBYSS_INTERNAL_URL, else its first private address. */
export function internalUrl(port: number, env: NodeJS.ProcessEnv = process.env): string {
  if (env.UBYSS_INTERNAL_URL) return env.UBYSS_INTERNAL_URL.replace(/\/$/, "");
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) return `http://${a.address}:${port}`;
  }
  return `http://127.0.0.1:${port}`;
}

/** Every process says it is alive every 10 s; ones not seen for a minute are gone. */
export class ProcessRegistry {
  readonly id: string;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: Db,
    readonly role: ServerRole,
    readonly url: string | null = null,
    id?: string,
  ) {
    this.id = id ?? `${role}-${hostname()}-${process.pid}-${newId().slice(-6)}`;
  }

  async start(): Promise<void> {
    const beat = () =>
      this.db
        .query(
          `insert into server_processes (id, role, url) values ($1, $2, $3)
           on conflict (id) do update set seen_at = now(), url = excluded.url`,
          [this.id, this.role, this.url],
        )
        .then(() => this.db.query(`delete from server_processes where seen_at < now() - interval '10 minutes'`))
        .catch((err) => console.error("[processes] heartbeat failed", err));
    await beat();
    this.timer = setInterval(() => void beat(), 10_000);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.db.query(`delete from server_processes where id = $1`, [this.id]).catch(() => {});
  }

  /** The processes seen in the last minute. */
  async list(): Promise<ServerProcessDto[]> {
    const rows = await this.db.query<{ id: string; role: ServerRole; started_at: Date; seen_at: Date }>(
      `select id, role, started_at, seen_at from server_processes where seen_at > now() - interval '1 minute' order by role, started_at`,
    );
    return rows.map((r) => ({ id: r.id, role: r.role, startedAt: iso(r.started_at)!, seenAt: iso(r.seen_at)! }));
  }

  /** Where a live process can be reached, for calls only it can answer (a Local Bridge socket it holds). */
  async urlOf(id: string): Promise<string | null> {
    const [row] = await this.db.query<{ url: string | null }>(
      `select url from server_processes where id = $1 and seen_at > now() - interval '1 minute'`,
      [id],
    );
    return row?.url ?? null;
  }
}

/* ------------------------------------------------------------------ the organisation's limit (MVP item 43) */

export const orgRunSettingsSchema = z.object({ maxRunning: z.number().int().min(1).max(100_000).nullable() });

export class RunLimits {
  constructor(private readonly db: Db) {}

  async get(actor: Actor): Promise<OrgRunSettingsDto> {
    const [row] = await this.db.query<{ max_running: number | null; running: string; held: string }>(
      `select o.max_running,
              (select count(*) from runs r where r.org_id = o.id and r.status = 'running' and r.parent_run_id is null and not r.test) as running,
              (select count(*) from runs r where r.org_id = o.id and r.status = 'queued' and r.held_since is not null) as held
         from orgs o where o.id = $1`,
      [actor.orgId],
    );
    return { maxRunning: row?.max_running ?? null, running: num(row?.running), held: num(row?.held) };
  }

  async set(actor: Actor, input: { maxRunning: number | null }): Promise<OrgRunSettingsDto> {
    const s = orgRunSettingsSchema.parse(input);
    await this.db.tx(async (q) => {
      await q.query(`update orgs set max_running = $2 where id = $1`, [actor.orgId, s.maxRunning]);
      await audit(q, actor, "org.run_limit", actor.orgId, { maxRunning: s.maxRunning });
    });
    return this.get(actor);
  }
}

/* ------------------------------------------------------------------ retention (MVP item 44) */

/**
 * Removes the contents of finished tasks a task type's retention no longer keeps: the brief, the result and
 * its files, every step's input, output and files, and approval bodies. The task row stays, with its title,
 * status, error, cost and timings, so spend, insights and the audit trail stay whole.
 *
 * Only tasks whose whole tree has finished are touched, and "don't save" waits two minutes after the task
 * ends, so the task that started it, evaluations and event triggers have read the result first.
 */
export class Retention {
  constructor(
    private readonly db: Db,
    /** The server's default age in days (UBYSS_RUN_RETENTION_DAYS), for task types without one. */
    private readonly defaultDays: number | null = null,
  ) {}

  /** Runs whose contents should go now, oldest first. */
  async due(limit = 200): Promise<string[]> {
    const rows = await this.db.query<{ id: string }>(
      `select r.id from runs r join task_types t on t.id = r.task_type_id
        where r.pruned_at is null and r.finished_at is not null and r.status in ('succeeded', 'failed', 'cancelled')
          and not exists (select 1 from runs root where root.id = r.root_run_id and root.finished_at is null)
          and (
               (r.finished_at < now() - interval '2 minutes' and (
                    (r.test and coalesce((t.retention->>'saveTests')::boolean, true) = false)
                 or (not r.test and r.status = 'succeeded' and coalesce((t.retention->>'saveSucceeded')::boolean, true) = false)
                 or (not r.test and r.status <> 'succeeded' and coalesce((t.retention->>'saveFailed')::boolean, true) = false)))
            or r.finished_at < now() - make_interval(days => coalesce((t.retention->>'maxAgeDays')::int, $1::int))
          )
        order by r.finished_at
        limit $2`,
      [this.defaultDays, limit],
    );
    const over = await this.db.query<{ id: string }>(
      `select id from (
         select r.id, r.pruned_at, row_number() over (partition by r.task_type_id order by r.finished_at desc) as n,
                (t.retention->>'keepLast')::int as keep
           from runs r join task_types t on t.id = r.task_type_id
          where r.finished_at is not null and jsonb_typeof(t.retention->'keepLast') = 'number'
       ) x where x.n > x.keep and x.pruned_at is null
         and not exists (select 1 from runs r join runs root on root.id = r.root_run_id where r.id = x.id and root.finished_at is null)
       limit $1`,
      [limit],
    );
    return [...new Set([...rows, ...over].map((r) => r.id))];
  }

  /** Remove the contents of these runs. Returns how many changed. */
  async prune(ids: string[]): Promise<number> {
    if (!ids.length) return 0;
    return this.db.tx(async (q) => {
      const done = await q.query<{ id: string }>(
        `update runs set brief = '{}'::jsonb, output = null, files = null, pruned_at = now()
          where id = any($1::uuid[]) and pruned_at is null returning id`,
        [ids],
      );
      const gone = done.map((r) => r.id);
      if (!gone.length) return 0;
      await q.query(`update run_steps set input = '{}'::jsonb, output = null, files = null, feedback = null where run_id = any($1::uuid[])`, [gone]);
      await q.query(`update approvals set body = '', note = null where run_id = any($1::uuid[])`, [gone]);
      // Copies of the task's words elsewhere: chat turns, inbox items, answers, the events that started it, messages.
      await q.query(`update chat_messages set text = '' where run_id = any($1::uuid[])`, [gone]);
      await q.query(`update inbox_items set body = '' where run_id = any($1::uuid[])`, [gone]);
      await q.query(`update engine_signals set payload = '{}'::jsonb where run_id = any($1::uuid[])`, [gone]);
      await q.query(`update channel_messages set text = '', payload = null where run_id = any($1::uuid[])`, [gone]);
      await q.query(
        `update trigger_events set subject = null, summary = null, data = null, actor = null
          where id in (select event_id from trigger_matches where run_id = any($1::uuid[]))`,
        [gone],
      );
      await q.query(`delete from file_links where run_id = any($1::uuid[])`, [gone]);
      // Stored bytes go through the files trigger's tombstones, swept within the hour.
      await q.query(`delete from files where run_id = any($1::uuid[])`, [gone]);
      return gone.length;
    });
  }

  /** One pass: prune what is due, in batches, for at most `maxRuns`. */
  async sweep(maxRuns = 2_000): Promise<number> {
    let total = 0;
    // Chats answered by a role start no task, so the server's age applies to their conversations directly.
    if (this.defaultDays !== null) await this.db.query(`delete from chat_sessions where last_at < now() - make_interval(days => $1::int)`, [this.defaultDays]);
    while (total < maxRuns) {
      const ids = await this.due(200);
      if (!ids.length) break;
      const n = await this.prune(ids);
      total += n;
      if (n === 0) break;
    }
    return total;
  }
}

/* ------------------------------------------------------------------ insights per task type (MVP item 45) */

const INSIGHT_DAYS = [7, 30, 90];

export class TaskTypeInsights {
  constructor(private readonly db: Db) {}

  async read(actor: Actor, days = 30): Promise<TaskTypeInsightsDto> {
    if (!INSIGHT_DAYS.includes(days)) throw invalid([`Choose ${INSIGHT_DAYS.join(", ")} days.`]);
    const today = new Date();
    const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (days - 1)));
    const since = start.toISOString();
    const before = new Date(start.getTime() - days * 86_400_000).toISOString();
    // Top-level tasks people meant to run, in workspaces the caller may see.
    const scope = `from runs r join workspaces w on w.id = r.workspace_id join task_types t on t.id = r.task_type_id
      where r.org_id = $1 and r.parent_run_id is null and not r.test and (not w.private or w.created_by = $2)`;
    type Row = {
      id: string; ws: string; ws_name: string; name: string; runs: string; failed: string; finished: string;
      median: number | null; p90: number | null; cost: string; minutes: string | null; succeeded: string;
    };
    const rows = await this.db.query<Row>(
      `select t.id, w.id as ws, w.name as ws_name, t.name,
              count(*) as runs,
              count(*) filter (where r.status in ('failed', 'cancelled')) as failed,
              count(*) filter (where r.status in ('succeeded', 'failed', 'cancelled')) as finished,
              count(*) filter (where r.status = 'succeeded') as succeeded,
              percentile_cont(0.5) within group (order by extract(epoch from r.finished_at - coalesce(r.started_at, r.created_at)))
                filter (where r.status = 'succeeded' and r.finished_at is not null) as median,
              percentile_cont(0.9) within group (order by extract(epoch from r.finished_at - coalesce(r.started_at, r.created_at)))
                filter (where r.status = 'succeeded' and r.finished_at is not null) as p90,
              coalesce(sum((select coalesce(sum(x.cost_usd), 0) from runs x where x.root_run_id = r.id)), 0) as cost,
              max(t.minutes_saved) as minutes
         ${scope} and r.created_at >= $3
        group by t.id, w.id, w.name, t.name
        order by runs desc, t.name limit 100`,
      [actor.orgId, actor.userId, since],
    );
    const daily = await this.db.query<{ id: string; day: string; runs: string; failed: string }>(
      `select t.id, to_char(r.created_at at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as runs,
              count(*) filter (where r.status in ('failed', 'cancelled')) as failed
         ${scope} and r.created_at >= $3 group by t.id, 2`,
      [actor.orgId, actor.userId, since],
    );
    const days_ = Array.from({ length: days }, (_, i) => new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10));
    const byType = new Map<string, Map<string, { runs: number; failed: number }>>();
    for (const d of daily) {
      const m = byType.get(d.id) ?? new Map();
      m.set(d.day, { runs: num(d.runs), failed: num(d.failed) });
      byType.set(d.id, m);
    }
    const rate = (failed: number, finished: number) => (finished ? failed / finished : null);
    const taskTypes: TaskTypeInsightDto[] = rows.map((r) => {
      const minutes = r.minutes === null ? null : Number(r.minutes);
      const m = byType.get(r.id);
      return {
        taskTypeId: r.id,
        workspaceId: r.ws,
        workspaceName: r.ws_name,
        name: r.name,
        runs: num(r.runs),
        failed: num(r.failed),
        failureRate: rate(num(r.failed), num(r.finished)),
        medianSeconds: r.median === null ? null : Math.round(Number(r.median)),
        p90Seconds: r.p90 === null ? null : Math.round(Number(r.p90)),
        costUsd: num(r.cost),
        minutesSaved: minutes,
        savedMinutes: minutes === null ? null : minutes * num(r.succeeded),
        daily: days_.map((day) => ({ day, ...(m?.get(day) ?? { runs: 0, failed: 0 }) })),
      };
    });
    const totalsOf = async (from: string, to: string | null) => {
      const [t] = await this.db.query<{ runs: string; failed: string; finished: string; saved: string; median: number | null }>(
        `select count(*) as runs,
                count(*) filter (where r.status in ('failed', 'cancelled')) as failed,
                count(*) filter (where r.status in ('succeeded', 'failed', 'cancelled')) as finished,
                coalesce(sum(t.minutes_saved) filter (where r.status = 'succeeded'), 0) as saved,
                percentile_cont(0.5) within group (order by extract(epoch from r.finished_at - coalesce(r.started_at, r.created_at)))
                  filter (where r.status = 'succeeded' and r.finished_at is not null) as median
           ${scope} and r.created_at >= $3 ${to ? "and r.created_at < $4" : ""}`,
        to ? [actor.orgId, actor.userId, from, to] : [actor.orgId, actor.userId, from],
      );
      return {
        runs: num(t?.runs),
        failed: num(t?.failed),
        failureRate: rate(num(t?.failed), num(t?.finished)),
        savedMinutes: num(t?.saved),
        medianSeconds: t?.median === null || t?.median === undefined ? null : Math.round(Number(t.median)),
      };
    };
    const totals = await totalsOf(since, null);
    const prev = await totalsOf(before, since);
    return {
      days,
      since,
      totals,
      previous: { runs: prev.runs, failed: prev.failed, failureRate: prev.failureRate, savedMinutes: prev.savedMinutes },
      taskTypes,
    };
  }
}

/* ------------------------------------------------------------------ Prometheus metrics (MVP item 46) */

const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");

/**
 * The server's state in the Prometheus text format, read from the database, so any process gives the same
 * numbers. Server-wide: no organisation or workspace names, so one scrape config serves every tenant.
 */
export async function prometheusMetrics(db: Db, local: { role: ServerRole; processId: string; inflight: number }): Promise<string> {
  const out: string[] = [];
  const metric = (name: string, type: "gauge" | "counter", help: string, samples: [Record<string, string>, number][]) => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
    for (const [labels, value] of samples) {
      const l = Object.entries(labels).map(([k, v]) => `${k}="${esc(v)}"`).join(",");
      out.push(`${name}${l ? `{${l}}` : ""} ${Number.isFinite(value) ? value : 0}`);
    }
  };
  const [queue] = await db.query<{ due: string; scheduled: string; leased: string; oldest: number | null }>(
    `select count(*) filter (where available_at <= now() and (locked_until is null or locked_until < now())) as due,
            count(*) filter (where available_at > now()) as scheduled,
            count(*) filter (where locked_until >= now()) as leased,
            extract(epoch from now() - min(available_at) filter (where available_at <= now() and (locked_until is null or locked_until < now()))) as oldest
       from engine_tasks`,
  );
  metric("ubyss_queue_due", "gauge", "Tasks ready to be advanced and not taken by a worker yet.", [[{}, num(queue?.due)]]);
  metric("ubyss_queue_scheduled", "gauge", "Tasks waiting for a timer: a retry, a wait step or a poll.", [[{}, num(queue?.scheduled)]]);
  metric("ubyss_queue_leased", "gauge", "Tasks a worker is advancing now.", [[{}, num(queue?.leased)]]);
  metric("ubyss_queue_oldest_due_seconds", "gauge", "How long the oldest ready task has waited for a worker.", [[{}, Math.max(0, Number(queue?.oldest ?? 0))]]);

  const runs = await db.query<{ status: string; n: string }>(`select status, count(*) as n from runs group by status`);
  metric("ubyss_runs_total", "counter", "Tasks ever started, by status now. Sub-tasks included.", runs.map((r) => [{ status: r.status }, num(r.n)]));
  const [held] = await db.query<{ n: string }>(`select count(*) as n from runs where status = 'queued' and held_since is not null`);
  metric("ubyss_runs_held", "gauge", "Tasks queued behind a limit on tasks running at once.", [[{}, num(held?.n)]]);
  const steps = await db.query<{ kind: string; n: string }>(`select kind, count(*) as n from run_steps where status = 'failed' group by kind`);
  metric("ubyss_step_failures_total", "counter", "Step attempts that failed, by step kind.", steps.map((r) => [{ kind: r.kind }, num(r.n)]));
  const [waiting] = await db.query<{ n: string }>(`select count(*) as n from approvals where decided_at is null`);
  metric("ubyss_approvals_open", "gauge", "Approvals and questions waiting on a person.", [[{}, num(waiting?.n)]]);

  const spend = await db.query<{ source: string; cost: string; calls: string }>(
    `select coalesce(cost_source, 'unknown') as source, coalesce(sum(cost_usd), 0) as cost, count(*) as calls from usage_ledger group by 1`,
  );
  metric("ubyss_spend_usd_total", "counter", "Spend on models, agents and tools, by how exact the cost is.", spend.map((r) => [{ source: r.source }, num(r.cost)]));
  metric("ubyss_calls_total", "counter", "Calls to models, agents and tools.", spend.map((r) => [{ source: r.source }, num(r.calls)]));
  const [month] = await db.query<{ cost: string }>(`select coalesce(sum(cost_usd), 0) as cost from usage_ledger where at >= date_trunc('month', now())`);
  metric("ubyss_spend_usd_this_month", "gauge", "Spend since the start of this calendar month (UTC).", [[{}, num(month?.cost)]]);

  const conns = await db.query<{ status: string; n: string }>(`select status, count(*) as n from connections group by status`);
  metric("ubyss_connections", "gauge", "Connections by status.", conns.map((r) => [{ status: r.status }, num(r.n)]));
  const procs = await db.query<{ role: string; n: string }>(`select role, count(*) as n from server_processes where seen_at > now() - interval '1 minute' group by role`);
  metric("ubyss_processes", "gauge", "Server processes seen in the last minute, by role.", procs.map((r) => [{ role: r.role }, num(r.n)]));
  const streams = await db.query<{ kind: string; sent: string; failing: string }>(
    `select kind, coalesce(sum(sent_count), 0) as sent, count(*) filter (where last_error_at > coalesce(last_sent_at, 'epoch')) as failing from log_streams where enabled group by kind`,
  );
  metric("ubyss_log_stream_events_total", "counter", "Events log streams delivered, by destination kind.", streams.map((r) => [{ kind: r.kind }, num(r.sent)]));
  metric("ubyss_log_streams_failing", "gauge", "Log streams whose last delivery failed.", streams.map((r) => [{ kind: r.kind }, num(r.failing)]));

  metric("ubyss_process_inflight", "gauge", "Tasks this process is advancing now.", [[{ process: local.processId, role: local.role }, local.inflight]]);
  const mem = process.memoryUsage();
  metric("ubyss_process_resident_bytes", "gauge", "This process's resident memory.", [[{ process: local.processId, role: local.role }, mem.rss]]);
  metric("ubyss_process_uptime_seconds", "gauge", "Seconds since this process started.", [[{ process: local.processId, role: local.role }, Math.round(process.uptime())]]);
  return out.join("\n") + "\n";
}

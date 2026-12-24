import type { FastifyInstance, FastifyReply } from "fastify";
import type { Ubyss } from "@ubyss/core";
import type { OperationsHealth } from "@ubyss/contract";

const publicRoute = { config: { guard: { auth: "public" as const } } };
const seconds = [0.025, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];
const ignored = new Set(["/metrics", "/v1/health", "/v1/live", "/v1/ready"]);

// Fixed dimensions only. Paths, credentials, user identifiers and request content never become labels.
export function instrument(app: FastifyInstance, ubyss: Ubyss) {
  const buckets = seconds.map(() => 0);
  const counts = [0, 0, 0, 0, 0, 0];
  let sum = 0;
  let requests = 0;
  let active = 0;
  const started = new WeakSet<object>();
  app.addHook("onRequest", async req => {
    if (ignored.has(req.routeOptions.url ?? "")) return;
    active++;
    started.add(req);
  });
  app.addHook("onRequestAbort", async req => { if (started.delete(req)) active--; });
  app.addHook("onResponse", async (req, reply) => {
    if (!started.delete(req)) return;
    active--;
    const duration = reply.elapsedTime / 1000;
    const group = Math.min(5, Math.floor(reply.statusCode / 100));
    counts[group] = (counts[group] ?? 0) + 1;
    requests++;
    sum += duration;
    seconds.forEach((bound, i) => { if (duration <= bound) buckets[i] = buckets[i]! + 1; });
  });

  // Check that the process responds without depending on PostgreSQL.
  app.get("/v1/live", publicRoute, async (_, reply) => reply.header("cache-control","no-store").send({ok:true}));
  // Coalesce concurrent readiness probes even when the pool is stalled.
  let probe: Promise<boolean> | undefined;
  // Check that the process can reach the migrated database.
  app.get("/v1/ready", publicRoute, async (_, reply) => {
    const current = probe ??= (ubyss.db.probe?.() ?? ubyss.db.query("select 1 from schema_migrations limit 1")
      .then(rows => rows.length > 0)).catch(() => false);
    let timer: NodeJS.Timeout | undefined;
    const ok = await Promise.race([current, new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), 3000);
    })]).finally(() => { clearTimeout(timer); if (probe === current) probe = undefined; });
    return reply.header("cache-control","no-store").code(ok ? 200 : 503).send({ok});
  });

  let pending: Promise<string> | undefined;
  let cached = "", expires = 0;
  return async (reply: FastifyReply) => {
    if (Date.now() >= expires) {
      pending ??= Promise.all([ubyss.metrics(), serviceMetrics(ubyss)]).then(parts => {
        cached = parts.join("");
        expires = Date.now() + 10000;
        return cached;
      }).finally(() => { pending = undefined; });
      await pending;
    }
    const http = [
      "# TYPE ubyss_http_inflight gauge",
      "ubyss_http_inflight " + active,
      "# TYPE ubyss_http_requests_total counter",
      ...counts.slice(1).map((n,i) => 'ubyss_http_requests_total{code="'+(i+1)+'xx"} '+n),
      "# TYPE ubyss_http_duration_seconds histogram",
      ...seconds.map((s,i) => 'ubyss_http_duration_seconds_bucket{le="'+s+'"} '+buckets[i]),
      'ubyss_http_duration_seconds_bucket{le="+Inf"} '+requests,
      "ubyss_http_duration_seconds_count "+requests,
      "ubyss_http_duration_seconds_sum "+sum,
    ];
    return reply.type("text/plain; version=0.0.4; charset=utf-8").header("cache-control","no-store")
      .send(cached + http.join("\n") + "\n");
  };
}

async function serviceMetrics(u: Ubyss) {
  const [row] = await u.db.query<Record<string,string>>(`select
    (select count(*) from server_processes where role in ('worker','all') and seen_at>now()-interval '1 minute') workers_ready,
    (select count(*) from feedback where resolved_at is null and fingerprint is not null and count>=3
      and last_seen_at>now()-interval '1 hour') recurring_errors,
    (select count(*) from file_tombstones where attempts>0) storage_delete_retries,
    (select count(*) from file_tombstones where attempts>=20) storage_delete_review,
    (select count(*) from upload_reservations where expires<now()-interval '10 minutes') storage_expired_reservations,
    (select count(*) from recovery_status where failed) backup_failed,
    (select count(*) from recovery_status) backup_reporting,
    (select extract(epoch from now()-last_snapshot) from recovery_status) backup_age_seconds,
    (select count(*) from runs where parent_run_id is null and not test and status='failed'
      and finished_at>=now()-interval '1 hour') failed_runs_hour`);
  const values: Record<string,number> = {backup_expected:process.env.UBYSS_RECOVERY_EXPECTED==="true"?1:0};
  for(const [key,value] of Object.entries(row!)) values[key]=value==null?-1:Number(value);
  if(u.plans.edition==="cloud"){
    const [cloud] = await u.db.query<Record<string,string>>(`select
      (select count(*) from billing_events where state='review') billing_review,
      (select count(*) from billing_events where state='queued') billing_pending,
      (select extract(epoch from now()-min(received)) from billing_events where state='queued') billing_oldest_seconds,
      (select count(*) from billing_accounts where failures>0) billing_sync_errors,
      (select count(*) from billing_accounts where status not in ('none','canceled') and next_sync<now()-interval '15 minutes') billing_overdue,
      (select count(*) from runs r where r.parent_run_id is null and r.created_at>=now()-interval '24 hours'
        and not exists(select 1 from run_usage a where a.run_id=r.id and a.org_id=r.org_id)) usage_missing_day,
      (select count(*) from orgs o where not exists(select 1 from org_entitlements e where e.org_id=o.id)) missing_entitlements`);
    for(const [key,value] of Object.entries(cloud!)) values[key]=Number(value??0);
  }
  return Object.entries(values).map(([k,v])=>"# TYPE ubyss_"+k+" gauge\nubyss_"+k+" "+v+"\n").join("");
}

export async function operations(u:Ubyss, org:string):Promise<OperationsHealth>{
  const cloud=u.plans.edition==="cloud";
  const [r]=await u.db.query<Record<string,string>>(`select
    count(*) filter(where status='succeeded') succeeded,
    count(*) filter(where status='failed') failed,
    percentile_cont(0.95) within group(order by extract(epoch from finished_at-coalesce(started_at,created_at)))
      filter(where status in ('succeeded','failed')) duration,
    (select count(*) from runs where org_id=$1 and status='queued' and held_since is not null) held,
    (select count(*) from log_streams where org_id=$1 and enabled and last_error_at>coalesce(last_sent_at,'epoch')) streams,
    (select count(*) from feedback where org_id=$1 and fingerprint is not null and resolved_at is null and count>=3
      and last_seen_at>now()-interval '1 hour') errors,
    exists(select 1 from server_processes where role in ('worker','all') and seen_at>now()-interval '1 minute')::int workers,
    (select count(*) from recovery_status where failed or last_snapshot is null or last_snapshot<now()-interval '36 hours') backup,
    (select count(*) from recovery_status) reporting,
    ${cloud?`(select count(*) from billing_accounts where org_id=$1 and (failures>0 or
      (status not in ('none','canceled') and next_sync<now()-interval '15 minutes'))) billing,
      (select count(*) from runs x where x.org_id=$1 and x.parent_run_id is null and x.created_at>=now()-interval '24 hours'
        and not exists(select 1 from run_usage a where a.run_id=x.id and a.org_id=x.org_id)) missing`:"0 billing,0 missing"}
    from runs where org_id=$1 and parent_run_id is null and not test and finished_at>=now()-interval '24 hours'`,[org]);
  const n=(key:string)=>Number(r![key]);
  const alerts:string[]=[];
  if(!n("workers"))alerts.push("No task worker has checked in for a minute. Check the worker service.");
  if(n("errors"))alerts.push("Repeated errors in the last hour. Review Feedback.");
  if(n("streams"))alerts.push("Log delivery failed. Check the destinations below.");
  if(n("backup")||(!n("reporting")&&process.env.UBYSS_RECOVERY_EXPECTED==="true"))alerts.push("Backup needs attention. Check Plan and usage.");
  if(n("billing"))alerts.push("Subscription updates are delayed. Check payment status in Plan and usage.");
  if(n("missing"))alerts.push("Task usage is incomplete. Restore missing records in Plan and usage.");
  return {checkedAt:new Date().toISOString(),succeeded:n("succeeded"),failed:n("failed"),held:n("held"),
    duration:r!.duration==null?null:n("duration"),alerts};
}

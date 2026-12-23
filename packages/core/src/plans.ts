import { UbyssError } from "./errors";
import type { Edition, PlanMetric, PlanUsageDto } from "@ubyss/contract";
import type { Db, Queryable } from "@ubyss/db";

export function parseEdition(input?: string): Edition {
  const value = input?.trim().toLowerCase() ?? "local";
  if (value === "local" || value === "cloud") return value;
  throw new Error("UBYSS_EDITION must be local or cloud");
}

// Derive both boundaries from the original anchor. A short February must not shift March.
export function usagePeriod(anchor: Date, at: Date) {
  const boundary = (delta: number) => {
    const d = new Date(anchor);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + delta);
    const end = new Date(d);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    d.setUTCDate(Math.min(anchor.getUTCDate(), end.getUTCDate()));
    return d;
  };
  let month = (at.getUTCFullYear()-anchor.getUTCFullYear())*12 + at.getUTCMonth()-anchor.getUTCMonth();
  if (boundary(month) > at) month--;
  return {periodStart:boundary(month).toISOString(), periodEnd:boundary(month+1).toISOString()};
}

const reconcile = `insert into run_usage(run_id,org_id,workspace_id,started_at,test)
  select r.id,r.org_id,r.workspace_id,r.created_at,r.test from runs r
  where r.parent_run_id is null and r.org_id=$1 and r.created_at >= $2 and r.created_at < $3
  on conflict(run_id) do nothing returning run_id`;

export class Plans {
  private static readonly byDatabase = new WeakMap<Db,Plans>();
  static forDatabase(db: Db) {
    const plans = this.byDatabase.get(db);
    if (!plans) throw new Error("Initialise organisation plans before storing files");
    return plans;
  }
  constructor(private db: Db, readonly edition: Edition) {}

  async provision(q: Queryable, orgId: string) {
    if (this.edition === "cloud") await q.query(
      "insert into org_entitlements(org_id) values($1) on conflict do nothing", [orgId]);
  }

  async initialize() {
    Plans.byDatabase.set(this.db,this);
    if (this.edition === "local") return;
    await this.db.tx(async q => {
      const added = await q.query<{org_id:string; anchor:Date}>(`insert into org_entitlements(org_id,anchor)
        select id,created_at from orgs on conflict do nothing returning org_id,anchor`);
      for (const org of added) {
        const {periodStart,periodEnd} = usagePeriod(new Date(org.anchor),new Date());
        await q.query(reconcile,[org.org_id,periodStart,periodEnd]);
      }
    });
  }

  async resolve(orgId:string, at = new Date(), q: Queryable = this.db) {
    const empty: PlanUsageDto["limits"] = {seats:null,runs:null,storage:null,file:null,links:null,concurrency:null};
    if (this.edition === "local") {
      return {plan:"Local",version:null,support:"Documentation",limits:empty,
        ...usagePeriod(new Date(Date.UTC(at.getUTCFullYear(),at.getUTCMonth(),1)),at)};
    }
    const [row] = await q.query<{anchor:Date;label:string;version:number;support:string;limits:Record<PlanMetric,number>}>(
      `select e.anchor,p.label,p.version,p.support,
         jsonb_build_object('seats',p.seats+e.extra_seats,'runs',p.monthly_runs,'concurrency',p.concurrency,
           'storage',p.storage_bytes+p.bytes_per_seat*(p.seats+e.extra_seats)+e.extra_bytes,
           'file',p.file_bytes,'links',p.public_links)
         || coalesce((select jsonb_object_agg(metric,allowance) from plan_overrides where org_id=e.org_id and expires_at>$2),'{}'::jsonb) limits
       from org_entitlements e join plan_versions p using(code,version) where e.org_id=$1`,[orgId,at]);
    if (!row) throw new Error("Missing organisation entitlements");
    return {plan:row.label,version:row.version,support:row.support,limits:row.limits,
      ...usagePeriod(new Date(row.anchor),at)};
  }

  // Serialise only competing writes for the same resource. The caller commits
  // the new inventory row (or rolls back) before the next writer counts it.
  async requireRoom(q: Queryable, orgId: string, metric: "runs"|"seats"|"storage"|"links", adding = 1, member?: string, largest = 0) {
    if (this.edition === "local") return;
    await q.query("select pg_advisory_xact_lock(hashtext($1))", [`quota:${metric}:${orgId}`]);
    const [clock] = await q.query<{at:Date}>("select now() as at");
    const {limits,periodStart,periodEnd} = await this.resolve(orgId,new Date(clock!.at),q);
    if (largest > limits.file!) throw new UbyssError(413,"File too large",`Choose a file no larger than ${limits.file! / 1048576} MiB.`);
    if (adding === 0) return;
    if (member && (await q.query("select 1 from memberships where org_id=$1 and user_id=$2",[orgId,member])).length) return;
    const queries = {
      seats:"select count(*) as used from memberships m join users u on u.id=m.user_id where m.org_id=$1 and u.disabled_at is null",
      runs:"select count(*) as used from run_usage where org_id=$1 and not test and started_at >= $2 and started_at < $3",
      storage:"select coalesce(sum(bytes),0) as used from files where org_id=$1 and store <> 'connection'",
      links:"select count(*) as used from file_links where org_id=$1 and revoked_at is null and expires_at>now()",
    };
    const [row] = await q.query<{used:string}>(queries[metric],metric==="runs"?[orgId,periodStart,periodEnd]:[orgId]);
    if (Number(row!.used)+adding <= limits[metric]!) return;
    const detail = {
      runs:`All ${limits.runs} monthly task runs are used. Runs reset on ${new Date(periodEnd).toUTCString()}.`,
      seats:"All seats are in use. Ask an owner to free a seat before joining.",
      storage:"This file would exceed the organisation’s storage limit. Free up space or choose a smaller file.",
      links:"The organisation has reached its public link limit. Revoke a link or wait for one to expire.",
    };
    throw new UbyssError(metric==="storage"?413:409,"Plan limit reached",detail[metric]);
  }

  async reconcile(orgId:string) {
    if (this.edition === "local") return 0;
    const {periodStart,periodEnd}=await this.resolve(orgId);
    return (await this.db.query(reconcile,[orgId,periodStart,periodEnd])).length;
  }

  async report(orgId:string):Promise<PlanUsageDto> {
    const plan=await this.resolve(orgId);
    const cloud=this.edition==="cloud";
    // Inventory comes directly from authoritative rows, never from Library previews or bookmarks.
    const [r]=await this.db.query<Record<string,string>>(`
      with period as (
        ${cloud ? "select test from run_usage where org_id=$1 and started_at >= $2 and started_at < $3"
          : "select test from runs where org_id=$1 and parent_run_id is null and created_at >= $2 and created_at < $3"}
      )
      select (select count(*) from period where not test) as runs,
        (select count(*) from period where test) as tests,
        (select count(*) from memberships m join users u on u.id=m.user_id where m.org_id=$1 and u.disabled_at is null) as seats,
        (select count(*) from file_links where org_id=$1 and revoked_at is null and expires_at>now()) as links,
        (select count(*) from runs where org_id=$1 and parent_run_id is null and not test and status='running') as concurrency,
        (select count(*) from workspaces where org_id=$1) as workspaces,
        (select count(*) from connections where org_id=$1) as connections,
        ${cloud ? `(select count(*) from runs r where r.org_id=$1 and r.parent_run_id is null and r.created_at >= $2 and r.created_at < $3
          and not exists (select 1 from run_usage u where u.run_id=r.id and u.org_id=r.org_id))` : "0"} as missing,
        coalesce(sum(bytes) filter(where store<>'connection'),0) as storage,
        coalesce(sum(bytes) filter(where store='connection'),0) as external,
        coalesce(max(bytes),0) as largest from files where org_id=$1`,
      [orgId,plan.periodStart,plan.periodEnd]);
    const usage={runs:Number(r!.runs),storage:Number(r!.storage),file:Number(r!.largest),links:Number(r!.links),
      concurrency:Number(r!.concurrency),seats:Number(r!.seats)};
    const over=(Object.keys(usage) as PlanMetric[]).filter(key=>usage[key]>(plan.limits[key]??Infinity));
    return {...plan,edition:this.edition,mode:cloud?"enforced":"local",usage,over,connectedBytes:Number(r!.external),
      missingAdmissions:Number(r!.missing),tests:Number(r!.tests),connections:Number(r!.connections),workspaces:Number(r!.workspaces)};
  }
}

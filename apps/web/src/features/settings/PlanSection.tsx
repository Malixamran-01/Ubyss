import type { PlanMetric } from "@ubyss/contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useMe } from "../../lib/auth";
import { Button, ErrorNote } from "../../ui";
import { LoadingScreen } from "../../ui/Loader";
import {Subscription} from "./Subscription";

const labels:Record<PlanMetric,string> = {
  runs:"Task runs", concurrency:"Running now", seats:"Active members",
  storage:"Server storage", file:"Largest file", links:"Active public links",
};
const bytes=(n:number)=>n>=1e9 ? (n/1e9).toLocaleString(undefined,{maximumFractionDigits:2})+" GB"
  : n>=1048576 ? (n/1048576).toLocaleString(undefined,{maximumFractionDigits:2})+" MiB"
  : n>=1024 ? (n/1024).toLocaleString(undefined,{maximumFractionDigits:1})+" KiB" : n+" B";
const date=(s:string)=>new Date(s).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});

const guidance: Record<PlanMetric,string> = {
  runs:"New tasks can start after the monthly reset. Existing tasks can finish.",
  seats:"Free a seat before another member joins.",
  storage:"Free up storage before adding files.",
  file:"Larger files cannot be uploaded.",
  links:"Revoke a link or wait for one to expire.",
  concurrency:"Additional tasks wait in the queue.",
};

export function PlanSection(){
  const me=useMe();
  const report=useQuery({queryKey:["plan-usage",me.org.id],queryFn:api.planUsage,refetchInterval:30000,staleTime:0});
  const repair=useMutation({mutationFn:api.reconcilePlan,onSuccess:async()=>{await report.refetch();}});
  const data=report.data;
  if(report.isPending)return <LoadingScreen motion="signal" label="Loading usage"/>;
  if(!data)return <><ErrorNote error={report.error}/><Button onClick={()=>void report.refetch()}>Retry</Button></>;
  const cloud=data.edition==="cloud";
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="m-0 text-base font-medium">{data.plan}</h3>
        <p className="mt-1 text-sm text-ink-2">{cloud?"Limits apply across all workspaces in this organisation.":"No subscription limits. Workspace settings still apply."}</p>
      </div>
      <Button busy={report.isFetching} onClick={()=>void report.refetch()}>Refresh</Button>
    </div>
    <ErrorNote error={report.error??repair.error}/>
    {cloud&&<Subscription org={me.org.id}/>}
    <section>
      <h3 className="m-0 text-sm font-medium">Storage and recovery</h3>
      <p className="mt-1 text-sm text-ink-2">
        Server files use {({db:"the database", disk:"local disk", s3:"object storage"})[data.serverStorage]}.
        {" "}Connected drives keep their own files.
      </p>
      <p className="mt-1 text-xs text-muted">
        {data.recovery?.lastSnapshot
          ? "Last verified backup from " + date(data.recovery.lastSnapshot)
          : "No verified backup reported."}
      </p>
      {(data.recovery?.failed || (data.recovery?.lastSnapshot && Date.now()-Date.parse(data.recovery.lastSnapshot)>36*3600000)) &&
        <p role="alert" className="mt-1 text-sm text-ink">{data.recovery.failed ? "The latest backup failed." : "The daily backup is overdue."} Contact your server administrator.</p>}
    </section>
    <section>
      <h3 className="m-0 text-sm font-medium">Usage across workspaces</h3>
      <p className="mt-1 text-xs text-muted">Task runs reset on {date(data.periodEnd)}. Other limits reflect current usage.</p>
      <dl className="m-0 divide-y divide-line">
        {(Object.keys(labels) as PlanMetric[]).map(metric=>{
          const format=metric==="storage"||metric==="file"?bytes:(n:number)=>n.toLocaleString();
          const limit=data.limits[metric];
          const used=data.usage[metric];
          const full=limit!==null && used>=limit;
          const percent=limit===null?0:limit===0?100:Math.min(100,100*used/limit);
          return <div key={metric} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-2 py-3 text-sm">
            <dt>{labels[metric]}</dt>
            <dd className="m-0 font-mono text-sm tabular-nums">{format(used)}{limit!==null&&<span className="text-ink-2"> of {format(limit)}</span>}</dd>
            {limit!==null&&<dd className="col-span-2 m-0">
              <div aria-hidden="true" className="h-1 overflow-hidden rounded-sm bg-line">
                <div className={full?"h-full bg-warn-ink":"h-full bg-accent"} style={{width:percent+"%"}}/>
              </div>
              {full?<p className="mb-0 mt-2 text-xs text-warn-ink">{guidance[metric]}</p>
                :metric!=="file"&&<p className="mb-0 mt-2 text-xs text-muted">{format(limit-used)} remaining</p>}
            </dd>}
          </div>;
        })}
        {[["Editor tests this month",data.tests],["Connected drive storage",bytes(data.connectedBytes)],
          ["Workspaces",data.workspaces],["Connections",data.connections],["Support",data.support]].map(([label,value])=>
          <div key={label} className="flex flex-wrap justify-between gap-2 py-3 text-sm"><dt>{label}</dt><dd className="m-0 tabular-nums">{value}</dd></div>)}
      </dl>
    </section>
    {data.missingAdmissions>0&&<div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      {data.missingAdmissions} missing usage records
      <Button busy={repair.isPending} onClick={()=>repair.mutate()}>Restore records</Button>
    </div>}
  </>;
}

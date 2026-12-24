#!/usr/bin/env node
// Read-only deployment gate. Only send the optional metrics secret to an explicitly trusted host.
import {performance} from "node:perf_hooks";
import {availableParallelism} from "node:os";

const base = new URL(process.argv[2] || "http://127.0.0.1:8787");
if (base.username || base.password || base.pathname !== "/" || base.search || base.hash ||
    (base.protocol !== "https:" && !(base.protocol === "http:" && ["localhost","127.0.0.1","[::1]"].includes(base.hostname)))) {
  throw Error("Supply an HTTPS origin or loopback HTTP origin.");
}
const token = process.env.UBYSS_METRICS_TOKEN;
const edition = process.env.CHECK_EDITION;
if (edition && (!["local","cloud"].includes(edition) || !token)) throw Error("CHECK_EDITION needs local or cloud and a metrics token.");
const samples = Number(process.env.CHECK_SAMPLES || 1);
if (!Number.isInteger(samples) || samples < 1 || samples > 100) throw Error("CHECK_SAMPLES must be between 1 and 100.");
const timings = [];
async function get(path, auth=false) {
  const result = await fetch(new URL(path,base),{
    redirect:"error", signal:AbortSignal.timeout(6000),
    headers:auth ? {authorization:"Bearer "+token} : {},
  });
  if(!result.ok) throw Error(path+" returned "+result.status);
  return result;
}

async function check(){
  for (const path of ["/v1/live","/v1/health","/v1/ready"]) {
    if ((await (await get(path)).json()).ok !== true) throw Error(path+" is not healthy");
  }
  let next=0;
  async function probe(){
    while(next++ < samples){
      const start=performance.now();
      if (!(await (await get("/v1/ready")).json()).ok) throw Error("Readiness check failed");
      timings.push(performance.now()-start);
    }
  }
  await Promise.all(Array.from({length:Math.min(4,availableParallelism(),samples)},probe));
  timings.sort((a,b)=>a-b);
  const summary={samples,p95Ms:Math.ceil(timings[Math.ceil(samples*0.95)-1]),metrics:!!token};
  if(token){
    const text=await (await get("/metrics",true)).text();
    const gauge=name=>{
      const value=Number(text.match(new RegExp("^ubyss_"+name+" ([^\\n]+)$","m"))?.[1]);
      if(!Number.isFinite(value))throw Error("Missing gauge "+name);
      return value;
    };
    const cloud=text.includes("ubyss_billing_pending ");
    if (edition && cloud!==(edition==="cloud"))throw Error("Edition mismatch");
    const problems=[];
    if(gauge("workers_ready")<1)problems.push("no task worker");
    if(gauge("queue_oldest_due_seconds")>120)problems.push("stalled queue");
    if(gauge("backup_failed") || gauge("backup_age_seconds")>129600 ||
       (gauge("backup_expected") && !gauge("backup_reporting")))problems.push("backup");
    if(cloud){
      for(const name of ["missing_entitlements","usage_missing_day","billing_review","billing_sync_errors","billing_overdue"]){
        if(gauge(name)>0)problems.push(name);
      }
      if(gauge("billing_oldest_seconds")>600)problems.push("billing backlog");
    }
    if(problems.length)throw Error("Check "+problems.join(", "));
    summary.edition=cloud?"cloud":"local";
  }
  console.log(JSON.stringify(summary));
}
check().catch(error=>{console.error(error.message);process.exitCode=1;});

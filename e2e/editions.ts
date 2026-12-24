import {expect,type Page} from "@playwright/test";
import {checkLibrary} from "./library";
import {createHmac} from "node:crypto";

export async function checkEdition(page:Page,url:string){
  const cloud=process.env.UBYSS_EDITION==="cloud";
  const report=async()=> (await page.request.get(url+"/v1/org/plan")).json();
  const before=await report();
  expect(before.mode).toBe(cloud?"enforced":"local");
  expect(before.limits.runs).toBe(cloud?100:null);
  await checkLibrary(page,url);
  await page.goto(url+"/settings?tab=operations");
  const health=page.getByRole("region",{name:"Production health"});
  await expect(health).toBeVisible();
  await health.getByRole("button",{name:"Check now"}).click();
  await expect(health.getByText("Succeeded",{exact:true})).toBeVisible();
  const status=await (await page.request.get(url+"/v1/org/operations")).json();
  expect(status.succeeded).toBeGreaterThanOrEqual(2);
  expect(status.duration).not.toBeNull();
  const failure=process.env.E2E_RECOVERY_FIXTURE==="1";
  await expect(health.getByText(failure?/Backup needs attention/:/No active service alerts/)).toBeVisible();
  for(const probe of ["live","ready","health"]){
    const response=await page.request.get(url+"/v1/"+probe);
    expect(response.status()).toBe(200);
    expect((await response.json()).ok).toBe(true);
  }
  expect((await page.request.get(url+"/metrics")).status()).toBe(401);
  const scrape=await page.request.get(url+"/metrics",{headers:{Authorization:"Bearer e2e-metrics"}});
  expect(scrape.status()).toBe(200);
  const metrics=await scrape.text();
  expect(metrics).toContain("ubyss_workers_ready 1");
  expect(metrics).toContain("ubyss_backup_failed "+Number(failure));
  expect(metrics.includes("ubyss_billing_pending")).toBe(cloud);
  expect(metrics).toContain("ubyss_http_duration_seconds_bucket");
  if(page.viewportSize()){
    const original=page.viewportSize()!;
    await page.setViewportSize({width:375,height:760});
    await expect(health).toBeVisible();
    expect(await health.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await page.setViewportSize(original);
  }
  await page.goto(url+"/settings?tab=plan");
  await expect(page.getByRole("heading",{name:cloud?"Cloud Free":"Local",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Refresh",exact:true}).click();
  await expect(page.getByText("Task runs",{exact:true})).toBeVisible();
  const after=await report();
  expect(after.serverStorage).toBe(process.env.UBYSS_FILES || "db");
  await expect(page.getByText("Storage and recovery",{exact:true})).toBeVisible();
  if(process.env.E2E_RECOVERY_FIXTURE==="1"){
    await expect(page.getByText(/Last verified backup from/)).toBeVisible();
    await expect(page.getByText(/The latest backup failed/)).toBeVisible();
  }else await expect(page.getByText("No verified backup reported.")).toBeVisible();
  expect(after.usage.runs).toBe(before.usage.runs+2);
  expect(after.missingAdmissions).toBe(0);
  expect(after.usage.storage).toBeGreaterThan(before.usage.storage);
  await expect(page.getByText(/Task runs reset on/)).toBeVisible();
  await expect(page.getByText(/Free a seat before another member joins/)).toHaveCount(cloud?1:0);
  if(cloud) await expect(page.getByText((100-after.usage.runs)+" remaining",{exact:true})).toBeVisible();
  else await expect(page.getByText(/No subscription limits/)).toBeVisible();
  const size=page.viewportSize();
  if(size){
    await page.setViewportSize({width:375,height:760});
    await expect(page.getByText("Task runs",{exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.setViewportSize(size);
  }
  const workspaces=await (await page.request.get(url+"/v1/workspaces")).json();
  const workspace=workspaces.find((w:{name:string})=>w.name==="Gallery");
  const upload=await page.request.post(url+"/v1/workspaces/"+workspace.id+"/files?name=quota.txt",{
    headers:{"x-requested-with":"ubyss","content-type":"text/plain"},data:Buffer.alloc(26*1048576,65)
  });
  expect(upload.status()).toBe(cloud?413:201);
  expect((await report()).usage.storage).toBe(after.usage.storage+(cloud?0:26*1048576));
  if(process.env.E2E_PADDLE!=="1")return;
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  if(!cloud){
    await expect(button("Prepare checkout")).toHaveCount(0);
    expect((await page.request.post(url+"/v1/org/billing",{headers:{"x-requested-with":"ubyss"},data:{action:"sync"}})).status()).toBe(404);
    return;
  }
  await button("Prepare checkout").click();
  await expect(page.getByText("Awaiting payment confirmation")).toBeVisible();
  await expect(page.getByText("Continue to Paddle")).toHaveAttribute("href","https://checkout.example.test/fixture");
  expect((await report()).limits.runs).toBe(100);
  const data=JSON.stringify({event_id:"evt_fixture",event_type:"transaction.completed",data:{id:"txn_fixture",subscription_id:"sub_fixture"}});
  const ts=Math.floor(Date.now()/1000);
  const signature="ts="+ts+";h1="+createHmac("sha256","fixture-secret").update(ts+":"+data).digest("hex");
  const send=(raw:string)=>page.request.post(url+"/v1/billing/paddle",{headers:{"content-type":"application/json","paddle-signature":signature},data:raw});
  expect((await send(data+" ")).status()).toBe(401);
  for(let i=0;i<2;i++)expect((await send(data)).status()).toBe(200);
  await expect.poll(async()=>(await report()).limits.runs,{timeout:15000}).toBe(1000);
  await expect(button("Change plan")).toBeVisible({timeout:12000});
  await button("Change plan").click();
  await page.getByRole("radio",{name:/Team/}).check();
  await page.getByLabel("Seats",{exact:true}).fill("4");
  await page.getByLabel("Extra storage in 50 GB units").fill("1");
  await button("Review price").click();
  await expect(page.getByText(/Due now/)).toBeVisible();
  await button("Confirm change").click();
  await expect(page.getByRole("heading",{name:"Cloud Team"})).toBeVisible();
  expect((await report()).limits).toMatchObject({seats:4,storage:95000000000});
  await button("Cancel subscription").click();
  await button("Confirm cancellation").click();
  await expect(page.getByText(/Access ends on/)).toBeVisible();
  await button("Keep subscription").click();
  await button("Confirm renewal").click();
  await expect(page.getByText(/Renews on/)).toBeVisible();
}

import {expect,it} from "vitest";
import {Plans,parseEdition,usagePeriod} from "./plans";
import {harness} from "./test-helpers";

it("defaults to Local and rejects unknown deployments",()=>{
  expect(parseEdition()).toBe("local");
  expect(parseEdition(" Cloud ")).toBe("cloud");
  expect(()=>parseEdition("pro")).toThrow(/UBYSS_EDITION/);
});

it("restores the original UTC day after a short month",()=>{
  const anchor=new Date("2024-01-31T12:00Z");
  expect(usagePeriod(anchor,new Date("2024-02-29T11:59Z")).periodEnd).toBe("2024-02-29T12:00:00.000Z");
  expect(usagePeriod(anchor,new Date("2024-02-29T12:00Z")).periodEnd).toBe("2024-03-31T12:00:00.000Z");
});

it("keeps Local outside the ledger and backfills once when moving to Cloud",async()=>{
  const h=await harness();
  try {
    const {plans,db,orchestrator}=h.ubyss;
    const id=h.actor.orgId;
    await orchestrator.start(h.actor,{workspaceId:h.workspaceId,taskTypeId:h.taskTypeId,brief:{topic:"Research"}});
    expect(await plans.report(id)).toMatchObject({limits:{runs:null},usage:{runs:1},serverStorage:"db",recovery:null});
    await db.query("insert into recovery_status(last_snapshot,failed) values ('2026-01-01T00:00:00Z',true)");
    expect((await plans.report(id)).recovery).toEqual({lastSnapshot:"2026-01-01T00:00:00.000Z",failed:true});
    expect(await db.query("select * from org_entitlements")).toHaveLength(0);
    expect(await db.query("select * from run_usage")).toHaveLength(0);
    const hosted=new Plans(db,"cloud");
    await hosted.initialize();
    await hosted.initialize();
    expect(await hosted.report(id)).toMatchObject({usage:{runs:1},missingAdmissions:0});
  } finally {await h.close();}
});

it.each(["cloud","local"] as const)("limits editor bursts only in Cloud (%s)",async edition=>{
  const h=await harness({edition});
  try{
    const start=()=>h.ubyss.orchestrator.start(h.actor,{workspaceId:h.workspaceId,taskTypeId:h.taskTypeId,brief:{topic:"Test"}},undefined,{});
    const results=await Promise.allSettled([start(),start(),start()]);
    expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(edition==="cloud"?2:3);
    if(edition==="cloud")expect(results.find(r=>r.status==="rejected")).toMatchObject({reason:{status:429}});
  }finally{await h.close();}
});

it("counts admissions on full UTC days and ignores those outside the anchor",async()=>{
  const h=await harness({edition:"cloud"});
  try{
    const {db,plans}=h.ubyss;
    const org=h.actor.orgId;
    await db.query("update org_entitlements set anchor=now()-interval '10 days' where org_id=$1",[org]);
    await db.query("insert into plan_overrides values($1,'runs',1,'test','pilot',now()+interval '1 hour')",[org]);
    await db.query("insert into run_usage values(gen_random_uuid(),$1,$2,now()-interval '5 days',false)",[org,h.workspaceId]);
    await expect(db.tx(q=>plans.requireRoom(q,org,"runs"))).rejects.toMatchObject({status:409});
    await db.query("update run_usage set started_at=now()-interval '60 days' where org_id=$1",[org]);
    await db.tx(q=>plans.requireRoom(q,org,"runs"));
  }finally{await h.close();}
});

it("admits only the last available run once, separates editor tests and repairs missing admissions",async()=>{
  const h=await harness({edition:"cloud"});
  try {
    const {plans,db,orchestrator}=h.ubyss;
    const id=h.actor.orgId;
    await db.query("insert into plan_overrides values($1,'runs',1,'test','pilot',now()+interval '1 hour')",[id]);
    const input={workspaceId:h.workspaceId,taskTypeId:h.taskTypeId,brief:{topic:"Research"}};
    await expect(orchestrator.start(h.actor,input,async()=>{throw new Error("Duplicate delivery");})).rejects.toThrow("Duplicate delivery");
    const starts=await Promise.allSettled([orchestrator.start(h.actor,input),orchestrator.start(h.actor,input)]);
    expect(starts.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(starts.find(r=>r.status==="rejected")).toMatchObject({reason:{status:409}});
    await expect(orchestrator.start(h.actor,input)).rejects.toThrow(/reset/);
    await orchestrator.start(h.actor,input,undefined,{});
    expect(await plans.report(id)).toMatchObject({over:[],usage:{runs:1},tests:1,missingAdmissions:0});
    await db.query("delete from run_usage where org_id=$1 and test",[id]);
    expect((await plans.report(id)).missingAdmissions).toBe(1);
    expect(await plans.reconcile(id)).toBe(1);
    expect(await plans.reconcile(id)).toBe(0);
    await db.query("delete from runs where org_id=$1",[id]);
    expect(await plans.report(id)).toMatchObject({usage:{runs:1},tests:1,missingAdmissions:0});
    await db.query("update org_entitlements set code='team',extra_seats=1 where org_id=$1",[id]);
    expect((await plans.resolve(id,new Date(Date.now()+7200000))).limits).toMatchObject({runs:5000,seats:4,storage:45000000000});
  } finally {await h.close();}
});

it("verifies email once and isolates the new organisation",async()=>{
  const codes=new Map<string,string>();
  const h=await harness({edition:"cloud",registration:{mode:"open"},notifications:{publicUrl:"http://localhost",mailer:{send:async m=>{codes.set(m.to,m.text.match(/[a-f0-9]{24}/)?.[0]??"");}}}});
  try {
    const {accounts,plans}=h.ubyss;
    const password="long-unique-test-word-91";
    const {principal:owner}=await accounts.setup({name:"Owner",email:"owner@example.com",password});
    const email="second@example.com";
    await accounts.requestSignup(email);
    const code=codes.get(email)!;
    expect(code).toHaveLength(24);
    const input={email,password,code,name:"Second",orgName:"Second company"};
    await expect(accounts.signup({...input,code:"wrong"})).rejects.toThrow();
    const {principal}=await accounts.signup(input);
    expect(principal.orgId).not.toBe(h.actor.orgId);
    expect(await plans.report(principal.orgId)).toMatchObject({plan:"Cloud Free",workspaces:0,usage:{seats:1}});
    await expect(accounts.signup(input)).rejects.toThrow();
    await expect(accounts.signInEmbedded({email})).rejects.toThrow();
    const outsider=await accounts.signInWithIdentity({provider:"github",subject:"outside",email:"third@example.com",emailVerified:true,name:"Third"});
    expect(outsider.principal.orgId).not.toBe(owner.orgId);
    expect(outsider.principal.role).toBe("owner");
    await h.ubyss.db.query("update org_entitlements set extra_seats=1 where org_id=$1",[owner.orgId]);
    const seats=await Promise.allSettled(["a@example.com","b@example.com"].map(async email=>{
      const {token}=await accounts.createInvite(owner,{email,role:"runner"});
      await accounts.requestSignup(email,"",token);
      await accounts.acceptInvite(token,{email,name:"Member",password,code:codes.get(email)!},null);
    }));
    expect(seats.filter(s=>s.status==="fulfilled")).toHaveLength(1);
    expect(seats.find(s=>s.status==="rejected")).toMatchObject({reason:{status:409}});
    expect(await plans.report(owner.orgId)).toMatchObject({usage:{seats:2},over:[]});
    expect((await plans.report(principal.orgId)).usage.seats).toBe(1);
  } finally {await h.close();}
});

it("measures concurrent uploads across workspaces, link expiry and cleanup",async()=>{
  const h=await harness({edition:"cloud"});
  try {
    const {saveUpload,sweepUploads}=await import("./files");
    const {plans,db,workspaces}=h.ubyss;
    const orgId=h.actor.orgId;
    const ws=await workspaces.createFromTemplate(h.actor,{templateKey:"research-brief",defaultNode:{connectionId:h.connectionId,model:"mock-small"}});
    const files=await Promise.all([ws.id,h.workspaceId].map((workspaceId,i)=>db.tx(q=>
      saveUpload(q,{plans,orgId,workspaceId},{name:"note.txt",mimeType:"text/plain",data:Buffer.alloc(i+2)}))));
    await db.query("insert into file_links(id,org_id,workspace_id,file_id,expires_at) values($1,$2,$3,$4,now()+interval '1 hour')",
      [crypto.randomUUID(),orgId,ws.id,files[0]!.id]);
    expect((await plans.report(orgId)).usage).toMatchObject({storage:5,file:3,links:1});
    await db.query("update file_links set expires_at=now() where org_id=$1",[orgId]);
    expect((await plans.report(orgId)).usage.links).toBe(0);
    await db.query("insert into plan_overrides select $1,metric,n,'QA','test',now()+interval '1 hour' from (values ('storage',7),('file',3),('links',1)) as caps(metric,n)",[orgId]);
    const upload=(workspaceId:string,n:number)=>db.tx(q=>saveUpload(q,{plans,orgId,workspaceId},{name:"test.txt",mimeType:"text/plain",data:Buffer.alloc(n)}));
    await expect(saveUpload(db,{orgId,workspaceId:ws.id},{name:"test.txt",mimeType:"text/plain",data:Buffer.alloc(4)})).rejects.toThrow(/File too large/);
    await expect(upload(ws.id,4)).rejects.toThrow(/File too large/);
    const race=await Promise.allSettled([upload(ws.id,2),upload(h.workspaceId,2)]);
    expect(race.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(race.find(r=>r.status==="rejected")).toMatchObject({reason:{status:413}});
    await db.query("update workspaces set public_links=true where org_id=$1",[orgId]);
    const links=await Promise.allSettled(files.map(f=>h.ubyss.fileLinks.create(h.actor,f.id,"1h")));
    expect(links.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    expect(links.find(r=>r.status==="rejected")).toMatchObject({reason:{status:409}});
    await sweepUploads(db,0);
    expect((await plans.report(orgId)).usage.storage).toBe(0);
    expect(await db.query("select * from storage_totals where org_id=$1 and (bytes<>0 or hosted<>0 or files<>0)",[orgId])).toEqual([]);
  } finally {await h.close();}
});

it.each(["cloud","local"] as const)("applies the production concurrency cap only in %s when hosted",async edition=>{
  const h=await harness({edition});
  try {
    const {db,plans,orchestrator}=h.ubyss;
    const input={workspaceId:h.workspaceId,taskTypeId:h.taskTypeId,brief:{topic:"Queue"}};
    const a=await orchestrator.start(h.actor,input);
    await db.query("update runs set status='running',started_at=now() where id=$1",[a.id]);
    await db.query("delete from engine_tasks where run_id=$1",[a.id]);
    const b=await orchestrator.start(h.actor,input);
    await h.settle();
    const second=await orchestrator.get(h.actor,b.id);
    if(edition==="cloud"){
      expect(second.held).toMatchObject({by:"organisation"});
      expect(await orchestrator.releaseHeld()).toBe(0);
      await db.query("update runs set status='waiting' where id=$1",[a.id]);
      expect(await orchestrator.releaseHeld()).toBe(1);
      await h.settle();
      expect((await orchestrator.get(h.actor,b.id)).status).not.toBe("queued");
      await db.query("update run_usage set started_at=now()-interval '2 months' where org_id=$1",[h.actor.orgId]);
      expect((await plans.report(h.actor.orgId)).usage.runs).toBe(0);
    }else{
      expect(second.status).not.toBe("queued");
      expect((await plans.report(h.actor.orgId)).limits.concurrency).toBeNull();
    }
  }finally{await h.close();}
});

import {randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {createTestDb} from "@ubyss/db";
import {createUbyss,SecretVault} from "@ubyss/core";
import {Billing,Paddle,command} from "./billing";

const env={UBYSS_PADDLE_CHECKOUT:"true",UBYSS_PADDLE_KEY:"fixture",UBYSS_PADDLE_SECRET:"wh",UBYSS_PADDLE_PLUS:"pri_plus",UBYSS_PADDLE_TEAM:"pri_team"};
const purchase={plan:"plus" as const,seats:1,storage:0};

it("rejects unsupported quantities, unapproved prices and stale or altered signatures",()=>{
  const p=new Paddle(env);
  expect(()=>p.items({...purchase,seats:2})).toThrow();
  expect(()=>p.items({...purchase,storage:1})).toThrow();
  expect(()=>p.decode([{price:{id:"pri_unknown"},quantity:1}])).toThrow();
  expect(()=>command.parse({action:"checkout",purchase,orgId:randomUUID()})).toThrow();
  const ts=Math.floor(Date.now()/1000);
  const header="ts="+ts+";h1="+p.sign(ts+":{}");
  expect(p.verify(Buffer.from("{}"),header)).toBe(true);
  expect(p.verify(Buffer.from("{} "),header)).toBe(false);
  expect(p.verify(Buffer.from("{}"),"ts=1;h1="+p.sign("1:{}"))).toBe(false);
});

it("serializes repeated checkouts, isolates tenants and bounds failed renewal grace",async()=>{
  const db=await createTestDb();
  const u=await createUbyss({db,modules:[],edition:"cloud",masterKey:SecretVault.generateMasterKey()});
  try{
    const owner={...await u.bootstrapOwner(),role:"owner" as const,scopes:null,via:"session" as const};
    const org=owner.orgId;
    const other=randomUUID();
    await db.query("insert into orgs(id,name) values($1,'Other')",[other]);
    await u.plans.provision(db,other);
    let intent="",creates=0,status="active",offline=false,mismatch=false,paid=false;
    const end=new Date(Date.now()+86400000).toISOString();
    const items=[{price:{id:"pri_plus"},quantity:1}];
    const p=new Paddle(env,async(input,init)=>{
      if(offline)throw Error();
      if(init?.method==="POST"){
        // A second connection can take the row lock while Paddle is responding.
        const row=await db.query("select operation from billing_accounts where org_id=$1 for update nowait",[org]);
        expect(row[0]?.operation).toBeTruthy();
        creates++;
        intent=JSON.parse(String(init.body)).custom_data.intent;
      }
      return Response.json({data:String(input).includes("transactions")?
        {id:"txn_1",items,custom_data:{intent:mismatch?"other":intent},checkout:{url:"https://example.test/checkout"},
          customer_id:"ctm_1",status:paid?"completed":"ready",subscription_id:paid?"sub_1":null}:
        {id:"sub_1",items,customer_id:"ctm_1",status,updated_at:new Date().toISOString(),scheduled_change:null,current_billing_period:{ends_at:end}}});
    });
    const billing=new Billing(db,p);
    const checkout=()=>billing.execute(owner,{action:"checkout",purchase});
    const sync=()=>billing.execute(owner,{action:"sync"});
    await Promise.all([checkout(),checkout()]);
    expect(creates).toBe(1);
    expect(await db.query("select operation from billing_accounts where org_id=$1",[org])).toEqual([{operation:null}]);
    expect((await u.plans.resolve(org)).limits.runs).toBe(100);
    paid=true;mismatch=true;
    await expect(sync()).rejects.toThrow();
    mismatch=false;
    await sync();
    expect((await u.plans.resolve(org)).limits.runs).toBe(1000);
    expect((await u.plans.resolve(other)).limits.runs).toBe(100);
    offline=true;
    await expect(sync()).rejects.toThrow();
    expect((await u.plans.resolve(org)).limits.runs).toBe(1000);
    offline=false;status="past_due";
    await sync();
    const grace=(await billing.view(owner)).grace!;
    await sync();
    expect((await billing.view(owner)).grace).toBe(grace);
    expect((await u.plans.resolve(org,new Date(Date.parse(grace)+1))).limits.runs).toBe(100);
    status="active";await sync();
    expect((await billing.view(owner)).grace).toBeNull();
    status="paused";await sync();
    expect((await u.plans.resolve(org)).limits.runs).toBe(100);
    status="canceled";await sync();
    expect((await billing.view(owner)).status).toBe("canceled");
    const raw=Buffer.from(JSON.stringify({event_id:"evt_unmatched",event_type:"subscription.updated",data:{id:"sub_unknown"}}));
    const stamp=Math.floor(Date.now()/1000);
    const signature="ts="+stamp+";h1="+p.sign(stamp+":"+raw.toString());
    await billing.receive(raw,signature);
    await billing.receive(raw,signature);
    for(let i=0;i<6;i++){
      await db.query("update billing_events set due=now() where event_id='evt_unmatched'");
      await billing.tick();
    }
    expect(await db.query("select attempts,state from billing_events")).toEqual([{attempts:6,state:"review"}]);
    expect((await u.plans.resolve(other)).limits.runs).toBe(100);
  }finally{await u.stop();await db.close();}
});

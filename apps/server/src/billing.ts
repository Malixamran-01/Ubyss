import {createHmac, randomUUID, timingSafeEqual} from "node:crypto";
import {z} from "zod";
import type {BillingResult,BillingView,Purchase} from "@ubyss/contract";
import type {Db,Queryable} from "@ubyss/db";
import {UbyssError,type Principal} from "@ubyss/core";

const selection=z.object({plan:z.enum(["plus","team"]),seats:z.number().int().min(1).max(500),storage:z.number().int().min(0).max(20)}).strict();
export const command=z.object({action:z.enum(["checkout","sync","discard","payment","cancel","resume","preview","change"]),
  purchase:selection.optional(),quote:z.string().max(100).optional()}).strict();
type Command=z.infer<typeof command>;
type Account={org_id:string;environment:string;intent:string;payer:string;transaction_id:string;subscription_id:string;
  customer_id:string;requested:Purchase;status:string;renewal:Date|null;ending:Date|null;grace:Date|null;failures:number};
const item=z.object({price:z.object({id:z.string()}),quantity:z.number().int().positive()});
const transaction=z.object({id:z.string(),status:z.string(),custom_data:z.object({intent:z.string()}),
  items:z.array(item),customer_id:z.string().nullable(),subscription_id:z.string().nullable(),
  checkout:z.object({url:z.string().nullable()}).nullish()});
const subscription=z.object({id:z.string(),customer_id:z.string(),status:z.enum(["active","past_due","paused","canceled"]),
  items:z.array(item),current_billing_period:z.object({ends_at:z.string()}).nullable(),
  scheduled_change:z.object({action:z.string(),effective_at:z.string()}).nullable(),updated_at:z.string()});
const total=z.object({details:z.object({totals:z.object({grand_total:z.string()})})});
const preview=z.object({currency_code:z.string(),immediate_transaction:total.nullable(),next_transaction:total.nullable(),
  recurring_transaction_details:z.object({totals:z.object({grand_total:z.string()})}).nullish()});
const conflict=(detail:string)=>new UbyssError(409,"Check your subscription",detail);
const iso=(v:Date|null|undefined)=>v?new Date(v).toISOString():null;
const same=(a:Purchase,b:Purchase)=>a.plan===b.plan&&a.seats===b.seats&&a.storage===b.storage;

export class Paddle {
  readonly checkout:boolean;
  readonly environment:string;
  readonly prices:{plus:string;team:string;storage:string};
  private readonly key:string;
  private readonly secret:string;
  constructor(env:NodeJS.ProcessEnv,private send:typeof fetch=fetch){
    this.environment=env.UBYSS_PADDLE_ENV||"sandbox";
    this.checkout=env.UBYSS_PADDLE_CHECKOUT==="true";
    this.key=env.UBYSS_PADDLE_KEY||"";
    this.secret=env.UBYSS_PADDLE_SECRET||"";
    this.prices={plus:env.UBYSS_PADDLE_PLUS||"",team:env.UBYSS_PADDLE_TEAM||"",storage:env.UBYSS_PADDLE_STORAGE||""};
    const ids=Object.values(this.prices).filter(Boolean);
    if(!["sandbox","live"].includes(this.environment)||!this.key||!this.secret||!this.prices.plus||
      ids.some(id=>!/^pri_[a-z0-9]+$/.test(id))||new Set(ids).size!==ids.length)
      throw Error("Check Paddle environment, API key, webhook secret and distinct recurring prices");
  }
  sign(value:string|Buffer){return createHmac("sha256",this.secret).update(value).digest("hex");}
  verify(raw:Buffer,header:string){
    const ts=header.split(";").find(x=>/^ts=\d+$/.test(x))?.slice(3);
    if(!ts||Math.abs(Date.now()/1000-Number(ts))>300)return false;
    const expected=Buffer.from(this.sign(Buffer.concat([Buffer.from(ts+":"),raw])),"hex");
    return header.split(";").some(x=>/^h1=[a-f0-9]{64}$/.test(x)&&timingSafeEqual(Buffer.from(x.slice(3),"hex"),expected));
  }
  async api(path:string,method="GET",body?:unknown){
    const base=this.environment==="live"?"https://api.paddle.com":"https://sandbox-api.paddle.com";
    try {
      const response=await this.send(base+path,{method,headers:{Authorization:"Bearer "+this.key,"Content-Type":"application/json","Paddle-Version":"1"},
        ...(body?{body:JSON.stringify(body)}:{}),redirect:"error",signal:AbortSignal.timeout(7000)});
      if(!response.ok)throw Error();
      return (await response.json() as {data:unknown}).data;
    }catch{throw new UbyssError(503,"Paddle is unavailable","Check the subscription before trying again.");}
  }
  items(p:Purchase){
    if(!this.prices[p.plan]||(p.plan==="plus"?p.seats!==1:p.seats<3)||(p.storage&&!this.prices.storage))
      throw conflict("Choose an available plan and quantity.");
    return [{price_id:this.prices[p.plan],quantity:p.seats},...(p.storage?[{price_id:this.prices.storage,quantity:p.storage}]:[])];
  }
  decode(items:z.infer<typeof item>[]){
    const base=items.find(i=>i.price.id===this.prices.plus||i.price.id===this.prices.team);
    if(!base)throw conflict("Unrecognised plan.");
    const p=selection.parse({plan:base.price.id===this.prices.plus?"plus":"team",seats:base.quantity,
      storage:items.find(i=>i.price.id===this.prices.storage)?.quantity??0});
    const expected=this.items(p);
    if(expected.length!==items.length||expected.some(e=>!items.some(i=>i.price.id===e.price_id&&i.quantity===e.quantity)))
      throw conflict("Unexpected subscription items.");
    return p;
  }
  link(url?:string|null){
    if(!url||new URL(url).protocol!=="https:")throw conflict("Configure the approved Paddle payment page.");
    return {url};
  }
}

export class Billing {
  constructor(private db:Db,readonly provider:Paddle){}
  async view(actor:Principal):Promise<BillingView>{
    const [a]=await this.db.query<Account>("select * from billing_accounts where org_id=$1",[actor.orgId]);
    return {enabled:true,checkout:this.provider.checkout,sandbox:this.provider.environment==="sandbox",team:!!this.provider.prices.team,storage:!!this.provider.prices.storage,
      status:a?.status??"none",current:a?.requested??null,renewal:iso(a?.renewal),ending:iso(a?.ending),grace:iso(a?.grace),
      delayed:!!a?.failures,payer:a?.payer===actor.userId};
  }
  private async record(q:Queryable,a:Account,action:string,user:string|null,details:unknown){
    await q.query("insert into billing_history(org_id,actor,action,subscription_id,details) values($1,$2,$3,$4,$5)",
      [a.org_id,user,action,a.subscription_id,JSON.stringify(details)]);
  }
  // Only the lease and the final write batch hold database resources. The
  // lease token fences a slow response after a crashed process is replaced.
  private async operation<T>(org:string, run:(writes:Queryable,account:Account)=>Promise<T>):Promise<T>{
    const token=randomUUID();
    let account:Account|undefined;
    for(let attempt=0;attempt<10;attempt++){
      [account]=await this.db.query<Account>(`update billing_accounts set operation=$2,operation_until=now()+interval '90 seconds'
        where org_id=$1 and (operation is null or operation_until<=now()) returning *`,[org,token]);
      if(account)break;
      await new Promise(resolve=>setTimeout(resolve,Math.min(500,50*(attempt+1))));
    }
    if(!account)throw conflict("A billing update is in progress. Try again shortly.");
    const batch:Array<[string,unknown[]]>=[];
    const writes:Queryable={query:async <R>(sql:string,values:unknown[]=[])=>{
      if(!/^(update|insert) /i.test(sql))throw Error("Expected a billing write");
      batch.push([sql,values]);
      return [] as R[];
    }};
    try{
      const value=await run(writes,account);
      await this.db.tx(async tx=>{
        const owned=await tx.query("update billing_accounts set operation=null,operation_until=null where org_id=$1 and operation=$2 returning org_id",[org,token]);
        if(!owned.length)throw conflict("Billing changed. Refresh payment status.");
        for(const [sql,params] of batch)await tx.query(sql,params);
      });
      return value;
    }catch(error){
      await this.db.query("update billing_accounts set operation=null,operation_until=null where org_id=$1 and operation=$2",[org,token]);
      throw error;
    }
  }

  async execute(actor:Principal,c:Command):Promise<BillingResult>{
    const org=actor.orgId, p=this.provider;
    await this.db.query("insert into billing_accounts(org_id,environment) values($1,$2) on conflict do nothing",[org,p.environment]);
    return this.operation<BillingResult>(org,async(q,a)=>{
      if(!a||a.environment!==p.environment)throw conflict("Billing environment changed. Contact support.");
      if(c.action==="sync"){await this.refresh(q,a);return {};}
      if(c.action==="checkout"&&c.purchase){
        if(!p.checkout)throw conflict("New checkouts are paused.");
        const items=p.items(c.purchase);
        if(a.status==="pending"){
          if(a.payer!==actor.userId||!same(a.requested,c.purchase))throw conflict("Finish or cancel the pending checkout.");
          const tx=transaction.parse(await p.api("/transactions/"+a.transaction_id));
          if(!["draft","ready"].includes(tx.status)||tx.custom_data.intent!==a.intent)throw conflict("Refresh payment status.");
          return p.link(tx.checkout?.url);
        }
        if(!["none","canceled"].includes(a.status))throw conflict("This organisation already has a subscription.");
        const intent=randomUUID();
        const tx=transaction.parse(await p.api("/transactions","POST",{items,collection_mode:"automatic",custom_data:{intent}}));
        if(tx.custom_data.intent!==intent||!same(p.decode(tx.items),c.purchase))throw conflict("Unexpected checkout.");
        const result=p.link(tx.checkout?.url);
        await q.query(`update billing_accounts set intent=$2,payer=$3,transaction_id=$4,requested=$5,status='pending',
          customer_id=null,subscription_id=null,ending=null,renewal=null,grace=null,valid_until=null,failures=0,
          next_sync=now()+interval '1 minute' where org_id=$1`,[org,intent,actor.userId,tx.id,JSON.stringify(c.purchase)]);
        await this.record(q,a,"checkout",actor.userId,c.purchase);
        return result;
      }
      if(c.action==="discard"&&a.status==="pending"){
        await p.api("/transactions/"+a.transaction_id,"PATCH",{status:"canceled"});
        await this.refresh(q,a);
        await this.record(q,a,"discard",actor.userId,null);
        return {};
      }
      if(!a.subscription_id||!["active","past_due"].includes(a.status))throw conflict("Refresh payment status.");
      const path="/subscriptions/"+a.subscription_id;
      if(c.action==="payment"&&actor.userId===a.payer){
        const payment=z.object({customer_id:z.string(),checkout:z.object({url:z.string()})}).parse(await p.api(path+"/update-payment-method-transaction"));
        if(payment.customer_id!==a.customer_id)throw conflict("Customer mismatch.");
        return p.link(payment.checkout.url);
      }
      if(c.action==="cancel"&&!a.ending)await p.api(path+"/cancel","POST",{effective_from:"next_billing_period"});
      else if(c.action==="resume"&&a.ending&&actor.userId===a.payer)await p.api(path,"PATCH",{scheduled_change:null});
      else if((c.action==="preview"||c.action==="change")&&c.purchase&&!a.ending&&a.status==="active"){
        if(!p.checkout||actor.userId!==a.payer)throw conflict("Only the purchasing owner can change this plan while checkout is enabled.");
        const sub=subscription.parse(await p.api(path));
        if(sub.customer_id!==a.customer_id||!same(p.decode(sub.items),a.requested)||sub.scheduled_change)throw conflict("Refresh the subscription first.");
        const body={items:p.items(c.purchase),proration_billing_mode:"prorated_immediately",on_payment_failure:"prevent_change"};
        const result=preview.parse(await p.api(path+"/preview","PATCH",body));
        const renewal=result.next_transaction?.details.totals.grand_total??result.recurring_transaction_details?.totals.grand_total;
        if(!renewal||!sub.current_billing_period)throw conflict("No renewal quote available.");
        const money=(n:string)=>{
          const fmt=new Intl.NumberFormat("en",{style:"currency",currency:result.currency_code,currencyDisplay:"code"});
          return fmt.format(Number(n)/10**(fmt.resolvedOptions().maximumFractionDigits??2));
        };
        const totals={now:money(result.immediate_transaction?.details.totals.grand_total??"0"),renewal:money(renewal),date:sub.current_billing_period.ends_at};
        const id=p.sign(JSON.stringify([org,actor.userId,a.subscription_id,sub.updated_at,body,totals]));
        if(c.action==="preview")return {quote:{...totals,id}};
        if(c.quote!==id)throw conflict("The price changed. Review a new quote.");
        await p.api(path,"PATCH",body);
      }else throw conflict("That action is unavailable.");
      await this.record(q,a,c.action,actor.userId,c.purchase??null);
      await q.query("update billing_accounts set next_sync=now() where org_id=$1",[org]);
      return {};
    });
  }

  // Events are wake-ups only. Never grant capacity from an event body or browser redirect.
  async receive(raw:Buffer,header:string){
    const p=this.provider;
    if(!p.verify(raw,header))throw new UbyssError(401,"Invalid Paddle signature");
    let body:unknown;
    try{body=JSON.parse(raw.toString());}catch{throw new UbyssError(400,"Invalid event");}
    const e=z.object({event_id:z.string().min(1).max(100),event_type:z.string().max(80),
      data:z.object({id:z.string().max(100),subscription_id:z.string().max(100).nullish(),transaction_id:z.string().max(100).nullish()})}).parse(body);
    const ref=e.event_type==="subscription.created"&&e.data.transaction_id?e.data.transaction_id:
      e.event_type.startsWith("subscription.")?e.data.id:e.data.subscription_id??e.data.transaction_id??e.data.id;
    await this.db.query(`insert into billing_events(event_id,kind,reference,environment,state,transaction_id) values($1,$2,$3,$4,$5,$6)
      on conflict do nothing`,[e.event_id,e.event_type,ref,p.environment,e.event_type.startsWith("adjustment.")?"review":"queued",
        e.event_type.startsWith("transaction.")?e.data.id:null]);
  }
  private async refresh(q:Queryable,a:Account){
    if(["none","canceled"].includes(a.status))return;
    const p=this.provider;
    let id=a.subscription_id, customer=a.customer_id;
    if(!id){
      const tx=transaction.parse(await p.api("/transactions/"+a.transaction_id));
      if(tx.id!==a.transaction_id||tx.custom_data.intent!==a.intent||!same(p.decode(tx.items),a.requested))throw conflict("Checkout mismatch.");
      if(tx.status==="canceled"){
        await q.query("update billing_accounts set status='none',requested=null,failures=0 where org_id=$1",[a.org_id]);
        return;
      }
      if(tx.status!=="completed"||!tx.subscription_id||!tx.customer_id){
        await q.query("update billing_accounts set next_sync=now()+interval '15 minutes',failures=0 where org_id=$1",[a.org_id]);
        return;
      }
      id=tx.subscription_id;
      customer=tx.customer_id;
    }
    const sub=subscription.parse(await p.api("/subscriptions/"+id));
    const plan=p.decode(sub.items);
    if(sub.id!==id||sub.customer_id!==customer||(!a.subscription_id&&!same(plan,a.requested)))throw conflict("Subscription mismatch.");
    const renewal=sub.current_billing_period?.ends_at??null;
    const ending=sub.scheduled_change?.action==="cancel"?sub.scheduled_change.effective_at:null;
    const week=7*86400000;
    const grace=sub.status==="past_due"?iso(a.grace)??new Date(Math.min(Date.now(),Date.parse(sub.updated_at))+week).toISOString():null;
    if(sub.status==="active"&&!renewal)throw conflict("Missing billing period.");
    const until=grace??(sub.status==="active"?new Date(Date.parse(renewal!)+week).toISOString():new Date().toISOString());
    const valid=ending&&Date.parse(ending)<Date.parse(until)?ending:until;
    const paid=Date.parse(valid)>Date.now();
    await q.query(`update billing_accounts set subscription_id=$2,customer_id=$3,requested=$4,status=$5,renewal=$6,
      ending=$7,grace=$8,valid_until=$9,failures=0,next_sync=now()+interval '1 day' where org_id=$1`,
      [a.org_id,id,customer,JSON.stringify(plan),sub.status,renewal,ending,grace,valid]);
    await q.query("update org_entitlements set code=$2,version=1,extra_seats=$3,extra_bytes=$4 where org_id=$1",
      [a.org_id,paid?plan.plan:"free",paid&&plan.plan==="team"?plan.seats-3:0,paid?plan.storage*50000000000:0]);
    if(a.status!==sub.status||!same(plan,a.requested)||iso(a.ending)!==ending||iso(a.renewal)!==renewal)
      await this.record(q,{...a,subscription_id:id},"verified",null,{plan,status:sub.status,renewal,ending,grace});
  }
  async tick(){
    const env=this.provider.environment;
    const events=await this.db.query<{event_id:string;reference:string;transaction_id:string|null}>(`update billing_events set attempts=attempts+1,due=now()+interval '2 minutes'
      where event_id in (select event_id from billing_events where state='queued' and environment=$1 and due<=now()
      order by due limit 8 for update skip locked) returning event_id,reference,transaction_id`,[env]);
    for(const e of events){
      try{
        const accounts=await this.db.query<Account>(`select * from billing_accounts where environment=$1 and
            (subscription_id=$2 or transaction_id=$2 or transaction_id=$3)`,[env,e.reference,e.transaction_id]);
          const a=accounts[0];
          if(!a||accounts.length!==1)throw conflict("Unmatched event.");
        await this.operation(a.org_id,async(q,current)=>{
          if(current.environment!==env || current.transaction_id!==a.transaction_id || current.subscription_id!==a.subscription_id)
            throw conflict("Subscription changed.");
          await this.refresh(q,current);
          await q.query("update billing_events set state='done' where event_id=$1",[e.event_id]);
        });
      }catch{
        await this.db.query(`update billing_events set state=case when attempts>=6 then 'review' else 'queued' end,
          due=now()+interval '5 seconds'*power(2,attempts) where event_id=$1`,[e.event_id]);
      }
    }
    const rows=await this.db.query<{org_id:string}>(`update billing_accounts set next_sync=now()+interval '3 minutes' where org_id in
      (select org_id from billing_accounts where environment=$1 and status not in ('none','canceled') and next_sync<=now()
       order by next_sync limit 8 for update skip locked) returning org_id`,[env]);
    for(const row of rows){
      try{
        await this.operation(row.org_id,(q,a)=>this.refresh(q,a));
      }catch{
        await this.db.query("update billing_accounts set failures=failures+1,next_sync=now()+interval '15 minutes' where org_id=$1",[row.org_id]);
      }
    }
  }
}

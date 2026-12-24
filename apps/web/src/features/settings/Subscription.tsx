import type {BillingView,Purchase} from "@ubyss/contract";
import {useMutation,useQuery,useQueryClient} from "@tanstack/react-query";
import {useEffect,useState} from "react";
import {api} from "../../lib/api";
import {Button,ErrorNote,Input} from "../../ui";

const date=(value:string)=>new Date(value).toLocaleDateString(undefined,{dateStyle:"medium"});
const options={
  plus:"1 seat · 1,000 tasks a month · 5 GB",
  team:"3 seats minimum · 5,000 tasks a month · 25 GB plus 5 GB per seat",
};
const labels:Record<string,string>={none:"Free",pending:"Awaiting payment confirmation",active:"Active",past_due:"Payment overdue",paused:"Paused",canceled:"Canceled"};

export function Subscription({org}:{org:string}){
  const client=useQueryClient();
  const result=useQuery({queryKey:["billing",org],queryFn:api.billing,refetchInterval:q=>q.state.data?.status==="pending"?5000:30000});
  const revision=JSON.stringify(result.data);
  useEffect(()=>{
    if(revision)void client.invalidateQueries({queryKey:["plan-usage",org]});
  },[client,org,revision]);
  if(result.error)return <ErrorNote error={result.error}/>;
  const data=result.data;
  return data?.enabled?<Controls key={[org,["none","pending","canceled"].includes(data.status)?"checkout":data.status,data.ending].join("/")} data={data} org={org}/>:null;
}

function Controls({data,org}:{data:BillingView;org:string}){
  const client=useQueryClient();
  const [selection,setSelection]=useState<Purchase>(data.current??{plan:"plus",seats:1,storage:0});
  const [confirm,setConfirm]=useState(false);
  const [edit,setEdit]=useState(false);
  const action=useMutation<import("@ubyss/contract").BillingResult,Error,string>({
    mutationFn:async(name:string):Promise<import('@ubyss/contract').BillingResult>=>{
      const result=await api.bill({expectedOrg:org,action:name,purchase:selection,quote:action.data?.quote?.id});
      if(["cancel","resume","change"].includes(name))await api.bill({expectedOrg:org,action:"sync"});
      return result;
    },
    onSuccess:async(_,name)=>{
      if(name==="change")setEdit(false);
      setConfirm(false);
      await Promise.all(["billing","plan-usage"].map(key=>client.invalidateQueries({queryKey:[key,org]})));
    },
  });
  const busy=action.isPending;
  const update=(value:Purchase)=>{setSelection(value);action.reset();};
  const quote=action.data?.quote;
  const free=["none","canceled"].includes(data.status);
  const active=data.status==="active";
  const pending=data.status==="pending";
  return <section className="space-y-3 text-sm" aria-label="Subscription">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="m-0 text-sm font-medium">Subscription{data.sandbox?" (sandbox)":""}</h3>
      <span role="status" className="text-ink-2">{labels[data.status]}</span>
    </div>
    {data.delayed&&<p role="alert">Subscription updates are delayed. Check again before making changes.</p>}
    {data.ending?<p>Access ends on {date(data.ending)}. Your files will stay available.</p>
      :active&&data.renewal?<p className="text-ink-2">Renews on {date(data.renewal)}.</p>:null}
    {data.grace&&<p className="text-warn-ink">Payment grace period ends on {date(data.grace)}. Free limits apply after that date.</p>}
    {!free&&data.current&&<p className="text-ink-2">{data.current.plan==="team"?"Team":"Plus"} · {data.current.seats} {data.current.seats===1?"seat":"seats"}{data.current.storage?" · "+data.current.storage*50+" GB extra":""}</p>}
    {!data.checkout&&<p className="text-muted">New checkouts are paused.</p>}
    {data.checkout&&(free||edit)&&!pending&&<fieldset disabled={busy} className="m-0 min-w-0 space-y-3 border-0 p-0">
      <legend className="sr-only">Choose a plan</legend>
      {(["plus","team"] as const).filter(plan=>plan==="plus"||data.team).map(plan=>
        <label className="flex items-center gap-3" key={plan}>
          <input type="radio" name="plan" checked={selection.plan===plan} onChange={()=>update({...selection,plan,seats:plan==="team"?3:1})}/>
          <span>{plan==="plus"?"Plus":"Team"}<span className="block text-xs text-muted">{options[plan]}</span></span>
        </label>)}
      <div className="flex flex-wrap gap-3">
        {selection.plan==="team"&&<label>Seats<Input type="number" min={3} max={500} value={selection.seats} onChange={e=>update({...selection,seats:Number(e.target.value)})}/></label>}
        {data.storage&&<label>Extra storage in 50 GB units<Input type="number" min={0} max={20} value={selection.storage} onChange={e=>update({...selection,storage:Number(e.target.value)})}/></label>}
      </div>
      {quote?<div className="space-y-2">
        <p className="tabular-nums">Due now {quote.now}. Renewal on {date(quote.date)} for {quote.renewal}.</p>
        <Button variant="primary" busy={busy} onClick={()=>action.mutate("change")}>Confirm change</Button>
      </div>:<Button busy={busy} disabled={selection.seats<(selection.plan==="team"?3:1)||selection.seats>500||selection.storage<0||selection.storage>20}
        onClick={()=>action.mutate(free?"checkout":"preview")}>{free?"Prepare checkout":"Review price"}</Button>}
      {free&&<p className="text-xs text-muted">Review the recurring price and taxes on Paddle before paying.</p>}
    </fieldset>}
    {action.data?.url&&<a className="text-accent-ink underline" href={action.data.url} target="_blank" rel="noopener noreferrer">Continue to Paddle</a>}
    {pending&&<p className="text-xs text-muted">After checkout, your limits update when Paddle confirms payment.</p>}
    {!free&&<div className="flex flex-wrap gap-2">
      {pending&&data.checkout&&data.payer&&!action.data?.url&&<Button disabled={busy} onClick={()=>action.mutate("checkout")}>Finish checkout</Button>}
      {pending&&<Button disabled={busy} onClick={()=>action.mutate("discard")}>Discard checkout</Button>}
      {active&&data.checkout&&data.payer&&!data.ending&&<Button disabled={busy} onClick={()=>{setEdit(!edit);action.reset();setConfirm(false);}}>{edit?"Close changes":"Change plan"}</Button>}
      {(active||data.status==="past_due")&&data.payer&&<Button disabled={busy} onClick={()=>action.mutate("payment")}>Update payment method</Button>}
      {(active||data.status==="past_due")&&!edit&&(!data.ending||data.payer)&&<Button disabled={busy} onClick={()=>setConfirm(!confirm)}>{confirm?"Go back":data.ending?"Keep subscription":"Cancel subscription"}</Button>}
      <Button busy={busy} onClick={()=>action.mutate("sync")}>Check payment status</Button>
    </div>}
    {confirm&&<div className="space-y-2">
      <p>{data.ending?"Turn automatic renewal back on?":"Stop renewal at the end of the paid period? Free limits will apply after that."}</p>
      <Button busy={busy} onClick={()=>action.mutate(data.ending?"resume":"cancel")}>{data.ending?"Confirm renewal":"Confirm cancellation"}</Button>
    </div>}
    <ErrorNote error={action.error}/>
  </section>;
}

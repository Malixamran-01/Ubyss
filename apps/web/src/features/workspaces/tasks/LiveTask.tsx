import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { RunDetailDto, StepDto } from "@ubyss/contract";
import { Link } from "@tanstack/react-router";
import { StepRail, Button, CloseButton, Modal, Select, StatusPill, PlainErrorText, cx } from "../../../ui";
import { money, stepLabel, clock } from "../../../lib/format";
import { useConnected, useDelta } from "../../../lib/realtime";
import { canvasWait, elapsedTime } from "./liveLabels";
import { charge, forecastTotal, transferKey } from "./liveCosts";
import { liveGraph, nodeHeight, nodeWidth } from "./liveGraph";

type Props = {
  viewerId: string;
  run: RunDetailDto;
  onClose: () => void;
  detail: (step: StepDto) => ReactNode;
  recovery: ReactNode;
};

function Elapsed({start}:{start:string}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const id=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(id);
  },[]);
  return <span>{elapsedTime(now-Date.parse(start))} elapsed</span>;
}


function StreamingLine({runId, name, fallback}:{runId:string;name:string;fallback:string}) {
  const text=useDelta(runId,name);
  return <>{text.trim().slice(-120) || fallback}</>;
}

function Costs({estimate, rows}:{estimate?:number|null;rows:StepDto[]}) {
  const {label,usd}=charge(rows);
  return <span className="grid w-full grid-cols-[auto_1fr] gap-x-1 gap-y-1 border-t border-line pt-2 text-xs text-ink-2">
    <span>Estimate</span><span className="text-right font-mono">{estimate==null?"Unknown":money(estimate)}</span>
    <span>{label}</span><span className="text-right font-mono text-ink">{usd==null?"—":money(usd)}</span>
  </span>;
}

function Connector({path,signal}:{path:ReturnType<typeof liveGraph>["paths"][number];signal:string|null}) {
  const previous=useRef(signal);
  const dot=useRef<SVGCircleElement>(null);
  const line=useRef<SVGPathElement>(null);
  useLayoutEffect(()=>{
    const changed=previous.current!==signal;
    previous.current=signal;
    if (!changed || !signal || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const curve=line.current!;
    const length=curve.getTotalLength();
    const frames=Array.from({length:33},(_,i)=>{
      const {x,y}=curve.getPointAtLength(length*i/32);
      return {transform:"translate("+x+"px,"+y+"px)",opacity:i===0||i===32?0:1};
    });
    const motion=dot.current!.animate(frames,{duration:850,easing:"cubic-bezier(0.22,1,0.36,1)"});
    return ()=>motion.cancel();
  },[signal,path.d]);
  return <g stroke="currentColor" strokeWidth={1.5}
    className={path.taken===false?"text-muted opacity-40":path.taken?"text-accent-ink":"text-muted"}>
    <path ref={line} d={path.d} strokeDasharray={path.taken===false?"4 4":undefined}/>
    <path d={path.arrow}/>
    <circle ref={dot} r={4} opacity={0} fill="currentColor" stroke="none"/>
  </g>;
}

export function LiveTask({viewerId,run,onClose,detail,recovery}: Props) {
  const connected=useConnected();
  const view=useRef<HTMLDivElement>(null);
  const drag=useRef<{x:number;y:number;id:number} | null>(null);
  const [size,setSize]=useState({w:0,h:0});
  const vertical=size.w>0 && size.w<540;
  const graph=useMemo(()=>liveGraph(run,vertical),[run.graph,run.steps,vertical]);
  const total=forecastTotal([...graph.nodes.values()]);
  const approximate=run.steps.some(s=>s.costSource==="estimated") || total.missing>0;
  const done=["succeeded","cancelled","failed"].includes(run.status);
  const events=run.steps.flatMap(s=>[...(s.startedAt?[{at:s.startedAt,name:s.key,action:"started"}]:[]),
    ...(s.finishedAt?[{at:s.finishedAt,name:s.key,action:s.status}]:[])])
    .sort((a,b)=>a.at.localeCompare(b.at)).slice(-3);
  const [zoom,setZoom]=useState(1);
  const [follow,setFollow]=useState(true);
  const [selection,setSelection]=useState<string>();
  const [attempt,setAttempt]=useState<string>();
  const failure=run.status==="failed" ? graph.ordered.slice().reverse().find(k=>graph.current.get(k)?.status==="failed") : undefined;
  const focus=failure ?? (run.currentStep && graph.active.includes(run.currentStep) ? run.currentStep : graph.focus);
  const key=follow || !selection || !graph.nodes.has(selection) ? focus : selection;
  const history=graph.history.get(key ?? "") ?? [];
  const step=history.find(s=>s.id===attempt) ?? graph.current.get(key ?? "");
  const pos=graph.positions.get(key ?? "");
  const insetX=Math.max(0,(size.w-graph.width*zoom)/2);
  const insetY=Math.max(0,(size.h-graph.height*zoom)/2);
  const center=useRef<{x:number;y:number} | null>(null);
  const select=(k:string)=>{
    setSelection(k);
    setAttempt(undefined);
    setFollow(false);
  };
  useLayoutEffect(()=>{
    const el=view.current!;
    const observer=new ResizeObserver(()=>setSize({w:el.clientWidth,h:el.clientHeight}));
    observer.observe(el);
    return ()=>observer.disconnect();
  },[]);
  const x=pos?.x, y=pos?.y;
  useLayoutEffect(()=>{
    const el=view.current!;
    const target=center.current;
    center.current=null;
    if (!target && (!follow || x===undefined || y===undefined)) return;
    el.scrollTo({
      left:insetX+(target?.x ?? (x ?? 0)+nodeWidth/2)*zoom-size.w/2,
      top:insetY+(target?.y ?? (y ?? 0)+nodeHeight/2)*zoom-size.h/2,
      behavior:!target && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant"
    });
  },[follow,x,y,size,zoom,insetX,insetY]);
  function manual(){
    if(follow && key) select(key);
  }
  function scale(next:number,fit=false){
    const el=view.current!;
    manual();
    const value=Math.max(.05,Math.min(2,next));
    if(value===zoom) return;
    center.current=fit ? {x:graph.width/2,y:graph.height/2} :
      {x:(el.scrollLeft+size.w/2-insetX)/zoom,y:(el.scrollTop+size.h/2-insetY)/zoom};
    setZoom(value);
  }
  function jump(name:string){
    select(name);
    const point=graph.positions.get(name);
    if(point) view.current?.scrollTo({
      left:insetX+(point.x+nodeWidth/2)*zoom-size.w/2,
      top:insetY+(point.y+nodeHeight/2)*zoom-size.h/2
    });
  }
  const incoming=graph.incoming.get(key ?? "") ?? [];
  return <Modal open onClose={onClose} label="Task map" width={1440} height={960}>
    <header className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 border-b border-line px-4 py-3 sm:flex">
      <h2 className="m-0 min-w-0 flex-1 truncate text-base font-medium" title={run.title}>{run.title}</h2>
      <div className="row-start-2 flex min-w-0 items-center gap-3 sm:max-w-[50%] [&>span:first-child]:min-w-0 [&>span:first-child]:shrink [&>span:first-child]:whitespace-normal [overflow-wrap:anywhere]">
        <StatusPill status={run.status} label={canvasWait(run,viewerId)}/>
        <span className="hidden lg:block"><StepRail segs={graph.ordered.map(k=>{
          const state=graph.current.get(k)?.status;
          return state==="waiting"?"wait":state==="running"?"run":state==="failed"?"fail":
            state==="succeeded"||state==="not_taken"||state==="skipped"?"done":"todo";
        })}/></span>
      </div>
      <CloseButton label="Close task map" onClick={onClose}/>
    </header>
    <div aria-label="Run costs" role="group" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line px-4 py-2 text-xs text-ink-2">
      <span className="min-w-0 flex-auto truncate text-ink sm:flex-1" aria-live="polite">
        {done ? run.status==="succeeded"?"All steps finished":focus?stepLabel(focus):"Task ended"
          : graph.active.length ? graph.active.map(k=>stepLabel(k)).join(" · ") : "Queued"}
        {focus && !done && graph.paths.some(e=>e.from===focus && e.taken!==false) &&
          <span className="ml-3 text-muted">Next · {graph.paths.filter(e=>e.from===focus && e.taken!==false).map(e=>stepLabel(e.to)).join(", ")}</span>}
      </span>
      <span title={total.missing+" steps without a price"}>Estimate <span className="font-mono">{total.usd==null || (!total.usd && total.missing)?"Unknown":money(total.usd)+(total.missing?" + unknown":"")}</span></span>
      <span>{approximate?"Recorded":done?"Actual":"So far"} <span className="font-mono text-ink">{money(run.costUsd)}</span></span>
      <span className="hidden font-mono sm:inline">{run.finishedAt?elapsedTime(Date.parse(run.finishedAt)-Date.parse(run.createdAt)):<Elapsed start={run.createdAt}/>}</span>
    </div>
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line p-2">
          <Button size="sm" aria-label="Zoom out" disabled={zoom<=.05} onClick={()=>scale(zoom/1.2)}>−</Button>
          <button className="w-12 font-mono text-xs text-ink-2" aria-label="Reset zoom" onClick={()=>scale(1)}>{Math.round(zoom*100)}%</button>
          <Button size="sm" aria-label="Zoom in" disabled={zoom>=2} onClick={()=>scale(zoom*1.2)}>+</Button>
          <Button size="sm" onClick={()=>scale(Math.min(1,size.w/graph.width,size.h/graph.height),true)}>Fit</Button>
          <Button size="sm" className="ml-auto" aria-pressed={follow} onClick={()=>{
            if (follow) manual();
            else {setAttempt(undefined);setFollow(true);setZoom(1)}
          }}>{follow?"Following":"Follow"}</Button>
        </div>
        <div ref={view} aria-label="Workflow canvas" role="region" tabIndex={0}
          className="min-h-0 flex-1 cursor-grab overflow-auto overscroll-contain bg-sunken select-none active:cursor-grabbing"
          onWheel={manual} onTouchStart={manual}
          onKeyDown={e=>{if(e.key.startsWith("Arrow") || e.key.startsWith("Page")) manual()}}
          onPointerDown={e=>{
            if(e.pointerType==="touch" || e.button!==0 || (e.target as Element).closest("button")) return;
            const el=e.currentTarget;
            manual();
            el.setPointerCapture(e.pointerId);
            drag.current={id:e.pointerId,x:e.clientX+el.scrollLeft,y:e.clientY+el.scrollTop};
          }}
          onPointerMove={e=>{
            const d=drag.current;
            if(d?.id===e.pointerId)e.currentTarget.scrollTo(d.x-e.clientX,d.y-e.clientY);
          }}
          onLostPointerCapture={()=>{drag.current=null}}>
          <div className="relative overflow-hidden" style={{width:graph.width*zoom,height:graph.height*zoom,marginLeft:insetX,marginTop:insetY}}>
            <div className="absolute origin-top-left" style={{width:graph.width,height:graph.height,transform:"scale("+zoom+")"}}>
              <svg aria-hidden className="absolute inset-0 size-full" fill="none">
                {graph.paths.map((p,i)=><Connector key={i} path={p} signal={transferKey(p.taken,graph.current.get(p.to))}/>)}
              </svg>
              {graph.ordered.map(k=>{
                const point=graph.positions.get(k)!;
                const row=graph.current.get(k);
                const state=row?.status ?? "pending";
                const blocker=graph.incoming.get(k)?.find(e=>e.taken!==false && !["skipped","succeeded"].includes(graph.current.get(e.from)?.status??""));
                return <button key={k} type="button" aria-pressed={k===key} title={stepLabel(k)}
                  onClick={()=>select(k)}
                  className={cx("absolute flex flex-col justify-center gap-1 rounded-xl border px-4 text-left text-sm transition-colors",
                    k===key?"border-accent-ink bg-selected":"border-line-strong bg-surface hover:bg-raised")}
                  style={{left:point.x,top:point.y,width:nodeWidth,height:nodeHeight}}>
                  <span className="w-full truncate font-medium">{stepLabel(k)}</span>
                  <span className="w-full truncate text-xs text-ink-2">{row?.nodeLabel?.split(" · ").filter((_,i,a)=>i===0||i===a.length-1).join(" · ") || stepLabel(graph.nodes.get(k)!.kind)}</span>
                  <span className="flex w-full items-center justify-between gap-1 text-xs">
                    <StatusPill status={state} label={state==="pending"?"Queued":state==="waiting"?"Waiting":undefined}/>
                  </span>
                  <span className="w-full truncate text-xs text-ink-2">
                    {state==="running"?<StreamingLine runId={run.id} name={k} fallback={row?.progress?.at(-1)||"Working"}/>:
                      state==="pending" ? (blocker ? "Needs "+stepLabel(blocker.from) : "Queued to start"):
                      state==="waiting"?canvasWait(run,viewerId)??"Waiting for a response":
                      row?.files?.[0]?.name || row?.output?.slice(0,120) || row?.progress?.at(-1) || "—"}
                  </span>
                  <Costs estimate={graph.nodes.get(k)?.estimateUsd} rows={graph.history.get(k)??[]}/>
                </button>
              })}
            </div>
          </div>
        </div>
      </div>
      <aside key={step?.id ?? key} aria-label="Step inspector" className="h-[45%] shrink-0 overflow-y-auto overscroll-contain border-t border-line p-4 md:h-auto md:w-[38%] md:max-w-[440px] md:min-w-80 md:border-t-0 md:border-l">
        <div className="flex flex-col gap-4 text-[13px]">
          <div aria-live="polite" className="text-xs text-ink-2">
            {connected ? null : "Reconnecting · "}
            {run.stepsDone} of {run.stepsTotal} steps complete
            {graph.active.length>1 && <span> · {graph.active.length} active</span>}
          </div>
          {key && <div className="flex flex-col gap-2">
            <span className="text-base font-medium">{stepLabel(key)}</span>
            <Costs estimate={graph.nodes.get(key)?.estimateUsd} rows={history}/>
            {history.length>1 && <span className="text-xs text-muted">Cost across all attempts</span>}
          </div>}
          {run.prunedAt && <span className="text-muted">Contents removed by retention</span>}
          {run.error && run.error!==step?.error && <PlainErrorText raw={run.error} compact/>}
          {recovery}
          {history.length>1 && <Select aria-label="Attempt history" value={step?.id} onChange={e=>{select(key!);setAttempt(e.target.value)}}>
            {history.map(s=><option key={s.id} value={s.id}>Attempt {s.attempt} · round {s.round} · {s.status} · {money(s.costUsd)}</option>)}
          </Select>}
          {step && <div className="flex flex-wrap gap-2 font-mono text-xs text-muted">
            {step.startedAt && <span>Started {clock(step.startedAt)}</span>}
            {step.startedAt && (step.status==="running" || step.status==="waiting") && <Elapsed start={step.startedAt}/>}
            {step.latencyMs!=null && <span>{step.latencyMs} ms</span>}
            {history.length>1 && <span>This attempt {money(step.costUsd)}</span>}
          </div>}
          <details className="border-y border-line py-3">
            <summary className="cursor-pointer text-ink-2">Brief and upstream results</summary>
            {Object.entries(run.brief).map(([name,value])=><div className="mt-3" key={name}><span className="text-muted">{stepLabel(name)}</span><div className="whitespace-pre-wrap break-words">{value}</div></div>)}
            {step && history[0]!==step && <span className="text-muted">Showing the latest upstream results</span>}
            {incoming.map((edge,i)=><div key={i} className="mt-3">
              <button className="text-accent-ink" onClick={()=>{
                jump(edge.from);
              }}>{stepLabel(edge.from)}</button>
              {edge.taken===false?" · Not taken":edge.type!=="always"?" · "+edge.type:null}
              {edge.taken!==false && <div className="line-clamp-4 break-words">{graph.current.get(edge.from)?.output}</div>}
            </div>)}
          </details>
          {step?.children?.map(child=><Link key={child.id} to={`/workspaces/${child.workspaceId}/tasks/${child.id}`}
            onClick={onClose} className="flex items-center justify-between gap-2 text-accent-ink">
            <span className="truncate">{child.title}</span><StatusPill status={child.status} label={child.status==="waiting"?"Waiting":undefined}/>
          </Link>)}
          {step ? detail(step) : <span>{key ? stepLabel(key)+" · Not started" : "No steps recorded"}</span>}
        </div>
      </aside>
    </div>
    {events.length>0 && <footer className="hidden shrink-0 items-center gap-4 overflow-x-auto border-t border-line px-4 py-3 text-xs whitespace-nowrap md:flex">
      <span className="text-ink-2">Run history</span>
      {events.map((event,i)=><button key={i} className="hover:underline" onClick={()=>jump(event.name)}>
        <span className="mr-2 font-mono text-muted">{clock(event.at)}</span>{stepLabel(event.name)} · {stepLabel(event.action)}
      </button>)}
    </footer>}
  </Modal>
}

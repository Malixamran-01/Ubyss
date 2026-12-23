import type { RunDetailDto, StepDto } from "@ubyss/contract";

export const nodeWidth = 208, nodeHeight = 176;

export function liveGraph(run: Pick<RunDetailDto, "graph" | "steps">, vertical=false) {
  const nodes = new Map((run.graph?.nodes ?? []).map(n => [n.key, n]));
  const history = new Map<string, StepDto[]>();
  for (const step of run.steps) {
    if (!nodes.has(step.key)) nodes.set(step.key, {key: step.key, kind:step.kind});
    const list = history.get(step.key) ?? [];
    list.push(step);
    history.set(step.key, list);
  }
  const current = new Map<string, StepDto>();
  for (const [key, attempts] of history) {
    attempts.sort((a,b) => b.attempt-a.attempt || b.round-a.round);
    const step = attempts.find(a => a.status !== "superseded") ?? attempts[0];
    if (step) current.set(key,step);
  }
  const edges = run.graph?.edges ?? [];
  const incoming = new Map<string, typeof edges>();
  for (const edge of edges) {
    const group = incoming.get(edge.to) ?? [];
    group.push(edge);
    incoming.set(edge.to,group);
  }
  // Rank by dependency depth, independent of event order or the branch currently executing.
  const ranks = new Map<string,number>();
  function rank(key:string):number {
    const cached = ranks.get(key);
    if (cached !== undefined) return cached;
    ranks.set(key,0);
    let depth = 0;
    for (const e of incoming.get(key) ?? []) depth = Math.max(depth,rank(e.from)+1);
    ranks.set(key,depth);
    return depth;
  }
  const levels:string[][] = [];
  for (const key of nodes.keys()) (levels[rank(key)] ??= []).push(key);
  const across = Math.max(1,...levels.map(row=>row.length));
  const width = vertical ? across*232+32 : levels.length*272;
  const height = vertical ? levels.length*240 : across*200+32;
  const positions = new Map<string,{x:number;y:number}>();
  levels.forEach((row,i)=>row.forEach((key,j)=>positions.set(key,vertical ? {
    x:(width-row.length*232)/2+j*232+12, y:i*240+32
  } : {
    x:i*272+32, y:(height-row.length*200)/2+j*200+12
  })));
  const paths = edges.flatMap(e=>{
    const a=positions.get(e.from), b=positions.get(e.to);
    if (!a || !b) return [];
    const x=vertical?a.x+nodeWidth/2:a.x+nodeWidth;
    const y=vertical?a.y+nodeHeight:a.y+nodeHeight/2;
    const end=vertical?b.x+nodeWidth/2:b.x;
    const bottom=vertical?b.y:b.y+nodeHeight/2;
    const d=vertical
      ? bottom-y!==64 ? "M"+x+" "+y+" v20 H12 V"+(bottom-20)+" H"+end+" V"+bottom
        : "M"+x+" "+y+" C"+x+" "+(y+40)+" "+end+" "+(bottom-40)+" "+end+" "+bottom
      : end-x!==64 ? "M"+x+" "+y+" h20 V12 H"+(end-20)+" V"+bottom+" H"+end
        : "M"+x+" "+y+" C"+(x+40)+" "+y+" "+(end-40)+" "+bottom+" "+end+" "+bottom;
    const arrow=vertical ? "M"+(end-5)+" "+(bottom-7)+" l5 5 5 -5" : "M"+(end-7)+" "+(bottom-5)+" l5 5 -5 5";
    const src=current.get(e.from);
    const simple=e.type==="always" && src && src.kind!=="branch" && src.kind!=="classify";
    const taken=simple ? (src.status==="succeeded" || src.status==="skipped" ? true :
      src.status==="failed" || src.status==="not_taken" ? false : null) : e.taken;
    return [{...e,taken,d,arrow}];
  });
  const ordered=levels.flat();
  const active=ordered.filter(k=>["waiting","running"].includes(current.get(k)?.status ?? ""));
  const focus=active.find(k=>current.get(k)?.status==="waiting") ?? active[0]
    ?? ordered.find(k=>current.get(k)?.status==="pending")
    ?? ordered.slice().reverse().find(k=>current.get(k)?.status==="succeeded") ?? ordered[0];
  return {nodes,current,history,positions,paths,width,height,incoming,focus,active,ordered};
}

import type { StepDto } from "@ubyss/contract";

export function charge(rows: StepDto[]) {
  const state = rows[0]?.status;
  const pending = !state || state === "pending" || state === "running" || state === "waiting";
  const approximate = rows.some(row => row.costSource === "estimated");
  const cost = rows.reduce((sum, row) => sum + row.costUsd, 0);
  const unknown = rows.some(row => row.status === "succeeded" && !row.costSource && !row.costUsd &&
    ["role","agent","classify","assistant","automation","vectors"].includes(row.kind));
  return {
    label: approximate || unknown ? "Recorded" : pending ? "So far" : "Actual",
    usd: !cost && (unknown || pending && !rows.some(row => row.costSource)) ? null : cost
  };
}

export function forecastTotal(nodes: {estimateUsd?:number|null}[]) {
  let missing = 0, sum = 0;
  for (const node of nodes) {
    if (node.estimateUsd == null) missing++;
    else sum += node.estimateUsd;
  }
  return { missing, usd: missing === nodes.length ? null : sum };
}

// Identity remains stable across stream chunks, refetches and completion.
export function transferKey(taken:boolean|null, target?:StepDto) {
  return taken && target && !["pending","not_taken","skipped","superseded"].includes(target.status)
    ? target.id : null;
}

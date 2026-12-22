import { needKey, renameStep, stepSchema, type Need, type Step, type WorkflowDefinition } from "@ubyss/contract";
import { needFrom, type Draft } from "./graph";

/**
 * Steps on the clipboard (MVP item 24): plain JSON any editor can read, versioned so an older one is recognised.
 * Pins never travel; roles are named by key, and a role this workspace lacks shows as a problem to fix.
 */
interface StepsClip {
  ubyss: "steps@1";
  steps: Step[];
  layout: Record<string, { x: number; y: number }>;
}

/** The chosen steps as clipboard text. Their connectors to steps left behind are kept, and dropped on paste. */
export function copySteps(draft: Draft, keys: string[]): string {
  const chosen = draft.workflow.steps.filter((s) => keys.includes(s.key));
  const clip: StepsClip = {
    ubyss: "steps@1",
    steps: chosen,
    layout: Object.fromEntries(chosen.flatMap((s) => (draft.workflow.layout[s.key] ? [[s.key, draft.workflow.layout[s.key]!]] : []))),
  };
  return JSON.stringify(clip, null, 2);
}

/**
 * Paste steps from clipboard text: keys already taken get a number (and every reference to them follows), steps
 * whose connectors pointed outside the copy start after `after` (or the brief), and they land beside it.
 */
export function pasteSteps(draft: Draft, text: string, after: string | null, shift?: { x: number; y: number }): { draft: Draft; keys: string[] } | { error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: "The clipboard holds no steps" };
  }
  const raw = data && typeof data === "object" && (data as { ubyss?: unknown }).ubyss === "steps@1" ? (data as StepsClip) : null;
  if (!raw || !Array.isArray(raw.steps) || !raw.steps.length) return { error: "The clipboard holds no steps" };
  const steps: Step[] = [];
  for (const s of raw.steps.slice(0, 100)) {
    const parsed = stepSchema.safeParse(s);
    if (!parsed.success) return { error: "The copied steps are from a newer or broken workflow" };
    steps.push(parsed.data);
  }
  // Give each pasted step a key free in both the workflow and the copy, then follow the renames inside the copy.
  let copy: WorkflowDefinition = { version: 1, steps };
  const used = new Set([...draft.workflow.steps, ...steps].map((s) => s.key));
  const renames = new Map<string, string>();
  for (const s of steps) {
    if (!draft.workflow.steps.some((d) => d.key === s.key)) continue;
    let n = 2;
    while (used.has(`${s.key}_${n}`)) n++;
    renames.set(s.key, `${s.key}_${n}`);
    used.add(`${s.key}_${n}`);
  }
  for (const [from, to] of renames) copy = renameStep(copy, from, to);
  const inside = new Set(copy.steps.map((s) => s.key));
  const pasted = copy.steps.map((s): Step => {
    const needs = (s.needs ?? []).filter((n: Need) => inside.has(needKey(n)));
    const roots = needs.length ? needs : after ? [needFrom(draft.workflow, after)] : [];
    const loop = s.loop && inside.has(s.loop.to) ? s.loop : undefined;
    const { loop: _l, ...rest } = s;
    const base = { ...rest, needs: roots, ...(loop ? { loop } : {}) } as Step;
    return base.kind === "approval" ? { ...base, revises: base.revises.filter((r) => inside.has(r)) } : base;
  });
  // Place the copy beside the step it follows, keeping its own shape.
  const orig = Object.entries(raw.layout ?? {});
  const minX = Math.min(...orig.map(([, p]) => p.x), Infinity);
  const minY = Math.min(...orig.map(([, p]) => p.y), Infinity);
  const anchor = after ? draft.workflow.layout[after] : undefined;
  // With a shift, the copy keeps its place moved by that much (duplicating a selection below itself).
  const ox = shift ? shift.x : (anchor ? anchor.x + 320 : 80) - (Number.isFinite(minX) ? minX : 0);
  const oy = shift ? shift.y : (anchor ? anchor.y + 40 : 80) - (Number.isFinite(minY) ? minY : 0);
  const layout = { ...draft.workflow.layout };
  pasted.forEach((s, i) => {
    const from = [...renames.entries()].find(([, to]) => to === s.key)?.[0] ?? s.key;
    const p = raw.layout?.[from];
    layout[s.key] = p ? { x: p.x + ox, y: p.y + oy } : { x: (anchor?.x ?? 80) + 320, y: (anchor?.y ?? 80) + i * 140 };
  });
  return { draft: { ...draft, workflow: { ...draft.workflow, steps: [...draft.workflow.steps, ...pasted], layout } }, keys: pasted.map((s) => s.key) };
}

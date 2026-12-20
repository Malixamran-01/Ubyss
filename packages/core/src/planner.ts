import { eligibleReviewer } from "./quality";
import type { Evidence } from "./calibration";
import type { Effort, ModelInfo, PlanChoiceDto, PlanDto, PlanStepDto, Step } from "@ubyss/contract";
import { effectiveMaxTokens, TOKENS_PER_WORD } from "./budget";

/** Budgeted selection uses step-specific outcomes and a bounded cost/reliability frontier. */

export const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

/**
 * Rough output growth with effort, for models that think, relative to "medium". Thinking tokens are
 * billed as output, so effort moves cost mostly through output. A step's own history beats this.
 */
const EFFORT_OUTPUT: Record<Effort, number> = { low: 0.6, medium: 1, high: 1.6, xhigh: 2.4, max: 3.4 };

export interface PlanModel {
  connectionId: string;
  connectionName: string;
  info: ModelInfo;
}

export interface PlanRole {
  key: string;
  name: string;
  connectionId: string | null;
  model: string | null;
  effort: Effort | null;
  instructions: string;
}

export interface StepHistory {
  /** Median tokens in and out of this step's last successful runs. */
  inputTokens: number | null;
  outputTokens: number | null;
  /** Attempts and successes of this step, by connection and model ("conn:model"). */
  outcomes: Map<string, { tries: number; ok: number; reviews?: Evidence[] }>;
}

export interface PlanInput {
  steps: Step[];
  roles: Map<string, PlanRole>;
  /** Every model this task may use, from connections with a model port. */
  models: PlanModel[];
  history: Map<string, StepHistory>;
  briefChars: number;
  /** Cost of steps the plan does not move: tools, external calls, files. */
  fixedUsd: number;
  unpriced: number;
  limitUsd: number;
  budgetUsd?: number | null;
  /** One effort for every step whose model thinks. */
  effort?: Effort | null;
  /** Steps to keep on their role's model for this task. */
  keep?: string[];
  pricesCheckedAt: string | null;
}

type ModelStep = Extract<Step, { kind: "role" | "classify" }>;

const isModelStep = (s: Step): s is ModelStep => s.kind === "role" || s.kind === "classify";
const isMedia = (s: ModelStep) => s.kind === "role" && (s.output === "image" || s.output === "video" || s.output === "audio");
const id = (connectionId: string, model: string) => `${connectionId}:${model}`;
/** What one attached file is counted as, in input tokens, before the task has it. */
export const ATTACH_TOKENS = 1_600;

const thinks = (info: ModelInfo | undefined, effort: Effort | null) => !!info?.supports?.reasoning || effort !== null;

function price(info: ModelInfo | undefined, inTok: number, outTok: number): number | null {
  const p = info?.pricing;
  if (!p) return null;
  return (inTok * p.inputPerMTok + outTok * p.outputPerMTok) / 1_000_000;
}

interface Slot {
  step: ModelStep;
  role: PlanRole;
  basis: "history" | "prompt";
  inputTokens: number;
  /** Output at the role's own effort. */
  baseOutput: number;
  baseEffort: Effort | null;
  maxTokens: number;
  usual: PlanChoiceDto;
  chosen: PlanChoiceDto;
  kept: PlanStepDto["kept"];
  /** Eligible alternatives, including upgrades supported by recent outcomes. */
  alternatives: PlanChoiceDto[];
}

function pareto<T extends { cost: number; score: number }>(states: T[], limit: number): T[] {
  states.sort((a, b) => a.cost - b.cost || b.score - a.score);
  const kept: T[] = [];
  for (const state of states) {
    if (!kept.length || state.score > kept[kept.length - 1]!.score + 1e-12) kept.push(state);
  }
  if (kept.length <= limit) return kept;
  return Array.from({ length: limit }, (_, i) => kept[Math.round(i * (kept.length - 1) / (limit - 1))]!);
}

export function plan(input: PlanInput): PlanDto {
  const limit = input.limitUsd;
  const budget = input.budgetUsd === undefined || input.budgetUsd === null ? null : Math.min(Math.max(0, input.budgetUsd), limit);
  const keep = new Set(input.keep ?? []);
  const byId = new Map(input.models.map((m) => [id(m.connectionId, m.info.id), m]));
  // Bound preview work to one pass over each connection's catalog, even for large workflows.
  const paidReviewers = new Map<string, Set<string>>();
  const freeReviewers = new Map<string, Set<string>>();
  for (const {connectionId, info} of input.models) {
    const p = info.pricing;
    if (!p || !eligibleReviewer(info, 0)) continue;
    const paid = p.inputPerMTok || p.outputPerMTok || p.cacheWritePerMTok;
    // A free reviewer can remove the entire allowance only if it fits any permitted review.
    if (!paid && !eligibleReviewer(info, 16000)) continue;
    const pool = paid ? paidReviewers : freeReviewers;
    if (!pool.has(connectionId)) pool.set(connectionId, new Set());
    pool.get(connectionId)!.add(info.id);
  }
  const outputs = new Map<string, number>();
  const slots: Slot[] = [];
  let unpriced = input.unpriced;

  const choice = (slot: Pick<Slot, "inputTokens" | "baseOutput" | "baseEffort" | "maxTokens" | "step">, m: PlanModel | undefined, connectionId: string, model: string, effort: Effort | null): PlanChoiceDto => {
    const scale = thinks(m?.info, effort) ? EFFORT_OUTPUT[effort ?? "medium"] / EFFORT_OUTPUT[slot.baseEffort ?? "medium"] : 1;
    const cap = Math.min(slot.maxTokens, m?.info.maxOutputTokens ?? Infinity);
    const outputTokens = Math.max(1, Math.min(cap, Math.round(slot.baseOutput * scale)));
    const usd = slot.step.pricePerCallUsd ?? price(m?.info, slot.inputTokens, outputTokens);
    const judge = slot.step.kind === "role" && !isMedia(slot.step) ? slot.step.qualityJudge : undefined;
    const paidPool = paidReviewers.get(connectionId);
    const freePool = freeReviewers.get(connectionId);
    const independent = (pool?: Set<string>) => !!pool && pool.size > Number(pool.has(model));
    const paid = judge === "auto" ? independent(paidPool) && !independent(freePool)
      : judge && judge !== model && paidPool?.has(judge);
    const allowance = paid && usd !== null ? Math.min(0.001, usd * 0.05) : 0;
    return {
      connectionId,
      connectionName: m?.connectionName ?? "",
      model,
      effort,
      maxTokens: cap,
      inputTokens: slot.inputTokens,
      outputTokens,
      usd: usd === null ? null : usd + allowance,
      ...(allowance ? { reviewAllowanceUsd: allowance } : {}),
    };
  };

  for (const step of input.steps) {
    if (step.disabled || !isModelStep(step)) continue;
    const role = input.roles.get(step.role);
    if (!role?.connectionId || !role.model) {
      if (!step.optional) unpriced++;
      continue;
    }
    const h = input.history.get(step.key);
    const maxTokens = step.kind === "role" ? effectiveMaxTokens(step) : step.maxTokens;
    // Without history: the prompt as written, the brief, and what earlier steps it quotes are expected to say.
    const text = step.kind === "classify" ? step.value + " ".repeat(200 * step.categories.length) : step.prompt;
    const quoted = [...text.matchAll(/steps\.([\w-]+)\.output/g)].reduce((sum, m) => sum + (outputs.get(m[1]!) ?? 0), 0);
    // Each attached file counts as an image of about 1,600 tokens (a 1,092 px square on Claude; OpenAI's tiles
    // land close): the files do not exist yet when a task is planned.
    const attached = step.kind === "role" ? (step.attach?.length ?? 0) * ATTACH_TOKENS : 0;
    const promptTokens = Math.ceil((text.length + role.instructions.length + input.briefChars) / 4) + quoted + attached;
    const targetTokens = step.kind === "role" && step.targetWords ? Math.ceil(step.targetWords * TOKENS_PER_WORD) : null;
    const guessOut = step.kind === "classify" ? Math.min(16, maxTokens) : (targetTokens ?? Math.round(maxTokens * 0.35));
    const basis = h?.outputTokens ? "history" : "prompt";
    const inputTokens = h?.inputTokens ?? promptTokens;
    const baseOutput = Math.min(maxTokens, h?.outputTokens ?? guessOut);
    outputs.set(step.key, baseOutput);

    const own = byId.get(id(role.connectionId, role.model));
    const base = { step, inputTokens, baseOutput, baseEffort: role.effort, maxTokens };
    const usual = choice(base, own, role.connectionId, role.model, role.effort);
    if (!own) usual.connectionName = "";
    if (step.pricePerCallUsd === undefined && step.kind === "role" && isMedia(step)) {
      const rates = own?.info.mediaPricing;
      usual.usd = step.output === "image" ? rates?.perImageUsd ?? null
        : step.output === "video" && rates?.perSecondUsd !== undefined ? rates.perSecondUsd * (step.media?.seconds ?? 8)
        : step.output === "audio" && rates?.perMCharsUsd !== undefined ? rates.perMCharsUsd * text.length / 1e6 : null;
    }
    if (usual.usd === null) unpriced++;
    const ownEffort = input.effort && thinks(own?.info, role.effort) ? input.effort : role.effort;
    const kept: Slot["kept"] = isMedia(step) ? "media" : step.kind === "role" && step.keepModel ? "workflow" : keep.has(step.key) ? "task" : null;

    const chosen = kept || step.pricePerCallUsd !== undefined ? usual : choice(base, own, role.connectionId, role.model, ownEffort);

    // Models that could take the step instead: priced, write text, fit the prompt and the answer, not failing here.
    const alternatives: PlanChoiceDto[] = [];
    if (!kept && step.pricePerCallUsd === undefined && chosen.usd !== null) {
      for (const m of input.models) {
        if (m.connectionId === role.connectionId && m.info.id === role.model) continue;
        if (!m.info.pricing || (m.info.makes && !m.info.makes.includes("text"))) continue;
        if (m.info.maxOutputTokens && m.info.maxOutputTokens < baseOutput) continue;
        if (m.info.contextTokens && m.info.contextTokens < inputTokens + baseOutput) continue;
        if (step.kind === "role" && step.output === "json" && m.info.supports?.json === false) continue;
        // A step that attaches files only moves to a model that is known to read images.
        if (step.kind === "role" && step.attach?.length && m.info.supports?.vision !== true) continue;
        const seen = h?.outcomes.get(id(m.connectionId, m.info.id));
        if (seen && seen.tries >= 3 && seen.ok / seen.tries < 0.5) continue;
        const c = choice(base, m, m.connectionId, m.info.id, thinks(m.info, null) ? ownEffort : null);
        // Spending extra requires a track record, even if the default has failed.
        if (c.usd !== null && (c.usd < chosen.usd || (seen && seen.tries >= 3))) alternatives.push(c);
      }
      alternatives.sort((a, b) => b.usd! - a.usd!);
    }
    slots.push({
      step,
      role,
      basis,
      inputTokens,
      baseOutput,
      baseEffort: role.effort,
      maxTokens,
      usual,
      chosen,
      kept: kept ?? (alternatives.length === 0 && !thinks(own?.info, role.effort) ? "none" : null),
      alternatives,
    });
  }

  const sum = (pick: (s: Slot) => PlanChoiceDto) => input.fixedUsd + slots.reduce((t, s) => t + (pick(s).usd ?? 0), 0);
  const usualUsd = sum((s) => s.usual);

  // Compare complete plans, retaining only combinations that improve on every cheaper one.
  // Keep the cheapest endpoint even when pruning, so the reported floor stays attainable.
  type State = { cost: number; score: number; pick: PlanChoiceDto; prev?: State };
  let frontier: State[] = [];
  let floorUsd = input.fixedUsd;
  for (const s of slots) {
    const outcomes = input.history.get(s.step.key)?.outcomes;
    const measure = (c: PlanChoiceDto) => {
      const record = outcomes?.get(id(c.connectionId, c.model));
      if (record) c.performance = { successes: record.ok, attempts: record.tries };
      // Four successes and one failure as a prior. One lucky run shouldn't dominate.
      const reliability = ((record?.ok ?? 0) + 4) / ((record?.tries ?? 0) + 5);
      const judge = s.step.kind === "role" ? s.step.qualityJudge : undefined;
      if (!record?.reviews?.length) return reliability;
      const reviews = record.reviews.filter(r => r.human || judge === "auto" || r.judge === judge);
      if (!reviews.length) return reliability;
      const average = (key: "requirements" | "grounding" | "creativity") => {
        const values = reviews.map(r => r[key]).filter(v => v !== null);
        return values.length ? Math.round(values.reduce((a,b) => a+b, 0) / values.length) : null;
      };
      c.quality = { judge: judge ?? "human", samples: reviews.length, humanSamples: reviews.filter(r => r.human).length, requirements: average("requirements")!,
        grounding: average("grounding"), creativity: average("creativity") };
      // Three prior observations damp noisy small samples. Missing dimensions contribute no evidence.
      const delta = reviews.reduce((sum, r) => sum + 0.5 * (r.requirements - 75)
        + 0.35 * ((r.grounding ?? 75) - 75) + 0.15 * ((r.creativity ?? 75) - 75), 0);
      return reliability + delta / (100 * (reviews.length + 3));
    };
    measure(s.usual);
    const options: State[] = [];
    for (const c of [s.chosen, ...s.alternatives]) {
      const reliability = measure(c);
      const model = byId.get(id(c.connectionId, c.model));
      const level = c.effort ? EFFORTS.indexOf(c.effort) : 0;
      const reductions = !s.kept && s.step.pricePerCallUsd === undefined && c.usd !== null ? level : 0;
      for (let n = 0; n <= reductions; n++) {
        const pick = n ? choice(s, model, c.connectionId, c.model, EFFORTS[level - n]!) : c;
        if (c.performance) pick.performance = c.performance;
        if (c.quality) pick.quality = c.quality;
        // Policy preferences, not measured differences between effort levels.
        const score = reliability - (c === s.chosen ? 0 : 0.04) - n * 0.01;
        options.push({ cost: pick.usd ?? 0, score, pick });
      }
    }
    const candidates = pareto(options, 64);
    floorUsd += candidates[0]!.cost;
    if (budget === null) continue;
    if (!frontier.length) {
      frontier = candidates;
      continue;
    }
    const combinations: State[] = [];
    const ceiling = Math.max(budget - input.fixedUsd, frontier[0]!.cost + candidates[0]!.cost);
    for (const prev of frontier) {
      for (const { pick, score, cost } of candidates) {
        if (prev.cost + cost > ceiling + 1e-9) break;
        combinations.push({ pick, score: prev.score + score, cost: prev.cost + cost, prev });
      }
    }
    frontier = pareto(combinations, 256);
  }
  if (budget !== null && frontier.length) {
    let best = frontier.filter(p => p.cost + input.fixedUsd <= budget + 1e-9).at(-1) ?? frontier[0];
    for (let i = slots.length - 1; i >= 0 && best; i--) {
      slots[i]!.chosen = best.pick;
      best = best.prev;
    }
  }
  const plannedUsd = sum((s) => s.chosen);
  const fits = budget === null || plannedUsd <= budget + 1e-9;
  const moved = slots.filter((s) => s.chosen.model !== s.usual.model || s.chosen.connectionId !== s.usual.connectionId || s.chosen.effort !== s.usual.effort);

  const byEffort = EFFORTS.map((effort) => ({
    effort,
    usd:
      input.fixedUsd +
      slots.reduce((t, s) => {
        if (s.kept || s.step.pricePerCallUsd !== undefined) return t + (s.usual.usd ?? 0);
        const m = byId.get(id(s.usual.connectionId, s.usual.model));
        return t + (choice(s, m, s.usual.connectionId, s.usual.model, thinks(m?.info, s.baseEffort) ? effort : s.baseEffort).usd ?? 0);
      }, 0),
  }));

  const note =
    budget === null
      ? moved.length
        ? `${moved.length} step${moved.length === 1 ? " runs" : "s run"} at the chosen effort`
        : "Every step runs on its role's own model"
      : !fits
        ? `The cheapest this task can run is about ${usd(floorUsd)}, above the ${usd(budget)} budget. Raise the budget, or let more steps move`
        : moved.length === 0
          ? `Fits the ${usd(budget)} budget with the workflow defaults`
          : `Fits the ${usd(budget)} budget by moving ${moved.length} step${moved.length === 1 ? "" : "s"} based on cost and available outcomes`;

  return {
    budgetUsd: budget,
    limitUsd: limit,
    usualUsd,
    plannedUsd,
    floorUsd,
    fixedUsd: input.fixedUsd,
    fits,
    unpriced,
    byEffort,
    steps: slots.map((s) => ({
      key: s.step.key,
      roleName: s.role.name,
      basis: s.basis,
      usual: s.usual,
      chosen: s.chosen,
      kept: s.kept,
      options: s.alternatives.slice(0, 5),
    })),
    note,
    pricesCheckedAt: input.pricesCheckedAt,
  };
}

const usd = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

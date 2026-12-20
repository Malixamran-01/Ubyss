import { calibrator } from "./calibration";
import { readQuality, selectReviewer } from "./quality";
import type { InputField, ModelInfo, WorkflowDefinition } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { ModelCatalog, parseLiteLlm, parseOpenRouter, pricingMode } from "./catalog";
import { UbyssError } from "./errors";
import { plan, type PlanModel, type PlanRole } from "./planner";
import { harness, type Harness } from "./test-helpers";

/**
 * Cost intelligence (COST-008): the model catalog fills in prices a module does not state, steps keep
 * to a target length, and a budget plan moves steps to lower effort or cheaper models until the task fits.
 */

const LITELLM = {
  sample_spec: { mode: "chat" },
  "gpt-6-mini": { litellm_provider: "openai", mode: "chat", input_cost_per_token: 2e-7, output_cost_per_token: 8e-7, cache_read_input_token_cost: 5e-8, max_input_tokens: 400_000, max_output_tokens: 64_000, supports_reasoning: true, supports_response_schema: true },
  "azure/gpt-6-mini": { litellm_provider: "azure", mode: "chat", input_cost_per_token: 3e-7, output_cost_per_token: 9e-7 },
  "claude-sonnet-5-5": { litellm_provider: "anthropic", mode: "chat", input_cost_per_token: 2e-6, output_cost_per_token: 1e-5, cache_read_input_token_cost: 2e-7, cache_creation_input_token_cost: 2.5e-6, max_input_tokens: 1_000_000 },
  "text-embedding-9": { litellm_provider: "openai", mode: "embedding", input_cost_per_token: 1e-8 },
  "groq/llama-5-70b": { litellm_provider: "groq", mode: "chat", input_cost_per_token: 5e-7, output_cost_per_token: 7e-7 },
};
const OPENROUTER = {
  data: [
    { id: "deepseek/deepseek-v4.1-flash", context_length: 1_048_576, architecture: { input_modalities: ["text"], output_modalities: ["text"] }, pricing: { prompt: "0.0000001", completion: "0.0000004" }, supported_parameters: ["tools", "reasoning"] },
    { id: "openrouter/auto", architecture: { output_modalities: ["text"] }, pricing: { prompt: "-1", completion: "-1" } },
    { id: "some/image-maker", architecture: { output_modalities: ["image"] }, pricing: { prompt: "0.000001", completion: "0" } },
  ],
};

describe("the model catalog", () => {
  const catalog = new ModelCatalog(undefined as never);
  catalog.use([...parseLiteLlm(LITELLM), ...parseOpenRouter(OPENROUTER)], "2026-12-15T00:00:00.000Z");

  it("keeps priced text models from both lists and drops the rest", () => {
    expect(catalog.size).toBe(5);
    expect(catalog.search("embedding")).toEqual([]);
    expect(catalog.search("auto")).toEqual([]);
    expect(catalog.lookup("gpt-6-mini", null)).toMatchObject({ inputPerMTok: 0.2, outputPerMTok: 0.8, cacheReadPerMTok: 0.05, contextTokens: 400_000, supports: { reasoning: true, json: true } });
  });

  it("prefers the connection's provider, then the maker's own list price", () => {
    expect(catalog.lookup("gpt-6-mini", "azure")?.inputPerMTok).toBe(0.3);
    expect(catalog.lookup("gpt-6-mini", "openrouter")?.inputPerMTok).toBe(0.2);
    expect(catalog.lookup("llama-5-70b", "groq")?.provider).toBe("groq");
    expect(catalog.lookup("deepseek/deepseek-v4.1-flash", "openrouter")?.outputPerMTok).toBe(0.4);
    expect(catalog.lookup("no-such-model", null)).toBeNull();
  });

  it("prices hosted endpoints from the catalog, local ones as free, and leaves stated prices alone", () => {
    const listed: ModelInfo[] = [{ id: "gpt-6-mini" }, { id: "unknown-model" }];
    const hosted = catalog.enrich(listed, { moduleId: "ubyss/openai-compatible", config: { baseUrl: "https://api.openai.com/v1" } });
    expect(hosted[0]).toMatchObject({ pricing: { inputPerMTok: 0.2, outputPerMTok: 0.8, cacheReadPerMTok: 0.05 }, priceSource: "catalog", priceCheckedAt: "2026-12-15T00:00:00.000Z", contextTokens: 400_000 });
    expect(hosted[1]!.pricing).toBeUndefined();
    const local = catalog.enrich(listed, { moduleId: "ubyss/openai-compatible", config: { baseUrl: "http://host.docker.internal:1234/v1" } });
    expect(local.map((m) => m.pricing)).toEqual([{ inputPerMTok: 0, outputPerMTok: 0 }, { inputPerMTok: 0, outputPerMTok: 0 }]);
    // The module's own price wins; cache prices are added only when the catalog's list price agrees.
    const stated = catalog.enrich([{ id: "claude-sonnet-5-5", pricing: { inputPerMTok: 2, outputPerMTok: 10 } }, { id: "gpt-6-mini", pricing: { inputPerMTok: 9, outputPerMTok: 9 } }], { moduleId: "ubyss/anthropic", config: {} });
    expect(stated[0]!.pricing).toEqual({ inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.2, cacheWritePerMTok: 2.5 });
    expect(stated[1]!.pricing).toEqual({ inputPerMTok: 9, outputPerMTok: 9 });
    expect(pricingMode({ moduleId: "ubyss/mcp", config: {} }).kind).toBe("none");
  });
});

const priced = (id: string, inp: number, out: number, extra: Partial<ModelInfo> = {}): PlanModel => ({ connectionId: "c1", connectionName: "Keys", info: { id, pricing: { inputPerMTok: inp, outputPerMTok: out }, ...extra } });
const role = (key: string, model: string, effort: PlanRole["effort"] = null): [string, PlanRole] => [key, { key, name: key, connectionId: "c1", model, effort, instructions: "" }];
const step = (key: string, r: string, extra: Record<string, unknown> = {}) =>
  ({ kind: "role", key, role: r, prompt: "Write it.", maxTokens: 10_000, output: "text", timeoutMs: 60_000, optional: false, ...extra }) as WorkflowDefinition["steps"][number];

describe("the budget planner", () => {
  const models = [priced("big", 10, 50, { supports: { reasoning: true } }), priced("mid", 2, 10), priced("small", 0.2, 1)];
  const base = {
    roles: new Map([role("writer", "big", "high"), role("checker", "big")]),
    models,
    history: new Map(),
    briefChars: 400,
    fixedUsd: 0,
    unpriced: 0,
    limitUsd: 5,
    pricesCheckedAt: null,
  };

  it("estimates each step and the total at every effort", () => {
    const p = plan({ ...base, steps: [step("draft", "writer"), step("check", "checker", { targetWords: 100 })] });
    expect(p.steps.map((s) => s.basis)).toEqual(["prompt", "prompt"]);
    // A target of 100 words expects 140 tokens out, and caps the step near it.
    expect(p.steps[1]!.usual).toMatchObject({ outputTokens: 140, maxTokens: Math.ceil(100 * 1.4 * 1.25) + 1024 });
    expect(p.byEffort.find((e) => e.effort === "low")!.usd).toBeLessThan(p.byEffort.find((e) => e.effort === "max")!.usd);
    expect(p.fits).toBe(true);
    expect(p.plannedUsd).toBeCloseTo(p.usualUsd);
  });

  it("counts attached files and only moves a step that reads them to a model that reads images", () => {
    const seeing = [priced("big", 10, 50, { supports: { vision: true } }), priced("mid", 2, 10, { supports: { vision: true } }), priced("small", 0.2, 1, { supports: { vision: false } })];
    const plain = plan({ ...base, models: seeing, steps: [step("look", "writer")] });
    const p = plan({ ...base, models: seeing, steps: [step("look", "writer", { attach: ["{{input.photo}}", "{{input.label}}"] })], budgetUsd: 0.0001 });
    expect(p.steps[0]!.usual.inputTokens - plain.steps[0]!.usual.inputTokens).toBe(2 * 1_600);
    expect(p.steps[0]!.options.map((a) => a.model)).not.toContain("small");
    expect(p.steps[0]!.chosen.model).not.toBe("small");
  });

  it("fits a multi-step task within the budget", () => {
    const steps = [step("draft", "writer"), step("check", "checker", { targetWords: 100 })];
    const usual = plan({ ...base, steps }).usualUsd;
    const p = plan({ ...base, steps, budgetUsd: usual / 4 });
    expect(p.fits).toBe(true);
    expect(p.plannedUsd).toBeLessThanOrEqual(usual / 4);
    expect(p.steps[0]!.chosen.usd!).toBeLessThan(p.steps[0]!.usual.usd!);
    expect(p.floorUsd).toBeLessThanOrEqual(p.plannedUsd);
  });

  it("says so when even the cheapest plan is over budget, and never moves kept steps", () => {
    const steps = [step("draft", "writer", { keepModel: true }), step("check", "checker")];
    const p = plan({ ...base, steps, budgetUsd: 0.0001, keep: ["check"] });
    expect(p.fits).toBe(false);
    expect(p.steps.map((s) => s.kept)).toEqual(["workflow", "task"]);
    expect(p.steps.every((s) => s.chosen.model === "big")).toBe(true);
    expect(p.note).toMatch(/cheapest this task can run/);
  });

  it("respects locks across effort changes and prices flat calls once", () => {
    const steps = [step("draft", "writer", { keepModel: true }), step("check", "checker", { pricePerCallUsd: 2 })];
    const p = plan({ ...base, steps, effort: "low", budgetUsd: 1 });
    expect(p.steps[0]!.chosen).toEqual(p.steps[0]!.usual);
    expect(p.steps[1]!.chosen.usd).toBe(2);
    expect(p.byEffort.every(e => e.usd === p.usualUsd)).toBe(true);
    expect(p.fits).toBe(false);
  });

  it("rejects cheaper models that would truncate the requested answer", () => {
    const p = plan({ ...base, steps: [step("draft", "writer")], budgetUsd: 0.001,
      models: [models[0]!, priced("tiny", 0, 0, { maxOutputTokens: 16 })] });
    expect(p.steps[0]!.chosen.model).toBe("big");
    expect(p.fits).toBe(false);
  });

  it("spends the limited budget on the step where the better model helps most", () => {
    const steps = [step("first", "checker"), step("second", "checker")];
    const record = (ok: number) => ({ inputTokens: 100, outputTokens: 1000,
      outcomes: new Map([["c1:big", { tries: 20, ok: 20 }], ["c1:small", { tries: 20, ok }]]) });
    for (const reverse of [false, true]) {
      const history = new Map([["first", record(reverse ? 19 : 11)], ["second", record(reverse ? 11 : 19)]]);
      const p = plan({ ...base, models: [models[0]!, models[2]!], history, steps, budgetUsd: 0.055 });
      expect(p.steps.map(s => s.chosen.model)).toEqual(reverse ? ["small", "big"] : ["big", "small"]);
      expect(p.plannedUsd).toBeLessThanOrEqual(0.055);
      expect(p.steps.find(s => s.chosen.model === "small")!.chosen.performance).toEqual({ successes: 19, attempts: 20 });
    }
  });

  it("only upgrades to a proven model when it fits an explicit budget", () => {
    const history = new Map([["check", { inputTokens: 100, outputTokens: 1000,
      outcomes: new Map([["c1:small", { tries: 20, ok: 12 }], ["c1:big", { tries: 20, ok: 20 }]]) }]]);
    const input = { ...base, history, steps: [step("check", "checker")], roles: new Map([role("checker", "small")]) };
    expect(plan(input).steps[0]!.chosen.model).toBe("small");
    expect(plan({ ...input, budgetUsd: 0.055 }).steps[0]!.chosen.model).toBe("big");
    expect(plan({ ...input, budgetUsd: 0.01 }).steps[0]!.chosen.model).toBe("small");
    expect(plan({ ...input, budgetUsd: 0.055, keep: ["check"] }).steps[0]!.chosen.model).toBe("small");
  });

  it("auto-selects on full price and rejects self, unpriced, incompatible and undersized models", () => {
    const models = [
      priced("author", 0, 0), priced("image", 0, 0, { makes: ["image"] }),
      priced("plain", 0, 0, { supports: { json: false } }), priced("tiny", 0, 0, { contextTokens: 250 }),
      priced("short", 0, 0, { maxOutputTokens: 100 }), priced("low-input", 0.01, 5), priced("balanced", 0.5, 0.5),
    ].map(m => m.info);
    models.push({ id: "unknown" });
    expect(selectReviewer(models, "author", "auto", 500)?.judge).toBe("balanced");
    expect(selectReviewer(models, "author", "auto", 4000)?.judge).toBe("low-input");
    expect(selectReviewer(models, "author", "low-input", 500)?.judge).toBe("low-input");
    expect(selectReviewer(models, "author", "auto", 16001)).toBeUndefined();
  });

  it("does not inflate the preview when an independent reviewer is free", () => {
    const steps = [step("draft", "checker", { qualityJudge: "auto" })];
    const paid = plan({ ...base, steps });
    expect(paid.steps[0]!.usual.reviewAllowanceUsd).toBeGreaterThan(0);
    const free = plan({ ...base, steps, models: [...models, priced("free", 0, 0)] });
    expect(free.steps[0]!.usual.reviewAllowanceUsd).toBeUndefined();
    expect(free.usualUsd).toBeLessThan(paid.usualUsd);
  });

  it("learns a bounded per-axis offset without overwriting human ratings or unrelated reviewers", () => {
    const machine = { judge: "A", requirements: 90, grounding: 20, creativity: null };
    const human = { requirements: 60, grounding: null, creativity: 80 };
    const adjust = calibrator(Array(5).fill({ machine, human }));
    expect(adjust({ machine, human })).toMatchObject({ requirements: 60, grounding: 20, creativity: 80 });
    expect(adjust({ machine, human: null })).toMatchObject({ requirements: 75, grounding: 20, creativity: null });
    expect(adjust({ machine: { ...machine, judge: "B" }, human: null }).requirements).toBe(90);
    expect(calibrator(Array(50).fill({ machine, human }))({ machine, human: null }).requirements).toBe(70);
  });

  it("checks evidence and ignores invalid or irrelevant scores", () => {
    const raw = JSON.stringify({ requirements: 91, creativity: null, grounding: 20, claim: "five days", evidence: "three days" });
    expect(readQuality(raw, "judge", "Delivery takes three days", "It takes five days")).toMatchObject({ grounding: 20, creativity: null });
    expect(readQuality(raw, "judge", "No source", "It takes five days")?.grounding).toBeNull();
    expect(readQuality(raw.replace("91", "101"), "judge", "", "")).toBeNull();
    expect(readQuality("not JSON", "judge", "", "")).toBeNull();
  });

  it.each(["requirements", "grounding", "creativity"])("uses %s to distinguish equally reliable models", key => {
    const outcome = (n: number) => ({ tries: 10, ok: 10, reviews: Array(10).fill({
      judge: "critic", requirements: 75, grounding: null, creativity: null, [key]: n,
    }) });
    const history = new Map([["draft", { inputTokens: 100, outputTokens: 1000,
      outcomes: new Map([["c1:big", outcome(100)], ["c1:small", outcome(10)]]) }]]);
    const input = { ...base, history, roles: new Map([role("checker", "small")]), budgetUsd: 0.06 };
    const run = (qualityJudge: string) => plan({ ...input, steps: [step("draft", "checker", { qualityJudge })] });
    expect(run("critic").steps[0]!.chosen.model).toBe("big");
    expect(run("other").steps[0]!.chosen.model).toBe("small");
    expect(plan({ ...input, budgetUsd: 0.005, steps: [step("draft", "checker", { qualityJudge: "critic" })] }).steps[0]!.chosen.model).toBe("small");
  });

  it("skips a model that keeps failing this step", () => {
    const history = new Map([["check", { inputTokens: 500, outputTokens: 300, outcomes: new Map([["c1:small", { tries: 4, ok: 1 }]]) }]]);
    const p = plan({ ...base, history, steps: [step("check", "checker")], budgetUsd: 0.000001 });
    expect(p.steps[0]!.basis).toBe("history");
    expect(p.steps[0]!.options.map((o) => o.model)).toEqual(["mid"]);
    expect(p.steps[0]!.chosen.model).toBe("mid");
  });
});

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
});

const request: InputField[] = [{ key: "request", label: "Request", type: "text", required: true }];

async function setup(h: Harness, steps: WorkflowDefinition["steps"]) {
  const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Plans", defaultNode: { connectionId: h.connectionId, model: "mock-large" } });
  await h.ubyss.workspaces.updateBudget(h.actor, ws.id, { plannerEnabled: true });
  const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, "custom", { key: "custom", name: "Custom", inputFields: request, workflow: { version: 1, steps } as WorkflowDefinition });
  return { ws, taskTypeId: saved.taskTypes.find((t) => t.key === "custom")!.id };
}

describe("a task started with a budget plan", () => {
  it("blocks plans and automatic reviews while off, preserving the workspace limits", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setup(h, [step("one", "assistant", { qualityJudge: "auto", targetWords: 50 })]);
    expect(ws.plannerEnabled).toBe(false);
    const disabled = await h.ubyss.workspaces.updateBudget(h.actor, ws.id, { plannerEnabled: false });
    expect(disabled.budgetTaskUsd).toBe(ws.budgetTaskUsd);
    const input = { workspaceId: ws.id, taskTypeId, brief: { request: "test" } };
    await expect(h.ubyss.orchestrator.budgetPlan(h.actor, ws.id, taskTypeId)).rejects.toThrow();
    await expect(h.ubyss.orchestrator.start(h.actor, { ...input, plan: { budgetUsd: 0.1 } })).rejects.toThrow();
    const { id } = await h.ubyss.orchestrator.start(h.actor, input);
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, id);
    expect(run.status).toBe("succeeded");
    expect(run.steps[0]!.review).toBeUndefined();
    await expect(h.ubyss.orchestrator.rateOutput(h.actor, id, run.steps[0]!.id,
      { requirements: 100, creativity: null, grounding: null })).rejects.toThrow();
  });

  it("runs moved steps on the planned model, under the planned ceiling, at the target length", async () => {
    h = await harness();
    const say = (key: string, needs: string[], extra = {}) => ({ ...step(key, "assistant", { maxTokens: 4_000, ...extra }), needs }) as WorkflowDefinition["steps"][number];
    const { ws, taskTypeId } = await setup(h, [say("one", []), say("two", ["one"], { targetWords: 50 })]);
    const usual = await h.ubyss.orchestrator.budgetPlan(h.actor, ws.id, taskTypeId, { brief: { request: "x" } });
    expect(usual.steps.map((s) => s.usual.model)).toEqual(["mock-large", "mock-large"]);
    const p = await h.ubyss.orchestrator.budgetPlan(h.actor, ws.id, taskTypeId, { brief: { request: "x" }, budgetUsd: usual.usualUsd / 12 });
    expect(p.fits).toBe(true);
    expect(p.steps.map((s) => s.chosen.model)).toEqual(["mock-small", "mock-small"]);

    const steps = Object.fromEntries(p.steps.map((s) => [s.key, { connectionId: s.chosen.connectionId, model: s.chosen.model }]));
    const { id } = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: "x" }, plan: { budgetUsd: 0.5, steps } });
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, id);
    expect(run.status).toBe("succeeded");
    expect(run.budgetUsd).toBe(0.5);
    expect(run.plan?.steps?.two?.model).toBe("mock-small");
    const rows = await h.ubyss.db.query<{ step_key: string; model: string; prompt: string }>(
      `select step_key, input->>'model' as model, input->>'prompt' as prompt from run_steps where run_id = $1 order by created_at`,
      [id],
    );
    expect(rows.map((r) => r.model)).toEqual(["mock-small", "mock-small"]);
    expect(rows[1]!.prompt).toMatch(/at most 50 words/);
  });

  it("charges independent reviews once, learns their scores and skips expensive reviews", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setup(h, [step("one", "assistant", { qualityJudge: "auto" })]);
    const { instance } = await h.ubyss.connections.instance(h.actor, h.connectionId);
    const port = instance.ports.model!;
    const models = await h.ubyss.connections.models(h.actor, h.connectionId);
    const judge = models.find(m => m.id === "mock-small")!;
    judge.pricing = { inputPerMTok: 0.001, outputPerMTok: 0.002 };
    const generate = port.generate.bind(port);
    let reviews = 0;
    port.generate = async (req, ctx) => {
      if (req.model !== "mock-small") return generate(req, ctx);
      reviews++;
      expect(req.responseFormat).toBe("json");
      return { model: req.model, stopReason: "end_turn", usage: { inputTokens: 900, outputTokens: 50 },
        text: reviews === 1 ? JSON.stringify({ requirements: 86, creativity: null, grounding: null }) : "bad" };
    };
    const execute = async () => {
      const { id } = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: "test" } });
      await h.settle();
      const run = await h.ubyss.orchestrator.get(h.actor, id);
      expect(run.status).toBe("succeeded");
      return run;
    };
    const first = await execute();
    expect(first.steps[0]!.review?.scores?.requirements).toBe(86);
    const ledger = await h.ubyss.db.query<{ cost_usd: string }>("select cost_usd from usage_ledger where run_id = $1", [first.id]);
    expect(ledger).toHaveLength(2);
    expect(ledger.reduce((n, row) => n + Number(row.cost_usd), 0)).toBeCloseTo(first.costUsd, 8);
    expect((await execute()).steps[0]!.review?.reason).toMatch(/Invalid/);
    judge.pricing = { inputPerMTok: 50, outputPerMTok: 50 };
    expect((await execute()).steps[0]!.review?.reason).toMatch(/cost limit/);
    expect(reviews).toBe(2);
    const next = await h.ubyss.orchestrator.budgetPlan(h.actor, ws.id, taskTypeId);
    expect(next.steps[0]!.usual.quality).toMatchObject({ samples: 1, requirements: 86 });
    expect(first.steps[0]!.review?.judge).toBe("mock-small");
    const rating = { requirements: 40, grounding: null, creativity: 70 };
    await h.ubyss.orchestrator.rateOutput(h.actor, first.id, first.steps[0]!.id, rating);
    await h.ubyss.orchestrator.rateOutput(h.actor, first.id, first.steps[0]!.id, { ...rating, requirements: 50 });
    expect((await h.ubyss.orchestrator.get(h.actor, first.id)).steps[0]!.myRating?.requirements).toBe(50);
    const rated = await h.ubyss.orchestrator.budgetPlan(h.actor, ws.id, taskTypeId);
    expect(rated.steps[0]!.usual.quality).toMatchObject({ samples: 1, humanSamples: 1, requirements: 50, creativity: 70 });
    await expect(h.ubyss.orchestrator.rateOutput(h.actor, ws.id, first.steps[0]!.id, rating)).rejects.toThrow();
  });

  it("counts steps running side by side against the call cap", async () => {
    h = await harness({ orchestrator: { maxCallsPerRun: 2 } });
    const { ws, taskTypeId } = await setup(h, [step("a", "assistant"), step("b", "assistant", { needs: [] }), step("c", "assistant", { needs: [] })]);
    const { id } = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: "x" } });
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, id);
    // Three start at once; only two may call.
    expect(run.steps.filter((s) => s.status === "succeeded")).toHaveLength(2);
    expect(run.steps.find((s) => s.status === "failed")?.error).toMatch(/cap of 2 node calls/);
    expect(await h.ubyss.db.query("select 1 from call_claims")).toHaveLength(0);
  });

  it("keeps a plan's ceiling when the task is resumed", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setup(h, [step("one", "assistant", { prompt: "Write it. [[fail:1]]", retry: { maxAttempts: 1, backoffMs: 0, factor: 1 } })]);
    const { id } = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: "x" }, plan: { budgetUsd: 0.5 } });
    await h.settle();
    expect((await h.ubyss.orchestrator.get(h.actor, id)).status).toBe("failed");
    await h.ubyss.workspaces.updateBudget(h.actor, ws.id, { taskUsd: 9 });
    await h.ubyss.orchestrator.resume(h.actor, id);
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, id);
    expect(run.status).toBe("succeeded");
    expect(run.budgetUsd).toBe(0.5);
  });

  it("refuses a plan that moves a step to a model the connection does not list", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setup(h, [step("one", "assistant")]);
    await expect(
      h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: "x" }, plan: { steps: { one: { connectionId: h.connectionId, model: "mock-huge" } } } }),
    ).rejects.toBeInstanceOf(UbyssError);
  });
});

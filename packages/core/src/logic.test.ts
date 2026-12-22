import { workflowDefinitionSchema, type InputField, type WorkflowDefinition } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";
import { varsFor } from "./variables";

/** Branches, connectors and logic nodes (WF-009), run end to end on the mock model. */

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
});

const request: InputField[] = [{ key: "request", label: "Request", type: "text", required: true }];
const rule = (op: string, value = "", field = "") => ({ match: "all" as const, rules: [{ op, value, field, ignoreCase: true }] });
const role = (key: string, prompt: string, extra: Record<string, unknown> = {}) => ({ kind: "role", key, role: "assistant", prompt, ...extra });
const text = (key: string, template: string, extra: Record<string, unknown> = {}) => ({ kind: "text", key, template, ...extra });

/** A workspace whose one task type runs these steps; the steps go through the schema, so defaults apply. */
async function workflow(steps: unknown[]) {
  const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Logic", defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
  const def = workflowDefinitionSchema.parse({ version: 1, steps }) as WorkflowDefinition;
  const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, "custom", { key: "custom", name: "Logic", inputFields: request, workflow: def });
  const taskTypeId = saved.taskTypes[0]!.id;
  return async (value: string) => {
    const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: value } });
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, started.id);
    const latest = new Map(run.steps.filter((s) => s.status !== "superseded").map((s) => [s.key, s]));
    return { run, status: (k: string) => latest.get(k)?.status, output: (k: string) => latest.get(k)?.output };
  };
}

describe("If / Switch and Merge", () => {
  it("takes one branch, skips the other, and merges whichever ran", async () => {
    h = await harness();
    const run = await workflow([
      { kind: "branch", key: "check", value: "{{input.request}}", cases: [{ key: "urgent", label: "Urgent", when: rule("contains", "urgent") }] },
      role("fast", "Rush: {{input.request}}", { needs: [{ step: "check", port: "urgent" }] }),
      role("slow", "Later: {{input.request}}", { needs: [{ step: "check", port: "else" }] }),
      { kind: "merge", key: "result", needs: ["fast", "slow"] },
    ]);

    let r = await run("URGENT: the roof leaks");
    expect(r.run.status).toBe("succeeded");
    expect([r.status("fast"), r.status("slow"), r.status("result")]).toEqual(["succeeded", "not_taken", "succeeded"]);
    expect(r.run.steps.find((s) => s.key === "check")!.nodeLabel).toBe("Took Urgent");
    expect(r.run.output).toBe("[mock-small] Rush: URGENT: the roof leaks");
    expect(r.run.stepsDone).toBe(4);

    r = await run("tidy the desk");
    expect([r.status("fast"), r.status("slow")]).toEqual(["not_taken", "succeeded"]);
    expect(r.run.output).toBe("[mock-small] Later: tidy the desk");
  });

  it("can take every matching case of a switch", async () => {
    h = await harness();
    const run = await workflow([
      {
        kind: "branch",
        key: "route",
        value: "{{input.request}}",
        mode: "all",
        cases: [
          { key: "sales", label: "Sales", when: rule("contains", "price") },
          { key: "legal", label: "Legal", when: rule("contains", "contract") },
        ],
      },
      text("to_sales", "S", { needs: [{ step: "route", port: "sales" }] }),
      text("to_legal", "L", { needs: [{ step: "route", port: "legal" }] }),
      text("to_else", "E", { needs: [{ step: "route", port: "else" }] }),
      { kind: "merge", key: "all", mode: "concat", separator: "+", needs: ["to_sales", "to_legal", "to_else"] },
    ]);
    const r = await run("the price in the contract");
    expect(r.run.output).toBe("S+L");
    expect(r.status("to_else")).toBe("not_taken");
  });
});

describe("connectors", () => {
  it("follows Only if and Otherwise connectors, and passes connector notes to the next step", async () => {
    h = await harness();
    const run = await workflow([
      role("draft", "{{input.request}}"),
      text("yes", "Yes: {{steps.draft.output}}", { needs: [{ step: "draft", type: "if", when: rule("contains", "approve") }] }),
      text("no", "No", { needs: [{ step: "draft", type: "else" }] }),
      role("polish", "Polish {{steps.draft.output}}", { needs: [{ step: "draft", note: "Keep it under 50 words." }] }),
    ]);
    const r = await run("please approve the plan");
    expect([r.status("yes"), r.status("no")]).toEqual(["succeeded", "not_taken"]);
    const polish = await h.ubyss.db.query<{ input: { prompt: string } }>(`select input from run_steps where step_key = 'polish'`);
    expect(polish[0]!.input.prompt).toContain("Notes on your inputs:\n- From Draft: Keep it under 50 words.");

    const other = await run("nothing to see");
    expect([other.status("yes"), other.status("no")]).toEqual(["not_taken", "succeeded"]);
  });

  it("tests a field of a JSON output", async () => {
    h = await harness();
    const run = await workflow([
      role("score", "{{input.request}}", { output: "json" }),
      text("big", "big", { needs: [{ step: "score", type: "if", when: rule("contains", "mock", "model") }] }),
    ]);
    // The mock's JSON answer is {"model": "mock-small", ...}.
    expect((await run("anything")).status("big")).toBe("succeeded");
  });

  it("catches a failure with an On failure connector; without one the task fails", async () => {
    h = await harness();
    let run = await workflow([
      role("risky", "[[refuse]] {{input.request}}"),
      text("after", "fine", { needs: ["risky"] }),
      text("rescue", "Recovered: {{steps.risky.output}}", { needs: [{ step: "risky", type: "error" }] }),
    ]);
    let r = await run("go");
    expect(r.run.status).toBe("succeeded");
    expect([r.status("risky"), r.status("after"), r.status("rescue")]).toEqual(["failed", "not_taken", "succeeded"]);
    expect(r.run.output).toBe("Recovered: Simulated refusal.");

    run = await workflow([role("risky", "[[refuse]] {{input.request}}"), text("after", "fine")]);
    r = await run("go");
    expect(r.run.status).toBe("failed");
  });
});

describe("joins, routing, stopping and turning steps off", () => {
  it("joins with all (strict) or any (default) after a branch", async () => {
    h = await harness();
    const steps = (join: string) => [
      { kind: "branch", key: "pick", value: "{{input.request}}", cases: [{ key: "x", label: "X", when: rule("contains", "x") }] },
      text("a", "A", { needs: [{ step: "pick", port: "x" }] }),
      text("b", "B", { needs: [{ step: "pick", port: "else" }] }),
      text("joined", "J {{steps.a.output}}{{steps.b.output}}", { needs: ["a", "b"], join }),
    ];
    expect((await (await workflow(steps("all")))("x")).status("joined")).toBe("not_taken");
    const r = await (await workflow(steps("any")))("x");
    expect(r.status("joined")).toBe("succeeded");
    expect(r.output("joined")).toBe("J A");
  });

  it("routes with the AI router, and sends an answer that names no category to Other", async () => {
    h = await harness();
    const run = await workflow([
      {
        kind: "classify",
        key: "route",
        role: "assistant",
        value: "{{input.request}}",
        categories: [
          { key: "billing", label: "Billing", description: "Invoices and payments" },
          { key: "tech", label: "Technical" },
        ],
      },
      text("b", "billing desk", { needs: [{ step: "route", port: "billing" }] }),
      text("t", "tech desk", { needs: [{ step: "route", port: "tech" }] }),
      text("o", "front desk", { needs: [{ step: "route", port: "other" }] }),
      { kind: "merge", key: "desk", needs: ["b", "t", "o"] },
    ]);
    // The mock model repeats the first line of its prompt, which is the text being sorted.
    let r = await run("A billing question about my invoice");
    expect(r.output("route")).toBe("billing");
    expect(r.run.output).toBe("billing desk");
    r = await run("hello there");
    expect(r.output("route")).toBe("other");
    expect(r.run.output).toBe("front desk");
  });

  it("ends the task at a Stop step, done or failed, and stops other branches", async () => {
    h = await harness();
    const run = await workflow([
      { kind: "branch", key: "gate", value: "{{input.request}}", cases: [{ key: "bad", label: "Bad", when: rule("contains", "spam") }, { key: "short", label: "Short", when: rule("equals", "hi") }] },
      { kind: "stop", key: "refuse", outcome: "fail", message: "Refused: {{input.request}}", needs: [{ step: "gate", port: "bad" }] },
      { kind: "stop", key: "quick", outcome: "succeed", message: "Hello!", needs: [{ step: "gate", port: "short" }] },
      role("answer", "{{input.request}}", { needs: [{ step: "gate", port: "else" }] }),
    ]);
    let r = await run("buy spam now");
    expect(r.run.status).toBe("failed");
    expect(r.run.error).toBe("Refused: buy spam now");
    r = await run("hi");
    expect(r.run.status).toBe("succeeded");
    expect(r.run.output).toBe("Hello!");
    r = await run("a real question");
    expect(r.run.output).toBe("[mock-small] a real question");
  });

  it("skips a turned-off step and passes its input on", async () => {
    h = await harness();
    const run = await workflow([text("first", "from first"), role("off", "never sent", { disabled: true }), text("last", "got: {{steps.off.output}}")]);
    const r = await run("x");
    expect(r.status("off")).toBe("skipped");
    expect(r.run.output).toBe("got: from first");
    const calls = await h.ubyss.db.query(`select 1 from usage_ledger`);
    expect(calls).toHaveLength(0);
  });
});

describe("loops (WF-010)", () => {
  const until = (value: string) => ({ match: "all" as const, rules: [{ op: "contains", value, field: "", ignoreCase: true }] });

  it("delays the next round without rerunning its predecessor", async () => {
    h = await harness();
    const start = await workflow([
      text("once", "{{input.request}}"),
      role("draft", "Draft round {{loop.index}}", { loop: { to: "draft", delay: 1, max: 2 } }),
    ]);
    const { run } = await start("plan");
    expect(run.steps.some(s => s.key === "draft" && s.status === "pending")).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 1100));
    await h.settle();
    const done = await h.ubyss.orchestrator.get(h.actor, run.id);
    expect(done.status).toBe("succeeded");
    expect(done.steps.filter(s => s.key === "once")).toHaveLength(1);
    expect(done.output).toContain("round 2");
  });

  it("repeats a step until its output meets the rules, then carries on with the last round", async () => {
    h = await harness();
    const run = await workflow([
      role("draft", "Draft round {{loop.index}} of {{input.request}}", { loop: { to: "draft", until: until("round 3") } , needs: [] }),
      text("done", "Final: {{steps.draft.output}}"),
    ]);
    const r = await run("a plan");
    expect(r.run.status).toBe("succeeded");
    expect(r.run.output).toBe("Final: [mock-small] Draft round 3 of a plan");
    // Three rounds ran; the earlier two are kept as superseded rows, numbered by round.
    const rounds = r.run.steps.filter((s) => s.key === "draft").map((s) => [s.round, s.status]);
    expect(rounds).toEqual([
      [1, "superseded"],
      [2, "superseded"],
      [3, "succeeded"],
    ]);
    // From round 2 on, the start of the loop hears how the last round ended.
    const prompts = await h.ubyss.db.query<{ input: { prompt: string }; round: number }>(`select input, round from run_steps where step_key = 'draft' order by round`);
    expect(prompts[0]!.input.prompt).not.toContain("The last round ended with");
    expect(prompts[1]!.input.prompt).toContain("This is round 2. The last round ended with:\n[mock-small] Draft round 1 of a plan");
  });

  it("loops over several steps and reads the last round with {{loop.previous}}", async () => {
    h = await harness();
    const run = await workflow([
      text("write", "v{{loop.index}} after [{{loop.previous}}]", { needs: [] }),
      text("check", "{{steps.write.output}}", { loop: { to: "write", until: until("v3"), carry: false } }),
    ]);
    const r = await run("x");
    expect(r.run.output).toBe("v3 after [v2 after [v1 after []]]");
  });

  it("stops at the round limit: carries on, or fails the task when asked to", async () => {
    h = await harness();
    let run = await workflow([text("try", "attempt {{loop.index}}", { needs: [], loop: { to: "try", until: until("never"), max: 2 } }), text("after", "got {{steps.try.output}}")]);
    let r = await run("x");
    expect(r.run.status).toBe("succeeded");
    expect(r.run.output).toBe("got attempt 2");

    run = await workflow([text("try", "attempt {{loop.index}}", { needs: [], loop: { to: "try", until: until("never"), max: 2, onMax: "fail" } }), text("after", "x")]);
    r = await run("x");
    expect(r.run.status).toBe("failed");
    expect(r.run.error).toBe("Try looped 2 times and its rules never held.");
  });

  it("loops through a branch: a checker sends work back until it passes", async () => {
    h = await harness();
    const run = await workflow([
      text("draft", "draft {{loop.index}}", { needs: [] }),
      { kind: "branch", key: "gate", value: "{{steps.draft.output}}", cases: [{ key: "ok", label: "OK", when: until("draft 2") }], loop: { to: "draft", until: { match: "all", rules: [{ op: "contains", value: "draft 2", field: "", ignoreCase: true }] }, max: 5 } },
      text("ship", "shipped {{steps.draft.output}}", { needs: [{ step: "gate", port: "ok" }] }),
      text("hold", "held", { needs: [{ step: "gate", port: "else" }] }),
    ]);
    const r = await run("x");
    expect(r.run.output).toBe("shipped draft 2");
    expect(r.status("hold")).toBe("not_taken");
  });

  it("refuses a loop to a step that does not run before it", async () => {
    h = await harness();
    await expect(workflow([text("a", "a", { loop: { to: "b" } }), text("b", "b")])).rejects.toThrow(/can only loop back to itself or a step that runs before it/);
  });
});

describe("JSON steps with a shape, and template paths", () => {
  it("passes an answer that fits, reads its fields in later templates, and dates in a time zone", async () => {
    h = await harness();
    const run = await workflow([
      role("plan", "{{input.request}}", {
        output: "json",
        schema: { type: "object", required: ["model", "summary"], properties: { model: { type: "string" }, summary: { type: "string" } } },
      }),
      text("use", 'Model {{steps.plan.output.model | upper}}, posting {{"2026-12-15" | nextWeekday:"thu" | date:"EEEE d MMM"}}', { needs: ["plan"] }),
    ]);
    const r = await run("Plan a carousel");
    expect(r.status("plan")).toBe("succeeded");
    expect(r.output("use")).toBe("Model MOCK-SMALL, posting Thursday 17 Dec");
    const [plan] = await h.ubyss.db.query<{ input: { prompt: string } }>(`select input from run_steps where step_key = 'plan'`);
    expect(plan!.input.prompt).toContain("Answer with JSON only, in exactly this shape");
  });

  it("fails an answer that does not fit, tells the next attempt why, and reports the reasons", async () => {
    h = await harness();
    const run = await workflow([
      role("plan", "{{input.request}}", {
        output: "json",
        schema: { type: "object", required: ["format"], properties: { format: { enum: ["reel", "carousel"] } } },
        retry: { maxAttempts: 2, backoffMs: 0, factor: 1 },
      }),
    ]);
    const r = await run("Plan a post");
    expect(r.run.status).toBe("failed");
    const rows = await h.ubyss.db.query<{ attempt: number; error: string; input: { prompt: string; misfit?: { errors: string[] } } }>(
      `select attempt, error, input from run_steps where step_key = 'plan' order by attempt`,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]!.input.misfit?.errors).toEqual(['missing "format"']);
    expect(rows[1]!.input.prompt).toContain('Your last answer did not fit the shape:\n- missing "format"');
    expect(rows[1]!.error).toContain('The answer did not fit its shape: missing "format"');
  });

  it("refuses to save a bad template or a shape on a text step", async () => {
    h = await harness();
    await expect(workflow([role("a", "{{input.request | shout}}")])).rejects.toThrow(/There is no filter "shout"/);
    await expect(workflow([role("a", "{{input.request}}", { schema: { type: "object" } })])).rejects.toThrow(/only JSON steps use/);
  });
});

describe("code steps in a workflow", () => {
  it("picks a format with seeded weights, reads a JSON step, and feeds a template; the seed is kept", async () => {
    h = await harness();
    const run = await workflow([
      role("plan", "{{input.request}}", { output: "json" }),
      {
        kind: "code",
        key: "choose",
        needs: ["plan"],
        code: 'console.log("model was", steps.plan.output.model);\nreturn { format: pick({ reel: 40, carousel: 35, photo: 25 }), model: steps.plan.output.model, day: today };',
      },
      text("say", "Make a {{steps.choose.output.format}} with {{steps.choose.output.model}}", { needs: ["choose"] }),
    ]);
    const r = await run("Plan a post");
    expect(r.status("choose")).toBe("succeeded");
    const chosen = JSON.parse(r.output("choose")!);
    expect(["reel", "carousel", "photo"]).toContain(chosen.format);
    expect(chosen.model).toBe("mock-small");
    expect(r.output("say")).toBe(`Make a ${chosen.format} with mock-small`);
    const [row] = await h.ubyss.db.query<{ input: { seed: number; logs: string[] }; cost_usd: string | null }>(`select input, cost_usd from run_steps where step_key = 'choose'`);
    expect(row!.input.seed).toBeTypeOf("number");
    expect(row!.input.logs).toEqual(["model was mock-small"]);
  });

  it("fails the task with the error's line when the code throws, unless a failure connector catches it", async () => {
    h = await harness();
    const run = await workflow([
      { kind: "code", key: "bad", code: "const list = [];\nreturn list[0].name;" },
      text("rescue", "Caught: {{steps.bad.output}}", { needs: [{ step: "bad", type: "error" }] }),
    ]);
    const r = await run("go");
    expect(r.status("bad")).toBe("failed");
    expect(r.run.status).toBe("succeeded");
    expect(r.output("rescue")).toMatch(/^Caught: Near line \d: TypeError/);
  });

  it("refuses to save code that does not parse or reads a step that does not run before it", async () => {
    h = await harness();
    await expect(workflow([{ kind: "code", key: "a", code: "return {" }])).rejects.toThrow(/does not parse/);
    await expect(
      workflow([
        { kind: "code", key: "a", code: "return steps.later.output;" },
        text("later", "x", { needs: ["a"] }),
      ]),
    ).rejects.toThrow(/reads steps.later, which does not run before it/);
  });
});

describe("variables", () => {
  it("reads organisation variables in templates and code; a workspace's own wins; secrets stay out", async () => {
    h = await harness();
    await h.ubyss.variables.set(h.actor, null, "brand", { value: "Nefol" });
    await h.ubyss.variables.set(h.actor, null, "api_key", { value: "sk-test-123", secret: true });
    const run = await workflow([
      text("say", "Brand {{vars.brand | upper}}"),
      { kind: "code", key: "calc", needs: ["say"], code: "return { brand: vars.brand, keys: Object.keys(vars) };" },
    ]);
    const r = await run("go");
    expect(r.output("say")).toBe("Brand NEFOL");
    expect(JSON.parse(r.output("calc")!)).toEqual({ brand: "Nefol", keys: ["brand"] });

    await expect(workflow([text("leak", "{{vars.api_key}}")])).rejects.toThrow(/vars.api_key, which is a secret/);
    await expect(workflow([{ kind: "code", key: "leak", code: 'return vars["api_key"];' }])).rejects.toThrow(/is a secret/);
    await expect(workflow([text("typo", "{{vars.brnd}}")])).rejects.toThrow(/vars.brnd, which is not a variable here/);

    const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Own" });
    await h.ubyss.variables.set(h.actor, ws.id, "brand", { value: "Own brand" });
    const list = await h.ubyss.variables.listWorkspace(h.actor, ws.id);
    expect(list.map((v) => [v.key, v.scope, v.value, !!v.replaced, v.secret])).toEqual([
      ["brand", "workspace", "Own brand", false, false],
      ["api_key", "org", "", false, true],
      ["brand", "org", "Nefol", true, false],
    ]);
    expect(await varsFor(h.ubyss.db, h.actor.orgId, ws.id)).toEqual({ brand: "Own brand" });
    const sealed = await h.ubyss.db.query<{ ciphertext: string }>(`select ciphertext from secrets`);
    expect(sealed.some((s) => s.ciphertext.includes("sk-test"))).toBe(false);

    // Saving a secret again with no value keeps it; turning it into a plain value drops the sealed copy.
    await h.ubyss.variables.set(h.actor, null, "api_key", { value: "" });
    expect((await h.ubyss.variables.listOrg(h.actor)).find((v) => v.key === "api_key")!.secret).toBe(true);
    await h.ubyss.variables.remove(h.actor, null, "api_key");
    expect((await h.ubyss.variables.listOrg(h.actor)).map((v) => v.key)).toEqual(["brand"]);
    await expect(h.ubyss.variables.set(h.actor, null, "Bad-Name", { value: "x" })).rejects.toThrow(/starts with a letter/);
  });

  it("tries a code step on the latest task's data without starting a task", async () => {
    h = await harness();
    await h.ubyss.variables.set(h.actor, null, "brand", { value: "Nefol" });
    const run = await workflow([text("say", "Hello {{input.request}}")]);
    await run("Asha");
    const [{ workspace_id }] = (await h.ubyss.db.query<{ workspace_id: string }>(`select workspace_id from runs`)) as [{ workspace_id: string }];
    const sample = await h.ubyss.codeTry.sample(h.actor, workspace_id, "custom");
    expect(sample.input).toEqual({ request: "Asha" });
    expect(sample.steps).toEqual({ say: "Hello Asha" });
    expect(sample.from?.title).toBeTruthy();
    const tried = await h.ubyss.codeTry.run(h.actor, workspace_id, {
      code: 'console.log("hi");\nreturn `${steps.say.output} from ${vars.brand}`;',
      output: "text",
      timeoutMs: 2000,
      memoryMb: 64,
      seed: 5,
      ...sample,
    });
    expect(tried).toMatchObject({ ok: true, output: "Hello Asha from Nefol", logs: ["hi"], seed: 5 });
    const runs = await h.ubyss.db.query(`select id from runs`);
    expect(runs).toHaveLength(1);
    expect(await h.ubyss.codeTry.sample(h.actor, workspace_id, "nothing")).toEqual({ input: {}, steps: {}, stepInputs: {}, from: null });
  });
});

describe("merge by key and by position", () => {
  const listOf = (key: string, items: unknown) => ({ kind: "code", key, code: `return ${JSON.stringify(items)};` });
  it("joins records from each input on a field, or item by item, with no model", async () => {
    h = await harness();
    const products = listOf("products", { products: [{ sku: "a", name: "Lotion" }, { sku: "b", name: "Serum" }] });
    const prices = listOf("prices", [{ sku: "b", price: 900 }, { sku: "c", price: 5 }]);
    const merge = (extra: Record<string, unknown>) => ({ kind: "merge", key: "joined", needs: ["products", "prices"], ...extra });
    for (const [extra, expected] of [
      [{ mode: "key", field: "sku" }, [{ sku: "a", name: "Lotion" }, { sku: "b", name: "Serum", price: 900 }]],
      [{ mode: "key", field: "sku", keep: "inner" }, [{ sku: "b", name: "Serum", price: 900 }]],
      [{ mode: "key", field: "sku", keep: "outer" }, [{ sku: "a", name: "Lotion" }, { sku: "b", name: "Serum", price: 900 }, { sku: "c", price: 5 }]],
      [{ mode: "position" }, [{ sku: "b", name: "Lotion", price: 900 }, { sku: "c", name: "Serum", price: 5 }]],
    ] as const) {
      const run = await workflow([products, prices, merge(extra)]);
      const r = await run("go");
      expect(r.status("joined")).toBe("succeeded");
      expect(JSON.parse(r.output("joined")!)).toEqual(expected);
    }
  });

  it("fails, catchably, when an input is not a list of records", async () => {
    h = await harness();
    const run = await workflow([
      text("words", "just words"),
      { kind: "merge", key: "joined", needs: ["words"], mode: "key", field: "sku" },
      text("rescue", "Caught: {{steps.joined.output}}", { needs: [{ step: "joined", type: "error" }] }),
    ]);
    const r = await run("go");
    expect(r.status("joined")).toBe("failed");
    expect(r.output("rescue")).toMatch(/^Caught: Words did not give a list of records/);
  });
});

describe("typed variables", () => {
  it("reads numbers, yes or no, lists and JSON as themselves, and refuses values that do not fit", async () => {
    h = await harness();
    await h.ubyss.variables.set(h.actor, null, "max_posts", { value: "3", type: "number" });
    await h.ubyss.variables.set(h.actor, null, "live", { value: "yes", type: "boolean" });
    await h.ubyss.variables.set(h.actor, null, "products", { value: "Lotion\n Serum \n\nTea", type: "list" });
    await h.ubyss.variables.set(h.actor, null, "brand", { value: '{"name":"Nefol","tone":{"word":"warm"}}', type: "json" });
    const run = await workflow([
      text("say", "{{vars.products | join:\", \"}} · first {{vars.products[0]}} · {{vars.brand.name}} is {{vars.brand.tone.word}} · {{vars.max_posts}}"),
      { kind: "code", key: "calc", needs: ["say"], code: "return { total: vars.max_posts * 2, live: vars.live === true, n: vars.products.length, tone: vars.brand.tone.word };" },
    ]);
    const r = await run("go");
    expect(r.output("say")).toBe("Lotion, Serum, Tea · first Lotion · Nefol is warm · 3");
    expect(JSON.parse(r.output("calc")!)).toEqual({ total: 6, live: true, n: 3, tone: "warm" });

    await expect(h.ubyss.variables.set(h.actor, null, "bad_n", { value: "three", type: "number" })).rejects.toThrow(/needs a number/);
    await expect(h.ubyss.variables.set(h.actor, null, "bad_b", { value: "maybe", type: "boolean" })).rejects.toThrow(/true or false/);
    await expect(h.ubyss.variables.set(h.actor, null, "bad_j", { value: "{nope", type: "json" })).rejects.toThrow(/not valid JSON/);
    // The type stays when a value is changed without one; listing shows the text as written.
    await h.ubyss.variables.set(h.actor, null, "max_posts", { value: "5" });
    const listed = await h.ubyss.variables.listOrg(h.actor);
    expect(listed.find((v) => v.key === "max_posts")).toMatchObject({ value: "5", type: "number" });
    expect(listed.find((v) => v.key === "products")).toMatchObject({ type: "list" });
  });
});

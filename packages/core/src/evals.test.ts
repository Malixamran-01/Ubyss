import { afterEach, describe, expect, it } from "vitest";
import { scoreByRule } from "./evals";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** A task type with no model: it writes the brief back, so expected answers are known. */
async function echo() {
  const saved = await h!.ubyss.workspaces.saveTaskType(h!.actor, h!.workspaceId, null, {
    key: "echo",
    name: "Echo",
    description: "",
    inputFields: [{ key: "q", label: "Question", type: "text", required: true }],
    workflow: { version: 1, steps: [{ kind: "text", key: "out", template: "Answer: {{input.q}}" }] },
  } as never);
  return saved.taskTypes.find((t) => t.key === "echo")!.id;
}

describe("evaluations (MVP item 39)", () => {
  it("runs each row as a task, scores it by a rule, and keeps runs to compare", async () => {
    h = await harness();
    const taskTypeId = await echo();
    const set = await h.ubyss.evals.save(h.actor, h.workspaceId, null, {
      taskTypeId,
      name: "Basics",
      scorer: { kind: "contains" },
      rows: [
        { brief: { q: "blue" }, expected: "blue" },
        { brief: { q: "red" }, expected: "green" },
      ],
    });
    expect(set.rows).toHaveLength(2);
    const started = await h.ubyss.evals.start(h.actor, h.workspaceId, set.id, "saved");
    expect(started.status).toBe("running");
    await h.settle();
    await h.ubyss.evals.tick();
    const run = (await h.ubyss.evals.runs(h.actor, h.workspaceId, set.id))[0]!;
    expect(run.status).toBe("done");
    expect(run.results.map((r) => r.score)).toEqual([1, 0]);
    expect(run.score).toBe(0.5);

    // A second run with another scorer sits beside the first.
    await h.ubyss.evals.save(h.actor, h.workspaceId, set.id, { taskTypeId, name: "Basics", scorer: { kind: "pattern" }, rows: [{ brief: { q: "blue" }, expected: "^Answer: \\w+$" }] });
    await h.ubyss.evals.start(h.actor, h.workspaceId, set.id, "saved");
    await h.settle();
    const runs = await h.ubyss.evals.runs(h.actor, h.workspaceId, set.id);
    expect(runs).toHaveLength(2);
    expect(runs[0]!.score).toBe(1);
    expect(runs[1]!.scorer.kind).toBe("contains");
  });

  it("scores with a model judge, and pays for it in the ledger", async () => {
    h = await harness();
    const taskTypeId = await echo();
    const set = await h.ubyss.evals.save(h.actor, h.workspaceId, null, {
      taskTypeId,
      name: "Judged",
      scorer: { kind: "judge", connectionId: h.connectionId, model: "mock-small", criteria: `[[json:${Buffer.from(JSON.stringify({ score: 4, reason: "close" })).toString("base64")}]]` },
      rows: [{ brief: { q: "blue" }, expected: "blue" }],
    });
    await h.ubyss.evals.start(h.actor, h.workspaceId, set.id, "saved");
    await h.settle();
    const [run] = await h.ubyss.evals.runs(h.actor, h.workspaceId, set.id);
    expect(run!.results[0]).toMatchObject({ status: "scored", score: 0.75 });
    expect(run!.results[0]!.reason).toContain("4/5");
    const [ledger] = await h.ubyss.db.query<{ n: string }>(`select count(*) as n from usage_ledger where role_key = 'evaluation judge'`);
    expect(Number(ledger!.n)).toBe(1);
    expect(run!.costUsd).toBeGreaterThan(0);
  });

  it("refuses brief fields the task type does not have", async () => {
    h = await harness();
    const taskTypeId = await echo();
    await expect(h.ubyss.evals.save(h.actor, h.workspaceId, null, { taskTypeId, name: "Bad", rows: [{ brief: { nope: "x" }, expected: "" }] })).rejects.toMatchObject({ status: 422 });
  });

  it("scores by rules", () => {
    expect(scoreByRule({ kind: "equals", caseSensitive: false }, " Yes ", "yes").score).toBe(1);
    expect(scoreByRule({ kind: "contains", caseSensitive: true }, "Paris", "paris").score).toBe(0);
    expect(scoreByRule({ kind: "pattern" }, "order 123", "\\d{3}").score).toBe(1);
    expect(scoreByRule({ kind: "pattern" }, "x", "(").reason).toContain("not a valid pattern");
    expect(scoreByRule({ kind: "json", field: "a.b" }, '{"a":{"b":"ok"}}', "ok").score).toBe(1);
  });
});

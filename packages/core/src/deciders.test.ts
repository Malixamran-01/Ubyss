import type { WorkflowDefinition } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";

/**
 * Approvals a model decides: a model role reads what the approval shows and the criteria, then approves,
 * rejects or asks for changes. People are asked only when it is unsure. The mock model answers what the
 * criteria script with [[decide:…]].
 */

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
});

/** The Research Brief workflow, with a model deciding its review. */
async function withDecider(h: Harness, decider: Record<string, unknown>) {
  const ws = await h.ubyss.workspaces.get(h.actor, h.workspaceId);
  const tt = ws.taskTypes.find((t) => t.key === "research-brief")!;
  const workflow = {
    ...tt.workflow,
    steps: tt.workflow.steps.map((s) => (s.key === "review" ? { ...s, decider } : s)),
  } as WorkflowDefinition;
  await h.ubyss.workspaces.saveTaskType(h.actor, h.workspaceId, "research-brief", { key: tt.key, name: tt.name, inputFields: tt.inputFields, workflow });
}

async function run(h: Harness, notes: string) {
  const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "Heat pumps", notes } });
  await h.settle();
  return h.ubyss.orchestrator.get(h.actor, started.id);
}

const inbox = async (h: Harness) => (await h.ubyss.orchestrator.inbox(h.actor, { kind: "approval" })).filter((i) => !i.resolved);

describe("approvals a model decides", () => {
  it("approves when the criteria hold, without asking anyone, and records the role and its reason", async () => {
    h = await harness();
    await withDecider(h, { role: "editor", criteria: "Approve a brief with a summary. {{input.notes}}" });
    const done = await run(h, "[[decide:approve]]");
    expect(done.status).toBe("succeeded");
    expect(await inbox(h)).toHaveLength(0);
    const review = done.steps.find((s) => s.key === "review")!;
    expect(review.decider).toMatchObject({ role: "Editor", state: "decided", decision: "approve", reason: expect.stringMatching(/chose approve/) });
    // The criteria were rendered with the brief before the model saw them.
    const [a] = await h.ubyss.db.query<{ decider: { criteria: string }; decided_by: string | null; decided_by_role: string; note: string }>(
      `select decider, decided_by, decided_by_role, note from approvals`,
    );
    expect(a!.decider.criteria).toBe("Approve a brief with a summary. [[decide:approve]]");
    expect(a!).toMatchObject({ decided_by: null, decided_by_role: "Editor", note: expect.stringMatching(/^Editor: /) });
    // The decision is paid for like any model call, and the trace and audit log name the role.
    const [ledger] = await h.ubyss.db.query<{ n: string }>(`select count(*) as n from usage_ledger where role_key = 'editor'`);
    expect(Number(ledger!.n)).toBe(2);
    const trace = await h.ubyss.insights.trace(h.actor, done.id);
    expect(JSON.stringify(trace.spans.find((s) => s.type === "step" && s.kind === "approval"))).toMatch(/Editor \(a model\)/);
    const [audit] = await h.ubyss.db.query<{ actor: string | null; detail: { decidedByRole: string } }>(`select actor, detail from audit_log where action = 'approval.approve'`);
    expect(audit).toMatchObject({ actor: null, detail: { decidedByRole: "Editor" } });
  });

  it("rejects when a criterion fails, and the task stops", async () => {
    h = await harness();
    await withDecider(h, { role: "editor", criteria: "Reject anything about heat. {{input.notes}}" });
    const done = await run(h, "[[decide:reject]]");
    expect(done.status).toBe("failed");
    expect(await inbox(h)).toHaveLength(0);
  });

  it("sends the draft back with the changes it names, and asks a person if the rewrite still falls short", async () => {
    h = await harness();
    await withDecider(h, { role: "editor", criteria: "{{input.notes}}" });
    const done = await run(h, "[[decide:changes]]");
    // One round of changes from the model, then its next answer goes to people instead of looping on.
    const changes = await h.ubyss.db.query<{ decision: string; note: string }>(`select decision, note from approvals where decision is not null order by requested_at`);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ decision: "changes", note: expect.stringMatching(/^Add the sources\./) });
    expect(done.status).toBe("waiting");
    const [item] = await inbox(h);
    expect(item!.body).toMatch(/already asked for changes once and would again/);
  });

  it("hands the approval to people with its reason when it is unsure, or rejects if told to", async () => {
    h = await harness();
    await withDecider(h, { role: "editor", criteria: "{{input.notes}}" });
    const waiting = await run(h, "[[decide:unsure]]");
    expect(waiting.status).toBe("waiting");
    const review = waiting.steps.find((s) => s.key === "review")!;
    expect(review.decider).toMatchObject({ state: "unsure", reason: expect.stringMatching(/^Editor was unsure/) });
    const [item] = await inbox(h);
    expect(item!.body).toMatch(/^Editor was unsure/);
    expect(review.approval?.approvalId).toBe(item!.approvalId);
    await h.ubyss.orchestrator.decide(h.actor, item!.approvalId!, { decision: "approve" });
    await h.settle();
    expect((await h.ubyss.orchestrator.get(h.actor, waiting.id)).status).toBe("succeeded");

    await withDecider(h, { role: "editor", criteria: "{{input.notes}}", whenUnsure: "reject" });
    const strict = await run(h, "[[decide:unsure]]");
    expect(strict.status).toBe("failed");
    expect(await inbox(h)).toHaveLength(0);
  });

  it("asks people when the model cannot answer", async () => {
    h = await harness();
    await withDecider(h, { role: "editor", criteria: "[[refuse]]" });
    const waiting = await run(h, "");
    expect(waiting.status).toBe("waiting");
    expect((await inbox(h))[0]!.body).toMatch(/could not answer/);
  });

  it("only a model role of the workspace may decide", async () => {
    h = await harness();
    await expect(withDecider(h, { role: "searcher", criteria: "Anything" })).rejects.toThrow(/must be decided by a model role/);
    await expect(withDecider(h, { role: "nobody", criteria: "Anything" })).rejects.toThrow(/does not have/);
  });
});

describe("a model answering Ask first rules", () => {
  it("allows a step the rules ask about, so the task runs without anyone", async () => {
    h = await harness();
    await h.ubyss.policies.set(h.actor, { workspaceId: h.workspaceId, connectionId: h.connectionId, effect: "ask" });
    await h.ubyss.workspaces.setPermissionDecider(h.actor, h.workspaceId, { role: "editor", criteria: "Allow research calls. [[decide:approve]]", whenUnsure: "ask" });
    const done = await run(h, "");
    // Only the review, which has no decider, waits on a person.
    expect(done.status).toBe("waiting");
    expect(done.steps.find((s) => s.key === "research")).toMatchObject({ status: "succeeded", decider: { state: "decided", decision: "approve" } });
    // The model is told what the step calls and sends, not only the warning.
    const [asked] = await h.ubyss.db.query<{ decider: { facts: string } }>(`select decider from approvals where kind = 'rule' order by requested_at limit 1`);
    expect(asked!.decider.facts).toMatch(/Step: Research \(a role step\), role Researcher\./);
    expect(asked!.decider.facts).toMatch(/Instructions it is given: Topic: Heat pumps/);
    expect((await inbox(h)).map((i) => i.title)).toEqual([expect.stringMatching(/^Approve the brief/)]);
    expect((await h.ubyss.workspaces.get(h.actor, h.workspaceId)).permissionDecider).toMatchObject({ role: "editor" });

    // Back to people: the next task asks a person first.
    await h.ubyss.workspaces.setPermissionDecider(h.actor, h.workspaceId, null);
    const next = await run(h, "");
    expect(next.steps.find((s) => s.key === "research")!.permission).toBeTruthy();
  });
});

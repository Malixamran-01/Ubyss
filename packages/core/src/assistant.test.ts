import type { WorkflowDefinition } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";

/** The editor assistant (MVP item 26): drafts are checked and never saved; fixes keep the step's key and kind. */
let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});
const script = (v: unknown) => `[[json:${Buffer.from(JSON.stringify(v)).toString("base64")}]]`;

describe("editor assistant", () => {
  it("drafts a task type that fits the format, adds the roles it needs to the file, and charges the workspace", async () => {
    h = await harness();
    const ws = await h.ubyss.workspaces.get(h.actor, h.workspaceId);
    const answer = {
      taskType: {
        key: "faq",
        name: "Answer a question",
        description: "",
        inputFields: [{ key: "question", label: "Question", type: "text", required: true }],
        workflow: { version: 1, steps: [{ kind: "role", key: "answer", role: "support", prompt: "Answer {{input.question}}" }] },
      },
      roles: [{ key: "support", name: "Support", description: "", instructions: "Be brief.", port: "model@1" }],
    };
    const out = await h.ubyss.assistant.draft(h.actor, h.workspaceId, { description: `Answer customer questions ${script(answer)}` });
    expect(out.file.taskType.key).toBe("faq");
    expect(out.file.roles.map((r) => r.key)).toEqual(["support"]);
    expect(out.problems).toEqual([]);
    expect(out.costUsd).toBeGreaterThan(0);
    // Nothing was saved.
    expect((await h.ubyss.workspaces.get(h.actor, h.workspaceId)).taskTypes.length).toBe(ws.taskTypes.length);
    const [ledger] = await h.ubyss.db.query<{ n: string }>(`select count(*) as n from usage_ledger where workspace_id = $1 and run_id is null`, [h.workspaceId]);
    expect(Number(ledger!.n)).toBe(1);
  });

  it("refuses a draft that still does not fit after one repair", async () => {
    h = await harness();
    await expect(h.ubyss.assistant.draft(h.actor, h.workspaceId, { description: `Nonsense ${script({ taskType: { key: "Bad Key" } })}` })).rejects.toMatchObject({ status: 422 });
    const [ledger] = await h.ubyss.db.query<{ n: string }>(`select count(*) as n from usage_ledger where workspace_id = $1 and run_id is null`, [h.workspaceId]);
    expect(Number(ledger!.n)).toBe(2);
  });

  it("explains a failed step and offers a fix only when it keeps the step's key and kind", async () => {
    h = await harness();
    const tt = (await h.ubyss.workspaces.get(h.actor, h.workspaceId)).taskTypes[0]!;
    const first = tt.workflow.steps[0]!;
    const run = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "power [[fail:9]]" } });
    await h.settle();
    const failed = await h.ubyss.orchestrator.get(h.actor, run.id);
    expect(failed.status).toBe("failed");
    const failedKey = failed.steps.find((s) => s.status === "failed")!.key;
    const step = tt.workflow.steps.find((s) => s.key === failedKey)!;
    const fix = { ...step, optional: true };
    // The scripted answer rides in the brief, which the assistant reads.
    await h.ubyss.db.query(`update runs set brief = brief || $2::jsonb where id = $1`, [run.id, JSON.stringify({ note: script({ explanation: "The model was down every time.", fix }) })]);
    const out = await h.ubyss.assistant.explain(h.actor, h.workspaceId, { runId: run.id, stepKey: failedKey });
    expect(out.explanation).toBe("The model was down every time.");
    expect(out.fix).toMatchObject({ key: failedKey, optional: true });

    await h.ubyss.db.query(`update runs set brief = brief || $2::jsonb where id = $1`, [run.id, JSON.stringify({ note: script({ explanation: "Renamed it.", fix: { ...first, key: "other" } as WorkflowDefinition["steps"][number] }) })]);
    expect((await h.ubyss.assistant.explain(h.actor, h.workspaceId, { runId: run.id, stepKey: failedKey })).fix).toBeNull();
  });
});

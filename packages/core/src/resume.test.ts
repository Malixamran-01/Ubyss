import type { InputField, WorkflowDefinition } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { UbyssError } from "./errors";
import { harness, type Harness } from "./test-helpers";

/**
 * Resuming a failed or cancelled task where it stopped: finished steps keep their results and are not
 * paid for again; what failed, and what follows it, runs again. The mock model fails while a step's
 * attempt is at most N for [[fail:N]], and always for [[refuse]].
 */

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
});

const request: InputField[] = [{ key: "request", label: "Request", type: "text", required: true }];
const say = (key: string, prompt: string, needs: string[], retry = { maxAttempts: 1, backoffMs: 0, factor: 1 }) => ({
  kind: "role" as const,
  key,
  role: "assistant",
  prompt,
  maxTokens: 200,
  output: "text" as const,
  timeoutMs: 60_000,
  optional: false,
  needs,
  retry,
});

async function setup(h: Harness, name: string, steps: WorkflowDefinition["steps"]) {
  const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name, defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
  const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, "custom", { key: "custom", name: "Custom", inputFields: request, workflow: { version: 1, steps } as WorkflowDefinition });
  return { ws, taskTypeId: saved.taskTypes.find((t) => t.key === "custom")!.id };
}

async function start(h: Harness, workspaceId: string, taskTypeId: string, brief: Record<string, string> = { request: "x" }) {
  const { id } = await h.ubyss.orchestrator.start(h.actor, { workspaceId, taskTypeId, brief });
  await h.settle();
  return h.ubyss.orchestrator.get(h.actor, id);
}

const calls = async (h: Harness, runId: string) =>
  (await h.ubyss.db.query<{ step_key: string }>(`select s.step_key from usage_ledger u join run_steps s on s.id = u.step_id where u.run_id = $1 order by u.at`, [runId])).map((r) => r.step_key);

describe("resuming a task", () => {
  it("runs only the failed step and what follows it, keeping what finished", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setup(h, "Resume", [say("one", "First.", []), say("two", "Second. [[fail:1]]", ["one"]), say("three", "Third.", ["two"])]);
    const failed = await start(h, ws.id, taskTypeId);
    expect(failed.status).toBe("failed");
    expect(await calls(h, failed.id)).toEqual(["one"]);

    const resumed = await h.ubyss.orchestrator.resume(h.actor, failed.id);
    expect(resumed.status).toBe("queued");
    await h.settle();
    const done = await h.ubyss.orchestrator.get(h.actor, failed.id);
    expect(done.status).toBe("succeeded");
    expect(done.resumes).toBe(1);
    // "one" was paid for once; "two" ran again and "three" ran for the first time.
    expect(await calls(h, failed.id)).toEqual(["one", "two", "three"]);
    expect(done.steps.filter((s) => s.key === "one")).toHaveLength(1);
    // The failure notice is answered by the resume.
    const problems = await h.ubyss.db.query(`select 1 from inbox_items where run_id = $1 and kind = 'problem' and resolved = false`, [failed.id]);
    expect(problems).toHaveLength(0);
  });

  it("picks up edits to the workflow: an edited step runs again with what follows it", async () => {
    h = await harness();
    const steps = [say("one", "First.", []), say("two", "Second. [[refuse]]", ["one"]), say("three", "Third.", ["two"])];
    const { ws, taskTypeId } = await setup(h, "Edited", steps);
    const failed = await start(h, ws.id, taskTypeId);
    expect(failed.status).toBe("failed");

    // As it ran, the same refusal comes back.
    await h.ubyss.orchestrator.resume(h.actor, failed.id, { workflow: "original" });
    await h.settle();
    expect((await h.ubyss.orchestrator.get(h.actor, failed.id)).status).toBe("failed");

    // Fixed in the editor: resuming with the saved workflow uses the fix and keeps "one".
    await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, "custom", {
      key: "custom",
      name: "Custom",
      inputFields: request,
      workflow: { version: 1, steps: [steps[0]!, say("two", "Second, fixed.", ["one"]), steps[2]!] } as WorkflowDefinition,
    });
    await h.ubyss.orchestrator.resume(h.actor, failed.id);
    await h.settle();
    const done = await h.ubyss.orchestrator.get(h.actor, failed.id);
    expect(done.status).toBe("succeeded");
    expect(done.resumes).toBe(2);
    expect((await calls(h, failed.id)).filter((k) => k === "one")).toHaveLength(1);
  });

  it("starts retries afresh, so a step that used up its attempts gets them again", async () => {
    h = await harness();
    const retry = { maxAttempts: 2, backoffMs: 0, factor: 1 };
    const { ws, taskTypeId } = await setup(h, "Retries", [say("one", "Flaky. [[fail:3]]", [], retry)]);
    const failed = await start(h, ws.id, taskTypeId);
    expect(failed.status).toBe("failed");
    await h.ubyss.orchestrator.resume(h.actor, failed.id);
    await h.settle();
    // Attempt 3 fails, and the retry the resume allows (attempt 4) succeeds.
    const done = await h.ubyss.orchestrator.get(h.actor, failed.id);
    expect(done.status).toBe("succeeded");
    const attempts = await h.ubyss.db.query<{ attempt: number; status: string }>(`select attempt, status from run_steps where run_id = $1 order by attempt`, [failed.id]);
    // The two attempts before the resume are kept as history.
    expect(attempts.map((a) => a.status)).toEqual(["superseded", "superseded", "failed", "succeeded"]);
  });

  it("carries on a failed repeat with its sub-tasks, keeping the ones that finished", async () => {
    h = await harness();
    const child = await setup(h, "Child", [say("work", "Work on {{input.request}}", [])]);
    const caller = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Caller", defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
    const saved = await h.ubyss.workspaces.saveTaskType(h.actor, caller.id, "custom", {
      key: "custom",
      name: "Custom",
      inputFields: request,
      workflow: {
        version: 1,
        steps: [
          {
            kind: "workspace",
            key: "each",
            workspace: child.ws.id,
            taskType: "custom",
            inputs: { request: "{{loop.item}}" },
            repeat: { mode: "each", items: "{{input.request}}", max: 5, parallel: 1 },
            optional: false,
            timeoutMs: 3_600_000,
          },
          say("sum", "Sum up the results.", ["each"]),
        ],
      } as WorkflowDefinition,
    });
    const failed = await start(h, caller.id, saved.taskTypes.find((t) => t.key === "custom")!.id, { request: '["apples", "pears [[fail:1]]"]' });
    expect(failed.status).toBe("failed");
    expect(failed.error).toMatch(/Sub-task 2 of 2 failed/);
    const childrenBefore = await h.ubyss.db.query<{ id: string; status: string }>(`select id, status from runs where parent_run_id = $1 order by iteration`, [failed.id]);
    expect(childrenBefore.map((c) => c.status)).toEqual(["succeeded", "failed"]);

    await h.ubyss.orchestrator.resume(h.actor, failed.id);
    await h.settle();
    const done = await h.ubyss.orchestrator.get(h.actor, failed.id);
    expect(done.error).toBeNull();
    expect(done.status).toBe("succeeded");
    // The same two sub-tasks: the first kept, the second resumed in place.
    const childrenAfter = await h.ubyss.db.query<{ id: string; status: string; resumes: number }>(`select id, status, resumes from runs where parent_run_id = $1 order by iteration`, [failed.id]);
    expect(childrenAfter.map((c) => c.id)).toEqual(childrenBefore.map((c) => c.id));
    expect(childrenAfter.map((c) => [c.status, c.resumes])).toEqual([
      ["succeeded", 0],
      ["succeeded", 1],
    ]);
    expect(done.steps.find((s) => s.key === "each")!.output).toContain("apples");
  });

  it("refuses what cannot be resumed", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setup(h, "Stops", [{ kind: "stop", key: "halt", outcome: "fail", message: "Not for us.", optional: false, needs: [] } as never]);
    const stopped = await start(h, ws.id, taskTypeId);
    expect(stopped.status).toBe("failed");
    await expect(h.ubyss.orchestrator.resume(h.actor, stopped.id)).rejects.toThrow(UbyssError);
    await expect(h.ubyss.orchestrator.resume(h.actor, stopped.id)).rejects.toMatchObject({ detail: expect.stringMatching(/ended at a Stop step/) });

    const ok = await setup(h, "Fine", [say("one", "Fine.", [])]);
    const done = await start(h, ok.ws.id, ok.taskTypeId);
    await expect(h.ubyss.orchestrator.resume(h.actor, done.id)).rejects.toMatchObject({ detail: expect.stringMatching(/Only a failed or cancelled task/) });
  });
});

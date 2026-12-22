import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("Ubyss events as triggers (MVP item 34)", () => {
  it("starts an error workflow when a task fails, and never again for its own failure", async () => {
    h = await harness();
    const stop = h.ubyss.triggers.listen(h.ubyss.bus);
    const ws = await h.ubyss.workspaces.get(h.actor, h.workspaceId);
    const field = ws.taskTypes[0]!.inputFields[0]!.key;
    const { trigger } = await h.ubyss.triggers.create(h.actor, h.workspaceId, {
      name: "Errors",
      kind: "system",
      taskTypeId: h.taskTypeId,
      eventTypes: ["task.failed", "made.up"],
      brief: { [field]: "Look into {{event.data.task.title}} [[fail:9]]" },
    });
    expect(trigger.eventTypes).toEqual(["task.failed"]);
    await expect(h.ubyss.triggers.create(h.actor, h.workspaceId, { name: "x", kind: "system", taskTypeId: h.taskTypeId, eventTypes: ["nope"] })).rejects.toMatchObject({ status: 422 });

    // A task fails: the error workflow starts once, and its own failure starts nothing.
    await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { [field]: "Broken [[fail:9]]" } });
    for (let i = 0; i < 6; i++) {
      await h.settle();
      await h.ubyss.triggers.processEvents();
    }
    const runs = await h.ubyss.db.query<{ status: string; trigger_chain: unknown }>(`select status, trigger_chain from runs order by created_at`);
    expect(runs).toHaveLength(2);
    expect(runs.every((r) => r.status === "failed")).toBe(true);
    const log = await h.ubyss.triggers.events(h.actor, h.workspaceId, trigger.id);
    expect(log.map((e) => e.outcome).sort()).toEqual(["skipped", "started"]);
    stop();
  });

  it("reports a publish to triggers in that workspace", async () => {
    h = await harness();
    const stop = h.ubyss.triggers.listen(h.ubyss.bus);
    const ws = await h.ubyss.workspaces.get(h.actor, h.workspaceId);
    const tt = ws.taskTypes[0]!;
    const { trigger } = await h.ubyss.triggers.create(h.actor, h.workspaceId, {
      name: "Published",
      kind: "system",
      taskTypeId: h.taskTypeId,
      eventTypes: ["task_type.published"],
      brief: { [tt.inputFields[0]!.key]: "{{event.data.taskType.name}}" },
      filter: { match: "all", conditions: [{ path: "data.taskType.key", op: "is", value: "other" }] },
    });
    await h.ubyss.workspaces.saveTaskType(h.actor, h.workspaceId, tt.key, { key: tt.key, name: tt.name, description: tt.description, inputFields: tt.inputFields, workflow: tt.workflow });
    await h.settle();
    await h.ubyss.triggers.processEvents();
    const log = await h.ubyss.triggers.events(h.actor, h.workspaceId, trigger.id);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ type: "task_type.published", outcome: "filtered" });
    stop();
  });
});

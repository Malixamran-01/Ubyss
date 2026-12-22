import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";
import { starterFromEnv } from "./starter";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("starter connections (MVP item 40)", () => {
  it("adds the server's connections to every organisation, locks them, and refuses calls once the allowance is used", async () => {
    h = await harness();
    const { Starters } = await import("./starter");
    const starters = new Starters(h.ubyss.db, h.ubyss.connections, { allowanceUsd: 0.000001, connections: [{ key: "mock", moduleId: "ubyss/mock-model", name: "Starter models", values: {} }] });
    await starters.ensureAll();
    await starters.ensureAll();
    const list = await h.ubyss.connections.list(h.actor);
    const mine = list.filter((c) => c.starter);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.starter).toMatchObject({ allowanceUsd: 0.000001, spentUsd: 0 });

    await expect(h.ubyss.connections.update(h.actor, mine[0]!.id, { values: { x: 1 } })).rejects.toMatchObject({ status: 403 });
    await expect(h.ubyss.connections.remove(h.actor, mine[0]!.id)).rejects.toMatchObject({ status: 403 });
    // Turning it off stays open.
    await h.ubyss.connections.setDisabled(h.actor, mine[0]!.id, true);
    await h.ubyss.connections.setDisabled(h.actor, mine[0]!.id, false);

    // A task on it is refused: the allowance cannot pay for even one call.
    const ws = await h.ubyss.workspaces.get(h.actor, h.workspaceId);
    for (const r of ws.roles.filter((r) => r.port === "model@1")) await h.ubyss.workspaces.assignRole(h.actor, h.workspaceId, r.key, { connectionId: mine[0]!.id, model: "mock-small" });
    const run = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "hello" } });
    await h.settle();
    const done = await h.ubyss.orchestrator.get(h.actor, run.id);
    expect(done.status).toBe("failed");
    expect(JSON.stringify(done.steps.map((s) => s.error))).toContain("starter allowance is used up");
    expect(await starters.allowance(h.actor.orgId)).toMatchObject({ allowanceUsd: 0.000001 });

    // Taken out of the settings: removed from the organisation.
    await new Starters(h.ubyss.db, h.ubyss.connections, { allowanceUsd: 1, connections: [] }).ensureAll();
    expect((await h.ubyss.connections.list(h.actor)).filter((c) => c.starter)).toHaveLength(0);
  });

  it("reads its settings from the environment", () => {
    expect(starterFromEnv({})).toBeUndefined();
    const got = starterFromEnv({ UBYSS_STARTER_CONNECTIONS: '[{"key":"openai","moduleId":"ubyss/openai-compatible","name":"Starter","values":{}}]', UBYSS_STARTER_ALLOWANCE_USD: "2.5" });
    expect(got).toMatchObject({ allowanceUsd: 2.5, connections: [{ key: "openai" }] });
  });
});

import { newId } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("a connection on one person's own plan", () => {
  it("does only the tasks its owner starts, so a plan is never shared across a team", async () => {
    h = await harness();
    const other = newId();
    await h.ubyss.db.query(`insert into users (id, email, name) values ($1, 'sam@example.com', 'Sam')`, [other]);
    await h.ubyss.db.query(`update connections set personal_user_id = $2 where id = $1`, [h.connectionId, other]);

    const listed = (await h.ubyss.connections.list(h.actor)).find((c) => c.id === h!.connectionId)!;
    expect(listed.personal).toEqual({ userId: other, name: "Sam" });
    // Nobody else signs it in or changes it.
    await expect(h.ubyss.connections.oauthTarget(h.actor, h.connectionId)).rejects.toMatchObject({ status: 403, detail: expect.stringMatching(/only its owner/i) });

    const refused = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "Tide pools" } });
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, refused.id);
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/runs on Sam's own plan, so it only does tasks they start/);
    expect(await h.ubyss.db.query(`select 1 from usage_ledger`)).toHaveLength(0);

    // The owner's own task goes through.
    await h.ubyss.db.query(`update connections set personal_user_id = $2 where id = $1`, [h.connectionId, h.actor.userId]);
    const mine = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "Tide pools" } });
    await h.settle();
    expect((await h.ubyss.orchestrator.get(h.actor, mine.id)).status).not.toBe("failed");
  });
});

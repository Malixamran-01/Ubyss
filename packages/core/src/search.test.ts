import { newId } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { MARK_END, MARK_START, searchTerms } from "./search";
import { harness, type Harness } from "./test-helpers";

let h: Harness;
afterEach(async () => h?.close());

/** A task with this title and result, made through the normal start path and then given its result. */
async function task(title: string, output: string | null = null, topic = "x"): Promise<string> {
  const { id } = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic } });
  await h.ubyss.db.query(`update runs set title = $2, output = $3 where id = $1`, [id, title, output]);
  return id;
}

describe("search across workspaces", () => {
  it("finds tasks by title, brief and result, and ranks a title match first", async () => {
    h = await harness();
    const inResult = await task("Quarterly notes", "Heat pumps cut running costs in cold climates by a third.");
    const inTitle = await task("Heat pumps for small homes");
    const inBrief = await task("Something else", null, "heat pump installers in Leeds");
    await task("Unrelated", "Nothing to see");

    const found = await h.ubyss.search.run(h.actor, { q: "heat pumps" });
    const ids = found.tasks.map((t) => t.id);
    expect(ids[0]).toBe(inTitle);
    expect(ids).toEqual(expect.arrayContaining([inResult, inBrief]));
    expect(ids).toHaveLength(3);

    const hit = found.tasks.find((t) => t.id === inResult)!;
    expect(hit.snippet).toContain(`${MARK_START}Heat${MARK_END}`);
    expect(hit.workspaceName).toBeTruthy();
    expect(found.workflows.length).toBe(0);
  });

  it("matches while typing and through typos in titles", async () => {
    h = await harness();
    const id = await task("Refill stations in supermarkets");
    expect((await h.ubyss.search.run(h.actor, { q: "superm" })).tasks.map((t) => t.id)).toEqual([id]);
    expect((await h.ubyss.search.run(h.actor, { q: "refil stations" })).tasks.map((t) => t.id)).toEqual([id]);
    // A finished word is not read as the start of a different word that shares its stem.
    const human = await task("Human height and genetics");
    const hum = await task("Why the pump is humming");
    expect((await h.ubyss.search.run(h.actor, { q: "humming" })).tasks.map((t) => t.id)).toEqual([hum]);
    expect((await h.ubyss.search.run(h.actor, { q: "hum" })).tasks.map((t) => t.id)).toEqual(expect.arrayContaining([human, hum]));
  });

  it("finds workflows by name", async () => {
    h = await harness();
    const found = await h.ubyss.search.run(h.actor, { q: "research" });
    expect(found.workflows.map((w) => w.id)).toContain(h.taskTypeId);
  });

  it("never shows another person's private workspace", async () => {
    h = await harness();
    await task("Public heat pump note");
    const other = newId();
    await h.ubyss.db.query(`insert into users (id, email, name) values ($1, 'other@localhost', 'Other')`, [other]);
    await h.ubyss.db.query(`insert into memberships (org_id, user_id, role) values ($1, $2, 'editor')`, [h.actor.orgId, other]);
    const hidden = await h.ubyss.workspaces.create({ orgId: h.actor.orgId, userId: other }, { blank: true, private: true });
    const secret = newId();
    await h.ubyss.db.query(
      `insert into runs (id, org_id, workspace_id, task_type_id, root_run_id, title, brief, workflow, status, output, budget_usd)
       select $1, org_id, $2, task_type_id, $1, 'Secret heat pump plan', brief, workflow, 'succeeded', 'heat pump', budget_usd from runs limit 1`,
      [secret, hidden.id],
    );
    const mine = await h.ubyss.search.run(h.actor, { q: "heat pump" });
    expect(mine.tasks.map((t) => t.id)).not.toContain(secret);
    const theirs = await h.ubyss.search.run({ orgId: h.actor.orgId, userId: other }, { q: "heat pump" });
    expect(theirs.tasks.map((t) => t.id)).toContain(secret);
    // Scoped to one workspace.
    const scoped = await h.ubyss.search.run(h.actor, { q: "heat pump", workspaceId: h.workspaceId });
    expect(scoped.tasks.every((t) => t.workspaceId === h.workspaceId)).toBe(true);
  });

  it("treats query syntax as plain words and survives very long results", async () => {
    h = await harness();
    // Past the 200,000-character cut only the start is indexed; the task still saves.
    const long = `needle ${"filler words ".repeat(60_000)}`;
    const id = await task("Long one", long);
    for (const q of ["needle", "needle & | ! :* ( ) '", "''", "   ", "<-> needle"]) {
      const found = await h.ubyss.search.run(h.actor, { q });
      if (searchTerms(q).length) expect(found.tasks.map((t) => t.id)).toEqual([id]);
      else expect(found.tasks).toEqual([]);
    }
  });
});

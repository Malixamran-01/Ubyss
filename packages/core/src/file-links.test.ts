import type { InputField, WorkflowDefinition } from "@ubyss/contract";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { linkedSteps, linkToken, readLinkToken } from "./file-links";
import { harness, type Harness } from "./test-helpers";

/** Public links to task files (MVP item 9). */

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
});

const fields: InputField[] = [{ key: "request", label: "Request", type: "text", required: true }];
const card = { kind: "image", key: "card", canvas: { width: 64, height: 64, background: "#1d3a8a" }, name: "card", ops: [] };
const post = { kind: "text", key: "post", needs: ["card"], template: "See {{steps.card.links}}" };

async function run(publicLinks: boolean) {
  const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Links", defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
  if (publicLinks) await h.ubyss.fileLinks.setEnabled(h.actor, ws.id, true);
  const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, null, { key: "job", name: "Job", inputFields: fields, workflow: { version: 1, steps: [card, post] } as WorkflowDefinition });
  const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId: saved.taskTypes.find((t) => t.key === "job")!.id, brief: { request: "x" } });
  await h.settle();
  return { ws, r: await h.ubyss.orchestrator.get(h.actor, started.id) };
}

describe("public file links", () => {
  it("signs tokens so a forged or altered one is refused", async () => {
    h = await harness();
    const id = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    const token = linkToken(id);
    expect(token).toHaveLength(43);
    expect(readLinkToken(token)).toBe(id);
    const flipped = token.slice(0, 30) + (token[30] === "A" ? "B" : "A") + token.slice(31);
    expect(readLinkToken(flipped)).toBeNull();
    expect(readLinkToken(token.slice(0, 42))).toBeNull();
    expect(readLinkToken("../../etc/passwd")).toBeNull();
  });

  it("finds the steps whose links a template reads", () => {
    expect([...linkedSteps(["{{steps.card.links}} and {{ steps.reel.links | count }}", "{{steps.other.files}}"])]).toEqual(["card", "reel"]);
  });

  it("gives a task public links for the files a step made, once per file", async () => {
    h = await harness();
    const { ws, r } = await run(true);
    expect(r.status).toBe("succeeded");
    const out = r.steps.find((s) => s.key === "post")!.output!;
    const url = /http:\/\/localhost:8787\/p\/([A-Za-z0-9_-]{43})\/card\.png/.exec(out);
    expect(url, out).not.toBeNull();
    const links = await h.ubyss.fileLinks.list(h.actor.orgId, { workspaceId: ws.id });
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ taskId: r.id, fileName: "card.png", createdBy: "A task", opens: 0 });
    const opened = await h.ubyss.fileLinks.open(url![1]!);
    expect((await sharp(opened!.data).metadata()).width).toBe(64);
    expect((await h.ubyss.fileLinks.list(h.actor.orgId, { workspaceId: ws.id }))[0]!.opens).toBe(1);
  });

  it("fails the step in words when the workspace has public links off", async () => {
    h = await harness();
    const { ws, r } = await run(false);
    expect(r.status).toBe("failed");
    expect(r.steps.find((s) => s.key === "post")!.error).toMatch(/public links, which are off in this workspace/);
    expect(await h.ubyss.fileLinks.list(h.actor.orgId, { workspaceId: ws.id })).toHaveLength(0);
  });

  it("revokes links one by one, or all of them when links are turned off", async () => {
    h = await harness();
    const { ws, r } = await run(true);
    const fileId = r.steps.find((s) => s.key === "card")!.files![0]!.id;
    const made = await h.ubyss.fileLinks.create(h.actor, fileId, "1h");
    const token = made.url.split("/p/")[1]!.split("/")[0]!;
    expect(new Date(made.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(3_600_000);
    expect(await h.ubyss.fileLinks.open(token)).not.toBeNull();
    await h.ubyss.fileLinks.revoke(h.actor, made.id);
    expect(await h.ubyss.fileLinks.open(token)).toBeNull();
    const second = await h.ubyss.fileLinks.create(h.actor, fileId, "30d");
    expect(await h.ubyss.fileLinks.setEnabled(h.actor, ws.id, false)).toEqual({ enabled: false, revoked: 2 });
    await h.ubyss.fileLinks.setEnabled(h.actor, ws.id, true);
    expect(await h.ubyss.fileLinks.open(second.url.split("/p/")[1]!.split("/")[0]!)).toBeNull();
    await expect(h.ubyss.fileLinks.create(h.actor, fileId, "7d")).resolves.toMatchObject({ fileName: "card.png" });
    await h.ubyss.fileLinks.setEnabled(h.actor, ws.id, false);
    await expect(h.ubyss.fileLinks.create(h.actor, fileId, "7d")).rejects.toMatchObject({ status: 409 });
    const actions = await h.ubyss.db.query<{ action: string }>(`select action from audit_log where action like 'file_link%' order by at`);
    expect(actions.map((a) => a.action)).toEqual(expect.arrayContaining(["file_link.create", "file_link.revoke", "file_links.disable", "file_links.enable"]));
  });

  it("stops a link when it ends", async () => {
    h = await harness();
    const { r } = await run(true);
    const made = await h.ubyss.fileLinks.create(h.actor, r.steps.find((s) => s.key === "card")!.files![0]!.id, "1d");
    await h.ubyss.db.query(`update file_links set expires_at = now() - interval '1 second' where id = $1`, [made.id]);
    expect(await h.ubyss.fileLinks.open(made.url.split("/p/")[1]!.split("/")[0]!)).toBeNull();
  });
});

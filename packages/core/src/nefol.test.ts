import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { workflowDefinitionSchema } from "@ubyss/contract";
import http from "@ubyss/module-http-api";
import sharp from "sharp";
import { expect, it } from "vitest";
import { harness } from "./test-helpers";
import { saveUpload } from "./files";
import { findFfmpeg } from "./media-step";

it.skipIf(!findFfmpeg())("NEFOL uses both gates, actual media, a single mock publish and a delayed status request", async () => {
  const calls: string[] = [];
  const h = await harness({ modules: [http], fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    if (path === "/publish") {
      expect(JSON.parse(String(init?.body)).mimeType).toBe("video/mp4");
      expect(new Headers(init?.headers).get("idempotency-key")).toBeTruthy();
      return Response.json({ id: "mockjob" });
    }
    return Response.json({ published: calls.length > 2, cost: 0.02 });
  } });
  try {
    const { actor, ubyss } = h;
    const { workspaces, orchestrator } = ubyss;
    const ws = await workspaces.create(actor, { blank: true, name: "Campaign", defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
    const api = await ubyss.connections.create(actor, { moduleId: "ubyss/http-api", name: "Publisher", values: { baseUrl: "https://publish.test/", authType: "none" } });
    await workspaces.createRole(actor, ws.id, { key: "publisher", name: "Publisher", port: "tool@1" });
    await workspaces.assignRole(actor, ws.id, "publisher", { connectionId: api.id, model: "request" });
    const def = JSON.parse(readFileSync(new URL("../../../plugins/ubyss/skills/ubyss/examples/nefol.json", import.meta.url), "utf8"));
    const saved = await workspaces.saveTaskType(actor, ws.id, null, { ...def, workflow: workflowDefinitionSchema.parse(def.workflow) });
    const where = { orgId: actor.orgId, workspaceId: ws.id };
    const photo = await saveUpload(ubyss.db, where, { name: "frame.png", mimeType: "image/png", data: await sharp({ create: { width: 800, height: 800, channels: 3, background: "navy" } }).png().toBuffer() });
    const voice = await saveUpload(ubyss.db, where, { name: "mock.mp3", mimeType: "audio/mpeg", data: execFileSync("ffmpeg", ["-loglevel","error","-f","lavfi","-i","sine=frequency=440:duration=2","-f","mp3","pipe:1"]) });
    await workspaces.store(actor, ws.id, "recent", "set", "old", true);
    const { id } = await orchestrator.start(actor, { workspaceId: ws.id, taskTypeId: saved.taskTypes.find(t => t.key === "nefol")!.id,
      brief: { products: '[{"id":"old","weight":99},{"id":"new","weight":1}]', photo: photo.url, voice: voice.url } });
    for (const key of ["frameapproval", "publishapproval"]) {
      await h.settle();
      const run = await orchestrator.get(actor, id);
      expect(run.steps.find(s => s.key === key)?.status, run.error ?? JSON.stringify(run.steps.map(s => [s.key,s.error]))).toBe("waiting");
      expect(calls).toEqual([]);
      const item = (await orchestrator.inbox(actor, { kind: "approval" })).find(i => i.runId === id && !i.resolved)!;
      await orchestrator.decide(actor, item.approvalId!, { decision: "approve" });
    }
    await h.settle();
    for (let poll = 0; poll < 2; poll++) {
      await new Promise(resolve => setTimeout(resolve, 1100));
      await h.settle();
    }
    const run = await orchestrator.get(actor, id);
    expect(run.status, run.error ?? JSON.stringify(run.steps.map(s => [s.key,s.status,s.error]))).toBe("succeeded");
    expect(calls).toEqual(["/publish","/status/mockjob","/status/mockjob"]);
    expect((await workspaces.store(actor, ws.id, "recent", "list")).result).toContainEqual({ key: "new", value: { published: true, cost: 0.02 } });
  } finally { await h.close(); }
}, 60000);

it("checkpoints each page and write batch, and logs each request", async () => {
  const calls: string[] = [];
  const h = await harness({ modules: [http], fetch: async (url, init) => {
    calls.push(String(init?.body ?? new URL(String(url)).search));
    return Response.json({ ok: true });
  } });
  try {
    const { actor, ubyss, workspaceId } = h;
    const conn = await ubyss.connections.create(actor, { moduleId: "ubyss/http-api", name: "Publisher", values: { baseUrl: "https://publish.test/", authType: "none" } });
    await ubyss.workspaces.assignRole(actor, workspaceId, "searcher", { connectionId: conn.id, model: "request" });
    const workflow = workflowDefinitionSchema.parse({ version: 1, steps: [
      { kind: "approval", key: "gate", title: "Allow the requests", show: "Mock service" },
      { kind: "tool", key: "pages", role: "searcher", args: { method: "GET", path: "pages" }, http: { method: "GET", encoding: "json", response: "json", pages: 2 } },
      { kind: "tool", key: "batches", role: "searcher", args: { method: "POST", path: "write", body: "[1,2,3]" }, http: { method: "POST", encoding: "json", response: "json", batchSize: 2 } },
    ] });
    const ws = await ubyss.workspaces.saveTaskType(actor, workspaceId, null, { key: "batches", name: "Batches", inputFields: [{key:"query",label:"Query",type:"text",required:false}], workflow });
    const run = await ubyss.orchestrator.start(actor, { workspaceId, taskTypeId: ws.taskTypes.find(t => t.key === "batches")!.id, brief: {} });
    await h.settle();
    const item = (await ubyss.orchestrator.inbox(actor, { kind: "approval" })).find(i => i.runId === run.id)!;
    await ubyss.orchestrator.decide(actor, item.approvalId!, { decision: "approve" });
    await h.settle();
    const result = await ubyss.orchestrator.get(actor, run.id);
    expect(result.status, result.error ?? "").toBe("succeeded");
    expect(calls).toEqual(["?page=1","?page=2","[1,2]","[3]"]);
    expect(await ubyss.db.query("select state from http_outbox where state='sent'")).toHaveLength(2);
  } finally { await h.close(); }
});

it("never automatically repeats an HTTP write after losing a worker mid-delivery", async () => {
  const seen: string[] = [];
  const h = await harness({ modules: [http], fetch: async url => {
    seen.push(String(url));
    return Response.json({ok:true});
  } });
  try {
    const { actor, workspaceId, ubyss } = h;
    const conn = await ubyss.connections.create(actor, { moduleId: "ubyss/http-api", name: "Sink", values: { baseUrl: "https://sink.test/", authType: "none" } });
    await ubyss.workspaces.assignRole(actor, workspaceId, "searcher", { connectionId: conn.id, model: "request" });
    const workflow = workflowDefinitionSchema.parse({ version: 1, steps: [
      { kind: "tool", key: "write", role: "searcher", args: { method: "POST", path: "new", body: "{}" }, http: { method: "POST", encoding: "json", response: "json" } },
    ] });
    const ws = await ubyss.workspaces.saveTaskType(actor, workspaceId, null, {
      key: "once", name: "Write once", inputFields: [{ key: "note", label: "Note", type: "text", required: false }], workflow,
    });
    const taskTypeId = ws.taskTypes.find(t => t.key === "once")!.id;
    const run = await ubyss.orchestrator.start(actor, { workspaceId, taskTypeId, brief: {} });
    await ubyss.db.query(`with stale as (
      insert into run_steps(id,run_id,step_key,kind,attempt,status,started_at)
      values(gen_random_uuid(), $1, 'write','tool',1,'running',now()) returning id
    ) insert into http_outbox(step_id,part,state) select id,0,'sending' from stale`, [run.id]);
    await h.settle();
    const result = await ubyss.orchestrator.get(actor, run.id);
    expect(result.status).toBe("failed");
    expect(result.steps).toHaveLength(1);
    expect(result.error).toContain("Check the destination");
    expect(seen).toEqual([]);
  } finally { await h.close(); }
});

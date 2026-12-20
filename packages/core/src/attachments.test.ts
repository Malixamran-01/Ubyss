import { workflowDefinitionSchema, type InputField, type WorkflowDefinition } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { fileIdsIn } from "./attachments";
import { saveUpload } from "./files";
import { harness, type Harness } from "./test-helpers";

/** Files as step inputs (MVP item 6): a brief's file field, read by a model step that attaches it. */

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
});

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
const fields: InputField[] = [
  { key: "request", label: "Request", type: "text", required: true },
  { key: "photo", label: "Photo", type: "file", required: true },
];

async function setUp(steps: unknown[]) {
  const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Files", defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
  const def = workflowDefinitionSchema.parse({ version: 1, steps }) as WorkflowDefinition;
  const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, "custom", { key: "custom", name: "Files", inputFields: fields, workflow: def });
  return { ws, taskTypeId: saved.taskTypes[0]!.id };
}

describe("files as step inputs", () => {
  it("finds file links in rendered text, each once", () => {
    const id = "0192f0e4-1b2c-7d3e-8f40-123456789abc";
    expect(fileIdsIn([`http://x/v1/files/${id}\n/v1/files/${id}`, "no links"])).toEqual([id]);
  });

  it("hands an uploaded image to the model and puts a text file in the prompt", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setUp([{ kind: "role", key: "look", role: "assistant", prompt: "Describe {{input.request}}", attach: ["{{input.photo}}"] }]);
    const photo = await saveUpload(h.ubyss.db, { orgId: h.actor.orgId, workspaceId: ws.id }, { name: "shelf.png", mimeType: "image/png", data: PNG });
    const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: "the shelf", photo: photo.url } });
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, started.id);
    expect(run.status).toBe("succeeded");
    expect(run.output).toBe("[mock-small] Describe the shelf (read shelf.png image/png)");
    // The task claimed the upload, so it goes when the task does.
    const [row] = await h.ubyss.db.query<{ run_id: string }>(`select run_id from files where id = $1`, [photo.id]);
    expect(row!.run_id).toBe(started.id);
  });

  it("puts text files in the prompt for any model", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setUp([{ kind: "role", key: "read", role: "assistant", prompt: "Sum up", attach: ["{{input.photo}}"] }]);
    const csv = await saveUpload(h.ubyss.db, { orgId: h.actor.orgId, workspaceId: ws.id }, { name: "sales.csv", mimeType: "text/csv", data: Buffer.from("month,total\nMay,40\n") });
    const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: "x", photo: csv.url } });
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, started.id);
    expect(run.status).toBe("succeeded");
    const [row] = await h.ubyss.db.query<{ input: { prompt: string; attached: string[] } }>(`select input from run_steps where run_id = $1 and step_key = 'read'`, [started.id]);
    expect(row!.input.prompt).toContain("Attached file sales.csv");
    expect(row!.input.prompt).toContain("May,40");
    expect(row!.input.attached).toEqual(["sales.csv"]);
  });

  it("refuses a brief whose file field is not a file of this workspace, and attach entries that give no files", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setUp([{ kind: "role", key: "look", role: "assistant", prompt: "Look", attach: ["{{input.photo}}"] }]);
    await expect(h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: "x", photo: "a picture" } })).rejects.toThrow(/brief is not complete/);
    await expect(
      h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: "x", photo: "/v1/files/0192f0e4-1b2c-7d3e-8f40-123456789abc" } }),
    ).rejects.toThrow(/not in this workspace/);
    await expect(setUp([{ kind: "role", key: "look", role: "assistant", prompt: "Look", attach: ["{{input.request}}"] }])).rejects.toThrow();
  });

  it("refuses files a model step cannot read, before anything is spent", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setUp([{ kind: "role", key: "look", role: "assistant", prompt: "Look", attach: ["{{input.photo}}"] }]);
    const zip = await saveUpload(h.ubyss.db, { orgId: h.actor.orgId, workspaceId: ws.id }, { name: "clip.mp4", mimeType: "video/mp4", data: Buffer.from("not really a video") });
    const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { request: "x", photo: zip.url } });
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, started.id);
    expect(run.status).toBe("failed");
    expect(run.steps.find((s) => s.key === "look")!.error).toMatch(/clip\.mp4 is video\/mp4, which a model step cannot read/);
    expect(Number(run.costUsd ?? 0)).toBe(0);
  });
});

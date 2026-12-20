import type { AgentEvent, FileInput, InputField, WorkflowDefinition } from "@ubyss/contract";
import { defineModule } from "@ubyss/module-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { shapeFiles } from "./attachments";
import { saveUpload, sweepUploads } from "./files";
import { harness, type Harness } from "./test-helpers";

/** Files handed to tools, agents and outside workflows (MVP item 6), and the sweep of unclaimed uploads. */

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
});

const seen: { tool?: Record<string, unknown>; agent?: { text: string; files?: FileInput[] }; flow?: Record<string, unknown> } = {};

const fakes = defineModule({
  manifest: { id: "test/files", version: "0.1.0", name: "File taker", ports: ["agent@1", "tool@1", "workflow@1"], docks: ["built-in"], config: [{ key: "files", label: "Takes files", type: "string", default: "yes" }] },
  create: (ctx) => ({
    ports: {
      tool: {
        listTools: async () => [
          {
            name: "scan",
            inputSchema: {
              type: "object",
              properties: {
                image: { type: "string", contentEncoding: "base64" },
                doc: { type: "object", properties: { filename: { type: "string" }, content: { type: "string" }, mime_type: { type: "string" } } },
                pics: { type: "array", items: { type: "string", format: "uri" } },
                note: { type: "string" },
              },
              required: ["image"],
            },
          },
        ],
        async call(_name, args) {
          seen.tool = args;
          return { data: "scanned" };
        },
      },
      agent: {
        takesFiles: ctx.config.files === "yes",
        listSkills: async () => [{ id: "do" }],
        async startRun(input) {
          seen.agent = { text: input.text, ...(input.files ? { files: input.files } : {}) };
          return { externalRunId: "a-1" };
        },
        async *streamEvents(): AsyncIterable<AgentEvent> {
          yield { type: "completed", text: `Got ${seen.agent?.files?.length ?? 0} files` };
        },
        async provideInput() {},
        async cancel() {},
      },
      workflow: {
        listWorkflows: async () => [{ id: "flow" }],
        async trigger(_id, input) {
          seen.flow = input.data ?? {};
          return { execution: { executionId: "e-1" }, status: { state: "succeeded", output: { text: "done" } } };
        },
      },
    },
    health: async () => ({ status: "working", detail: "ok" }),
  }),
});

const fields: InputField[] = [
  { key: "request", label: "Request", type: "text", required: true },
  { key: "photo", label: "Photo", type: "file", required: true },
];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAAJJRU5ErkJggg==", "base64");

async function setup(steps: unknown[], takesFiles = "yes") {
  const conn = await h.ubyss.connections.create(h.actor, { moduleId: "test/files", name: "Taker", values: { files: takesFiles } });
  const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Files out", defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
  for (const [key, port, model] of [["scanner", "tool@1", "scan"], ["helper", "agent@1", "do"], ["flows", "workflow@1", "flow"]] as const) {
    await h.ubyss.workspaces.createRole(h.actor, ws.id, { key, name: key, port });
    await h.ubyss.workspaces.assignRole(h.actor, ws.id, key, { connectionId: conn.id, model });
  }
  const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, null, { key: "job", name: "Job", inputFields: fields, workflow: { version: 1, steps } as WorkflowDefinition });
  const photo = await saveUpload(h.ubyss.db, { orgId: h.actor.orgId, workspaceId: ws.id }, { name: "shelf.png", mimeType: "image/png", data: PNG });
  const run = async () => {
    const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId: saved.taskTypes.find((t) => t.key === "job")!.id, brief: { request: "x", photo: photo.url } });
    for (let i = 0; i < 4; i++) {
      await h.settle();
      await new Promise((r) => setTimeout(r, 20));
    }
    return h.ubyss.orchestrator.get(h.actor, started.id);
  };
  return { ws, run };
}

describe("files for tools, agents and workflows", () => {
  it("shapes files for each argument as its schema asks", () => {
    const f: FileInput = { name: "a.png", mimeType: "image/png", data: "AQID", bytes: 3 };
    expect(shapeFiles([f], { type: "string" })).toBe("AQID");
    expect(shapeFiles([f], { type: "string", format: "uri" })).toBe("data:image/png;base64,AQID");
    expect(shapeFiles([f], { type: "object", properties: { filename: {}, content: {}, mime_type: {} } })).toEqual({ filename: "a.png", content: "AQID", mime_type: "image/png" });
    expect(shapeFiles([f, f], { type: "array", items: { type: "string" } })).toEqual(["AQID", "AQID"]);
    expect(shapeFiles([f], undefined)).toEqual({ name: "a.png", mimeType: "image/png", data: "AQID", bytes: 3 });
  });

  it("fills a tool's file arguments and keeps only the names in the step", async () => {
    h = await harness({ modules: [fakes] });
    const { run } = await setup([{ kind: "tool", key: "scan", role: "scanner", args: { note: "{{input.request}}" }, files: { image: "{{input.photo}}", doc: "{{input.photo}}", pics: "{{input.photo}}" } }]);
    const r = await run();
    expect(r.status).toBe("succeeded");
    const b64 = PNG.toString("base64");
    expect(seen.tool).toEqual({ note: "x", image: b64, doc: { filename: "shelf.png", content: b64, mime_type: "image/png" }, pics: [`data:image/png;base64,${b64}`] });
    const [row] = await h.ubyss.db.query<{ input: { args: Record<string, string> } }>(`select input from run_steps where step_key = 'scan'`);
    expect(row!.input.args.image).toMatch(/^\[file shelf\.png, image\/png, \d+ bytes\]$/);
    expect(JSON.stringify(row!.input)).not.toContain(b64);
  });

  it("hands an agent the files when it takes them, and stops before spending when it doesn't", async () => {
    h = await harness({ modules: [fakes] });
    let r = await (await setup([{ kind: "agent", key: "look", role: "helper", prompt: "Look", attach: ["{{input.photo}}"] }])).run();
    expect(r.status).toBe("succeeded");
    expect(seen.agent!.files).toEqual([{ name: "shelf.png", mimeType: "image/png", data: PNG.toString("base64"), bytes: PNG.byteLength }]);
    expect(r.output).toBe("Got 1 files");

    seen.agent = undefined;
    r = await (await setup([{ kind: "agent", key: "look", role: "helper", prompt: "Look", attach: ["{{input.photo}}"] }], "no")).run();
    expect(r.status).toBe("failed");
    expect(r.steps[0]!.error).toMatch(/doesn't take files with a task, so shelf\.png can't reach it/);
    expect(seen.agent).toBeUndefined();
  });

  it("sends a workflow each file as a JSON object", async () => {
    h = await harness({ modules: [fakes] });
    const r = await (await setup([{ kind: "automation", key: "crm", role: "flows", inputs: { lead: "{{input.request}}" }, files: { photo: "{{input.photo}}" } }])).run();
    expect(r.status).toBe("succeeded");
    expect(seen.flow).toEqual({ lead: "x", photo: { name: "shelf.png", mimeType: "image/png", data: PNG.toString("base64"), bytes: PNG.byteLength } });
  });

  it("refuses a name used both as a value and for files", async () => {
    h = await harness({ modules: [fakes] });
    await expect(setup([{ kind: "tool", key: "scan", role: "scanner", args: { image: "x" }, files: { image: "{{input.photo}}" } }])).rejects.toThrow();
  });

  it("sweeps uploads no task claimed within a day, and keeps claimed ones", async () => {
    h = await harness({ modules: [fakes] });
    const { ws, run } = await setup([{ kind: "text", key: "t", template: "ok" }]);
    await run();
    const lone = await saveUpload(h.ubyss.db, { orgId: h.actor.orgId, workspaceId: ws.id }, { name: "lone.png", mimeType: "image/png", data: PNG });
    expect(await sweepUploads(h.ubyss.db)).toBe(0);
    await h.ubyss.db.query(`update files set created_at = now() - interval '2 days'`);
    expect(await sweepUploads(h.ubyss.db)).toBe(1);
    const left = await h.ubyss.db.query<{ id: string }>(`select id from files`);
    expect(left.map((r) => r.id)).not.toContain(lone.id);
    expect(left).toHaveLength(1);
  });
});

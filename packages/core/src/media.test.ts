import type { InputField, TaskTypeInput, WorkflowDefinition } from "@ubyss/contract";
import { num } from "@ubyss/db";
import { afterEach, describe, expect, it } from "vitest";
import { readFile } from "./files";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const fields: InputField[] = [{ key: "trend", label: "Trend", type: "text", required: true }];
const tt = (steps: WorkflowDefinition["steps"]): TaskTypeInput => ({ key: "meme", name: "Meme", inputFields: fields, workflow: { version: 1, steps } });
const step = (extra: Record<string, unknown>) => ({ kind: "role", optional: false, maxTokens: 400, timeoutMs: 60_000, output: "text", ...extra }) as WorkflowDefinition["steps"][number];

async function setup(h: Harness, steps: WorkflowDefinition["steps"], artistModel = "mock-image") {
  const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Memes", defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
  await h.ubyss.workspaces.createRole(h.actor, ws.id, { key: "writer", name: "Writer", port: "model@1" });
  await h.ubyss.workspaces.createRole(h.actor, ws.id, { key: "artist", name: "Artist", port: "model@1" });
  await h.ubyss.workspaces.assignRole(h.actor, ws.id, "writer", { connectionId: h.connectionId, model: "mock-small" });
  await h.ubyss.workspaces.assignRole(h.actor, ws.id, "artist", { connectionId: h.connectionId, model: artistModel });
  const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, null, tt(steps));
  return { ws, taskTypeId: saved.taskTypes.find((t) => t.key === "meme")!.id };
}

describe("image steps", () => {
  it("makes an image, keeps it with the task, bills it, and hands it to the next image step", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setup(h, [
      step({ key: "prompt", role: "writer", prompt: "Write an image prompt about {{input.trend}}" }),
      step({ key: "picture", role: "artist", prompt: "{{steps.prompt.output}}", output: "image", media: { size: "1024x1024", quality: "low" } }),
      step({ key: "caption", role: "writer", prompt: "Caption the picture at {{steps.picture.files}}" }),
      step({ key: "variant", role: "artist", prompt: "Make it brighter", output: "image", needs: ["picture"] }),
    ]);
    const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { trend: "cats at desks" } });
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, started.id);
    expect(run.status).toBe("succeeded");

    const picture = run.steps.find((s) => s.key === "picture")!;
    expect(picture.output).toContain("Drew: [mock-small] Write an image prompt about cats at desks");
    expect(picture.files).toHaveLength(1);
    expect(picture.files![0]).toMatchObject({ kind: "image", mimeType: "image/png", name: "picture.png", width: 1, height: 1 });
    expect(picture.files![0]!.url).toBe(`/v1/files/${picture.files![0]!.id}`);
    expect(picture.costUsd).toBeCloseTo(0.01);

    // A later text step reads the picture as a link.
    expect(run.steps.find((s) => s.key === "caption")!.output).toContain(`/v1/files/${picture.files![0]!.id}`);
    // A later image step works from the picture before it.
    expect(run.steps.find((s) => s.key === "variant")!.output).toContain("(from 1 picture)");

    // The task's result is the last step, so its picture is the result's file.
    expect(run.files?.[0]?.id).toBe(run.steps.find((s) => s.key === "variant")!.files![0]!.id);

    const stored = await readFile(h.ubyss.db, h.actor.orgId, picture.files![0]!.id);
    expect(stored).toMatchObject({ workspaceId: ws.id, mimeType: "image/png" });
    expect(stored.data.subarray(1, 4).toString()).toBe("PNG");

    const ledger = await h.ubyss.db.query<{ cost_usd: string; model: string }>(`select cost_usd, model from usage_ledger where model = 'mock-image'`);
    expect(ledger.map((l) => num(l.cost_usd))).toEqual([0.01, 0.01]);
  });

  it("fails before spending when the role's model makes only text", async () => {
    h = await harness();
    const { ws, taskTypeId } = await setup(h, [step({ key: "picture", role: "artist", prompt: "A cat", output: "image" })], "mock-small");
    const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId, brief: { trend: "cats" } });
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, started.id);
    expect(run.status).toBe("failed");
    expect(run.steps[0]!.error).toContain("can't make images");
    expect(await h.ubyss.db.query(`select 1 from usage_ledger`)).toHaveLength(0);
  });
});

it("keeps hosted free-tier keys personal and runs Z-Image from the Free catalogue", async () => {
  const {default: compatible, modelStudioMedia}=await import("@ubyss/module-openai-compatible");
  const {newId}=await import("@ubyss/contract");
  const calls:string[]=[];
  h=await harness({modules:[compatible,modelStudioMedia],fetch:async input=>{
    const url=String(input);
    calls.push(url);
    if(url.endsWith("/generation"))return Response.json({output:{choices:[{message:{content:[{image:"https://dashscope-result-sgp.oss-ap-southeast-1.aliyuncs.com/image.png"}]}}]}});
    if(url.endsWith(".png"))return new Response(new Uint8Array([1,2,3]),{headers:{"content-type":"image/png"}});
    return Response.json({data:[]});
  }});
  const {actor,ubyss}=h;
  const list=await ubyss.plugins.list(actor,{source:"free"});
  expect(list.plugins.map(p=>p.id).sort()).toEqual(["groq","openrouter-free","wan-video","z-image-turbo"]);
  const other={...actor,userId:newId()};
  for(const plugin of list.plugins){
    const c=await ubyss.connections.create(actor,{moduleId:plugin.moduleId,pluginId:plugin.id,name:plugin.name,values:{...plugin.values,apiKey:"test"}});
    expect(c.personal?.userId).toBe(actor.userId);
    await expect(ubyss.connections.instance(other,c.id)).rejects.toMatchObject({status:403});
    if (plugin.id === "openrouter-free") {
      await ubyss.connections.test(actor, c.id);
      expect(calls).toContain("https://openrouter.ai/api/v1/key");
    }
    if(plugin.id!=="z-image-turbo")continue;
    const {ws,taskTypeId}=await setup(h,[step({key:"picture",role:"artist",prompt:"A cat",output:"image"})]);
    await ubyss.workspaces.assignRole(actor,ws.id,"artist",{connectionId:c.id,model:"z-image-turbo"});
    const run=await ubyss.orchestrator.start(actor,{workspaceId:ws.id,taskTypeId,brief:{trend:"cat"}});
    await h.settle();
    const result=await ubyss.orchestrator.get(actor,run.id);
    expect(result.status,result.error??"").toBe("succeeded");
    expect(result.steps[0]?.files?.[0]?.mimeType).toBe("image/png");
  }
  expect(calls.filter(url=>url.endsWith("/generation"))).toHaveLength(1);
});

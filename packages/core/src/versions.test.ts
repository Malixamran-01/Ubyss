import type { WorkflowDefinition } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";

/** Draft, test, publish (MVP item 23): saving makes a draft; publishing writes a version tasks then run. */
let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const live = async () => (await h!.ubyss.workspaces.get(h!.actor, h!.workspaceId)).taskTypes[0]!;

describe("task type versions", () => {
  it("keeps tasks on the published version while a draft is edited, then publishes it as the next version", async () => {
    h = await harness();
    const tt = await live();
    expect(tt.version).toBe(1);
    expect(tt.draft).toBeNull();

    const edited = { ...tt.workflow, steps: tt.workflow.steps.map((s, i) => (i === 0 ? { ...s, disabled: true } : s)) } as WorkflowDefinition;
    const withDraft = (await h!.ubyss.workspaces.saveDraft(h!.actor, h!.workspaceId, tt.key, { key: tt.key, name: "Renamed in draft", inputFields: tt.inputFields, workflow: { ...edited, pins: { [edited.steps[0]!.key]: "pinned output" } } as WorkflowDefinition })).taskTypes[0]!;
    expect(withDraft.name).toBe(tt.name);
    expect(withDraft.version).toBe(1);
    expect(withDraft.draft).toMatchObject({ name: "Renamed in draft", problems: [] });
    expect(withDraft.workflow.steps[0]).not.toHaveProperty("disabled", true);

    // A task started now runs what is published.
    const run = await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId: h!.taskTypeId, brief: { topic: "heat pumps" } });
    const [row] = await h!.ubyss.db.query<{ workflow: WorkflowDefinition }>(`select workflow from runs where id = $1`, [run.id]);
    expect(row!.workflow.steps[0]).not.toHaveProperty("disabled", true);

    const published = (await h!.ubyss.workspaces.publishDraft(h!.actor, h!.workspaceId, tt.key, "Clearer first step")).taskTypes[0]!;
    expect(published).toMatchObject({ version: 2, name: "Renamed in draft", draft: null });
    expect(published.workflow.steps[0]).toHaveProperty("disabled", true);
    expect(published.workflow).not.toHaveProperty("pins");

    const versions = await h!.ubyss.workspaces.versions(h!.actor, h!.workspaceId, tt.key);
    expect(versions.map((v) => [v.version, v.note])).toEqual([[2, "Clearer first step"], [1, "From the template"]]);
    const v2 = await h!.ubyss.workspaces.version(h!.actor, h!.workspaceId, tt.key, 2);
    expect(v2.taskType.workflow).not.toHaveProperty("pins");

    // Restoring puts version 1 in the draft; nothing live changes until it is published.
    const restored = (await h!.ubyss.workspaces.restoreVersion(h!.actor, h!.workspaceId, tt.key, 1)).taskTypes[0]!;
    expect(restored.version).toBe(2);
    expect(restored.draft?.name).toBe(tt.name);
    const back = (await h!.ubyss.workspaces.publishDraft(h!.actor, h!.workspaceId, tt.key)).taskTypes[0]!;
    expect(back).toMatchObject({ version: 3, name: tt.name });

    // Saving through the old route still publishes at once, for agents and scripts.
    const direct = (await h!.ubyss.workspaces.saveTaskType(h!.actor, h!.workspaceId, tt.key, { key: tt.key, name: "Direct", inputFields: tt.inputFields, workflow: tt.workflow })).taskTypes[0]!;
    expect(direct).toMatchObject({ version: 4, name: "Direct" });
  });

  it("keeps a draft with problems, and refuses to publish it until they are fixed", async () => {
    h = await harness();
    const tt = await live();
    const broken = { ...tt.workflow, steps: tt.workflow.steps.map((s, i) => (i === 1 && s.kind === "role" ? { ...s, prompt: "Use {{steps.nowhere.output}}" } : s)) } as WorkflowDefinition;
    const saved = (await h!.ubyss.workspaces.saveDraft(h!.actor, h!.workspaceId, tt.key, { key: tt.key, name: tt.name, inputFields: tt.inputFields, workflow: broken })).taskTypes[0]!;
    expect(saved.draft!.problems.join(" ")).toMatch(/nowhere/);
    await expect(h!.ubyss.workspaces.publishDraft(h!.actor, h!.workspaceId, tt.key)).rejects.toMatchObject({ title: "This workflow cannot be published yet" });
    const discarded = (await h!.ubyss.workspaces.discardDraft(h!.actor, h!.workspaceId, tt.key)).taskTypes[0]!;
    expect(discarded.draft).toBeNull();
    await expect(h!.ubyss.workspaces.publishDraft(h!.actor, h!.workspaceId, tt.key)).rejects.toMatchObject({ title: "Nothing to publish" });
  });

  it("tests the draft up to a step, with pinned outputs standing in for steps and costing nothing", async () => {
    h = await harness();
    const tt = await live();
    const [first, second] = tt.workflow.steps;
    expect(second).toBeDefined();
    await h!.ubyss.workspaces.saveDraft(h!.actor, h!.workspaceId, tt.key, {
      key: tt.key,
      name: tt.name,
      inputFields: tt.inputFields,
      workflow: { ...tt.workflow, pins: { [first!.key]: "pinned search results" } } as WorkflowDefinition,
    });
    const run = await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId: h!.taskTypeId, brief: { topic: "heat pumps" } }, undefined, { until: second!.key });
    await h!.settle();
    const done = await h!.ubyss.orchestrator.get(h!.actor, run.id);
    expect(done.test).toBe(true);
    expect(done.steps.map((s) => s.key)).toEqual([first!.key, second!.key]);
    const pinned = done.steps.find((s) => s.key === first!.key)!;
    expect(pinned).toMatchObject({ status: "succeeded", output: "pinned search results", costUsd: 0 });
    expect(done.status).toBe("succeeded");

    // A task that is not a test never reads pins, even if a workflow carries them.
    const plain = await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId: h!.taskTypeId, brief: { topic: "heat pumps" } });
    await h!.settle();
    const real = await h!.ubyss.orchestrator.get(h!.actor, plain.id);
    expect(real.test).toBeUndefined();
    expect(real.steps.find((s) => s.key === first!.key)?.output).not.toBe("pinned search results");
  });

  it("gives the editor any past task's brief, step inputs and outputs as sample data", async () => {
    h = await harness();
    const run = await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId: h!.taskTypeId, brief: { topic: "tidal power" } });
    await h!.settle();
    const tt = await live();
    const sample = await h!.ubyss.codeTry.sample(h!.actor, h!.workspaceId, tt.key, run.id);
    expect(sample.input).toMatchObject({ topic: "tidal power" });
    expect(sample.from).toMatchObject({ runId: run.id });
    expect(Object.keys(sample.steps).length).toBeGreaterThan(0);
    await expect(h!.ubyss.codeTry.sample(h!.actor, h!.workspaceId, tt.key, "00000000-0000-4000-8000-000000000000")).rejects.toMatchObject({ status: 404 });
  });
});

describe("task type files", () => {
  it("exports a task type with its roles, and imports it elsewhere under a free key, adding missing roles", async () => {
    h = await harness();
    const tt = await live();
    const file = await h!.ubyss.workspaces.exportTaskType(h!.actor, h!.workspaceId, tt.key);
    expect(file.ubyss).toBe("task-type@1");
    expect(file.roles.length).toBeGreaterThan(0);

    // Same workspace: the key is taken, so it gets a number.
    const again = await h!.ubyss.workspaces.importTaskType(h!.actor, h!.workspaceId, file);
    expect(again.key).toBe(`${tt.key}-2`);
    expect(again.rolesAdded).toEqual([]);
    expect(again.workspace.taskTypes.find((t) => t.key === again.key)).toMatchObject({ version: 1, name: tt.name });

    // A role the workspace lacks is added, unfilled.
    const renamed = JSON.parse(JSON.stringify(file).replaceAll(`"role":"${file.roles[0]!.key}"`, `"role":"imported_role"`));
    renamed.roles = [{ ...file.roles[0], key: "imported_role", name: "Imported role" }];
    const added = await h!.ubyss.workspaces.importTaskType(h!.actor, h!.workspaceId, renamed);
    expect(added.rolesAdded).toEqual(["imported_role"]);
    expect(added.workspace.roles.find((r) => r.key === "imported_role")).toMatchObject({ name: "Imported role" });

    await expect(h!.ubyss.workspaces.importTaskType(h!.actor, h!.workspaceId, { hello: "world" })).rejects.toMatchObject({ title: "This is not a task type file" });
  });

  it("refuses to fetch addresses on this machine or a private network", async () => {
    const { fetchPublic, isPrivateAddress } = await import("./public-fetch");
    for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "172.20.0.1", "::1", "fd00::1", "::ffff:127.0.0.1", "0.0.0.0"]) expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) expect(isPrivateAddress(ip)).toBe(false);
    await expect(fetchPublic("http://127.0.0.1:9/file.json")).rejects.toMatchObject({ status: 422 });
    await expect(fetchPublic("http://[::1]/x")).rejects.toMatchObject({ status: 422 });
    await expect(fetchPublic("file:///etc/passwd")).rejects.toMatchObject({ status: 422 });
    // A redirect to a private address is refused too.
    const fake = (async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } })) as unknown as typeof fetch;
    await expect(fetchPublic("http://1.1.1.1/x", { fetch: fake })).rejects.toMatchObject({ detail: expect.stringMatching(/private network/) });
  });
});

describe("template gallery", () => {
  it("ships task type files that each import and publish in a fresh workspace", async () => {
    const { galleryFile, galleryList } = await import("./gallery");
    h = await harness();
    const list = galleryList();
    expect(list.length).toBeGreaterThanOrEqual(8);
    for (const entry of list) {
      const out = await h!.ubyss.workspaces.importTaskType(h!.actor, h!.workspaceId, galleryFile(entry.key), "From the gallery").catch((e: { detail?: string }) => {
        throw new Error(`${entry.key}: ${e.detail ?? String(e)}`);
      });
      expect(out.workspace.taskTypes.find((t) => t.key === out.key)?.version).toBe(1);
    }
  });
});

describe("folders and tags", () => {
  it("files task types and workspaces one folder deep, with tidy tags, without a new version", async () => {
    h = await harness();
    const tt = await live();
    const placed = (await h!.ubyss.workspaces.placeTaskType(h!.actor, h!.workspaceId, tt.key, { folder: "  Marketing ", tags: ["Blog", "blog", " weekly "] })).taskTypes[0]!;
    expect(placed).toMatchObject({ folder: "Marketing", tags: ["blog", "weekly"], version: tt.version });
    await expect(h!.ubyss.workspaces.placeTaskType(h!.actor, h!.workspaceId, tt.key, { folder: "a/b", tags: [] })).rejects.toMatchObject({ status: 422 });
    const ws = await h!.ubyss.workspaces.placeWorkspace(h!.actor, h!.workspaceId, { folder: "Clients", tags: ["acme"] });
    expect(ws).toMatchObject({ folder: "Clients", tags: ["acme"] });
    expect((await h!.ubyss.workspaces.list(h!.actor)).find((w) => w.id === h!.workspaceId)).toMatchObject({ folder: "Clients", tags: ["acme"] });
  });
});

import { describe, expect, it } from "vitest";
import type { WorkflowDefinition } from "@ubyss/contract";
import { choicesFromAnswer, StepSettings } from "./step-settings";

describe("choices from a tool's answer", () => {
  it("reads an MCP answer's JSON text, with the display name beside the id", () => {
    const text = JSON.stringify({ models: [{ id: "veo-4", name: "Veo 4", description: "…" }, { id: "kling-3", name: "Kling 3" }] });
    expect(choicesFromAnswer({ text, structured: null })).toEqual([
      { value: "veo-4", label: "Veo 4 · veo-4" },
      { value: "kling-3", label: "Kling 3 · kling-3" },
    ]);
  });

  it("prefers structured content, and takes a plain list of ids", () => {
    expect(choicesFromAnswer({ text: "ignored", structured: { data: [{ id: "a" }, { id: "b" }] } })).toEqual([
      { value: "a", label: "a" },
      { value: "b", label: "b" },
    ]);
    expect(choicesFromAnswer({ text: '["x","y"]', structured: null })).toEqual([{ value: "x", label: "x" }, { value: "y", label: "y" }]);
  });

  it("falls back to one choice per line of plain text", () => {
    expect(choicesFromAnswer({ text: "model-a\nmodel-b\n", structured: null })).toEqual([
      { value: "model-a", label: "model-a" },
      { value: "model-b", label: "model-b" },
    ]);
  });
});

describe("step settings", () => {
  const tools = [
    { name: "generate_video", description: "", inputSchema: { type: "object", properties: { model: { type: "string", title: "Model" }, quality: { enum: ["fast", "best"] }, prompt: { type: "string" } } } },
    { name: "list_models", description: "", inputSchema: { type: "object", properties: { kind: { enum: ["image", "video"] } }, required: ["kind"] } },
  ];
  const db = { query: async () => [{ key: "gen", name: "Gen", connection_id: "c1", model: "generate_video" }] };
  const connections = { tools: async () => tools };
  const settings = new StepSettings(db as never, connections as never, {} as never);
  const workflow = { version: 1, steps: [{ key: "make", kind: "tool", role: "gen", args: { model: "{{steps.x.output}}", prompt: "{{input.request}}", quality: "fast" } }] } as unknown as WorkflowDefinition;
  const actor = { userId: "u", orgId: "o" } as never;

  it("finds a fixed choice and a model the connection can list, and writes a pick into the task's copy", async () => {
    const found = await settings["found"](actor, "w", workflow);
    expect(found.map((f) => [f.arg, f.current, f.options ?? null, f.list ?? null])).toEqual([
      ["model", null, null, { tool: "list_models", args: { kind: "video" } }],
      ["quality", "fast", ["fast", "best"], null],
    ]);
    const next = await settings.apply(actor, "w", workflow, { make: { model: "veo-4", quality: "" } });
    expect((next.steps[0] as { args: Record<string, string> }).args).toEqual({ model: "veo-4", prompt: "{{input.request}}", quality: "fast" });
    expect((workflow.steps[0] as { args: Record<string, string> }).args.model).toBe("{{steps.x.output}}");
  });

  it("refuses a setting the workflow doesn't offer, or a value outside fixed choices", async () => {
    await expect(settings.apply(actor, "w", workflow, { make: { quality: "ultra" } })).rejects.toThrow(/Check the settings/);
    await expect(settings.apply(actor, "w", workflow, { make: { prompt: "x" } })).rejects.toThrow(/Check the settings/);
  });
});

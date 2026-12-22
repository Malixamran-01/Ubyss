import type { Step } from "@ubyss/contract";
import { describe, expect, it } from "vitest";
import { copySteps, pasteSteps } from "./clipboard";
import type { Draft } from "./graph";

const draft: Draft = {
  key: "t",
  name: "T",
  description: "",
  inputFields: [{ key: "topic", label: "Topic", type: "text", required: true }] as Draft["inputFields"],
  workflow: {
    version: 1,
    steps: [
      { kind: "role", key: "research", role: "writer", prompt: "About {{input.topic}}", needs: [] } as unknown as Step,
      { kind: "role", key: "draft", role: "writer", prompt: "Use {{steps.research.output}}", needs: ["research"] } as unknown as Step,
    ],
    layout: { research: { x: 0, y: 0 }, draft: { x: 300, y: 0 } },
  },
};

describe("copying and pasting steps", () => {
  it("renames taken keys, follows the rename in references, and starts the copy after the chosen step", () => {
    const text = copySteps(draft, ["research", "draft"]);
    const out = pasteSteps(draft, text, "draft");
    if ("error" in out) throw new Error(out.error);
    expect(out.keys).toEqual(["research_2", "draft_2"]);
    const [a, b] = out.draft.workflow.steps.slice(2) as [Step & { prompt: string }, Step & { prompt: string }];
    expect(a.needs).toEqual(["draft"]);
    expect(b.needs).toEqual(["research_2"]);
    expect(b.prompt).toBe("Use {{steps.research_2.output}}");
    expect(out.draft.workflow.layout.research_2).toEqual({ x: 620, y: 40 });
  });

  it("keeps a duplicated selection's shape, moved by the given shift", () => {
    const out = pasteSteps(draft, copySteps(draft, ["research", "draft"]), null, { x: 0, y: 200 });
    if ("error" in out) throw new Error(out.error);
    expect(out.draft.workflow.layout.research_2).toEqual({ x: 0, y: 200 });
    expect(out.draft.workflow.layout.draft_2).toEqual({ x: 300, y: 200 });
    expect(out.draft.workflow.steps.at(-1)!.needs).toEqual(["research_2"]);
  });

  it("drops connectors to steps left behind, and refuses text that holds no steps", () => {
    const out = pasteSteps(draft, copySteps(draft, ["draft"]), null);
    if ("error" in out) throw new Error(out.error);
    expect(out.draft.workflow.steps.at(-1)!.needs).toEqual([]);
    expect(pasteSteps(draft, "hello", null)).toEqual({ error: "The clipboard holds no steps" });
    expect(pasteSteps(draft, JSON.stringify({ ubyss: "steps@1", steps: [{ kind: "nope" }] }), null)).toHaveProperty("error");
  });
});

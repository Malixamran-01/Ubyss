import { describe, expect, it } from "vitest";
import { inputFieldSchema, validateBrief } from "@ubyss/contract";
import { listIn, toOptions } from "./field-options";

describe("choices read from an API", () => {
  it("finds the list in an OpenAI-style answer and uses each id", () => {
    const body = { object: "list", data: [{ id: "kling-2.5", owned_by: "kling" }, { id: "seedance-2.0", owned_by: "bytedance" }] };
    expect(toOptions(listIn(body), {})).toEqual([
      { value: "kling-2.5", label: "kling-2.5" },
      { value: "seedance-2.0", label: "seedance-2.0" },
    ]);
  });

  it("reads a named path, value and label, drops duplicates and filters by text", () => {
    const body = { result: { items: [{ slug: "a", title: "Alpha" }, { slug: "a", title: "Again" }, { slug: "b", title: "Beta" }, { title: "no slug" }] } };
    expect(toOptions(listIn(body, "result.items"), { value: "slug", label: "title" })).toEqual([
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta" },
    ]);
    expect(toOptions(listIn(body, "result.items"), { value: "slug", label: "title", contains: "bet" })).toEqual([{ value: "b", label: "Beta" }]);
  });

  it("takes a plain list of strings, and nothing from an answer without a list", () => {
    expect(toOptions(listIn(["x", "y"]), {})).toEqual([{ value: "x", label: "x" }, { value: "y", label: "y" }]);
    expect(listIn({ error: "nope" })).toEqual([]);
    expect(listIn({ data: [1] }, "missing")).toEqual([]);
  });

  it("accepts any value for a field whose choices come from an API, and keeps the typed check otherwise", () => {
    const fromApi = inputFieldSchema.parse({ key: "model", label: "Model", type: "select", optionsFrom: { role: "octopus", path: "/models" } });
    const typed = inputFieldSchema.parse({ key: "model", label: "Model", type: "select", options: ["a"] });
    expect(validateBrief([fromApi], { model: "kling-9" })).toEqual([]);
    expect(validateBrief([typed], { model: "kling-9" })).toHaveLength(1);
  });

  it("refuses a full address as the path, so the call stays on the connection", () => {
    expect(() => inputFieldSchema.parse({ key: "m", label: "M", type: "select", optionsFrom: { role: "r", path: "https://evil.test/x" } })).toThrow();
  });
});

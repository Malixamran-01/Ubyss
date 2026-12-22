import { describe, expect, it, afterEach } from "vitest";
import { saveUpload } from "./files";
import { harness, type Harness } from "./test-helpers";
import { htmlText, splitText } from "./vectors";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const FACTS = [
  "Penguins live in the southern hemisphere and cannot fly.",
  "The Eiffel Tower is in Paris and was finished in 1889.",
  "Espresso is coffee brewed by forcing hot water through fine grounds.",
].join("\n\n");

async function flow(steps: unknown[], brief: Record<string, string> = {}) {
  const fields = Object.keys(brief).map((key) => ({ key, label: key, type: key === "file" ? "file" : "text", required: false }));
  const key = `v${Math.random().toString(36).slice(2, 8)}`;
  const saved = await h!.ubyss.workspaces.saveTaskType(h!.actor, h!.workspaceId, null, {
    key,
    name: "Vectors",
    description: "",
    inputFields: fields.length ? fields : [{ key: "x", label: "x", type: "text", required: false }],
    workflow: { version: 1, steps },
  } as never);
  const tt = saved.taskTypes.find((t) => t.key === key)!;
  const run = await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId: tt.id, brief });
  await h!.settle();
  return h!.ubyss.orchestrator.get(h!.actor, run.id);
}

const base = { role: "researcher", model: "mock-embed", collection: "facts" };

describe("vector store steps (MVP item 38)", () => {
  it("adds text and a file, finds the closest passage, pays for vectors, and deletes", async () => {
    h = await harness();
    const [role] = await h.ubyss.db.query<{ key: string }>(`select key from roles where workspace_id = $1 and connection_id is not null limit 1`, [h.workspaceId]);
    const b = { ...base, role: role!.key };
    const added = await flow([{ kind: "vectors", key: "add", ...b, operation: "add", from: "text", source: FACTS, doc: "facts", chunkSize: 100, overlap: 0 }]);
    expect(added.status).toBe("succeeded");
    expect(JSON.parse(added.steps[0]!.output!)).toMatchObject({ added: 3, doc: "facts" });
    expect(added.costUsd).toBeGreaterThan(0);

    const file = await saveUpload(h.ubyss.db, { orgId: h.actor.orgId, workspaceId: h.workspaceId }, { name: "menu.md", mimeType: "text/markdown", data: Buffer.from("Our cafe serves espresso, flat white and tea.") });
    const fromFile = await flow([{ kind: "vectors", key: "add", ...b, operation: "add", from: "files", source: "{{input.file}}" }], { file: file.url });
    expect(JSON.parse(fromFile.steps[0]!.output!)).toMatchObject({ added: 1, doc: "menu.md" });

    const found = await flow([{ kind: "vectors", key: "find", ...b, operation: "search", query: "{{input.q}}", limit: 2, format: "json" }], { q: "which coffee is brewed with hot water" });
    const hits = JSON.parse(found.steps[0]!.output!) as { text: string; doc: string; score: number }[];
    expect(hits[0]!.text).toContain("Espresso");
    expect(hits).toHaveLength(2);

    const gone = await flow([{ kind: "vectors", key: "del", ...b, operation: "delete", doc: "facts" }]);
    expect(JSON.parse(gone.steps[0]!.output!)).toMatchObject({ removed: 3 });
    const [left] = await h.ubyss.db.query<{ n: string }>(`select count(*) as n from vector_chunks where workspace_id = $1`, [h.workspaceId]);
    expect(Number(left!.n)).toBe(1);
  });

  it("splits at the largest separator that fits, with overlap", () => {
    const chunks = splitText("One two three. Four five six. Seven eight nine.", 20, 5);
    expect(chunks.every((c) => c.length <= 20)).toBe(true);
    expect(chunks.join(" ")).toContain("Seven eight nine.");
    expect(splitText("", 100, 10)).toEqual([]);
    expect(splitText("a".repeat(250), 100, 0)).toHaveLength(3);
    expect(htmlText("<p>Hi &amp; bye</p><script>x()</script><div>Next</div>")).toBe("Hi & bye\nNext");
  });
});

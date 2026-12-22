import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function chatTrigger(options: Record<string, unknown> = {}) {
  const tt = await h!.ubyss.workspaces.saveTaskType(h!.actor, h!.workspaceId, null, {
    key: "chat-test",
    name: "Chat test",
    description: "",
    inputFields: [{ key: "question", label: "Question", type: "longtext", required: true }],
    workflow: { version: 1, steps: [{ kind: "text", key: "out", template: "You said: {{input.question}}" }] },
  } as never);
  const taskTypeId = tt.taskTypes.find((t) => t.key === "chat-test")!.id;
  const made = await h!.ubyss.triggers.create(h!.actor, h!.workspaceId, {
    name: "Help desk",
    kind: "chat",
    taskTypeId,
    options: { chat: { title: "Help desk", greeting: "Hi", origins: ["https://example.com"], ...options } },
  } as never);
  return made.hookPath!.slice("/c/".length);
}

describe("embedded chats (MVP item 30)", () => {
  it("keeps a conversation, starts the task per message and fills in its result", async () => {
    h = await harness();
    const token = await chatTrigger();
    expect(await h.ubyss.chats.info(token)).toEqual({ title: "Help desk", greeting: "Hi" });
    expect(await h.ubyss.chats.origins(token)).toEqual(["https://example.com"]);
    expect(await h.ubyss.chats.origins("nope")).toBeNull();

    const s = await h.ubyss.chats.open(token);
    const first = await h.ubyss.chats.send(token, s.sessionId, s.secret, "Where is my order?");
    expect(first.map((m) => [m.role, m.status])).toEqual([["user", "done"], ["assistant", "pending"]]);
    // One reply at a time.
    await expect(h.ubyss.chats.send(token, s.sessionId, s.secret, "Hello?")).rejects.toMatchObject({ status: 409 });
    await h.settle();
    const after = await h.ubyss.chats.messages(token, s.sessionId, s.secret);
    expect(after[1]).toMatchObject({ role: "assistant", status: "done", text: "You said: Where is my order?" });

    // Another visitor's secret opens nothing.
    const other = await h.ubyss.chats.open(token);
    await expect(h.ubyss.chats.messages(token, s.sessionId, other.secret)).rejects.toMatchObject({ status: 404 });
    expect(await h.ubyss.chats.messages(token, other.sessionId, other.secret)).toEqual([]);
  });

  it("refuses sites that are not bare addresses", async () => {
    h = await harness();
    await expect(chatTrigger({ origins: ["https://example.com/page"] })).rejects.toMatchObject({ status: 422 });
  });

  it("lets a model role answer directly, with the talk so far", async () => {
    h = await harness();
    const ws = await h.ubyss.workspaces.get(h.actor, h.workspaceId);
    const role = ws.roles.find((r) => r.port === "model@1" && r.connectionId)!;
    const token = await chatTrigger({ roleKey: role.key });
    const s = await h.ubyss.chats.open(token);
    await h.ubyss.chats.send(token, s.sessionId, s.secret, "Hello there");
    for (let i = 0; i < 50; i++) {
      const m = await h.ubyss.chats.messages(token, s.sessionId, s.secret);
      if (m[1]?.status !== "pending") break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const m = await h.ubyss.chats.messages(token, s.sessionId, s.secret);
    expect(m[1]?.status).toBe("done");
    expect(m[1]?.text.length).toBeGreaterThan(0);
  });
});

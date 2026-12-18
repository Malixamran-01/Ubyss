import type { ChannelEvent, OutgoingMessage } from "@ubyss/contract";
import { defineModule } from "@ubyss/module-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readDecision } from "./channels";
import { harness, type Harness } from "./test-helpers";

/** A chat app in memory: what Ubyss sends is kept, and what people "write" is handed in through poll or receive. */
function fakeChat(opts: { byEmail?: boolean } = {}) {
  const sent: { address: string; message: OutgoingMessage; id: string }[] = [];
  const updated: { address: string; id: string; message: OutgoingMessage }[] = [];
  const acks: string[] = [];
  let inbox: ChannelEvent[] = [];
  let failNext = 0;
  let n = 0;
  const mod = defineModule({
    manifest: { id: "test/chat", version: "1.0.0", name: "Test chat", ports: ["channel@1"], docks: ["protocol"] },
    create: () => ({
      ports: {
        channel: {
          receiveMode: "poll",
          identifiesByEmail: !!opts.byEmail,
          async send(address, message) {
            if (failNext > 0) {
              failNext--;
              throw new Error("chat app is down");
            }
            const id = `m${++n}`;
            sent.push({ address, message, id });
            return { id };
          },
          async receive(req) {
            if (req.headers["x-test-signature"] !== "ok") throw Object.assign(new (await import("@ubyss/contract")).NodeCallError("auth", "Bad signature.", false));
            return { events: JSON.parse(req.body) as ChannelEvent[], response: { status: 200, body: "thanks", contentType: "text/plain" } };
          },
          async poll(cursor) {
            const events = inbox;
            inbox = [];
            return { events, cursor: events.length ? String(Number(cursor ?? 0) + events.length) : cursor };
          },
          async acknowledge(_e, text) {
            acks.push(text);
          },
          async update(address, id, message) {
            updated.push({ address, id, message });
          },
        },
      },
      health: async () => ({ status: "working", detail: "ok" }),
    }),
  });
  return {
    mod,
    sent,
    updated,
    acks,
    write: (...events: ChannelEvent[]) => void (inbox = [...inbox, ...events]),
    failNext: (k: number) => void (failNext = k),
  };
}

const ada = { id: "U1", name: "Ada" };
const say = (text: string, extra: Partial<Extract<ChannelEvent, { kind: "message" }>> = {}): ChannelEvent => ({ kind: "message", address: "C1", from: ada, text, messageId: `in-${Math.random()}`, ...extra });

let h: Harness;
let chat: ReturnType<typeof fakeChat>;
let chatId: string;

async function setup(opts: { byEmail?: boolean } = {}) {
  chat = fakeChat(opts);
  h = await harness({ modules: [chat.mod] });
  chatId = (await h.ubyss.connections.create(h.actor, { moduleId: "test/chat", name: "Team chat", values: {} })).id;
}
/** Let the background work happen: polls, tasks, sending. */
async function flow() {
  await h.ubyss.channels.pollAll();
  await h.settle();
  await h.ubyss.channels.tick();
}
async function linkAda() {
  const { code } = await h.ubyss.channels.linkCode(h.actor, chatId);
  chat.write(say(`link ${code}`));
  await flow();
}

afterEach(async () => {
  await h?.close();
});

describe("reading a reply as a decision", () => {
  it("knows approve and reject in plain words; anything else is changes", () => {
    expect(readDecision("Approve")).toEqual({ decision: "approve" });
    expect(readDecision("yes!")).toEqual({ decision: "approve" });
    expect(readDecision("no")).toEqual({ decision: "reject" });
    expect(readDecision("Make it shorter")).toEqual({ decision: "changes", note: "Make it shorter" });
  });
});

describe("channels", () => {
  beforeEach(async () => {
    await setup();
  });

  it("retries a failed poll event after cursor commit without replaying its successful sibling", async () => {
    const { channels, db, orchestrator } = h.ubyss;
    await channels.create(h.actor, h.workspaceId, { name: "Ops", connectionId: chatId, address: "C1", taskTypeId: h.taskTypeId });
    await linkAda();
    const first = say("Research sea turtles");
    const second = say("Research wind farms");
    chat.write(first, second);
    const start = vi.spyOn(orchestrator, "start").mockRejectedValueOnce(Error("database busy"));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await channels.pollAll()).toBe(1);
      expect(await db.query("select cursor from channel_cursors where connection_id=$1", [chatId])).toEqual([{ cursor: "3" }]);
      expect(await db.query("select 1 from channel_inbox where payload is not null")).toHaveLength(1);
      await db.query("update channel_inbox set available_at=now()");
      expect(await channels.pollAll()).toBe(1);
      chat.write(first, second);
      expect(await channels.pollAll()).toBe(0);
      expect(start).toHaveBeenCalledTimes(3);
      expect(await db.query("select id from runs")).toHaveLength(2);
      expect(await db.query("select 1 from channel_inbox where payload is not null")).toHaveLength(0);
    } finally { start.mockRestore(); warning.mockRestore(); }
  });

  it("sets an incoming event aside after eight failed tries instead of retrying it forever", async () => {
    const { channels, db, orchestrator } = h.ubyss;
    await channels.create(h.actor, h.workspaceId, { name: "Ops", connectionId: chatId, address: "C1", taskTypeId: h.taskTypeId });
    await linkAda();
    chat.write(say("Research sea turtles"));
    const start = vi.spyOn(orchestrator, "start").mockRejectedValue(Error("database busy"));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (let i = 0; i < 10; i++) {
        await channels.pollAll();
        await db.query("update channel_inbox set available_at=now()");
      }
      expect(start).toHaveBeenCalledTimes(8);
      expect(await db.query("select attempts, error from channel_inbox where payload is null and error is not null")).toEqual([{ attempts: 8, error: "database busy" }]);
    } finally { start.mockRestore(); warning.mockRestore(); }
  });

  it("leases only the active send and quarantines ambiguous deliveries", async () => {
    const { channels, connections, db } = h.ubyss;
    const c = await channels.create(h.actor, h.workspaceId, { name: "Ops", connectionId: chatId, address: "C1" });
    await db.query(`insert into channel_messages(id, org_id, channel_id, direction, status, payload, next_try_at)
      select gen_random_uuid(), $1, $2, 'out', 'pending', jsonb_build_object('title', 'Test', 'text', n::text), now()
      from generate_series(1, 3) n`, [h.actor.orgId, c.id]);
    const port = (await connections.instance(h.actor, chatId)).instance.ports.channel!;
    const send = port.send.bind(port);
    let concurrent = 0;
    vi.spyOn(port, "send").mockImplementationOnce(async (...args) => {
      concurrent = await channels.sendPending();
      return send(...args);
    });
    expect(await channels.sendPending()).toBe(1);
    expect(concurrent).toBe(2);
    expect(chat.sent.map(m => m.message.text).sort()).toEqual(["1", "2", "3"]);
    await db.query("update channel_messages set status='sending', next_try_at=now()-interval '3 minutes'");
    expect(await channels.sendPending()).toBe(0);
    expect(await db.query("select 1 from channel_messages where status='failed' and error like 'Delivery unconfirmed%'")).toHaveLength(3);
  });

  it("checks what a channel is linked to", async () => {
    await expect(h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Ops", connectionId: h.connectionId, address: "C1" })).rejects.toThrow(/not a chat or email connection/);
    const c = await h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Ops", connectionId: chatId, address: "C1", taskTypeId: h.taskTypeId });
    expect(c).toMatchObject({ name: "Ops", sends: ["results", "approvals", "problems"], whoCanStart: "linked", taskTypeName: "Research brief", enabled: true, moduleId: "test/chat" });
    // A chat belongs to one workspace.
    await expect(h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Again", connectionId: chatId, address: "C1" })).rejects.toThrow(/already linked/);
  });

  it("links a chat account with a one-time code", async () => {
    await h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Ops", connectionId: chatId, address: "C1" });
    const { code } = await h.ubyss.channels.linkCode(h.actor, chatId);
    expect(code).toMatch(/^\d{6}$/);
    chat.write(say("link 000000"));
    await flow();
    expect(chat.sent.at(-1)!.message.text).toMatch(/not valid/);
    chat.write(say(`link ${code}`));
    await flow();
    expect(chat.sent.at(-1)!.message.text).toMatch(/^Linked to Owner/);
    // A code works once.
    chat.write(say(`link ${code}`, { from: { id: "U2", name: "Mallory" } }));
    await flow();
    expect(chat.sent.at(-1)!.message.text).toMatch(/not valid/);
    const setup = await h.ubyss.channels.setup(h.actor, chatId, true);
    expect(setup).toMatchObject({ receiveMode: "poll", hookUrl: null, linked: [{ userName: "Owner", externalName: "Ada", mine: true }] });
  });

  it("a message starts the workflow as the linked person; its approval and result come back in the same thread", async () => {
    const channel = await h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Ops", connectionId: chatId, address: "C1", taskTypeId: h.taskTypeId, sends: [] });
    // Not linked yet: refused, with how to link.
    chat.write(say("Tide pools"));
    await flow();
    expect(chat.sent.at(-1)!.message.text).toMatch(/Only linked people can start tasks/);

    await linkAda();
    chat.write(say("Tide pools", { messageId: "in-1" }));
    await flow();
    const started = chat.sent.find((s) => s.message.text.startsWith("Started Research brief"));
    expect(started).toMatchObject({ address: "C1", message: { thread: "in-1" } });
    const [msg] = (await h.ubyss.channels.messages(h.actor, h.workspaceId, channel.id)).filter((m) => m.status === "started");
    expect(msg!.runId).toBeTruthy();
    const run = await h.ubyss.orchestrator.get(h.actor, msg!.runId!);
    expect(run).toMatchObject({ title: "Tide pools", startedBy: { kind: "channel", name: "Ops" }, status: "waiting" });

    // The approval goes to the thread, with buttons, even though the channel sends nothing else.
    await flow();
    const approval = chat.sent.find((s) => s.message.buttons?.length);
    expect(approval).toMatchObject({ address: "C1", message: { thread: "in-1", buttons: [{ label: "Approve" }, { label: "Reject" }] } });

    // Someone not linked presses Approve: refused, and nothing changes.
    chat.write({ kind: "button", address: "C1", from: { id: "U9", name: "Eve" }, buttonId: approval!.message.buttons![0]!.id, messageId: approval!.id });
    await flow();
    expect(chat.acks.at(-1)).toMatch(/Only linked people/);
    expect((await h.ubyss.orchestrator.get(h.actor, run.id)).status).toBe("waiting");

    // Ada approves; the buttons go and the message says who answered.
    chat.write({ kind: "button", address: "C1", from: ada, buttonId: approval!.message.buttons![0]!.id, messageId: approval!.id });
    await flow();
    expect(chat.acks.at(-1)).toBe("Approved by Owner.");
    expect(chat.updated.at(-1)).toMatchObject({ id: approval!.id, message: { text: expect.stringMatching(/Approved by Owner$/) } });
    expect(chat.updated.at(-1)!.message.buttons).toBeUndefined();
    await flow();
    await flow();
    const done = await h.ubyss.orchestrator.get(h.actor, run.id);
    expect(done.status).toBe("succeeded");
    const result = chat.sent.find((s) => s.message.title.startsWith("Done:"));
    expect(result).toMatchObject({ address: "C1", message: { title: "Done: Tide pools", thread: "in-1", link: { url: expect.stringContaining(`/tasks/${run.id}`) } } });
    // Each event goes out once.
    await flow();
    expect(chat.sent.filter((s) => s.message.title.startsWith("Done:"))).toHaveLength(1);
  });

  it("the same request again within minutes starts nothing new", async () => {
    await h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Ops", connectionId: chatId, address: "C1", taskTypeId: h.taskTypeId, sends: [] });
    await linkAda();
    chat.write(say("Write a short summary of the tide pool survey results for the volunteers"));
    await flow();
    chat.write(say("Write a short summary of the tide pool survey results for the volunteers!"));
    await flow();
    expect(chat.sent.at(-1)!.message.text).toMatch(/almost the same as what you asked a few minutes ago/);
    chat.write(say("Plan the beach clean-up for Saturday morning"));
    await flow();
    expect(chat.sent.filter((s) => s.message.text.startsWith("Started Research brief"))).toHaveLength(2);
  });

  it("a reply to an approval asks for changes", async () => {
    await h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Ops", connectionId: chatId, address: "C1", sends: ["approvals"] });
    await linkAda();
    const run = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "Kelp" } });
    await flow();
    const approval = chat.sent.find((s) => s.message.buttons?.length)!;
    expect(approval.message.thread).toBeUndefined();
    chat.write(say("Make it shorter", { replyTo: approval.id }));
    await flow();
    expect(chat.sent.some((m) => m.message.text === "Changes asked by Owner: Make it shorter.")).toBe(true);
    // The draft is written again and comes back for a fresh approval.
    await flow();
    expect(chat.sent.filter((m) => m.message.buttons?.length)).toHaveLength(2);
    const after = await h.ubyss.orchestrator.get(h.actor, run.id);
    expect(after.steps.filter((st) => st.key === "draft").length).toBeGreaterThan(1);
  });

  it("sends only what a channel wants, retries when the chat app is down, and says why it failed", async () => {
    const channel = await h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Results only", connectionId: chatId, address: "C2", sends: ["results"] });
    await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "Kelp" } });
    await flow();
    // The task waits for approval; this channel does not take approvals.
    expect(chat.sent).toHaveLength(0);
    chat.failNext(1);
    const test = await h.ubyss.channels.test(h.actor, h.workspaceId, channel.id);
    expect(test).toEqual({ sent: false, error: "chat app is down" });
    const [row] = await h.ubyss.channels.list(h.actor, h.workspaceId);
    expect(row!.lastError).toBe("chat app is down");
    expect(await h.ubyss.channels.test(h.actor, h.workspaceId, channel.id)).toEqual({ sent: true, error: null });
    expect((await h.ubyss.channels.list(h.actor, h.workspaceId))[0]).toMatchObject({ lastError: null, sent30d: 1 });
  });

  it("answers a chat that is not linked with its address, once", async () => {
    chat.write(say("hello", { address: "C77", direct: true }));
    await flow();
    expect(chat.sent).toHaveLength(1);
    expect(chat.sent[0]!.message.text).toMatch(/not linked .* address: C77/);
    chat.write(say("hello again", { address: "C77" }));
    await flow();
    expect(chat.sent).toHaveLength(1);
  });

  it("checks the webhook address and the chat app's signature", async () => {
    await h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Ops", connectionId: chatId, address: "C1" });
    const path = h.ubyss.channels.hookPath(chatId);
    const token = path.split("/").at(-1)!;
    await expect(h.ubyss.channels.receive(chatId, "wrong", { headers: {}, body: "[]" })).rejects.toThrow(/Unknown address/);
    await expect(h.ubyss.channels.receive(chatId, token, { headers: {}, body: "[]" })).rejects.toMatchObject({ status: 401 });
    const answer = await h.ubyss.channels.receive(chatId, token, { headers: { "x-test-signature": "ok" }, body: JSON.stringify([say("help")]) });
    expect(answer).toEqual({ status: 200, body: "thanks", contentType: "text/plain" });
  });
});

describe("email channels", () => {
  beforeEach(async () => {
    await setup({ byEmail: true });
  });

  it("match senders to members by address, and start tasks from the list's addresses", async () => {
    await h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Desk", connectionId: chatId, address: "ops@example.com, owner@localhost", taskTypeId: h.taskTypeId });
    chat.write({ kind: "message", address: "owner@localhost", from: { id: "owner@localhost", email: "owner@localhost" }, text: "Seagrass", direct: true });
    await flow();
    expect(chat.sent.some((m) => /^Started Research brief: Seagrass/.test(m.message.text))).toBe(true);
    // A stranger on the list is not a member, so they cannot start anything.
    chat.write({ kind: "message", address: "ops@example.com", from: { id: "ops@example.com", email: "ops@example.com" }, text: "Seagrass", direct: true });
    await flow();
    expect(chat.sent.at(-1)).toMatchObject({ address: "ops@example.com", message: { text: expect.stringMatching(/Write from the email address of your Ubyss account/) } });
  });

  it("answer an approval by the key in the reply address", async () => {
    await h.ubyss.channels.create(h.actor, h.workspaceId, { name: "Desk", connectionId: chatId, address: "owner@localhost", sends: ["approvals"] });
    const run = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "Kelp" } });
    await flow();
    const approval = chat.sent.find((s) => s.message.buttons?.length)!;
    expect(approval.message.replyKey).toMatch(/^[A-Za-z0-9_-]{16}$/);
    // A wrong key answers nothing.
    chat.write({ kind: "message", address: "owner@localhost", from: { id: "owner@localhost", email: "owner@localhost" }, text: "approve", replyKey: "not-the-right-key1" });
    await flow();
    expect((await h.ubyss.orchestrator.get(h.actor, run.id)).status).toBe("waiting");
    chat.write({ kind: "message", address: "owner@localhost", from: { id: "owner@localhost", email: "owner@localhost" }, text: "approve", replyKey: approval.message.replyKey! });
    await flow();
    await flow();
    expect((await h.ubyss.orchestrator.get(h.actor, run.id)).status).not.toBe("waiting");
  });
});

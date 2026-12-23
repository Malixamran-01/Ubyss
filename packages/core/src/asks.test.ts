import { afterEach, describe, expect, it } from "vitest";
import type { MailMessage } from "./notifications";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** A task type that asks, then writes the answer out. */
async function asking(reply: Record<string, unknown>, timeoutHours = 72) {
  const ws = await h!.ubyss.workspaces.get(h!.actor, h!.workspaceId);
  const tt = await h!.ubyss.workspaces.saveTaskType(h!.actor, h!.workspaceId, null, {
    key: "ask-test",
    name: "Ask test",
    description: "",
    inputFields: [{ key: "who", label: "Who", type: "email", required: true }],
    workflow: {
      version: 1,
      steps: [
        { kind: "ask", key: "ask", to: "{{input.who}}", question: "Ship **{{input.who}}**?", timeoutHours, ...reply },
        { kind: "text", key: "out", template: "Got {{steps.ask.output}}", needs: ["ask"] },
      ],
    },
  } as never);
  void ws;
  return tt.taskTypes.find((t) => t.key === "ask-test")!.id;
}

describe("ask steps (MVP item 31)", () => {
  it("emails a one-time link, waits on a person, and goes on with the answer", async () => {
    const sent: MailMessage[] = [];
    h = await harness({ notifications: { mailer: { send: async (m) => void sent.push(m) }, publicUrl: "https://ubyss.test" } });
    const taskTypeId = await asking({ reply: "choice", choices: ["Yes", "No"] });
    const run = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId, brief: { who: "sam@example.com" } });
    await h.settle();
    expect((await h.ubyss.orchestrator.get(h.actor, run.id)).status).toBe("waiting");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("sam@example.com");
    const link = /https:\/\/ubyss\.test\/r\/(\S+)/.exec(sent[0]!.text)![1]!;

    const view = await h.ubyss.asks.view(link);
    expect(view).toMatchObject({ question: "Ship **sam@example.com**?", reply: "choice", choices: ["Yes", "No"], closed: null });
    await expect(h.ubyss.asks.view(link.slice(0, -2) + "xx")).rejects.toMatchObject({ status: 404 });
    await expect(h.ubyss.asks.answer(link, { answer: "Maybe" })).rejects.toMatchObject({ status: 422 });
    await h.ubyss.asks.answer(link, { answer: "Yes" });
    await h.settle();
    const done = await h.ubyss.orchestrator.get(h.actor, run.id);
    expect(done.status).toBe("succeeded");
    expect(done.output).toBe("Got Yes");
    await expect(h.ubyss.asks.answer(link, { answer: "No" })).rejects.toMatchObject({ status: 410 });
    expect((await h.ubyss.asks.view(link)).closed).toBe("answered");
  });

  it("takes fields as JSON, and fails the step when nobody answers in time", async () => {
    const sent: MailMessage[] = [];
    h = await harness({ notifications: { mailer: { send: async (m) => void sent.push(m) }, publicUrl: "https://ubyss.test" } });
    const taskTypeId = await asking({ reply: "form", fields: [{ key: "qty", label: "Quantity", type: "number", required: true, min: 1 }] });
    const run = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId, brief: { who: "sam@example.com" } });
    await h.settle();
    const link = /\/r\/(\S+)/.exec(sent[0]!.text)![1]!;
    await expect(h.ubyss.asks.answer(link, { answers: { qty: "0" } })).rejects.toMatchObject({ status: 422 });
    await h.ubyss.asks.answer(link, { answers: { qty: "3" } });
    await h.settle();
    expect((await h.ubyss.orchestrator.get(h.actor, run.id)).output).toBe('Got {"qty":"3"}');

    // Past the deadline: the step fails and the task with it.
    const late = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId, brief: { who: "sam@example.com" } });
    await h.settle();
    await h.ubyss.db.query(`update run_steps set retry_at = now() - interval '1 minute' where run_id = $1 and kind = 'ask'`, [late.id]);
    await h.ubyss.engine.wake(h.ubyss.db, late.id);
    await h.settle();
    const failed = await h.ubyss.orchestrator.get(h.actor, late.id);
    expect(failed.status).toBe("failed");
    expect(failed.steps.find((s) => s.key === "ask")?.error).toMatch(/Nobody answered/);
  });

  it("fails clearly when the server sends no email", async () => {
    h = await harness();
    const taskTypeId = await asking({ reply: "text" });
    const run = await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId, brief: { who: "sam@example.com" } });
    await h.settle();
    const r = await h.ubyss.orchestrator.get(h.actor, run.id);
    expect(r.status).toBe("failed");
    expect(r.steps.find((s) => s.key === "ask")?.error).toMatch(/sends no email/);
  });

  it("won't email an outsider's address when the brief came from outside", async () => {
    const sent: MailMessage[] = [];
    h = await harness({ notifications: { mailer: { send: async (m) => void sent.push(m) }, publicUrl: "https://ubyss.test" } });
    const taskTypeId = await asking({ reply: "text" });
    const run = await h.ubyss.orchestrator.start(h.actor, {
      workspaceId: h.workspaceId,
      taskTypeId,
      brief: { who: "victim@example.net" },
      trigger: { id: crypto.randomUUID(), kind: "webhook", name: "Public form" },
    });
    await h.settle();
    const r = await h.ubyss.orchestrator.get(h.actor, run.id);
    expect(r.status).toBe("failed");
    expect(r.steps.find((s) => s.key === "ask")?.error).toMatch(/victim@example.net/);
    expect(sent).toHaveLength(0);
  });
});

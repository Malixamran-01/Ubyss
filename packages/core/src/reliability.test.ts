import { newId } from "@ubyss/contract";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reserve } from "./budget";
import { harness, type Harness } from "./test-helpers";
import { Triggers } from "./triggers";

let h: Harness;
beforeEach(async () => { h = await harness(); });
afterEach(async () => { vi.restoreAllMocks(); await h?.close(); });

it.each([2, 3])("charges each generation when %i JSON replies are malformed", async failures => {
  const { workspaces, connections, orchestrator, db } = h.ubyss;
  const { instance } = await connections.instance(h.actor, h.connectionId);
  let calls = 0;
  instance.ports.model!.generate = async req => ({
    model: req.model, text: ++calls <= failures ? "malformed" : "{}",
    usage: { inputTokens: 100, outputTokens: 20 }, usageSource: "reported", stopReason: "end_turn",
  });
  const ws = await workspaces.create(h.actor, {
    blank: true, name: "JSON", defaultNode: { connectionId: h.connectionId, model: "mock-small" },
  });
  const saved = await workspaces.saveTaskType(h.actor, ws.id, "custom", {
    key: "custom", name: "Probe", inputFields: [{ key: "request", label: "Request", type: "text", required: true }],
    workflow: { version: 1, steps: [{ kind: "role", key: "reply", role: "assistant", prompt: "answer {{input.request}}", output: "json", maxTokens: 200, optional: false, timeoutMs: 30000 }] },
  });
  const { id } = await orchestrator.start(h.actor, {
    workspaceId: ws.id, taskTypeId: saved.taskTypes.find(t => t.key === "custom")!.id, brief: { request: "hello" },
  });
  await h.settle();
  expect(calls).toBe(3);
  expect(await db.query("select status, call_count, cost_usd::float8 as cost from runs where id=$1", [id]))
    .toEqual([{ status: failures === 3 ? "failed" : "succeeded", call_count: 3, cost: 0.00042 }]);
  expect(await db.query("select distinct reservation_id from usage_ledger where run_id=$1", [id])).toHaveLength(3);
  expect(await db.query("select 1 from budget_reservations where status='held'")).toHaveLength(0);
});

it("rolls back a failed enqueue and starts the retried slot only once across schedulers", async () => {
  const { db, orchestrator, connections, registry, triggers, engine } = h.ubyss;
  const other = new Triggers(db, orchestrator, connections, registry, { publicUrl: "http://localhost", masterKey: Buffer.alloc(32) });
  await triggers.create(h.actor, h.workspaceId, {
    name: "Morning", kind: "schedule", taskTypeId: h.taskTypeId,
    schedule: { mode: "interval", everyMinutes: 60 }, brief: { topic: "Example" },
  });
  const now = new Date(Date.now() + 61 * 60000);
  vi.spyOn(engine, "wake").mockRejectedValueOnce(Error("queue offline"));
  expect(await triggers.fireDue(now)).toBe(0);
  expect(await db.query("select id from runs")).toHaveLength(0);
  // The failed slot is retried 15 s later, not on the very next tick.
  expect(await triggers.fireDue(now)).toBe(0);
  const retry = new Date(now.getTime() + 15_000);
  expect((await Promise.all([triggers.fireDue(retry), other.fireDue(retry)])).sort()).toEqual([0, 1]);
  expect(await db.query("select id from runs")).toHaveLength(1);
  expect(await db.query("select id from engine_tasks")).toHaveLength(1);
});

it("retains the exact signal until a successful advance", async () => {
  const { db, engine } = h.ubyss;
  const id = newId();
  const batches: string[][] = [];
  const worker = engine.startWorker(async (_, signals) => {
    batches.push(signals.map(s => s.id));
    if (batches.length === 1) throw Error("transient failure");
    return { kind: "idle" };
  }, { autoStart: false, onError() {} });
  await db.tx(q => engine.signal(q, id, "approval", {}));
  await worker.tick();
  await db.query("update engine_tasks set available_at=now() where run_id=$1", [id]);
  await worker.tick();
  expect(batches[0]).toHaveLength(1);
  expect(batches[1]).toEqual(batches[0]);
  expect(await db.query("select 1 from engine_signals where consumed_at is null")).toHaveLength(0);
  await worker.stop();
});

it("replays an approval safely after the run committed but the worker failed", async () => {
  const { db, engine, orchestrator } = h.ubyss;
  const { id } = await orchestrator.start(h.actor, {
    workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "Tide pools" },
  });
  await h.settle();
  const [approval] = await db.query<{ id: string }>("select id from approvals where run_id=$1 and decision is null", [id]);
  await orchestrator.decide(h.actor, approval!.id, { decision: "approve" });
  const worker = engine.startWorker(async (...args) => {
    await orchestrator.advance(...args);
    throw Error("lost acknowledgement");
  }, { autoStart: false, onError() {} });
  await worker.tick();
  await worker.stop();
  expect(await db.query("select 1 from engine_signals where run_id=$1 and consumed_at is null", [id])).toHaveLength(1);
  const ledger = () => db.query("select id from usage_ledger where run_id=$1 order by id", [id]);
  const paid = await ledger();
  await db.query("update engine_tasks set available_at=now() where run_id=$1", [id]);
  await h.settle();
  expect((await orchestrator.get(h.actor, id)).status).toBe("succeeded");
  expect(await ledger()).toEqual(paid);
  expect(await db.query("select 1 from engine_signals where run_id=$1 and consumed_at is null", [id])).toHaveLength(0);
});

it("fences stale completion and heartbeat even for identical worker names", async () => {
  const { db, engine } = h.ubyss;
  const id = newId();
  const options = { autoStart: false, workerId: "shared" };
  let finish!: () => void;
  let claimed!: () => void;
  const holding = new Promise<void>(resolve => { finish = resolve; });
  const started = new Promise<void>(resolve => { claimed = resolve; });
  const b = engine.startWorker(async () => { claimed(); await holding; return { kind: "idle" }; }, options);
  let second!: Promise<boolean>;
  const a = engine.startWorker(async (_, __, beat) => {
    await db.query("update engine_tasks set locked_until=now()-interval '1 second'");
    second = b.tick();
    await started;
    await db.query("update engine_tasks set locked_until=now()+interval '1 hour'");
    await beat();
    return { kind: "idle" };
  }, options);
  await db.tx(q => engine.signal(q, id, "approval", {}));
  await a.tick();
  try {
    expect(await db.query("select 1 from engine_tasks where locked_until > now()+interval '50 minutes'")).toHaveLength(1);
    expect(await db.query("select 1 from engine_signals where consumed_at is null")).toHaveLength(1);
  } finally { finish(); await second; await a.stop(); await b.stop(); }
  expect(await db.query("select 1 from engine_tasks")).toHaveLength(0);
});

it.each(["workspace", "connection"])("serializes competing reservations at the %s limit", async scope => {
  const { db, orchestrator, workspaces } = h.ubyss;
  const shared = scope === "connection";
  const other = shared ? await workspaces.createFromTemplate(h.actor, {
    templateKey: "research-brief", defaultNode: { connectionId: h.connectionId, model: "mock-small" },
  }) : null;
  await db.query("update workspaces set budget_month_usd=$1, budget_task_usd=1", [shared ? 10 : 1]);
  const connectionId = shared ? h.connectionId : null;
  if (shared) await db.query("update connections set spend_limit_usd=1 where id=$1", [connectionId]);
  const requests = [];
  for (const ws of [null, other]) {
    const workspaceId = ws?.id ?? h.workspaceId;
    const run = await orchestrator.start(h.actor, { workspaceId, taskTypeId: ws?.taskTypes[0]!.id ?? h.taskTypeId, brief: { topic: "Costs" } });
    requests.push({ orgId: h.actor.orgId, workspaceId, runId: run.id, stepId: newId(), connectionId, amountUsd: 0.75 });
  }
  const results = await Promise.allSettled(requests.map(req => db.tx(async q => {
    const hold = await reserve(q, req);
    // Keep the first hold uncommitted long enough for another pooled client to race it.
    await new Promise(resolve => setTimeout(resolve, 80));
    return hold;
  })));
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(results.find(r => r.status === "rejected")?.reason).toMatchObject({ code: "budget_exceeded" });
  expect(await db.query("select 1 from budget_reservations where status='held'")).toHaveLength(1);
});

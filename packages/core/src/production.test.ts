import { createHmac } from "node:crypto";
import { createServer } from "node:net";
import { newId } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";
import { Lease } from "./production";
import { parseDsn, syslogLine } from "./log-streams";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const brief = { topic: "Limits" };

describe("limits on tasks running at once (MVP item 43)", () => {
  it("holds a task while the organisation is at its limit, then starts it when a place frees", async () => {
    h = await harness();
    const { ubyss, actor } = h;
    await ubyss.runLimits.set(actor, { maxRunning: 1 });
    const a = await ubyss.orchestrator.start(actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief });
    // A stands for a long task: it holds the one place.
    await ubyss.db.query(`update runs set status = 'running', started_at = now() where id = $1`, [a.id]);
    await ubyss.db.query(`delete from engine_tasks where run_id = $1`, [a.id]);
    const b = await ubyss.orchestrator.start(actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief });
    await h.settle();
    const held = await ubyss.orchestrator.get(actor, b.id);
    expect(held.status).toBe("queued");
    expect(held.held).toMatchObject({ by: "organisation" });
    expect(await ubyss.runLimits.get(actor)).toMatchObject({ maxRunning: 1, running: 1, held: 1 });
    // Nothing to release while A runs.
    expect(await ubyss.orchestrator.releaseHeld()).toBe(0);

    await ubyss.db.query(`update runs set status = 'succeeded', finished_at = now() where id = $1`, [a.id]);
    expect(await ubyss.orchestrator.releaseHeld()).toBe(1);
    await h.settle();
    const started = await ubyss.orchestrator.get(actor, b.id);
    expect(started.status).not.toBe("queued");
    expect(started.held).toBeUndefined();
  });

  it("holds by task type, lets sub-tasks and test runs through, and lets everything go when the limit is removed", async () => {
    h = await harness();
    const { ubyss, actor } = h;
    const ws = await ubyss.workspaces.get(actor, h.workspaceId);
    const key = ws.taskTypes[0]!.key;
    await ubyss.workspaces.setRunSettings(actor, h.workspaceId, key, { maxRunning: 1, retention: { saveSucceeded: true, saveFailed: true, saveTests: true, maxAgeDays: null, keepLast: null }, minutesSaved: null });
    expect((await ubyss.workspaces.get(actor, h.workspaceId)).taskTypes[0]!.runs.maxRunning).toBe(1);
    const a = await ubyss.orchestrator.start(actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief });
    await ubyss.db.query(`update runs set status = 'running', started_at = now() where id = $1`, [a.id]);
    await ubyss.db.query(`delete from engine_tasks where run_id = $1`, [a.id]);
    const b = await ubyss.orchestrator.start(actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief });
    await h.settle();
    expect((await ubyss.orchestrator.get(actor, b.id)).held).toMatchObject({ by: "task type" });

    // Removing the limit: the next look lets it start.
    await ubyss.workspaces.setRunSettings(actor, h.workspaceId, key, { maxRunning: null, retention: { saveSucceeded: true, saveFailed: true, saveTests: true, maxAgeDays: null, keepLast: null }, minutesSaved: null });
    expect(await ubyss.orchestrator.releaseHeld()).toBe(1);
    await h.settle();
    expect((await ubyss.orchestrator.get(actor, b.id)).status).not.toBe("queued");
  });
});

describe("run-data retention (MVP item 44)", () => {
  it("removes the contents of finished tasks a task type does not keep, and keeps their cost and timings", async () => {
    h = await harness();
    const { ubyss, actor, db } = { ...h, db: h.ubyss.db };
    const key = (await ubyss.workspaces.get(actor, h.workspaceId)).taskTypes[0]!.key;
    const run = await ubyss.orchestrator.start(actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "Secret plans" } });
    await h.settle();
    await db.query(`update runs set status = 'succeeded', output = 'The result', cost_usd = 0.25, finished_at = now() where id = $1`, [run.id]);
    await db.query(`update run_steps set output = 'step text' where run_id = $1`, [run.id]);
    await db.query(
      `insert into files (id, org_id, workspace_id, run_id, kind, mime_type, name, bytes, data) values ($1, $2, $3, $4, 'document', 'text/plain', 'a.txt', 1, 'x')`,
      [newId(), actor.orgId, h.workspaceId, run.id],
    );
    // Kept by default.
    expect(await ubyss.retention.sweep()).toBe(0);

    await ubyss.workspaces.setRunSettings(actor, h.workspaceId, key, { maxRunning: null, retention: { saveSucceeded: false, saveFailed: true, saveTests: true, maxAgeDays: null, keepLast: null }, minutesSaved: 15 });
    // Not straight away: the result may still be read for two minutes.
    expect(await ubyss.retention.sweep()).toBe(0);
    await db.query(`update runs set finished_at = now() - interval '3 minutes' where id = $1`, [run.id]);
    expect(await ubyss.retention.sweep()).toBe(1);

    const [row] = await db.query<{ brief: unknown; output: string | null; cost_usd: string; pruned_at: Date | null; title: string }>(`select brief, output, cost_usd, pruned_at, title from runs where id = $1`, [run.id]);
    expect(row).toMatchObject({ brief: {}, output: null, cost_usd: "0.250000" });
    expect(row!.pruned_at).toBeTruthy();
    expect(row!.title.length).toBeGreaterThan(0);
    expect(await db.query(`select 1 from run_steps where run_id = $1 and output is not null`, [run.id])).toHaveLength(0);
    expect(await db.query(`select 1 from files where run_id = $1`, [run.id])).toHaveLength(0);
    expect((await ubyss.orchestrator.get(actor, run.id)).prunedAt).toBeTruthy();
    // Once only.
    expect(await ubyss.retention.sweep()).toBe(0);
  });

  it("keeps only the most recent tasks, and removes ones past an age", async () => {
    h = await harness({ production: { retentionDays: 30 } });
    const { ubyss, actor } = h;
    const db = ubyss.db;
    const key = (await ubyss.workspaces.get(actor, h.workspaceId)).taskTypes[0]!.key;
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await ubyss.orchestrator.start(actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief });
      ids.push(r.id);
    }
    await h.settle();
    for (const [i, id] of ids.entries()) {
      await db.query(`update runs set status = 'succeeded', finished_at = now() - ($2::int * interval '1 hour') where id = $1`, [id, 10 - i]);
    }
    // The server's 30 days: nothing is that old.
    expect(await ubyss.retention.sweep()).toBe(0);
    await ubyss.workspaces.setRunSettings(actor, h.workspaceId, key, { maxRunning: null, retention: { saveSucceeded: true, saveFailed: true, saveTests: true, maxAgeDays: null, keepLast: 2 }, minutesSaved: null });
    expect(await ubyss.retention.sweep()).toBe(1);
    const pruned = await db.query<{ id: string }>(`select id from runs where pruned_at is not null`);
    expect(pruned.map((r) => r.id)).toEqual([ids[0]]);

    await db.query(`update runs set finished_at = now() - interval '40 days' where id = $1`, [ids[1]]);
    expect(await ubyss.retention.sweep()).toBe(1);
  });
});

describe("insights per task type (MVP item 45)", () => {
  it("counts tasks, failures, run time and time saved, leaving out test runs and sub-tasks", async () => {
    h = await harness();
    const { ubyss, actor } = h;
    const db = ubyss.db;
    const key = (await ubyss.workspaces.get(actor, h.workspaceId)).taskTypes[0]!.key;
    await ubyss.workspaces.setRunSettings(actor, h.workspaceId, key, { maxRunning: null, retention: { saveSucceeded: true, saveFailed: true, saveTests: true, maxAgeDays: null, keepLast: null }, minutesSaved: 20 });
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await ubyss.orchestrator.start(actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief })).id);
    await h.settle();
    const end = async (id: string, status: string, seconds: number) =>
      db.query(`update runs set status = $2, started_at = now() - ($3::int * interval '1 second'), finished_at = now() where id = $1`, [id, status, seconds]);
    await end(ids[0]!, "succeeded", 60);
    await end(ids[1]!, "succeeded", 120);
    await end(ids[2]!, "failed", 30);
    await db.query(`update runs set test = true where id = $1`, [ids[3]]);

    const got = await ubyss.taskInsights.read(actor, 7);
    expect(got.totals).toMatchObject({ runs: 3, failed: 1, savedMinutes: 40, medianSeconds: 90 });
    expect(got.totals.failureRate).toBeCloseTo(1 / 3);
    const tt = got.taskTypes[0]!;
    expect(tt).toMatchObject({ runs: 3, failed: 1, minutesSaved: 20, savedMinutes: 40, medianSeconds: 90 });
    expect(tt.daily).toHaveLength(7);
    expect(tt.daily.at(-1)).toMatchObject({ runs: 3, failed: 1 });
    await expect(ubyss.taskInsights.read(actor, 5)).rejects.toMatchObject({ status: 422 });
  });
});

describe("log streams (MVP item 46)", () => {
  const backdate = (db: Harness["ubyss"]["db"]) =>
    Promise.all([
      db.query(`update audit_log set at = at - interval '10 seconds'`),
      db.query(`update runs set finished_at = finished_at - interval '10 seconds' where finished_at is not null`),
      // As if all of it happened ten seconds ago, the stream's start included.
      db.query(`update log_streams set audit_at = audit_at - interval '10 seconds', runs_at = runs_at - interval '10 seconds'`),
    ]);

  it("sends the audit trail and task outcomes to a webhook, signed, in order, and keeps its place while the webhook is down", async () => {
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    let down = false;
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      if (down) return new Response("no", { status: 503 });
      sent.push({ url: String(url), headers: init!.headers as Record<string, string>, body: String(init!.body) });
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    h = await harness({ fetch: fakeFetch, production: { logStreams: { privateHosts: ["*"] } } });
    const { ubyss, actor } = h;
    const stream = await ubyss.logStreams.create(actor, { name: "Our SIEM", kind: "webhook", events: "all", config: { url: "https://hooks.example.test/ubyss" }, secret: "s3cret" });
    expect(stream).toMatchObject({ hasSecret: true, enabled: true, sentCount: 0 });
    expect(JSON.stringify(stream)).not.toContain("s3cret");

    await ubyss.runLimits.set(actor, { maxRunning: 5 });
    const run = await ubyss.orchestrator.start(actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief: { topic: "Private brief" } });
    await h.settle();
    await ubyss.db.query(`update runs set status = 'failed', error = 'It broke', finished_at = now() where id = $1`, [run.id]);
    await backdate(ubyss.db);
    // Force nonzero microseconds on both delivery cursors even if the clock has millisecond precision.
    await ubyss.db.query("update runs set finished_at=date_trunc('milliseconds',finished_at)+interval '789 microseconds' where id=$1",[run.id]);
    await ubyss.db.query("update audit_log set at=date_trunc('milliseconds',at)+interval '999 microseconds'");

    down = true;
    await ubyss.logStreams.tick();
    let [now] = await ubyss.logStreams.list(actor);
    expect(now!.lastError).toContain("503");
    expect(sent).toHaveLength(0);

    down = false;
    await ubyss.db.query(`update log_streams set locked_until = null`);
    const n = await ubyss.logStreams.tick();
    expect(n).toBeGreaterThan(2);
    expect(sent).toHaveLength(1);
    const body = JSON.parse(sent[0]!.body) as { events: { type: string; detail: Record<string, unknown> }[] };
    const types = body.events.map((e) => e.type);
    expect(types).toContain("audit.log_stream.created");
    expect(types).toContain("audit.org.run_limit");
    expect(types).toContain("task.failed");
    expect(sent[0]!.body).not.toContain("Private brief");
    const failed = body.events.find((e) => e.type === "task.failed")!;
    expect(failed.detail).toMatchObject({ error: "It broke" });
    const ts = sent[0]!.headers["x-ubyss-timestamp"]!;
    expect(sent[0]!.headers["x-ubyss-signature"]).toBe(`sha256=${createHmac("sha256", "s3cret").update(`${ts}.${sent[0]!.body}`).digest("hex")}`);
    [now] = await ubyss.logStreams.list(actor);
    expect(now).toMatchObject({ lastError: null, sentCount: n });

    // Nothing new: nothing sent again.
    await ubyss.logStreams.tick();
    expect(sent).toHaveLength(1);
    expect(await ubyss.logStreams.test(actor, stream.id)).toEqual({ ok: true, detail: "Delivered" });
    await ubyss.logStreams.remove(actor, stream.id);
    expect(await ubyss.logStreams.list(actor)).toHaveLength(0);
  });

  it("refuses private addresses unless the server allows them", async () => {
    h = await harness();
    await expect(h.ubyss.logStreams.create(h.actor, { name: "Inside", kind: "webhook", events: "all", config: { url: "https://127.0.0.1/hook" } })).rejects.toMatchObject({ status: 422 });
    await expect(h.ubyss.logStreams.create(h.actor, { name: "Plain", kind: "webhook", events: "all", config: { url: "http://example.com/hook" } })).rejects.toMatchObject({ status: 422 });
    await expect(h.ubyss.logStreams.create(h.actor, { name: "Sentry", kind: "sentry", events: "all", config: {} })).rejects.toMatchObject({ status: 422 });
  });

  it("writes RFC 5424 lines to a syslog server over TCP, with octet counting", async () => {
    const got: string[] = [];
    const server = createServer((s) => s.on("data", (d) => got.push(String(d))));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      h = await harness({ production: { logStreams: { privateHosts: ["*"] } } });
      const { ubyss, actor } = h;
      await ubyss.logStreams.create(actor, { name: "Syslog", kind: "syslog", events: "audit", config: { host: "127.0.0.1", port, protocol: "tcp", appName: "ubyss-test" } });
      await backdate(ubyss.db);
      expect(await ubyss.logStreams.tick()).toBe(1);
      await new Promise((r) => setTimeout(r, 50));
      const text = got.join("");
      expect(text).toMatch(/^\d+ <133>1 \S+ ubyss ubyss-test - audit\.log_stream\.created - \{/);
    } finally {
      server.close();
    }
  });

  it("reads a Sentry DSN and sends failed tasks as error events", async () => {
    expect(parseDsn("https://abc123@o1.ingest.sentry.io/42")).toEqual({ endpoint: "https://o1.ingest.sentry.io/api/42/envelope/", key: "abc123" });
    expect(parseDsn("https://k@sentry.example.com/prefix/7").endpoint).toBe("https://sentry.example.com/prefix/api/7/envelope/");
    expect(() => parseDsn("https://sentry.io/42")).toThrow();
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      sent.push({ url: String(url), headers: init!.headers as Record<string, string>, body: String(init!.body) });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    h = await harness({ fetch: fakeFetch, production: { logStreams: { privateHosts: ["*"] } } });
    const { ubyss, actor } = h;
    const s = await ubyss.logStreams.create(actor, { name: "Sentry", kind: "sentry", config: {}, secret: "https://abc123@sentry.example.test/42" } as never);
    expect(s.events).toBe("failures");
    const run = await ubyss.orchestrator.start(actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief });
    await h.settle();
    await ubyss.db.query(`update runs set status = 'failed', error = 'Timeout', finished_at = now() where id = $1`, [run.id]);
    await backdate(ubyss.db);
    expect(await ubyss.logStreams.tick()).toBe(1);
    expect(sent[0]!.url).toBe("https://sentry.example.test/api/42/envelope/");
    expect(sent[0]!.headers["x-sentry-auth"]).toContain("sentry_key=abc123");
    const [, item, event] = sent[0]!.body.trim().split("\n");
    expect(JSON.parse(item!)).toEqual({ type: "event" });
    expect(JSON.parse(event!)).toMatchObject({ level: "error", tags: { type: "task.failed" } });
  });

  it("formats a syslog line", () => {
    const line = syslogLine({ id: "1", type: "task.failed", at: "2026-01-01T00:00:00.000Z", orgId: "o", actor: null, target: null, detail: {} });
    expect(line.startsWith("<132>1 2026-01-01T00:00:00.000Z ubyss ubyss - task.failed - {")).toBe(true);
  });
});

describe("processes and metrics (MVP items 42 and 46)", () => {
  it("gives a lease to one holder at a time", async () => {
    h = await harness();
    const a = new Lease(h.ubyss.db, "background", "a", 30_000);
    const b = new Lease(h.ubyss.db, "background", "b", 30_000);
    expect(await a.acquire()).toBe(true);
    expect(await b.acquire()).toBe(false);
    expect(await a.acquire()).toBe(true);
    await a.release();
    expect(await b.acquire()).toBe(true);
    // An expired lease can be taken over.
    await h.ubyss.db.query(`update leases set until = now() - interval '1 second'`);
    expect(await a.acquire()).toBe(true);
  });

  it("describes the server in the Prometheus text format", async () => {
    h = await harness();
    await h.ubyss.orchestrator.start(h.actor, { workspaceId: h.workspaceId, taskTypeId: h.taskTypeId, brief });
    const text = await h.ubyss.metrics();
    expect(text).toContain("# TYPE ubyss_queue_due gauge");
    expect(text).toMatch(/^ubyss_runs_total\{status="queued"\} 1$/m);
    expect(text).toContain("ubyss_spend_usd_total");
    expect(text).toMatch(/ubyss_process_inflight\{process="local",role="all"\} 0/);
  });
});

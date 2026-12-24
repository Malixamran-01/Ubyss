import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import type { RunDetailDto, ServerMessage, WorkspaceDetailDto } from "@ubyss/contract";
import { createUbyss, SecretVault, type Ubyss } from "@ubyss/core";
import { createTestDb } from "@ubyss/db";
import mockModel from "@ubyss/module-mock-model";
import openaiCompatible from "@ubyss/module-openai-compatible";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp, type AppOptions } from "./app";
import { IdentityProviders } from "./auth/oidc";
import { workerServer } from "./worker-server";

let ubyss: Ubyss;
let app: FastifyInstance;
let ownerCookie = "";

const PASSWORD = "correct horse battery";

async function boot(extra: Partial<AppOptions> = {}) {
  const db = await createTestDb();
  ubyss = await createUbyss({ db, modules: [mockModel, openaiCompatible], masterKey: SecretVault.generateMasterKey() });
  await ubyss.bootstrapOwner();
  app = await buildApp({ ubyss, ...extra });
  const res = await app.inject({ method: "POST", url: "/v1/auth/setup", payload: { name: "Ada", email: "ada@example.com", password: PASSWORD, orgName: "Ada Co" } });
  expect(res.statusCode).toBe(200);
  ownerCookie = cookieFrom(res.headers["set-cookie"]);
}

beforeEach(async () => {
  await boot();
});

afterEach(async () => {
  await app.close();
  await ubyss.stop();
  await ubyss.db.close();
});

function cookieFrom(header: string | string[] | undefined): string {
  const line = [header ?? []].flat()[0] ?? "";
  return line.split(";")[0] ?? "";
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
async function api<T>(method: Method, url: string, body?: unknown, auth: { cookie?: string; bearer?: string; csrf?: boolean } = { cookie: "owner" }) {
  const headers: Record<string, string> = {};
  if (auth.cookie) headers.cookie = auth.cookie === "owner" ? ownerCookie : auth.cookie;
  if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
  if (auth.csrf !== false) headers["x-requested-with"] = "ubyss";
  const res = await app.inject({ method, url, headers, ...(body !== undefined ? { payload: body as object } : {}) });
  return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as T, headers: res.headers };
}

async function setupWorkspace() {
  const conn = await api<{ id: string }>("POST", "/v1/connections", { moduleId: "ubyss/mock-model", name: "Mock", values: {} });
  const ws = await api<WorkspaceDetailDto>("POST", "/v1/workspaces", { templateKey: "research-brief", defaultNode: { connectionId: conn.body.id, model: "mock-small" } });
  return ws.body;
}

async function invite(role: "editor" | "runner" | "viewer", email: string) {
  const created = await api<{ link: string }>("POST", "/v1/org/invites", { email, role });
  const token = created.body.link.split("/invite/")[1]!;
  const res = await app.inject({ method: "POST", url: `/v1/auth/invites/${token}/accept`, payload: { name: email.split("@")[0], email, password: PASSWORD } });
  expect(res.statusCode).toBe(200);
  return cookieFrom(res.headers["set-cookie"]);
}

const advance = async () => {
  const worker = ubyss.engine.startWorker(ubyss.orchestrator.advance, { autoStart: false });
  await worker.drain();
  await worker.stop();
  await ubyss.relay.drain();
};

describe("Access control (ACC-005)", () => {
  it("recovers readiness when the previous database probe never settles",async()=>{
    const original=ubyss.db.probe;
    try{
      ubyss.db.probe=()=>new Promise<boolean>(()=>{});
      expect((await app.inject({url:"/v1/ready"})).statusCode).toBe(503);
      ubyss.db.probe=async()=>true;
      expect((await app.inject({url:"/v1/ready"})).statusCode).toBe(200);
    }finally{
      if(original)ubyss.db.probe=original;
      else delete ubyss.db.probe;
    }
  },10000);
  it("keeps worker probes available and protects monitoring details",async()=>{
    const worker=await workerServer(ubyss,"test-only");
    try{
      for(const path of ["/v1/health","/v1/live","/v1/ready"])
        expect((await worker.inject({url:path})).statusCode).toBe(200);
      expect((await worker.inject({url:"/metrics"})).statusCode).toBe(401);
      expect((await worker.inject({url:"/v1/org/operations"})).statusCode).toBe(404);
      const metrics=await worker.inject({url:"/metrics",headers:{authorization:"Bearer test-only"}});
      expect(metrics.body).toContain("ubyss_workers_ready");
      expect(metrics.body).not.toContain("Ada Co");
    }finally{await worker.close();}
  });
  it("keeps billing owner-session only and disabled in Local",async()=>{
    const url="/v1/org/billing";
    const editor=await invite("editor","billing-editor@example.test");
    const token=await api<{token:string}>("POST","/v1/tokens",{name:"billing check",scopes:["org:manage"]});
    expect(token.status).toBe(201);
    expect((await api("GET",url,undefined,{cookie:editor})).status).toBe(403);
    expect((await api("GET",url,undefined,{bearer:token.body.token})).status).toBe(403);
    expect((await api("POST",url,{action:"sync"},{cookie:"owner",csrf:false})).status).toBe(403);
    expect((await api("GET",url)).body).toEqual({enabled:false});
    expect((await api("POST",url,{action:"sync"})).status).toBe(404);
  });
  it("gives every API route an access rule", () => {
    const missing = app.routeTable.filter((r) => r.url.startsWith("/v1/") && r.method !== "HEAD" && !r.guard).map((r) => `${r.method} ${r.url}`);
    expect(missing).toEqual([]);
    expect(app.routeTable.filter((r) => r.url.startsWith("/v1/")).length).toBeGreaterThan(30);
  });

  it("requires a session or token, and the CSRF header for browser writes", async () => {
    expect((await api("GET","/v1/ready",undefined,{})).status).toBe(200);
    expect((await api("GET", "/v1/health", undefined, {})).status).toBe(200);
    // When the database does not answer, health says so instead of "ok".
    const query = ubyss.db.query.bind(ubyss.db);
    const probe = ubyss.db.probe;
    ubyss.db.probe = async () => { throw new Error("connection refused"); };
    ubyss.db.query = (async () => { throw new Error("connection refused"); }) as typeof ubyss.db.query;
    try {
      expect((await api("GET", "/v1/health", undefined, {})).status).toBe(503);
      expect((await api("GET","/v1/live",undefined,{})).status).toBe(200);
      expect((await api("GET","/v1/ready",undefined,{})).status).toBe(503);
    } finally { ubyss.db.query = query; if(probe) ubyss.db.probe=probe; else delete ubyss.db.probe; }
    expect((await api("GET","/v1/ready",undefined,{})).status).toBe(200);
    expect((await api("GET", "/v1/workspaces", undefined, {})).status).toBe(401);
    expect((await api("GET", "/v1/workspaces")).status).toBe(200);
    const noHeader = await api("POST", "/v1/workspaces", { templateKey: "research-brief" }, { cookie: "owner", csrf: false });
    expect(noHeader.status).toBe(403);
  });

  it("serves the app for pages but a 404 for a missing file", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dist = mkdtempSync(join(tmpdir(), "ubyss-web-"));
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>Ubyss</title>");
    await app.close();
    app = await buildApp({ ubyss, webDist: dist });
    const page = await app.inject({ method: "GET", url: "/workspaces/abc?tab=tasks" });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain("<title>Ubyss</title>");
    // An uninstalled speech model must fail as missing, not load the app's page as a model file.
    for (const url of ["/speech/whisper-small/config.json", "/assets/old-123.js", "/logo.png?v=2"]) {
      expect((await app.inject({ method: "GET", url })).statusCode).toBe(404);
    }
  });

  it("lets each role do exactly what it may", async () => {
    const ws = await setupWorkspace();
    const viewer = await invite("viewer", "vic@example.com");
    const runner = await invite("runner", "rui@example.com");
    const body = { taskTypeId: ws.taskTypes[0]!.id, brief: { topic: "Roles" } };

    expect((await api("GET", `/v1/workspaces/${ws.id}`, undefined, { cookie: viewer })).status).toBe(200);
    expect((await api("POST", `/v1/workspaces/${ws.id}/tasks`, body, { cookie: viewer })).status).toBe(403);
    expect((await api("POST", "/v1/connections", { moduleId: "ubyss/mock-model", name: "x", values: {} }, { cookie: runner })).status).toBe(403);
    expect((await api("POST", "/v1/org/invites", { role: "viewer" }, { cookie: runner })).status).toBe(403);
    const started = await api<RunDetailDto>("POST", `/v1/workspaces/${ws.id}/tasks`, body, { cookie: runner });
    expect(started.status).toBe(201);
    expect((await api("POST", `/v1/tasks/${started.body.id}/cancel`, undefined, { cookie: viewer })).status).toBe(403);
    expect((await api("POST", `/v1/tasks/${started.body.id}/cancel`, undefined, { cookie: runner })).status).toBe(200);
  });

  it("hides personal workspaces from other members", async () => {
    const editor = await invite("editor", "eda@example.com");
    const mine = await api<WorkspaceDetailDto>("POST", "/v1/workspaces", { templateKey: "research-brief", name: "Private", private: true });
    expect((await api("GET", `/v1/workspaces/${mine.body.id}`, undefined, { cookie: editor })).status).toBe(404);
    const list = await api<{ name: string }[]>("GET", "/v1/workspaces", undefined, { cookie: editor });
    expect(list.body.map((w) => w.name)).not.toContain("Private");
  });

  it("limits access tokens to their scopes, without the CSRF header", async () => {
    const ws = await setupWorkspace();
    const made = await api<{ token: string }>("POST", "/v1/tokens", { name: "Read only", scopes: ["workspace:read"] });
    expect(made.status).toBe(201);
    const bearer = made.body.token;
    expect((await api("GET", "/v1/workspaces", undefined, { bearer, csrf: false })).status).toBe(200);
    const run = await api("POST", `/v1/workspaces/${ws.id}/tasks`, { taskTypeId: ws.taskTypes[0]!.id, brief: { topic: "x" } }, { bearer, csrf: false });
    expect(run.status).toBe(403);
    expect((await api("GET", "/v1/workspaces", undefined, { bearer: "cnc_wrong", csrf: false })).status).toBe(401);
  });
});

describe("Sign-in", () => {
  it("signs in and out, and rate-limits guessing", async () => {
    const ok = await app.inject({ method: "POST", url: "/v1/auth/sign-in", payload: { email: "ada@example.com", password: PASSWORD } });
    expect(ok.statusCode).toBe(200);
    const cookie = cookieFrom(ok.headers["set-cookie"]);
    expect(String(ok.headers["set-cookie"])).toMatch(/HttpOnly/i);
    expect((await api("GET", "/v1/me", undefined, { cookie })).body).toMatchObject({ user: { email: "ada@example.com" }, role: "owner" });
    await api("POST", "/v1/auth/sign-out", undefined, { cookie });
    expect((await api("GET", "/v1/me", undefined, { cookie })).status).toBe(401);

    let last = 0;
    for (let i = 0; i < 11; i++) {
      last = (await app.inject({ method: "POST", url: "/v1/auth/sign-in", payload: { email: "ada@example.com", password: "wrong wrong wrong" } })).statusCode;
    }
    expect(last).toBe(429);
  });

  it("asks for the setup code on a public instance", async () => {
    await app.close();
    await ubyss.stop();
    await ubyss.db.close();
    const db = await createTestDb();
    ubyss = await createUbyss({ db, modules: [mockModel], masterKey: SecretVault.generateMasterKey() });
    app = await buildApp({ ubyss, setupCode: "424242" });
    const payload = { name: "Ada", email: "ada@example.com", password: PASSWORD };
    expect((await app.inject({ method: "POST", url: "/v1/auth/setup", payload })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/v1/auth/setup", payload: { ...payload, setupCode: "424242" } })).statusCode).toBe(200);
  });

  it("signs in through an OIDC provider and checks the ID token", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const issuer = "https://id.example.test";
    let nonce = "";
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
      }
      if (url === `${issuer}/jwks`) return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" }] });
      if (url === `${issuer}/token`) {
        const form = new URLSearchParams(String(init?.body));
        expect(form.get("code_verifier")).toBeTruthy();
        const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
        const head = enc({ alg: "RS256", kid: "k1" });
        const claims = enc({ iss: issuer, aud: "client-1", sub: "user-42", email: "gia@example.com", email_verified: true, name: "Gia", nonce, exp: Math.floor(Date.now() / 1000) + 300 });
        const sig = sign("sha256", Buffer.from(`${head}.${claims}`), privateKey).toString("base64url");
        return Response.json({ id_token: `${head}.${claims}.${sig}` });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const providers = new IdentityProviders([{ id: "test", name: "Test IdP", kind: "oidc", issuer, clientId: "client-1", clientSecret: "s" }], "http://localhost:8787", fake);
    await app.close();
    app = await buildApp({ ubyss, providers });
    await api("POST", "/v1/org/invites", { email: "gia@example.com", role: "runner" });

    const state = await api<{ providers: { id: string }[] }>("GET", "/v1/auth/state", undefined, {});
    expect(state.body.providers).toEqual([{ id: "test", name: "Test IdP", startUrl: "/v1/auth/oidc/test/start" }]);

    const start = await app.inject({ method: "GET", url: "/v1/auth/oidc/test/start" });
    expect(start.statusCode).toBe(302);
    const authorize = new URL(String(start.headers.location));
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    nonce = authorize.searchParams.get("nonce")!;

    const back = await app.inject({ method: "GET", url: `/v1/auth/oidc/test/callback?code=abc&state=${authorize.searchParams.get("state")}` });
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toBe("/");
    const me = await api<{ user: { email: string }; role: string }>("GET", "/v1/me", undefined, { cookie: cookieFrom(back.headers["set-cookie"]) });
    expect(me.body).toMatchObject({ user: { email: "gia@example.com" }, role: "runner" });

    // A replayed state is refused.
    const replay = await app.inject({ method: "GET", url: `/v1/auth/oidc/test/callback?code=abc&state=${authorize.searchParams.get("state")}` });
    expect(String(replay.headers.location)).toMatch(/^\/sign-in\?error=/);
  });
});

describe("REST API", () => {
  it("runs a Research Brief task through the API", async () => {
    const ws = await setupWorkspace();
    const estimate = await api<{ confidence: string }>("POST", `/v1/workspaces/${ws.id}/estimate`, { taskTypeId: ws.taskTypes[0]!.id, brief: { topic: "x" } });
    expect(estimate.body.confidence).toBe("none");

    const started = await api<RunDetailDto>("POST", `/v1/workspaces/${ws.id}/tasks`, {
      taskTypeId: ws.taskTypes[0]!.id,
      brief: { topic: "Solar on warehouse roofs", audience: "Facilities leads" },
    });
    expect(started.status).toBe(201);
    await advance();

    const inbox = await api<{ approvalId: string }[]>("GET", "/v1/inbox?kind=approval");
    expect(inbox.body).toHaveLength(1);
    expect((await api("POST", `/v1/approvals/${inbox.body[0]!.approvalId}`, { decision: "approve" })).status).toBe(200);
    await advance();
    expect((await api<RunDetailDto>("GET", `/v1/tasks/${started.body.id}`)).body.status).toBe("succeeded");
  });

  it("returns problem details for invalid input", async () => {
    const ws = await setupWorkspace();
    const res = await api<{ errors: string[] }>("POST", `/v1/workspaces/${ws.id}/tasks`, { taskTypeId: ws.taskTypes[0]!.id, brief: {} });
    expect(res.status).toBe(422);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.body.errors).toContain("Topic is required.");
    expect((await api("GET", "/v1/tasks/018f0000-0000-7000-8000-000000000000")).status).toBe(404);
  });

  it("returns the same task for a repeated Idempotency-Key", async () => {
    const ws = await setupWorkspace();
    const body = { taskTypeId: ws.taskTypes[0]!.id, brief: { topic: "Once only" } };
    const send = () => app.inject({ method: "POST", url: `/v1/workspaces/${ws.id}/tasks`, payload: body, headers: { cookie: ownerCookie, "x-requested-with": "ubyss", "idempotency-key": "abc" } });
    const a = JSON.parse((await send()).body);
    const b = JSON.parse((await send()).body);
    expect(b.id).toBe(a.id);
  });

  it("pages finished tasks back through time and keeps every task in progress in the first read", async () => {
    const ws = await setupWorkspace();
    const start = async (topic: string) =>
      (await api<RunDetailDto>("POST", `/v1/workspaces/${ws.id}/tasks`, { taskTypeId: ws.taskTypes[0]!.id, brief: { topic } })).body.id;
    const waiting = await start("Oldest, still waiting");
    await advance();
    const settled: string[] = [];
    for (const topic of ["One", "Two", "Three"]) {
      const id = await start(topic);
      expect((await api("POST", `/v1/tasks/${id}/cancel`)).status).toBe(200);
      settled.push(id);
    }
    type Row = { id: string; status: string; createdAt: string };
    const first = (await api<Row[]>("GET", `/v1/workspaces/${ws.id}/tasks?limit=2`)).body;
    // The waiting task is older than all of them but never falls off; two newest finished follow.
    expect(first.map((t) => t.id).sort()).toEqual([waiting, settled[2], settled[1]].sort());
    const last = first.filter((t) => t.status === "cancelled").at(-1)!;
    const older = await api<Row[]>("GET", `/v1/workspaces/${ws.id}/tasks?limit=2&before=${encodeURIComponent(`${last.createdAt}|${last.id}`)}`);
    expect(older.body.map((t) => t.id)).toEqual([settled[0]]);
    expect((await api("GET", `/v1/workspaces/${ws.id}/tasks?before=nonsense`)).status).toBe(422);
    // Activity's totals count every task in the period on the server, not only the ones on screen.
    const totals = (await api<Record<string, number>>("GET", `/v1/workspaces/${ws.id}/tasks/totals?days=7`)).body;
    expect(totals).toMatchObject({ days: 7, tasks: 4, stopped: 3, done: 0 });
    expect(totals.waiting! + totals.running!).toBe(1);
    expect((await api("GET", `/v1/workspaces/${ws.id}/tasks/totals?days=0`)).status).toBe(422);
  });

  it("reports on-device speech and lets only owners download it", async () => {
    const status = (await api<{ model: string; sizeBytes: number; installed: unknown }>("GET", "/v1/speech/local")).body;
    expect(status).toMatchObject({ model: "Whisper Small" });
    expect(status.sizeBytes).toBeGreaterThan(200 * 2 ** 20);
    // A missing or unpinned file under /speech/ is a 404, never the app.
    expect((await app.inject({ method: "GET", url: "/speech/whisper-small/secret.txt" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/speech/../package.json" })).statusCode).toBe(404);
  });

  it("pages the inbox by view, counts every view and marks all read", async () => {
    const me = (await api<{ user: { id: string }; org: { id: string } }>("GET", "/v1/me")).body;
    const add = (kind: string, minutesAgo: number, resolved = false) =>
      ubyss.db.query(
        `insert into inbox_items (id, org_id, user_id, kind, title, resolved, created_at, delivery)
         values (gen_random_uuid(), $1, $2, $3, $4, $5, now() - make_interval(mins => $6), 'sent')`,
        [me.org.id, me.user.id, kind, `${kind} ${minutesAgo}`, resolved, minutesAgo],
      );
    // Twelve results across two weeks (older than the working set's 7 days), two open approvals, one problem.
    for (let n = 0; n < 12; n++) await add("result", n * 60 * 30, true);
    await add("approval", 5);
    await add("approval", 6);
    await add("problem", 7);
    type Item = { id: string; title: string; createdAt: string };
    const counts = (await api<Record<string, number>>("GET", "/v1/inbox/counts")).body;
    expect(counts).toMatchObject({ all: 15, needs: 2, done: 12, problems: 1, attention: 3, unread: 1 });

    const seen: string[] = [];
    let before = "";
    for (;;) {
      const page = (await api<Item[]>("GET", `/v1/inbox?view=done&limit=5${before ? `&before=${encodeURIComponent(before)}` : ""}`)).body;
      seen.push(...page.map((i) => i.title));
      if (page.length < 5) break;
      before = `${page.at(-1)!.createdAt}|${page.at(-1)!.id}`;
    }
    // Every result once, newest first, including the ones past the last week.
    expect(seen).toEqual(Array.from({ length: 12 }, (_, n) => `result ${n * 60 * 30}`));

    expect((await api<{ marked: number }>("POST", "/v1/inbox/read-all", {})).body.marked).toBe(1);
    expect((await api<Record<string, number>>("GET", "/v1/inbox/counts")).body).toMatchObject({ unread: 0, attention: 2, needs: 2 });
  });

  it("never returns saved secrets", async () => {
    const created = await api<{ id: string }>("POST", "/v1/connections", {
      moduleId: "ubyss/openai-compatible",
      name: "Server",
      values: { baseUrl: "http://localhost:1234/v1", apiKey: "sk-never-show-me" },
    });
    expect(created.status).toBe(201);
    const all = JSON.stringify([(await api("GET", "/v1/connections")).body, (await api("GET", `/v1/connections/${created.body.id}`)).body]);
    expect(all).not.toContain("sk-never-show-me");
  });
});

describe("Realtime", () => {
  it("streams run events to a signed-in socket", async () => {
    const ws = await setupWorkspace();
    await app.listen({ host: "127.0.0.1", port: 0 });
    const { port } = app.server.address() as { port: number };
    const token = (await api<{ token: string }>("POST", "/v1/tokens", { name: "socket", scopes: ["workspace:read"] })).body.token;

    const anonymous = new WebSocket(`ws://127.0.0.1:${port}/v1/realtime`);
    const refused = await new Promise<boolean>((resolve) => {
      anonymous.addEventListener("error", () => resolve(true), { once: true });
      anonymous.addEventListener("open", () => resolve(false), { once: true });
    });
    expect(refused).toBe(true);

    const socket = new WebSocket(`ws://127.0.0.1:${port}/v1/realtime`, { headers: { authorization: `Bearer ${token}` } } as never);
    const messages: ServerMessage[] = [];
    socket.addEventListener("message", (e) => messages.push(JSON.parse(String(e.data))));
    await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
    socket.send(JSON.stringify({ type: "subscribe", topics: [`workspace:${ws.id}:runs`] }));
    await new Promise((r) => setTimeout(r, 100));

    await api("POST", `/v1/workspaces/${ws.id}/tasks`, { taskTypeId: ws.taskTypes[0]!.id, brief: { topic: "Live" } });
    await advance();
    await new Promise((r) => setTimeout(r, 200));
    socket.close();

    const events = messages.filter((m): m is Extract<ServerMessage, { type: "event" }> => m.type === "event");
    expect(events.some((e) => e.envelope.event.type === "run.updated" && e.envelope.event.run.status === "waiting")).toBe(true);
  });
});

describe("Two-factor and notifications over HTTP (ACC-002, NOTE-003)", () => {
  it("gives no session cookie for a password alone once two-factor is on", async () => {
    const { base32Decode, totp } = await import("@ubyss/core");
    const setup = await api<{ secret: string }>("POST", "/v1/me/totp/setup", {});
    const seed = base32Decode(setup.body.secret);
    expect((await api("POST", "/v1/me/totp/enable", { code: totp(seed, new Date()) })).status).toBe(200);

    const first = await app.inject({ method: "POST", url: "/v1/auth/sign-in", payload: { email: "ada@example.com", password: PASSWORD } });
    expect(first.statusCode).toBe(200);
    expect(first.headers["set-cookie"]).toBeUndefined();
    const { mfaRequired } = JSON.parse(first.body) as { mfaRequired: { ticket: string; methods: string[] } };
    expect(mfaRequired.methods).toContain("totp");

    const done = await app.inject({ method: "POST", url: "/v1/auth/mfa", payload: { ticket: mfaRequired.ticket, code: totp(seed, new Date(Date.now() + 30_000)) } });
    expect(done.statusCode).toBe(200);
    expect(cookieFrom(done.headers["set-cookie"])).toMatch(/^ubyss_session=/);
  });

  it("does not let an access token change sign-in methods", async () => {
    const token = await api<{ token: string }>("POST", "/v1/tokens", { name: "script", scopes: ["workspace:read"] });
    const res = await api("POST", "/v1/me/totp/setup", {}, { bearer: token.body.token, csrf: false });
    expect(res.status).toBe(403);
  });

  it("serves notification settings and refuses pushes to hosts that are not push services", async () => {
    const s = await api<{ prefs: { desktop: boolean }; server: { pushPublicKey: string } }>("GET", "/v1/me/notifications");
    expect(s.body.prefs.desktop).toBe(true);
    expect(s.body.server.pushPublicKey.length).toBeGreaterThan(80);
    const bad = await api("POST", "/v1/me/push-subscriptions", { endpoint: "https://127.0.0.1/hook", keys: { p256dh: "x", auth: "y" } });
    expect(bad.status).toBe(422);
  });
});

describe("Editing workflows over HTTP (WF-007, WF-008)", () => {
  it("saves a workflow with a workspace step, lists call targets, and keeps runners out", async () => {
    const ws = await setupWorkspace();
    const targets = await api<{ workspaceId: string; taskTypes: { key: string }[] }[]>("GET", "/v1/call-targets");
    expect(targets.body.map((t) => t.workspaceId)).toContain(ws.id);

    const role = await api<WorkspaceDetailDto>("POST", `/v1/workspaces/${ws.id}/roles`, { name: "Second opinion", port: "model@1" });
    expect(role.status).toBe(201);
    expect(role.body.roles.map((r) => r.key)).toContain("second_opinion");

    const body = {
      key: "nested",
      name: "Nested",
      inputFields: [{ key: "topic", label: "Topic" }],
      workflow: {
        version: 1,
        steps: [
          { kind: "workspace", key: "brief", taskType: "research-brief", inputs: { topic: "{{input.topic}}" }, until: "draft" },
          { kind: "role", key: "check", role: "second_opinion", prompt: "Check {{steps.brief.output}}", needs: ["brief"] },
        ],
        layout: { brief: { x: 300, y: 40 } },
      },
    };
    const created = await api<WorkspaceDetailDto>("POST", `/v1/workspaces/${ws.id}/task-types`, body);
    expect(created.status).toBe(201);
    expect(created.body.taskTypes.find((t) => t.key === "nested")!.workflow.layout).toEqual({ brief: { x: 300, y: 40 } });

    // Problems come back as a list that names the step.
    const broken = await api<{ errors: string[] }>("PUT", `/v1/workspaces/${ws.id}/task-types/nested`, {
      ...body,
      workflow: { ...body.workflow, steps: [{ ...body.workflow.steps[1], needs: [] }] },
    });
    expect(broken.status).toBe(422);
    expect(broken.body.errors).toEqual(['check uses the output of "brief", which is not a step.']);

    const runner = await invite("runner", "run@example.com");
    expect((await api("PUT", `/v1/workspaces/${ws.id}/task-types/nested`, body, { cookie: runner })).status).toBe(403);
    expect((await api("DELETE", `/v1/workspaces/${ws.id}/task-types/nested`)).status).toBe(200);
  });
});

describe("Running in production (Phase 7)", () => {
  it("keeps /metrics off without a token, and answers the token holder only", async () => {
    expect((await app.inject({ method: "GET", url: "/metrics" })).statusCode).toBe(404);
    await app.close();
    await ubyss.stop();
    await ubyss.db.close();
    await boot({ metricsToken: "scrape-me" });
    expect((await app.inject({ method: "GET", url: "/metrics" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/metrics", headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
    const ok = await app.inject({ method: "GET", url: "/metrics", headers: { authorization: "Bearer scrape-me" } });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["content-type"]).toContain("text/plain");
    expect(ok.body).toContain("# TYPE ubyss_runs_total counter");
    expect(ok.body).toContain("ubyss_http_duration_seconds_bucket");
    expect(ok.body).not.toContain("scrape-me");
    expect(ok.body).not.toContain("ubyss_billing_pending");
  });

  it("isolates operations alerts by organisation and requires an owner",async()=>{
    const editor=await invite("editor","operations@example.test");
    const url="/v1/org/operations";
    expect((await api("GET",url,undefined,{cookie:editor})).status).toBe(403);
    expect((await api("GET",url,undefined,{})).status).toBe(401);
    const db=ubyss.db;
    await db.query("insert into orgs(id,name) values(gen_random_uuid(),'Elsewhere')");
    await db.query(`insert into feedback(id,org_id,kind,message,fingerprint,count)
      select gen_random_uuid(),id,'error','private','test',4 from orgs where name='Elsewhere'`);
    const inspect=async()=> (await api<{alerts:string[]}>("GET",url)).body.alerts.join(" ");
    expect(await inspect()).not.toContain("Repeated errors");
    await db.query("update feedback set org_id=(select id from orgs where name='Ada Co')");
    expect(await inspect()).toContain("Repeated errors");
    await db.query("update feedback set resolved_at=now()");
    expect(await inspect()).not.toContain("Repeated errors");
  });

  it("sets the organisation's limit, a task type's settings and reads insights, for managers only", async () => {
    const ws = await setupWorkspace();
    expect((await api("PUT", "/v1/org/run-limit", { maxRunning: 3 })).body).toMatchObject({ maxRunning: 3, running: 0, held: 0 });
    expect((await api("PUT", "/v1/org/run-limit", { maxRunning: 0 })).status).toBe(422);
    const key = ws.taskTypes[0]!.key;
    const set = await api<WorkspaceDetailDto>("PUT", `/v1/workspaces/${ws.id}/task-types/${key}/run-settings`, {
      maxRunning: 2,
      retention: { saveSucceeded: false, saveFailed: true, saveTests: false, maxAgeDays: 30, keepLast: null },
      minutesSaved: 12.5,
    });
    expect(set.body.taskTypes[0]!.runs).toMatchObject({ maxRunning: 2, minutesSaved: 12.5, retention: { saveSucceeded: false, maxAgeDays: 30 } });
    expect((await api("GET", "/v1/insights/task-types?days=7")).body).toMatchObject({ days: 7, totals: { runs: 0 } });

    const viewer = await invite("viewer", "vee@example.com");
    expect((await api("PUT", "/v1/org/run-limit", { maxRunning: 9 }, { cookie: viewer })).status).toBe(403);
    expect((await api("GET", "/v1/log-streams", undefined, { cookie: viewer })).status).toBe(403);
    expect((await api("POST", "/v1/log-streams", { name: "x", kind: "webhook", config: { url: "https://10.0.0.1/x" } })).status).toBe(422);
  });

  it("refuses a forwarded bridge call that this server did not sign", async () => {
    const res = await app.inject({ method: "POST", url: "/internal/bridge/call", payload: { orgId: "x" }, headers: { "x-ubyss-ts": String(Math.floor(Date.now() / 1000)), "x-ubyss-sig": "00" } });
    expect([403, 404]).toContain(res.statusCode);
  });
});

describe("Administration (Phase 8)", () => {
  const secret = "e2e-embed-secret-0123456789abcdef0123";
  const signEmbed = (claims: Record<string, unknown>, key = secret) => {
    const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const body = `${b({ alg: "HS256", typ: "JWT" })}.${b(claims)}`;
    return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
  };

  it("signs in a person an embedding product vouches for, once, and lets only its sites frame the app", async () => {
    await app.close();
    await ubyss.stop();
    await ubyss.db.close();
    await boot({ embedSecret: secret, embedOrigins: ["https://app.example.com"], brand: { name: "Acme Ops", logo: null, accent: "#0a7d5a", poweredBy: false } });
    expect((await api("GET", "/v1/brand", undefined, {})).body).toEqual({ name: "Acme Ops", logo: null, accent: "#0a7d5a", poweredBy: false, embedOrigins: ["https://app.example.com"] });
    const now = Math.floor(Date.now() / 1000);
    const token = signEmbed({ email: "embedded@example.com", name: "Em Bedded", role: "owner", iat: now, exp: now + 120, jti: "one" });
    const res = await app.inject({ method: "GET", url: `/v1/auth/embed?token=${token}&to=/inbox` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe("/inbox?embed=1");
    const cookie = cookieFrom(res.headers["set-cookie"]);
    const me = await api<{ role: string; user: { name: string } }>("GET", "/v1/me", undefined, { cookie });
    // Asking for owner is ignored: an embedded newcomer joins as a runner.
    expect(me.body).toMatchObject({ role: "runner", user: { name: "Em Bedded" } });
    expect((await app.inject({ method: "GET", url: `/v1/auth/embed?token=${token}` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/v1/auth/embed?token=${signEmbed({ email: "x@example.com", iat: now, exp: now + 120 }, "wrong-secret-wrong-secret-wrong-secret")}` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/v1/auth/embed?token=${signEmbed({ email: "x@example.com", iat: now, exp: now + 3600 })}` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/v1/auth/embed?token=${signEmbed({ email: "y@example.com", iat: now, exp: now + 60 })}&to=//evil.example` })).headers.location).toBe("/?embed=1");
    // A backslash reads as another host in browsers: it falls back to the home page.
    expect((await app.inject({ method: "GET", url: `/v1/auth/embed?token=${signEmbed({ email: "y@example.com", iat: now, exp: now + 60, jti: "bs" })}&to=${encodeURIComponent("/\\evil.example")}` })).headers.location).toBe("/?embed=1");
    // The owner, and anyone else who signs in another way, can't be signed in by the embedding product.
    expect((await app.inject({ method: "GET", url: `/v1/auth/embed?token=${signEmbed({ email: "ada@example.com", iat: now, exp: now + 60, jti: "owner" })}` })).statusCode).toBe(403);
    // The same person again by the product's own id, as a form POST so the token stays out of logs.
    const again = await app.inject({
      method: "POST",
      url: "/v1/auth/embed",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ token: signEmbed({ email: "embedded@example.com", iat: now, exp: now + 60, jti: "two" }), to: "/settings" }).toString(),
    });
    expect(again.statusCode).toBe(302);
    expect(again.headers.location).toBe("/settings?embed=1");
    // Once the account has a password too, embedding can no longer open it.
    await ubyss.db.query(`update users set password_hash = 'x' where email = 'embedded@example.com'`);
    expect((await app.inject({ method: "GET", url: `/v1/auth/embed?token=${signEmbed({ email: "embedded@example.com", iat: now, exp: now + 60, jti: "three" })}` })).statusCode).toBe(403);
  });

  it("keeps embedding off without a secret", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/auth/embed?token=a.b.c" })).statusCode).toBe(404);
  });

  it("shares a connection, runs the security check and manages secret stores for owners only", async () => {
    const conn = await api<{ id: string }>("POST", "/v1/connections", { moduleId: "ubyss/mock-model", name: "Mock", values: {} });
    const viewer = await invite("viewer", "vic@example.com");
    expect((await api("PUT", `/v1/connections/${conn.body.id}/sharing`, { access: "restricted", shares: [] })).body).toMatchObject({ access: "restricted", canEdit: true });
    expect((await api<{ id: string }[]>("GET", "/v1/connections", undefined, { cookie: viewer })).body.some((c) => c.id === conn.body.id)).toBe(false);
    const report = await api<{ findings: { title: string }[]; counts: { high: number } }>("GET", "/v1/security/check");
    expect(report.status).toBe(200);
    expect(report.body.findings.some((f) => f.title === "No second factor")).toBe(true);
    expect((await api("GET", "/v1/security/check", undefined, { cookie: viewer })).status).toBe(403);
    expect((await api("POST", "/v1/secret-stores", { key: "vault", name: "Vault", kind: "vault", config: { address: "https://vault.example.com", authMethod: "token" }, secret: "hvs.x" })).status).toBe(201);
    expect((await api<{ key: string }[]>("GET", "/v1/secret-stores")).body.map((s) => s.key)).toEqual(["vault"]);
    expect((await api("GET", "/v1/secret-stores", undefined, { cookie: viewer })).status).toBe(403);
    // A store is owners-only unless opened to editors: an editor can't point a connection at it or list its names.
    const editor = await invite("editor", "eddie@example.com");
    const [store] = (await api<{ id: string; usableBy: string; canUse: boolean }[]>("GET", "/v1/secret-stores", undefined, { cookie: editor })).body;
    expect(store).toMatchObject({ usableBy: "owners", canUse: false });
    expect((await api("POST", `/v1/secret-stores/${store!.id}/names`, {}, { cookie: editor })).status).toBe(403);
    const opened = await api("PATCH", `/v1/secret-stores/${store!.id}`, { usableBy: "editors" });
    expect(opened.body, JSON.stringify(opened.body)).toMatchObject({ usableBy: "editors" });
    expect((await api<{ canUse: boolean }[]>("GET", "/v1/secret-stores", undefined, { cookie: editor })).body[0]).toMatchObject({ canUse: true });
    // A plain http store address is refused unless the admin allows its host.
    expect((await api("POST", "/v1/secret-stores", { key: "plain", name: "Plain", kind: "vault", config: { address: "http://vault.example.com", authMethod: "token" }, secret: "hvs.x" })).status).toBe(422);
    expect((await api<{ unavailable: string | null; repoUrl: null }>("GET", "/v1/git/settings")).body).toMatchObject({ repoUrl: null, branch: "main" });
    // Git sends its token with every request, so the repository must be https.
    expect((await api("PUT", "/v1/git/settings", { repoUrl: "http://git.example.com/acme/config.git" })).status).toBe(422);
  });
});

describe("The ubyss command (MVP item 51)", () => {
  it("exports, imports, runs a task to the end and reads the security check over the API", async () => {
    const { execFile } = await import("node:child_process");
    const { mkdtempSync, readFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const ws = await setupWorkspace();
    const token = (await api<{ token: string }>("POST", "/v1/tokens", { name: "cli", scopes: ["workspace:read", "workspace:edit", "task:run", "org:manage", "connection:read"] })).body.token;
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    const dir = mkdtempSync(join(tmpdir(), "ubyss-cli-"));
    const cli = resolve(__dirname, "../../cli/ubyss.mjs");
    const run = (...args: string[]) =>
      new Promise<{ code: number; out: string; err: string }>((done) =>
        execFile(process.execPath, [cli, ...args], { env: { ...process.env, UBYSS_URL: address, UBYSS_TOKEN: token, UBYSS_CLI_CONFIG: join(dir, "cli.json") }, timeout: 60_000 }, (e, out, err) =>
          done({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out, err }),
        ),
      );
    expect((await run("whoami")).out).toContain("Ada");
    expect((await run("workspaces")).out).toContain(ws.name);
    const file = join(dir, "ws.json");
    expect((await run("export", ws.name, "--out", file)).code).toBe(0);
    expect(JSON.parse(readFileSync(file, "utf8")).taskTypes.length).toBeGreaterThan(0);
    const imported = await run("import", file, "--name", "Imported copy", "--json");
    expect(JSON.parse(imported.out).name).toBe("Imported copy");
    const tt = ws.taskTypes[0]!;
    const brief = tt.inputFields.filter((f) => f.type !== "file").map((f) => `${f.key}=Water`).flatMap((b) => ["--brief", b]);
    const started = JSON.parse((await run("run", ws.id, tt.key, ...brief, "--json")).out);
    await advance();
    const done = await run("task", started.id, "--json");
    expect(JSON.parse(done.out).status).toMatch(/succeeded|waiting/);
    expect((await run("task", started.id)).out).toContain(started.id);
    const check = await run("check", "--json");
    expect(JSON.parse(check.out).findings).toBeInstanceOf(Array);
    expect((await run("check", "--fail-on", "low")).code).toBe(1);
    const bad = await run("run", ws.id, "nope");
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("No task type nope");
    expect((await run("whoami", "--token", "wrong")).err).toContain("401");
  }, 90_000);
});

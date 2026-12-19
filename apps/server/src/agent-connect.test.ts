import { createUbyss, SecretVault, type Ubyss } from "@ubyss/core";
import { createTestDb } from "@ubyss/db";
import mockModel from "@ubyss/module-mock-model";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "./app";

let ubyss: Ubyss;
let app: FastifyInstance;
let owner = "";

beforeEach(async () => {
  ubyss = await createUbyss({ db: await createTestDb(), modules: [mockModel], masterKey: SecretVault.generateMasterKey(), notifications: { publicUrl: "https://ubyss.test" } });
  await ubyss.bootstrapOwner();
  app = await buildApp({ ubyss });
  const res = await app.inject({ method: "POST", url: "/v1/auth/setup", payload: { name: "Ada", email: "ada@example.com", password: "correct horse battery", orgName: "Ada Co" } });
  owner = ([res.headers["set-cookie"] ?? []].flat()[0] ?? "").split(";")[0] ?? "";
});
afterEach(async () => {
  await app.close();
  await ubyss.stop();
  await ubyss.db.close();
});

async function call<T>(method: "GET" | "POST", url: string, body?: unknown, auth: { cookie?: string; bearer?: string } = {}) {
  const res = await app.inject({
    method,
    url,
    headers: { "x-requested-with": "ubyss", ...(auth.cookie ? { cookie: auth.cookie } : {}), ...(auth.bearer ? { authorization: `Bearer ${auth.bearer}` } : {}) },
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as T };
}
type Start = { deviceCode: string; userCode: string; verificationUriComplete: string; interval: number };
type Poll = { status: string; token?: string; scopes?: string[]; orgName?: string };

describe("Connecting an agent by approval (RFC 8628)", () => {
  it("hands a token over once, after a signed-in person allows the code", async () => {
    const start = await call<Start>("POST", "/v1/auth/device", { clientName: "Claude Code on test" });
    expect(start.status).toBe(201);
    expect(start.body.userCode).toMatch(/^[B-Z]{4}-[B-Z]{4}$/);
    expect(start.body.verificationUriComplete).toBe(`https://ubyss.test/connect?code=${start.body.userCode}`);
    expect((await call<Poll>("POST", "/v1/auth/device/token", { deviceCode: start.body.deviceCode })).body.status).toBe("pending");

    // Only someone signed in sees and answers it; the code works without its dash and in lower case.
    expect((await call("GET", `/v1/device/${start.body.userCode}`)).status).toBe(401);
    const asked = await call<{ clientName: string; scopes: { scope: string; allowed: boolean }[] }>("GET", `/v1/device/${start.body.userCode.replace("-", "").toLowerCase()}`, undefined, { cookie: owner });
    expect(asked.body.clientName).toBe("Claude Code on test");
    expect(asked.body.scopes.map((s) => s.scope)).toContain("approval:decide");

    // The person keeps fewer scopes than asked; one not asked for is dropped.
    expect((await call("POST", `/v1/device/${start.body.userCode}`, { allow: true, scopes: ["workspace:read", "task:run", "member:manage"] }, { cookie: owner })).status).toBe(204);
    const done = await call<Poll>("POST", "/v1/auth/device/token", { deviceCode: start.body.deviceCode });
    expect(done.body).toMatchObject({ status: "approved", scopes: ["workspace:read", "task:run"], orgName: "Ada Co" });
    expect((await call("GET", "/v1/workspaces", undefined, { bearer: done.body.token! })).status).toBe(200);
    expect((await call("POST", "/v1/workspaces", { templateKey: "research-brief" }, { bearer: done.body.token! })).status).toBe(403);
    // Once only: the code is spent, and approving it again fails.
    expect((await call<Poll>("POST", "/v1/auth/device/token", { deviceCode: start.body.deviceCode })).body.status).toBe("expired");
    expect((await call("POST", `/v1/device/${start.body.userCode}`, { allow: true }, { cookie: owner })).status).toBe(410);
  });

  it("tells the agent when the person says no, and lets no token approve", async () => {
    const start = await call<Start>("POST", "/v1/auth/device", {});
    expect((await call("POST", `/v1/device/${start.body.userCode}`, { allow: false }, { cookie: owner })).status).toBe(204);
    expect((await call<Poll>("POST", "/v1/auth/device/token", { deviceCode: start.body.deviceCode })).body.status).toBe("denied");

    const tok = await call<{ token: string }>("POST", "/v1/tokens", { name: "t", scopes: ["workspace:read"] }, { cookie: owner });
    const next = await call<Start>("POST", "/v1/auth/device", {});
    expect((await call("POST", `/v1/device/${next.body.userCode}`, { allow: true }, { bearer: tok.body.token })).status).toBe(403);
    expect((await call<Poll>("POST", "/v1/auth/device/token", { deviceCode: "dev_nonsense" })).body.status).toBe("expired");
  });
});

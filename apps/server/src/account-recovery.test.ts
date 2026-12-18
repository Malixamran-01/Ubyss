import type { FeedbackDto, MemberDto } from "@ubyss/contract";
import { createUbyss, SecretVault, type Mailer, type MailMessage, type Ubyss } from "@ubyss/core";
import { createTestDb } from "@ubyss/db";
import mockModel from "@ubyss/module-mock-model";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "./app";

const PASSWORD = "correct horse battery";
let ubyss: Ubyss;
let app: FastifyInstance;
let owner = "";
let mail: MailMessage[] = [];

async function boot(withMail: boolean) {
  mail = [];
  const mailer: Mailer = { send: async (m) => void mail.push(m) };
  ubyss = await createUbyss({
    db: await createTestDb(),
    modules: [mockModel],
    masterKey: SecretVault.generateMasterKey(),
    notifications: { publicUrl: "https://ubyss.test", ...(withMail ? { mailer } : {}) },
  });
  await ubyss.bootstrapOwner();
  app = await buildApp({ ubyss });
  const res = await app.inject({ method: "POST", url: "/v1/auth/setup", payload: { name: "Ada", email: "ada@example.com", password: PASSWORD, orgName: "Ada Co" } });
  owner = cookie(res.headers["set-cookie"]);
}

afterEach(async () => {
  await app.close();
  await ubyss.stop();
  await ubyss.db.close();
});

const cookie = (h: string | string[] | undefined) => ([h ?? []].flat()[0] ?? "").split(";")[0] ?? "";
async function call<T>(method: "GET" | "POST" | "PATCH", url: string, body?: unknown, who: string | null = owner) {
  const res = await app.inject({
    method,
    url,
    headers: { "x-requested-with": "ubyss", ...(who ? { cookie: who } : {}) },
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as T, cookie: cookie(res.headers["set-cookie"]) };
}
const signIn = (email: string, password: string) => call("POST", "/v1/auth/sign-in", { email, password }, null);

async function addMember(email: string) {
  const inv = await call<{ link: string }>("POST", "/v1/org/invites", { email, role: "editor" });
  const token = inv.body.link.split("/invite/")[1]!;
  const res = await call("POST", `/v1/auth/invites/${token}/accept`, { name: "Bea", email, password: PASSWORD }, null);
  const members = await call<MemberDto[]>("GET", "/v1/org/members");
  return { cookie: res.cookie, userId: members.body.find((m) => m.email === email)!.userId };
}

describe("Password reset (ACC-007)", () => {
  it("emails a single-use link, and signs out every session once it is used", async () => {
    await boot(true);
    expect((await call<{ passwordResetByEmail: boolean }>("GET", "/v1/auth/state", undefined, null)).body.passwordResetByEmail).toBe(true);
    // The same answer whether or not the address has an account; only a real account gets mail.
    expect((await call("POST", "/v1/auth/password-reset", { email: "nobody@example.com" }, null)).status).toBe(202);
    expect(mail).toHaveLength(0);
    expect((await call("POST", "/v1/auth/password-reset", { email: "ADA@example.com" }, null)).status).toBe(202);
    expect(mail).toHaveLength(1);
    const token = /\/reset\/(rst_[\w-]+)/.exec(mail[0]!.text)![1]!;
    expect(mail[0]!.text).toContain("https://ubyss.test/reset/");

    expect((await call<{ email: string }>("GET", `/v1/auth/password-reset/${token}`, undefined, null)).body.email).toBe("ada@example.com");
    expect((await call("POST", `/v1/auth/password-reset/${token}`, { password: "short" }, null)).status).toBe(422);
    expect((await call("POST", `/v1/auth/password-reset/${token}`, { password: "a brand new passphrase" }, null)).status).toBe(200);
    // Used once: the link is gone, the old session is signed out, and only the new password works.
    expect((await call("POST", `/v1/auth/password-reset/${token}`, { password: "another new passphrase" }, null)).status).toBe(410);
    expect((await call("GET", "/v1/me")).status).toBe(401);
    expect((await signIn("ada@example.com", PASSWORD)).status).toBe(401);
    expect((await signIn("ada@example.com", "a brand new passphrase")).status).toBe(200);
  });

  it("lets an owner create a link when the server has no email", async () => {
    await boot(false);
    expect((await call("POST", "/v1/auth/password-reset", { email: "ada@example.com" }, null)).status).toBe(409);
    const bea = await addMember("bea@example.com");
    // An editor cannot make links; an owner can, and it is audited.
    expect((await call("POST", `/v1/org/members/${bea.userId}/password-reset`, undefined, bea.cookie)).status).toBe(403);
    const link = await call<{ url: string; expiresAt: string }>("POST", `/v1/org/members/${bea.userId}/password-reset`);
    expect(link.status).toBe(201);
    expect(new Date(link.body.expiresAt).getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    const token = link.body.url.split("/reset/")[1]!;
    expect((await call("POST", `/v1/auth/password-reset/${token}`, { password: "bea's new passphrase" }, null)).status).toBe(200);
    expect((await signIn("bea@example.com", "bea's new passphrase")).status).toBe(200);
    expect((await call("GET", "/v1/me", undefined, bea.cookie)).status).toBe(401);
    expect((await call("POST", "/v1/auth/password-reset/rst_not-a-real-token", { password: "whatever whatever" }, null)).status).toBe(410);
  });
});

describe("Feedback and errors (ACC-008)", () => {
  it("keeps feedback and caught errors for owners, counting repeats of one error", async () => {
    await boot(true);
    const bea = await addMember("bea@example.com");
    mail = [];
    expect((await call("POST", "/v1/feedback", { message: "  " }, bea.cookie)).status).toBe(422);
    expect((await call("POST", "/v1/feedback", { message: "The approve button did nothing", page: "/inbox", detail: { browser: "Test", nested: { x: 1 } } }, bea.cookie)).status).toBe(201);
    // The owner hears about it by email.
    await new Promise((r) => setTimeout(r, 20));
    expect(mail.map((m) => m.to)).toEqual(["ada@example.com"]);

    const stack = "TypeError: x is undefined\n    at draw (https://ubyss.test/assets/index-abc.js:10:5)";
    for (const n of [1, 2]) {
      expect((await call("POST", "/v1/feedback/errors", { message: `x is undefined in row ${n}`, stack, page: "/" }, bea.cookie)).status).toBe(202);
    }
    // Only owners read them.
    expect((await call("GET", "/v1/feedback", undefined, bea.cookie)).status).toBe(403);
    const all = await call<FeedbackDto[]>("GET", "/v1/feedback");
    expect(all.body.map((f) => [f.kind, f.count])).toEqual([["app_error", 2], ["feedback", 1]]);
    const fb = all.body.find((f) => f.kind === "feedback")!;
    expect(fb.from?.email).toBe("bea@example.com");
    expect(fb.detail).toEqual({ browser: "Test" });

    expect((await call("PATCH", `/v1/feedback/${fb.id}`, { resolved: true })).status).toBe(204);
    expect((await call<FeedbackDto[]>("GET", "/v1/feedback?kind=feedback")).body).toHaveLength(0);
    expect((await call<FeedbackDto[]>("GET", "/v1/feedback?kind=feedback&all=true")).body[0]?.resolvedAt).toBeTruthy();
    expect((await call<FeedbackDto[]>("GET", "/v1/feedback?kind=errors&limit=1")).body).toHaveLength(1);
  });
});

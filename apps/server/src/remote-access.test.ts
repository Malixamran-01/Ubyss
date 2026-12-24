import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import type { PhonePairingDto, RemoteAccessDto } from "@ubyss/contract";
import { createUbyss, SecretVault, type Ubyss } from "@ubyss/core";
import { createTestDb } from "@ubyss/db";
import mockModel from "@ubyss/module-mock-model";
import Fastify, { type FastifyInstance } from "fastify";
import websocket from "@fastify/websocket";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWebSocketStream, WebSocket } from "ws";
import { buildApp } from "./app";
import { Relay, roomOf } from "./relay";
import { lanHosts, RemoteAccess } from "./remote-access";

let ubyss: Ubyss;
let app: FastifyInstance;
let relayApp: FastifyInstance;
let relayUrl = "";
let remote: RemoteAccess;
let dir = "";
let owner = "";
const seen: Buffer[] = [];
const closers: (() => void)[] = [];

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(ok()).toBe(true);
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ubyss-remote-"));
  relayApp = Fastify();
  await relayApp.register(websocket);
  new Relay().routes(relayApp);
  await relayApp.listen({ port: 0, host: "127.0.0.1" });
  relayUrl = `ws://127.0.0.1:${(relayApp.server.address() as AddressInfo).port}`;
  ubyss = await createUbyss({ db: await createTestDb(), modules: [mockModel], masterKey: SecretVault.generateMasterKey() });
  await ubyss.bootstrapOwner();
  // Port 0 lets the system pick a free one, so tests can run beside a real Ubyss.
  remote = new RemoteAccess(ubyss, { file: join(dir, "remote-access.json"), port: 0, relayUrl });
  app = await buildApp({ ubyss, remote });
  await app.ready();
  const res = await app.inject({ method: "POST", url: "/v1/auth/setup", payload: { name: "Ada", email: "ada@example.com", password: "correct horse battery", orgName: "Ada Co" } });
  owner = ([res.headers["set-cookie"] ?? []].flat()[0] ?? "").split(";")[0] ?? "";
});
afterEach(async () => {
  for (const close of closers.splice(0)) close();
  seen.length = 0;
  await app.close();
  await relayApp.close();
  await ubyss.stop();
  await ubyss.db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call<T>(method: "GET" | "POST" | "PUT", url: string, body?: unknown, auth: { cookie?: string; bearer?: string } = { cookie: owner }) {
  const res = await app.inject({
    method,
    url,
    headers: { "x-requested-with": "ubyss", ...(auth.cookie ? { cookie: auth.cookie } : {}), ...(auth.bearer ? { authorization: `Bearer ${auth.bearer}` } : {}) },
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : null) as T };
}

const pair = async () => {
  const made = await call<PhonePairingDto>("POST", "/v1/phones/pairings");
  expect(made.status).toBe(201);
  return new URL(made.body.link).searchParams;
};

/** What the phone app does: a local port whose every connection is one relay connection. */
async function phoneTunnel(room: string): Promise<number> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((local) => {
    sockets.add(local);
    const far = createWebSocketStream(new WebSocket(`${relayUrl}/v1/relay/phone/${room}`));
    far.on("data", (b: Buffer) => seen.push(b));
    local.on("data", (b) => seen.push(b));
    far.on("error", () => local.destroy()).on("close", () => local.destroy());
    local.on("error", () => far.destroy()).on("close", () => far.destroy());
    local.pipe(far).pipe(local);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  return (server.address() as AddressInfo).port;
}

function ask(port: number, method: string, path: string, opts: { bearer?: string; headers?: Record<string, string>; body?: unknown; pin?: string } = {}) {
  return new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = request(
      { host: "127.0.0.1", port, method, path, rejectUnauthorized: false, agent: false, headers: { ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}), ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}), ...opts.headers } },
      (res) => {
        const pin = createHash("sha256").update((res.socket as TLSSocket).getPeerCertificate().raw).digest("base64url");
        if (opts.pin) expect(pin).toBe(opts.pin);
        const parts: Buffer[] = [];
        res.on("data", (b: Buffer) => parts.push(b));
        res.on("end", () => {
          const text = Buffer.concat(parts).toString();
          resolve({ status: res.statusCode!, body: text ? JSON.parse(text) : null });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

const collect = async (port: number, code: string, pin: string) =>
  (await ask(port, "POST", "/v1/auth/device/token", { body: { deviceCode: code, name: "Ada's Pixel" }, pin })).body as { status: string; token: string; scopes: string[] };

describe("Remote access from a phone", () => {
  it("is off until an owner turns it on, and only a browser can pair", async () => {
    expect((await call<{ direct: boolean; remote: RemoteAccessDto }>("GET", "/v1/phones")).body).toMatchObject({ direct: false, remote: { on: false, hosts: [] } });
    expect((await call("POST", "/v1/phones/pairings")).status).toBe(409);
    expect((await call("PUT", "/v1/phones/remote", { on: true }, {})).status).toBe(401);
    const token = (await call<{ token: string }>("POST", "/v1/tokens", { name: "script", scopes: ["org:manage", "workspace:read"] })).body.token;
    expect((await call("PUT", "/v1/phones/remote", { on: true }, { bearer: token })).status).toBe(403);
    expect((await call<RemoteAccessDto>("PUT", "/v1/phones/remote", { on: true })).body.on).toBe(true);
    expect((await call("POST", "/v1/phones/pairings", undefined, { bearer: token })).status).toBe(403);
  });

  it("pairs through the relay, runs requests and live updates, and shows the relay nothing readable", async () => {
    await call("PUT", "/v1/phones/remote", { on: true });
    await until(() => remote.status().relay === "connected");
    const q = await pair();
    const port = await phoneTunnel(q.get("room")!);
    const got = await collect(port, q.get("code")!, q.get("pin")!);
    expect(got).toMatchObject({ status: "approved" });
    expect(got.scopes).toContain("approval:decide");
    expect(got.scopes).not.toContain("org:manage");
    // Once only.
    expect((await collect(port, q.get("code")!, q.get("pin")!)).status).toBe("expired");
    expect((await call<{ name: string }[]>("GET", "/v1/tokens")).body.map((t) => t.name).join()).toContain("Ada's Pixel (connected");

    const me = await ask(port, "GET", "/v1/me", { bearer: got.token });
    expect(me).toMatchObject({ status: 200, body: { user: { email: "ada@example.com" }, via: "token" } });

    // The live socket passes through the same TLS.
    const hello = await new Promise<string>((resolve, reject) => {
      const s = tlsConnect({ host: "127.0.0.1", port, rejectUnauthorized: false }, () =>
        s.write(`GET /v1/realtime HTTP/1.1\r\nhost: x\r\nconnection: Upgrade\r\nupgrade: websocket\r\nsec-websocket-version: 13\r\nsec-websocket-key: ${Buffer.alloc(16).toString("base64")}\r\nauthorization: Bearer ${got.token}\r\n\r\n`),
      );
      let text = "";
      s.on("data", (b) => {
        text += b.toString("latin1");
        if (text.includes("hello")) (s.destroy(), resolve(text));
      });
      s.on("error", reject);
    });
    expect(hello).toContain("101 Switching Protocols");

    const wire = Buffer.concat(seen).toString("latin1");
    expect(wire.length).toBeGreaterThan(1000);
    for (const secret of [got.token, q.get("code")!, "ada@example.com", "/v1/me"]) expect(wire).not.toContain(secret);
  });

  it("lets nothing past without a token: no sign-in form, no pages, no cookies, no spoofed address", async () => {
    await call("PUT", "/v1/phones/remote", { on: true });
    const port = Number(remote.status().hosts[0]?.split(":")[1] ?? 0);
    expect(port).toBeGreaterThan(0);
    expect((await ask(port, "GET", "/v1/health")).status).toBe(200);
    for (const [m, p] of [["GET", "/"], ["GET", "/v1/me"], ["GET", "/v1/auth/state"], ["POST", "/v1/auth/sign-in"], ["POST", "/internal/bridge/call"]] as const) {
      expect((await ask(port, m, p, m === "POST" ? { body: { email: "ada@example.com", password: "correct horse battery" } } : {})).status, `${m} ${p}`).toBe(401);
    }
    expect((await ask(port, "GET", "/v1/me", { headers: { cookie: owner } })).status).toBe(401);
    expect((await ask(port, "GET", "/v1/me", { bearer: "cnc_wrong", headers: { "x-forwarded-for": "127.0.0.1" } })).status).toBe(401);
  });

  it("stops at once when turned off, and keeps its pairings for when it is on again", async () => {
    await call("PUT", "/v1/phones/remote", { on: true });
    const q = await pair();
    const port = Number(remote.status().hosts[0]!.split(":")[1]);
    const { token } = await collect(port, q.get("code")!, q.get("pin")!);
    await call("PUT", "/v1/phones/remote", { on: false });
    await expect(ask(port, "GET", "/v1/me", { bearer: token })).rejects.toThrow();
    await call("PUT", "/v1/phones/remote", { on: true });
    const again = Number(remote.status().hosts[0]!.split(":")[1]);
    expect((await ask(again, "GET", "/v1/me", { bearer: token, pin: q.get("pin")! })).status).toBe(200);
    // The same identity after a restart, from the kept file.
    const kept = JSON.parse(readFileSync(join(dir, "remote-access.json"), "utf8")) as { secret: string };
    expect(roomOf(kept.secret)).toBe(remote.route()!.room);
  });

  it("does not hand out a pairing code after its ten minutes", async () => {
    await call("PUT", "/v1/phones/remote", { on: true });
    const q = await pair();
    await ubyss.db.query(`update agent_connects set expires_at = now() - interval '2 minutes'`);
    expect((await call<{ status: string }>("POST", "/v1/auth/device/token", { deviceCode: q.get("code") }, {})).body.status).toBe("expired");
  });

  it("gives an https address as it is, with no pin or relay", async () => {
    const hosted = await buildApp({ ubyss, publicUrl: "https://ubyss.example.com" });
    const res = await hosted.inject({ method: "POST", url: "/v1/phones/pairings", headers: { cookie: owner, "x-requested-with": "ubyss" } });
    const q = new URL((JSON.parse(res.body) as PhonePairingDto).link).searchParams;
    expect(q.get("url")).toBe("https://ubyss.example.com");
    expect(q.get("pin")).toBeNull();
    await hosted.close();
  });
});

describe("The relay", () => {
  it("refuses hosts without a proper secret and phones without a computer", async () => {
    const closed = (path: string, headers: Record<string, string> = {}) =>
      new Promise<number>((resolve) => {
        const s = new WebSocket(`${relayUrl}${path}`, { headers });
        s.on("close", (code) => resolve(code)).on("error", () => undefined);
      });
    expect(await closed("/v1/relay/host")).toBe(4401);
    expect(await closed("/v1/relay/phone/nothing")).toBe(4404);
    expect(await closed("/v1/relay/stream/nothing", { "x-ubyss-relay": "a".repeat(43) })).toBe(4404);
  });
});

it("finds this computer's own addresses, not those of virtual machines", () => {
  const v4 = (address: string, internal = false) => [{ address, internal, family: "IPv4" as const, netmask: "", mac: "", cidr: null }];
  expect(lanHosts(8788, { "Wi-Fi": v4("192.168.1.20"), "vEthernet (WSL)": v4("172.20.0.1"), Loopback: v4("127.0.0.1", true), Tailscale: v4("100.64.0.3") })).toEqual(["192.168.1.20:8788", "100.64.0.3:8788"]);
});

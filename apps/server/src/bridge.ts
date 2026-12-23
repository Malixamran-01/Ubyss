import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NodeCallError } from "@ubyss/contract";
import type { Ubyss, Devices, ProcessRegistry } from "@ubyss/core";
import type { Db } from "@ubyss/db";
import { AGENT_TOOLS } from "@ubyss/module-cli-agent";
import {
  BRIDGE_INSTANCE,
  bridgeCallMessage,
  cmpInstance,
  decodeError,
  defineModule,
  requireString,
  type BridgeDeviceMessage,
  type BridgeServerMessage,
  type BridgeTargetInfo,
  type CmpClient,
  type UbyssModule,
} from "@ubyss/module-sdk";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { param, principal, RateLimiter } from "./auth/guard";

interface Socket {
  readyState: number;
  OPEN: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping(): void;
  on(event: "message", fn: (raw: Buffer | string) => void): void;
  on(event: "close", fn: () => void): void;
}

interface Link {
  /** New for every connection the device makes, so a restarted bridge can be told apart from the one before. */
  generation: number;
  /** The bridge keeps one process of a target per connection, so calls name theirs. */
  instances: boolean;
  socket: Socket;
  orgId: string;
  name: string;
  targets: BridgeTargetInfo[];
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>;
}

const targetsSchema = z
  .array(z.object({ name: z.string().max(80), kind: z.enum(["stdio", "http"]) }))
  .max(100)
  .catch([]);

/**
 * Local Bridge hub (SRS 8.8): paired devices connect out to here over one
 * WebSocket each; calls to their targets go down that socket, signed.
 */
export class BridgeHub {
  private devices: Devices | null = null;
  private readonly links = new Map<string, Link>();
  private nextId = 1;
  private nextGeneration = 1;
  /** Several processes (MVP item 42): where each device's socket is, and how to reach that process. */
  private cluster: { db: Db; processes: ProcessRegistry; key: Buffer; fetch: typeof fetch } | null = null;

  attach(devices: Devices): void {
    this.devices = devices;
  }

  /**
   * Join the other processes of this Ubyss. A device's socket lives in one API process; a call from any other
   * process (a worker running a step) is sent to that one over its internal address, signed with a key only
   * the servers share.
   */
  join(db: Db, processes: ProcessRegistry, masterKey: Buffer, doFetch: typeof fetch = fetch): void {
    this.cluster = { db, processes, key: createHash("sha256").update(masterKey).update("ubyss-internal-bridge").digest(), fetch: doFetch };
  }

  /** Unique across processes and restarts, so a reconnect is never mistaken for the connection before. */
  private generationNow(): number {
    return Date.now() * 100 + (this.nextGeneration++ % 100);
  }

  private async publish(deviceId: string, link: Link | null): Promise<void> {
    const c = this.cluster;
    if (!c) return;
    if (link) {
      await c.db.query(
        `insert into bridge_links (device_id, process_id, generation, targets) values ($1, $2, $3, $4::jsonb)
         on conflict (device_id) do update set process_id = excluded.process_id, generation = excluded.generation, targets = excluded.targets, updated_at = now()`,
        [deviceId, c.processes.id, link.generation, JSON.stringify(link.targets)],
      );
    } else {
      await c.db.query(`delete from bridge_links where device_id = $1 and process_id = $2`, [deviceId, c.processes.id]);
    }
  }

  /** Where another process holds this device's socket, if one does. */
  private async remote(deviceId: string): Promise<{ processId: string; generation: number; targets: BridgeTargetInfo[] } | null> {
    const c = this.cluster;
    if (!c) return null;
    const [row] = await c.db.query<{ process_id: string; generation: string; targets: BridgeTargetInfo[] }>(
      `select l.process_id, l.generation, l.targets from bridge_links l join server_processes p on p.id = l.process_id
        where l.device_id = $1 and l.process_id <> $2 and p.seen_at > now() - interval '1 minute'`,
      [deviceId, c.processes.id],
    );
    return row ? { processId: row.process_id, generation: Number(row.generation), targets: row.targets } : null;
  }

  private sign(ts: string, nonce: string, body: string): string {
    return createHmac("sha256", this.cluster!.key).update(`${ts}.${nonce}.${body}`).digest("hex");
  }

  /** Nonces of forwarded calls taken in the last two minutes, so a copied call can't be sent again. */
  private readonly nonces = new Map<string, number>();

  /** Whether a forwarded call is from one of our own processes, recently, and not seen before. */
  verifyInternal(ts: string | undefined, nonce: string | undefined, sig: string | undefined, body: string): boolean {
    if (!this.cluster || !ts || !sig || !nonce || !/^\d{10}$/.test(ts) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) || Math.abs(Date.now() / 1000 - Number(ts)) > 60) return false;
    const want = Buffer.from(this.sign(ts, nonce, body));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) return false;
    const now = Date.now();
    for (const [n, at] of this.nonces) if (now - at > 120_000) this.nonces.delete(n);
    if (this.nonces.has(nonce)) return false;
    this.nonces.set(nonce, now);
    return true;
  }

  private async forward(processId: string, call: { orgId: string; deviceId: string; target: string; method: string; params: unknown; instance?: string }, signal?: AbortSignal): Promise<unknown> {
    const c = this.cluster!;
    const url = await c.processes.urlOf(processId);
    if (!url) throw new NodeCallError("unavailable", "The server holding this device's connection is not answering. Try again in a moment.", true);
    const body = JSON.stringify(call);
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(18).toString("base64url");
    const res = await c.fetch(`${url}/internal/bridge/call`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-ubyss-ts": ts, "x-ubyss-nonce": nonce, "x-ubyss-sig": this.sign(ts, nonce, body) },
      body,
      ...(signal ? { signal } : {}),
    }).catch((err: unknown) => {
      if (signal?.aborted) throw signal.reason instanceof Error ? signal.reason : new NodeCallError("cancelled", "The call was cancelled.", false);
      throw new NodeCallError("unavailable", `Could not reach the server holding this device's connection: ${err instanceof Error ? err.message : String(err)}`, true);
    });
    const out = (await res.json().catch(() => null)) as { ok: boolean; result?: unknown; code?: string; message?: string; retryable?: boolean } | null;
    if (!out) throw new NodeCallError("unavailable", `The server holding this device's connection answered ${res.status}.`, true);
    if (out.ok) return out.result;
    throw new NodeCallError((out.code ?? "unavailable") as ConstructorParameters<typeof NodeCallError>[0], out.message ?? "The device reported an error.", out.retryable ?? false);
  }

  private need(): Devices {
    if (!this.devices) throw new NodeCallError("unavailable", "The Local Bridge is not ready.", true);
    return this.devices;
  }

  /** Whether the device is connected to this process or another one, and what it offers. */
  async status(deviceId: string): Promise<{ online: boolean; targets: BridgeTargetInfo[] }> {
    const link = this.links.get(deviceId);
    if (link) return { online: true, targets: link.targets };
    const far = await this.remote(deviceId).catch(() => null);
    return { online: !!far, targets: far?.targets ?? [] };
  }

  disconnect(deviceId: string): void {
    this.links.get(deviceId)?.socket.close(4403, "This device was removed.");
    this.links.delete(deviceId);
  }

  /** Which connection of the device is live now; null when it is offline or unknown. */
  async generation(orgId: string, deviceRef: string): Promise<number | null> {
    const device = await this.need().resolve(orgId, deviceRef);
    if (!device) return null;
    const local = this.links.get(device.id)?.generation;
    if (local !== undefined) return local;
    return (await this.remote(device.id))?.generation ?? null;
  }

  /** Send one CMP call to a target on a device of the organisation. */
  async request(orgId: string, deviceRef: string, target: string, method: string, params: unknown, signal?: AbortSignal, instance?: string): Promise<unknown> {
    const devices = this.need();
    const device = await devices.resolve(orgId, deviceRef);
    if (!device) throw new NodeCallError("not_found", `No paired device called "${deviceRef}" in this organisation. Pair it in Settings > Devices.`, false);
    const link = this.links.get(device.id);
    if (!link) {
      const far = await this.remote(device.id);
      if (far) return this.forward(far.processId, { orgId, deviceId: device.id, target, method, params, ...(instance !== undefined ? { instance } : {}) }, signal);
      throw new NodeCallError("unavailable", `${device.name} is offline. Start the Local Bridge on it.`, true);
    }
    const id = this.nextId++;
    const ts = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify(params ?? null);
    // Older bridges have one process per target and would not check a signature that covers the connection.
    const named = link.instances && instance !== undefined && BRIDGE_INSTANCE.test(instance) ? instance : undefined;
    const sig = devices.sign(bridgeCallMessage(id, device.id, target, method, ts, body, named));
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        link.pending.delete(id);
      };
      const onAbort = () => {
        cleanup();
        send(link.socket, { type: "cancel", id });
        reject(signal!.reason instanceof Error ? signal!.reason : new NodeCallError("cancelled", "The call was cancelled.", false));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(() => {
        cleanup();
        send(link.socket, { type: "cancel", id });
        reject(new NodeCallError("timeout", `${device.name} did not answer ${method} in time.`, true));
      }, method === "agent.events" ? 60_000 : 300_000);
      link.pending.set(id, {
        resolve: (v) => (cleanup(), resolve(v)),
        reject: (e) => (cleanup(), reject(e)),
      });
      send(link.socket, { type: "call", id, target, method, params: body, ts, sig, ...(named ? { instance: named } : {}) });
    });
  }

  /** Pairing, device management and the device socket. */
  routes(app: FastifyInstance, ubyss: Ubyss): void {
    const devices = ubyss.devices;
    this.attach(devices);
    const PUBLIC = { guard: { auth: "public" as const } };
    const limiter = new RateLimiter(20, 10 * 60_000);
    const claimLimiter = new RateLimiter(10, 10 * 60_000);

    // The bridge as one installable package (npm run build:bridge), so people can pair a computer with a
    // hosted Ubyss without a copy of this project: npm install -g <this server>/v1/bridge/ubyss-bridge.tgz
    const tgz = fileURLToPath(new URL("../../bridge/dist/ubyss-bridge.tgz", import.meta.url));
    let cached: { body: Buffer; sha256: string; version: string } | null = null;
    const bridgePackage = () => {
      if (!existsSync(tgz)) return null;
      if (!cached) {
        const body = readFileSync(tgz);
        let version = "0.0.0";
        try {
          version = (JSON.parse(readFileSync(new URL("../../bridge/dist/package/package.json", import.meta.url), "utf8")) as { version: string }).version;
        } catch {
          /* the tarball alone is enough */
        }
        cached = { body, sha256: createHash("sha256").update(body).digest("hex"), version };
      }
      return cached;
    };
    app.get("/v1/bridge/ubyss-bridge.tgz", { config: PUBLIC }, async (_req, reply) => {
      const pkg = bridgePackage();
      if (!pkg) return reply.code(404).send({ title: "Not built", detail: "This server has no bridge package. Its admin builds it with npm run build:bridge." });
      return reply
        .type("application/gzip")
        .header("cache-control", "no-cache")
        .header("content-disposition", 'attachment; filename="ubyss-bridge.tgz"')
        .header("x-content-sha256", pkg.sha256)
        .send(pkg.body);
    });
    app.get("/v1/bridge/package", { config: { guard: { auth: "user" as const } } }, async () => {
      const pkg = bridgePackage();
      return pkg ? { available: true, version: pkg.version, path: "/v1/bridge/ubyss-bridge.tgz", sha256: pkg.sha256 } : { available: false };
    });

    app.post("/v1/bridge/pairings", { config: PUBLIC }, async (req, reply) => {
      limiter.check(`pair:${req.ip}`);
      const body = z.object({ name: z.string().max(80), publicKey: z.string().max(200) }).parse(req.body);
      return reply.code(201).send(await devices.startPairing(body));
    });
    app.get("/v1/bridge/pairings/:id", { config: PUBLIC }, async (req) => {
      const q = z.object({ ts: z.string().max(20), sig: z.string().max(200) }).parse(req.query);
      return devices.pairingStatus(param("id")(req)!, q.ts, q.sig);
    });
    app.post("/v1/bridge/pairings/:id/confirm", { config: PUBLIC }, async (req) => {
      const body = z.object({ ts: z.string().max(20), sig: z.string().max(200) }).parse(req.body);
      return devices.confirm(param("id")(req)!, body.ts, body.sig);
    });
    // Entering a device's code: any signed-in member may pair their own computer.
    app.post("/v1/bridge/claim", { config: { guard: { auth: "user" } } }, async (req) => {
      const p = principal(req);
      claimLimiter.check(`claim:${p.userId}`);
      const { code } = z.object({ code: z.string().max(20) }).parse(req.body);
      return devices.claim(p, code);
    });
    app.get("/v1/devices", { config: { guard: { auth: "user" } } }, async (req) => {
      const p = principal(req);
      const all = await ubyss.access.can(ubyss.db, p, "org:manage");
      return Promise.all((await devices.list(p, all)).map(async (d) => ({ ...d, ...(await this.status(d.id)) })));
    });
    app.delete("/v1/devices/:id", { config: { guard: { auth: "user" } } }, async (req, reply) => {
      const p = principal(req);
      const all = await ubyss.access.can(ubyss.db, p, "org:manage");
      const id = param("id")(req)!;
      await devices.revoke(p, id, all);
      this.disconnect(id);
      return reply.code(204).send();
    });

    // A call from another process of this server to a device whose socket is here (MVP item 42). Signed with a key only the servers share.
    app.post("/internal/bridge/call", { config: PUBLIC }, async (req, reply) => {
      const raw = JSON.stringify(req.body ?? null);
      if (!this.verifyInternal(req.headers["x-ubyss-ts"] as string | undefined, req.headers["x-ubyss-nonce"] as string | undefined, req.headers["x-ubyss-sig"] as string | undefined, raw)) {
        return reply.code(403).send({ ok: false, code: "denied", message: "Not signed by this server." });
      }
      const call = z
        .object({ orgId: z.string().uuid(), deviceId: z.string().uuid(), target: z.string().max(200), method: z.string().max(200), params: z.unknown(), instance: z.string().max(200).optional() })
        .parse(req.body);
      const link = this.links.get(call.deviceId);
      if (!link) return { ok: false, code: "unavailable", message: "The device is no longer connected here.", retryable: true };
      // The caller giving up (a cancelled step) ends the call on the device too.
      const abort = new AbortController();
      req.raw.on("close", () => {
        if (!reply.sent) abort.abort(new NodeCallError("cancelled", "The call was cancelled.", false));
      });
      try {
        return { ok: true, result: await this.request(call.orgId, call.deviceId, call.target, call.method, call.params, abort.signal, call.instance) };
      } catch (err) {
        const e = err as { code?: string; message?: string; retryable?: boolean };
        return { ok: false, code: e.code ?? "unavailable", message: e.message ?? String(err), retryable: e.retryable ?? false };
      }
    });

    app.get("/v1/bridge/connect", { websocket: true, config: PUBLIC }, (socket: Socket) => {
      const nonce = randomBytes(24).toString("base64url");
      let link: Link | null = null;
      let deviceId: string | null = null;
      send(socket, { type: "challenge", nonce });
      const hello = setTimeout(() => {
        if (!link) socket.close(4401, "No hello.");
      }, 10_000);
      const keepalive = setInterval(() => {
        if (socket.readyState === socket.OPEN) socket.ping();
      }, 30_000);

      socket.on("message", (raw) => {
        let msg: BridgeDeviceMessage;
        try {
          msg = JSON.parse(String(raw)) as BridgeDeviceMessage;
        } catch {
          return;
        }
        if (!link) {
          if (msg.type !== "hello") return socket.close(4400, "Say hello first.");
          void devices.authenticate(String(msg.deviceId), nonce, String(msg.sig)).then((device) => {
            if (!device) return socket.close(4401, "Unknown or removed device.");
            clearTimeout(hello);
            const existing = this.links.get(device.id);
            if (existing) existing.socket.close(4409, "Replaced by a newer connection.");
            link = { generation: this.generationNow(), instances: Array.isArray(msg.features) && msg.features.includes("instances"), socket, orgId: device.orgId, name: device.name, targets: targetsSchema.parse(msg.targets), pending: new Map() };
            deviceId = device.id;
            this.links.set(device.id, link);
            void this.publish(device.id, link).catch((err) => console.error("[bridge] could not record the connection", err));
            send(socket, { type: "ready", device: { id: device.id, name: device.name } });
          });
          return;
        }
        if (msg.type === "targets") {
          link.targets = targetsSchema.parse(msg.targets);
          void this.publish(deviceId!, link).catch(() => {});
        }
        else if (msg.type === "result" || msg.type === "error") {
          const waiting = link.pending.get(Number(msg.id));
          if (!waiting) return;
          if (msg.type === "result") waiting.resolve(msg.result);
          else waiting.reject(decodeError(msg.error ?? { code: -32000, message: "The device reported an error." }));
        }
      });
      socket.on("close", () => {
        clearTimeout(hello);
        clearInterval(keepalive);
        if (!link || !deviceId) return;
        if (this.links.get(deviceId) === link) {
          this.links.delete(deviceId);
          void this.publish(deviceId, null).catch(() => {});
        }
        for (const p of link.pending.values()) p.reject(new NodeCallError("unavailable", `${link.name} disconnected.`, true));
      });
    });
  }
}

/**
 * The settings of a bridge connection reach its target only in initialize. A
 * restarted bridge starts the target afresh, with none, so after the device
 * reconnects the last initialize is sent again before anything else.
 */
export function reinitOnReconnect(
  request: CmpClient["request"],
  linkOf: () => Promise<number | null>,
): CmpClient["request"] {
  let init: unknown;
  let sentOn: number | null = null;
  return async (method, params, signal) => {
    const link = await linkOf();
    if (method === "initialize") {
      const answer = await request(method, params, signal);
      init = params;
      sentOn = link;
      return answer;
    }
    if (init !== undefined && link !== null && link !== sentOn) {
      await request("initialize", init, signal);
      sentOn = link;
    }
    return request(method, params, signal);
  };
}

function send(socket: Socket, msg: BridgeServerMessage): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
}

/**
 * Bridge dock (SRS 4.11, 8.8): a module or local app on a paired computer.
 * The connection names the device and one of the targets its person added
 * there; only devices of the connection's own organisation are reachable.
 */
export function bridgeDock(hub: BridgeHub): UbyssModule {
  return defineModule({
    manifest: {
      id: "ubyss/bridge",
      version: "0.1.0",
      name: "Local Bridge target",
      description: "A module or local app on a paired computer, reached through its Local Bridge. It can provide agents, workflows, tools or models.",
      ports: ["agent@1", "workflow@1", "tool@1", "model@1", "knowledge@1"],
      docks: ["bridge"],
      config: [
        { key: "device", label: "Device", type: "string", required: true, help: "The device's name, from Settings > Devices." },
        { key: "target", label: "Target", type: "string", required: true, help: "The target's name, as added on that computer (ubyss-bridge target add)." },
        { key: "pricePerCallUsd", label: "Price per call (USD)", type: "number", default: 0 },
        { key: "pricePerMinuteUsd", label: "Price per minute (USD)", type: "number", default: 0 },
        { key: "plan", label: "Your own plan", type: "string", help: "yes: the target is a tool signed in to your own plan (ubyss-bridge plan add). Only tasks you start use it." },
        { key: "model", label: "Model", type: "string", help: "Optional. Passed to the target, such as a model for a coding tool." },
        { key: "mode", label: "What it may do", type: "string", help: "Optional. Passed to the target, such as a permission mode or sandbox for a coding tool." },
        {
          key: "allowedTools",
          label: "Allowed tools",
          type: "choices",
          options: AGENT_TOOLS,
          help: "For Claude Code on your plan: what it may use without asking. Anything not ticked is refused.",
        },
        {
          key: "folders",
          label: "Folders it may use",
          type: "string",
          help: "For Claude Code or Copilot on your plan: folders on that computer it may read, and change if Edit or Write is ticked, such as where it keeps a running document. One per line or separated by semicolons.",
        },
        { key: "timeoutMinutes", label: "Most minutes per run", type: "number" },
      ],
      permissions: { egress: [], secrets: [] },
      reference: true,
    },
    create(ctx) {
      const device = requireString(ctx.config.device, "Device");
      const target = requireString(ctx.config.target, "Target");
      const orgId = ctx.connection?.orgId;
      if (!orgId) throw new NodeCallError("internal", "A bridge connection needs its organisation.", false);
      const client: CmpClient = {
        request: reinitOnReconnect(
          // Each connection names itself, so two connections to one target never share a process or its settings.
          (method, params, signal) => hub.request(orgId, device, target, method, params, signal, ctx.connection?.id),
          () => hub.generation(orgId, device),
        ),
        close: async () => {},
      };
      // Settings meant for the module on that computer travel with the first message; where it runs is ours.
      const passed: Record<string, unknown> = {};
      for (const k of ["model", "mode", "allowedTools", "folders", "timeoutMinutes"]) if (ctx.config[k] !== undefined && ctx.config[k] !== "") passed[k] = ctx.config[k];
      return cmpInstance(client, { config: passed });
    },
  });
}

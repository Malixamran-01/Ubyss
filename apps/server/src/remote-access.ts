import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Server } from "node:https";
import { networkInterfaces } from "node:os";
import { dirname } from "node:path";
import type { Duplex } from "node:stream";
import type { RemoteAccessDto } from "@ubyss/contract";
import type { Ubyss } from "@ubyss/core";
import type { FastifyInstance } from "fastify";
import { generate } from "selfsigned";
import { createWebSocketStream, WebSocket } from "ws";
import { RELAY_HEADER, roomOf } from "./relay";

/** Kept in the data folder: whether it is on, this computer's certificate, and the secret behind its relay room. */
interface Kept {
  on: boolean;
  secret: string;
  cert: string;
  key: string;
}

/** What a phone needs to find this computer and be sure it is the right one. */
export interface PhoneRoute {
  /** SHA-256 of the certificate, in base64url: the phone accepts this computer and no other. */
  pin: string;
  hosts: string[];
  relay: string | null;
  room: string;
}

/** Without a token a phone may only check the address and trade its pairing code for one. */
const OPEN = new Set(["GET /v1/health", "POST /v1/auth/device/token"]);

/** Network adapters made by virtual machines and containers: a phone never reaches those. */
const VIRTUAL = /vethernet|docker|wsl|virtualbox|vmware|hyper-v|^br-|^veth|^virbr/i;

export function lanHosts(port: number, nets = networkInterfaces()): string[] {
  const found = Object.entries(nets)
    .filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254."))
    .map((a) => `${a.address}:${port}`);
  return [...new Set(found)].slice(0, 6);
}

/**
 * Remote control of a Ubyss on someone's own computer, from their phone. Off until an owner turns it on.
 * The phone speaks TLS straight to this process, over the same network or through a relay this process
 * connects out to, and only requests that carry a valid access token go any further.
 */
export class RemoteAccess {
  private kept: Kept | null = null;
  private app: FastifyInstance | null = null;
  private server: Server | null = null;
  private listening = false;
  private problem: string | null = null;
  private control: WebSocket | null = null;
  private connected = false;
  private retry: NodeJS.Timeout | null = null;
  private tries = 0;
  private readonly streams = new Set<Duplex>();

  constructor(
    private readonly ubyss: Ubyss,
    private readonly opts: { file: string; port: number; relayUrl: string | null; hosts?: string[] },
  ) {
    if (existsSync(opts.file)) this.kept = JSON.parse(readFileSync(opts.file, "utf8")) as Kept;
  }

  /** Called once the app is built; carries on if it was on before the restart. */
  async attach(app: FastifyInstance): Promise<void> {
    this.app = app;
    app.addHook("onClose", () => this.stop());
    if (this.kept?.on) await this.start();
  }

  status(): RemoteAccessDto {
    return {
      on: !!this.kept?.on,
      hosts: this.listening ? this.hosts() : [],
      relay: !this.opts.relayUrl ? "none" : this.connected ? "connected" : "connecting",
      problem: this.problem,
    };
  }

  async set(on: boolean): Promise<RemoteAccessDto> {
    if (on !== !!this.kept?.on) {
      this.kept = { ...(this.kept ?? (await identity())), on };
      this.save();
      if (on) await this.start();
      else await this.stop();
    }
    return this.status();
  }

  /** The way here for a phone, or null while remote access is off. */
  route(): PhoneRoute | null {
    if (!this.kept?.on) return null;
    return {
      pin: createHash("sha256").update(new X509Certificate(this.kept.cert).raw).digest("base64url"),
      hosts: this.listening ? this.hosts() : [],
      relay: this.opts.relayUrl,
      room: roomOf(this.kept.secret),
    };
  }

  private hosts(): string[] {
    const address = this.server?.address();
    const port = address && typeof address === "object" ? address.port : this.opts.port;
    // An address without a port means the one this computer listens on.
    return this.opts.hosts?.length ? this.opts.hosts.map((h) => (/:\d+$/.test(h) ? h : `${h}:${port}`)) : lanHosts(port);
  }

  private save(): void {
    mkdirSync(dirname(this.opts.file), { recursive: true });
    writeFileSync(this.opts.file, JSON.stringify(this.kept), { mode: 0o600 });
  }

  private async start(): Promise<void> {
    if (this.server || !this.app || !this.kept) return;
    this.problem = null;
    const app = this.app;
    const server = createServer({ key: this.kept.key, cert: this.kept.cert, minVersion: "TLSv1.3" }, (req, res) => {
      void this.admit(req).then((ok) => {
        if (ok) return app.routing(req, res);
        refuse(res);
      });
    });
    server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      socket.on("error", () => socket.destroy());
      void this.admit(req).then((ok) => {
        if (ok) app.server.emit("upgrade", req, socket, head);
        else socket.end("HTTP/1.1 401 Unauthorized\r\nconnection: close\r\n\r\n");
      });
    });
    server.on("tlsClientError", (_err, socket) => socket.destroy());
    this.server = server;
    await new Promise<void>((done) => {
      server.once("error", (err: NodeJS.ErrnoException) => {
        // The relay still works without this port.
        this.problem = err.code === "EADDRINUSE" ? `Port ${this.opts.port} is used by another program` : err.message;
        done();
      });
      server.listen(this.opts.port, "0.0.0.0", () => {
        this.listening = true;
        done();
      });
    });
    this.dial();
  }

  private async stop(): Promise<void> {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const control = this.control;
    this.control = null;
    this.connected = false;
    control?.terminate();
    for (const s of this.streams) s.destroy();
    this.streams.clear();
    const server = this.server;
    this.server = null;
    if (server && this.listening) {
      this.listening = false;
      await new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    }
  }

  /**
   * Whether a request from outside may go on to the app. Forwarding headers and cookies are dropped, so nobody
   * outside can pass for this computer's browser or choose the address that limits and the audit trail see.
   */
  private async admit(req: IncomingMessage): Promise<boolean> {
    for (const name of Object.keys(req.headers)) if (name.startsWith("x-forwarded") || name === "forwarded" || name === "cookie") delete req.headers[name];
    const path = (req.url ?? "").split("?")[0]!;
    if (OPEN.has(`${req.method} ${path}`)) return true;
    if (!path.startsWith("/v1/")) return false;
    const auth = req.headers.authorization;
    if (!auth?.startsWith("Bearer ")) return false;
    return !!(await this.ubyss.accounts.fromToken(auth.slice(7).trim()).catch(() => null));
  }

  private dial(): void {
    const { relayUrl } = this.opts;
    if (!relayUrl || !this.kept || !this.server) return;
    const headers = { [RELAY_HEADER]: this.kept.secret };
    const socket = new WebSocket(`${relayUrl}/v1/relay/host`, { headers, handshakeTimeout: 15_000, maxPayload: 4096, perMessageDeflate: false });
    this.control = socket;
    // The relay pings every 25 seconds; silence for longer means the connection died with the network.
    let quiet: NodeJS.Timeout | undefined;
    const heard = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => socket.terminate(), 60_000);
      quiet.unref();
    };
    socket.on("open", heard);
    socket.on("ping", heard);
    socket.on("message", (data) => {
      heard();
      let msg: { type?: string; id?: string };
      try {
        msg = JSON.parse(String(data)) as typeof msg;
      } catch {
        return;
      }
      if (msg.type === "ready") {
        this.connected = true;
        this.tries = 0;
      } else if (msg.type === "open" && typeof msg.id === "string" && /^[\w-]{10,64}$/.test(msg.id)) this.pickUp(msg.id, headers);
    });
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(quiet);
      if (this.control !== socket) return;
      this.control = null;
      this.connected = false;
      // Wait longer each time, up to a minute, and not in step with every other computer.
      const wait = Math.min(60_000, 1000 * 2 ** Math.min(6, this.tries++)) * (0.5 + Math.random() / 2);
      this.retry = setTimeout(() => this.dial(), wait);
      this.retry.unref();
    });
  }

  /** One phone connection: its bytes are the TLS that this computer's own server speaks. */
  private pickUp(id: string, headers: Record<string, string>): void {
    const socket = new WebSocket(`${this.opts.relayUrl}/v1/relay/stream/${id}`, { headers, handshakeTimeout: 15_000, perMessageDeflate: false });
    const stream = createWebSocketStream(socket);
    this.streams.add(stream);
    stream.on("error", () => stream.destroy());
    stream.on("close", () => this.streams.delete(stream));
    this.server?.emit("connection", stream);
  }
}

async function identity(): Promise<Omit<Kept, "on">> {
  const now = new Date();
  // Phones pin this exact certificate, so its dates protect nothing; a new one would unpair every phone.
  const made = await generate([{ name: "commonName", value: "Ubyss" }], { keyType: "ec", curve: "P-256", algorithm: "sha256", notBeforeDate: new Date(now.getTime() - 86_400_000), notAfterDate: new Date(now.getTime() + 20 * 365 * 86_400_000) });
  return { secret: randomBytes(32).toString("base64url"), cert: made.cert, key: made.private };
}

function refuse(res: ServerResponse): void {
  res.writeHead(401, { "content-type": "application/problem+json", connection: "close" });
  res.end(JSON.stringify({ type: "about:blank", title: "Sign in required", status: 401, detail: "Pair this phone again from Settings, Phones." }));
}

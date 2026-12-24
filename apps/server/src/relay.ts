import { createHash, randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import type { FastifyInstance } from "fastify";
import { createWebSocketStream, type WebSocket } from "ws";
import { param, RateLimiter } from "./auth/guard";

/** A host proves its room by the secret behind it, so there is nothing to register: the room is the secret's hash. */
export const RELAY_HEADER = "x-ubyss-relay";
export const roomOf = (secret: string) => createHash("sha256").update(secret).digest("base64url");
const SECRET = /^[A-Za-z0-9_-]{43}$/;

const MAX_ROOMS = 5_000;
const MAX_STREAMS = 24;
const HOST_WAIT_MS = 15_000;
const PING_MS = 25_000;

interface Room {
  host: WebSocket;
  streams: number;
  waiting: Map<string, (host: WebSocket) => void>;
}

const PUBLIC = { guard: { auth: "public" as const } };

/** Drops a socket that stopped answering pings, so a computer that went to sleep leaves its room. */
function keepAlive(socket: WebSocket): void {
  let alive = true;
  socket.on("pong", () => (alive = true));
  const timer = setInterval(() => {
    if (!alive) return socket.terminate();
    alive = false;
    if (socket.readyState === 1) socket.ping();
  }, PING_MS);
  timer.unref();
  socket.on("close", () => clearInterval(timer));
}

function join(a: Duplex, b: Duplex): void {
  const end = () => {
    a.destroy();
    b.destroy();
  };
  for (const s of [a, b]) s.on("error", end).on("close", end);
  a.pipe(b).pipe(a);
}

/**
 * The relay between a phone and a Ubyss on someone's own computer. Both sides connect out to here, so the
 * computer opens no port to the internet. What passes through is TLS between the phone and that computer,
 * and the phone checks the computer's certificate itself: the relay moves bytes it cannot read.
 */
export class Relay {
  private readonly rooms = new Map<string, Room>();

  routes(app: FastifyInstance): void {
    const hosts = new RateLimiter(60, 10 * 60_000);
    const phones = new RateLimiter(600, 10 * 60_000);

    // A Ubyss on someone's own computer waits here for its phones. It proves its room with a secret only it holds.
    app.get("/v1/relay/host", { websocket: true, config: PUBLIC }, (raw, req) => {
      const socket = raw as unknown as WebSocket;
      const secret = String(req.headers[RELAY_HEADER] ?? "");
      if (!this.allowed(hosts, req.ip) || !SECRET.test(secret)) return socket.close(4401, "Not accepted");
      const id = roomOf(secret);
      const before = this.rooms.get(id);
      if (!before && this.rooms.size >= MAX_ROOMS) return socket.close(4429, "The relay is full");
      const room: Room = { host: socket, streams: 0, waiting: new Map() };
      this.rooms.set(id, room);
      before?.host.close(4409, "Connected from elsewhere");
      socket.on("error", () => socket.terminate());
      socket.on("close", () => {
        if (this.rooms.get(id) === room) this.rooms.delete(id);
      });
      keepAlive(socket);
      socket.send(JSON.stringify({ type: "ready" }));
    });

    // The computer picks up one phone connection it was told about.
    app.get("/v1/relay/stream/:id", { websocket: true, config: PUBLIC }, (raw, req) => {
      const socket = raw as unknown as WebSocket;
      const room = this.rooms.get(roomOf(String(req.headers[RELAY_HEADER] ?? "")));
      const take = room?.waiting.get(param("id")(req)!);
      if (!take) return socket.close(4404, "No such connection");
      take(socket);
    });

    // A paired phone reaches its computer. The room name comes from the code the phone scanned.
    app.get("/v1/relay/phone/:room", { websocket: true, config: PUBLIC }, (raw, req) => {
      const socket = raw as unknown as WebSocket;
      const room = this.rooms.get(param("room")(req)!);
      if (!this.allowed(phones, req.ip)) return socket.close(4429, "Too many connections");
      if (!room) return socket.close(4404, "The computer is not connected");
      if (room.streams >= MAX_STREAMS) return socket.close(4429, "Too many connections");
      room.streams++;
      // Reading starts when the computer picks up; until then the stream holds what the phone sent.
      const phone = createWebSocketStream(socket);
      const id = randomBytes(18).toString("base64url");
      const giveUp = setTimeout(() => socket.close(4408, "The computer did not answer"), HOST_WAIT_MS);
      const drop = () => {
        clearTimeout(giveUp);
        room.waiting.delete(id);
      };
      phone.on("error", () => phone.destroy());
      socket.on("close", () => {
        drop();
        room.streams--;
      });
      room.waiting.set(id, (host) => {
        drop();
        join(phone, createWebSocketStream(host));
      });
      keepAlive(socket);
      room.host.send(JSON.stringify({ type: "open", id }));
    });
  }

  private allowed(limiter: RateLimiter, ip: string): boolean {
    try {
      limiter.check(ip);
      return true;
    } catch {
      return false;
    }
  }
}

/** The parts of `ws` that remote access uses; the package ships no types of its own. */
declare module "ws" {
  import type { Duplex } from "node:stream";
  export class WebSocket {
    static readonly OPEN: number;
    readyState: number;
    readonly OPEN: number;
    constructor(url: string, options?: { headers?: Record<string, string>; handshakeTimeout?: number; maxPayload?: number; perMessageDeflate?: boolean });
    on(event: "open" | "ping" | "pong", fn: () => void): this;
    on(event: "message", fn: (data: Buffer) => void): this;
    on(event: "close", fn: (code: number, reason: Buffer) => void): this;
    on(event: "error", fn: (err: Error) => void): this;
    send(data: string | Buffer): void;
    ping(): void;
    close(code?: number, reason?: string): void;
    terminate(): void;
  }
  export function createWebSocketStream(socket: WebSocket, options?: { allowHalfOpen?: boolean }): Duplex;
}

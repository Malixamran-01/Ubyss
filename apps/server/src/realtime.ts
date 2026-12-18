import { REALTIME_MAX_TOPICS, REALTIME_TOPICS_PER_MESSAGE, type ClientMessage, type ServerMessage } from "@ubyss/contract";
import type { Ubyss, Principal } from "@ubyss/core";
import type { FastifyInstance } from "fastify";

/**
 * One WebSocket per client, multiplexed topics (SRS 7.3). The socket is
 * authenticated like any request (session cookie or access token). On
 * reconnect the client sends its last seq; missed events are replayed from
 * the buffer, or the client is told to refetch.
 */
export function registerRealtime(app: FastifyInstance, ubyss: Ubyss): void {
  app.get("/v1/realtime", { websocket: true, config: { guard: { auth: "user" } } }, (socket, req) => {
    const p = req.principal!;
    const subscribed = new Set<string>();
    const send = (msg: ServerMessage) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
    };

    const unsubscribe = ubyss.bus.subscribe("*", (envelope) => {
      if (envelope.topics.some((t) => subscribed.has(t))) send({ type: "event", envelope });
    });

    send({ type: "hello", seq: ubyss.bus.lastSeq });

    socket.on("message", async (raw: Buffer | string) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(String(raw)) as ClientMessage;
      } catch {
        return;
      }
      if (msg.type === "unsubscribe") {
        for (const t of msg.topics) subscribed.delete(t);
        return;
      }
      if (msg.type !== "subscribe" || !Array.isArray(msg.topics)) return;
      // Never drop a topic quietly: what is not followed is named back, so the client can tell.
      const wanted = [...new Set(msg.topics.filter((t): t is string => typeof t === "string" && !subscribed.has(t)))];
      const room = Math.min(REALTIME_TOPICS_PER_MESSAGE, Math.max(0, REALTIME_MAX_TOPICS - subscribed.size));
      const limited = wanted.slice(room);
      const allowed: string[] = [];
      const forbidden: string[] = [];
      for (const topic of wanted.slice(0, room)) {
        if (await canSee(ubyss, p, topic)) allowed.push(topic);
        else forbidden.push(topic);
      }
      for (const t of allowed) subscribed.add(t);
      if (forbidden.length) send({ type: "refused", topics: forbidden, reason: "forbidden" });
      if (limited.length) send({ type: "refused", topics: limited, reason: "limit" });
      if (typeof msg.lastSeq === "number" && allowed.length > 0) {
        const missed = ubyss.bus.replay(allowed, msg.lastSeq);
        if (missed === null) send({ type: "refetch", topics: allowed });
        else for (const envelope of missed) send({ type: "event", envelope });
      }
    });

    socket.on("close", () => unsubscribe());
  });
}

/** Topics follow the same rules as the API: your inbox, and workspaces and tasks you can read (HIVE-006 applies them to the graph too). */
async function canSee(ubyss: Ubyss, p: Principal, topic: string): Promise<boolean> {
  const [kind, value, rest] = topic.split(":");
  if (!value) return false;
  if (kind === "user") return value === p.userId && rest === "inbox";
  try {
    if (kind === "workspace") return await ubyss.access.can(ubyss.db, p, "workspace:read", value);
    if (kind === "run") return await ubyss.access.can(ubyss.db, p, "workspace:read", await ubyss.access.workspaceOfRun(ubyss.db, p, value));
  } catch {
    return false;
  }
  return false;
}

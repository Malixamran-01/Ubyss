import { topics } from "@ubyss/contract";
import { UbyssError, type Ubyss } from "@ubyss/core";
import type { FastifyInstance } from "fastify";
import { param, RateLimiter } from "../auth/guard";

/** Headers an outside engine's callback may carry that a module could need (a signature, the content type). */
function pickHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase();
    if (key === "cookie" || key === "authorization") continue;
    if (key === "content-type" || key === "user-agent" || key.startsWith("x-") || key.startsWith("webhook-") || key === "idempotency-key") out[key] = (Array.isArray(v) ? v.join(", ") : (v ?? "")).slice(0, 1_000);
  }
  return out;
}

/**
 * One-time callback URLs for outside workflows (Workflow port). The token in
 * the path is the credential: unguessable, kept only as a hash, and dead once
 * the step ends. The body may be JSON or plain text.
 */
export function hookRoutes(app: FastifyInstance, ubyss: Ubyss): void {
  const limiter = new RateLimiter(600, 5 * 60_000);
  void app.register(async (scope) => {
    scope.addContentTypeParser("text/plain", { parseAs: "string", bodyLimit: 1024 * 1024 }, (_req, body, done) => done(null, body));
    scope.post("/v1/hooks/runs/:token", { config: { guard: { auth: "public" } }, bodyLimit: 1024 * 1024 }, async (req, reply) => {
      limiter.check(`hook:${req.ip}`);
      const accepted = await ubyss.orchestrator.deliverCallback(param("token")(req) ?? "", req.body ?? null, pickHeaders(req.headers));
      if (!accepted) throw new UbyssError(404, "Unknown callback", "This callback URL is not valid, or its step has already finished.");
      return reply.code(202).send({ accepted: true });
    });
    scope.addContentTypeParser(/^(?:image|audio|video)\/|^application\/pdf|^text\/csv/, { parseAs: "buffer" }, (_req, body, done) => done(null, body));
    for (const url of ["/v1/hooks/triggers/:token", "/v1/hooks/triggers/:token/*"]) {
      scope.route({
        url, method: ["GET","POST","PUT","PATCH","DELETE","HEAD","OPTIONS"],
        exposeHeadRoute: false,
        config: { guard: { auth: "public" }, cors: false }, bodyLimit: 256 * 1024,
        async handler(req, reply) {
          limiter.check("trigger:" + req.ip);
          const headers = pickHeaders(req.headers);
          delete headers["x-ubyss-key"];
          headers["access-control-request-method"] = String(req.headers["access-control-request-method"] ?? "");
          const kept = await ubyss.triggers.acceptHook(param("token")(req) ?? "", {
            method: req.method, path: param("*")(req) ?? "", origin: req.headers.origin, authorization: req.headers.authorization,
            key: String(req.headers["x-ubyss-key"] ?? ""), headers, payload: req.body ?? req.query ?? null,
          });
          if (kept.origin) reply.header("Access-Control-Allow-Origin", kept.origin);
          if (kept.preflight) return reply.header("Access-Control-Allow-Methods", kept.method)
            .header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Ubyss-Key, Idempotency-Key").code(204).send();
          if (kept.respond !== "accepted") {
            const end = Date.now() + 15000;
            let delay = 50;
            let runId: string | false | null = null;
            // Resolve the event once, then wake on that run's events. A bounded recheck
            // covers a worker on another server and a commit during subscription.
            while (Date.now() < end && !req.raw.socket.destroyed) {
              runId ??= await ubyss.triggers.hookRun(kept.triggerId, kept.eventId);
              if (runId === false) break;
              if (!runId) {
                await new Promise(resolve => setTimeout(resolve, delay));
                delay = Math.min(delay * 2, 1000);
                continue;
              }
              const result = await ubyss.triggers.hookResult(kept.triggerId, kept.eventId, kept.respond);
              if (result) {
                for (const [name, value] of Object.entries(result.headers)) {
                  if (/^(x-[a-z0-9-]+|cache-control|retry-after|content-language)$/i.test(name) && !/^x-(accel|sendfile)/i.test(name) && /^[\x20-\x7e]*$/.test(value)) reply.header(name, value);
                }
                if (Buffer.isBuffer(result.body)) reply.type("application/octet-stream").header("Content-Disposition", "attachment");
                else reply.type("text/plain");
                return reply.code(result.status).send(result.body);
              }
              const topic = topics.run(runId);
              await new Promise<void>(resolve => {
                const finish = () => {
                  unsubscribe();
                  clearTimeout(timer);
                  resolve();
                };
                const unsubscribe = ubyss.bus.subscribe([topic], ({ event }) => {
                  if (event.type === "run.updated" || (event.type === "step.updated" && event.step.kind === "respond")) finish();
                });
                const timer = setTimeout(finish, Math.min(2000, end - Date.now()));
              });
            }
          }
          return reply.code(202).send({ accepted: true, eventId: kept.eventId, duplicate: kept.duplicate });
        },
      });
    }
  });
}

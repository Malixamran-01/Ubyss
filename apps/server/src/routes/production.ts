import { timingSafeEqual } from "node:crypto";
import { logStreamInputSchema, logStreamPatchSchema, orgRunSettingsSchema, type Ubyss } from "@ubyss/core";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { param, principal } from "../auth/guard";
import { operations } from "../monitoring";

const uuid = z.string().uuid();
const MANAGE = { config: { guard: { auth: "user" as const, perm: "org:manage" as const } } };

/** True when the request carries this bearer token, compared in constant time. */
export function bearerMatches(req: FastifyRequest, token: string): boolean {
  const got = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim() ?? "";
  const a = Buffer.from(got);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Prometheus metrics (MVP item 46), off unless the server admin sets UBYSS_METRICS_TOKEN; scrape with that
 * token as a bearer. Server-wide numbers only.
 */
type Scrape = (reply:FastifyReply)=>Promise<unknown>;
export async function metricsReply(scrape: Scrape, token: string | null, req: FastifyRequest, reply: FastifyReply) {
  if (!token) return reply.code(404).send({ title: "Not found", detail: "Metrics are off. The server admin turns them on with UBYSS_METRICS_TOKEN." });
  if (!bearerMatches(req, token)) return reply.code(401).header("www-authenticate", 'Bearer realm="metrics"').send({ title: "Send the metrics token as a bearer" });
  return scrape(reply);
}

/** Phase 7: limits on tasks running at once, insights per task type, log streams and metrics. */
export function productionRoutes(app: FastifyInstance, ubyss: Ubyss, opts: { metricsToken: string | null; scrape: Scrape }) {
  // Prometheus metrics for the whole server; needs UBYSS_METRICS_TOKEN as a bearer.
  app.get("/metrics", { config: { guard: { auth: "public" as const } } }, (req, reply) => metricsReply(opts.scrape, opts.metricsToken, req, reply));

  // Inspect production task outcomes and issues for the current organisation.
  app.get("/v1/org/operations", MANAGE, async (req,reply) => {
    reply.header("cache-control","no-store");
    return operations(ubyss, principal(req).orgId);
  });

  // The organisation's limit on tasks running at once, with how many run and wait now.
  app.get("/v1/org/run-limit", { config: { guard: { auth: "user" as const } } }, async (req) => ubyss.runLimits.get(principal(req)));
  // Set the organisation's limit on tasks running at once; null removes it. Tasks over it wait in the queue.
  app.put("/v1/org/run-limit", MANAGE, async (req) => ubyss.runLimits.set(principal(req), orgRunSettingsSchema.parse(req.body)));

  // Runs, failure rate, run time and time saved per task type over 7, 30 or 90 days.
  app.get("/v1/insights/task-types", { config: { guard: { auth: "user" as const, perm: "workspace:read" as const } } }, async (req) => {
    const q = z.object({ days: z.coerce.number().int().optional() }).parse(req.query);
    return ubyss.taskInsights.read(principal(req), q.days ?? 30);
  });

  // The organisation's log streams: where its audit trail and task outcomes are sent.
  app.get("/v1/log-streams", MANAGE, async (req) => ubyss.logStreams.list(principal(req)));
  // Add a log stream: a webhook, a syslog server or a Sentry project. It sends what happens from now on.
  app.post("/v1/log-streams", MANAGE, async (req, reply) => reply.code(201).send(await ubyss.logStreams.create(principal(req), logStreamInputSchema.parse(req.body))));
  // Change a log stream: its name, what it sends, where, its secret, or turn it off.
  app.patch("/v1/log-streams/:id", MANAGE, async (req) => ubyss.logStreams.update(principal(req), uuid.parse(param("id")(req)), logStreamPatchSchema.parse(req.body)));
  // Delete a log stream and its secret.
  app.delete("/v1/log-streams/:id", MANAGE, async (req, reply) => {
    await ubyss.logStreams.remove(principal(req), uuid.parse(param("id")(req)));
    return reply.code(204).send();
  });
  // Send one test event to a log stream now, and say whether it arrived.
  app.post("/v1/log-streams/:id/test", MANAGE, async (req) => ubyss.logStreams.test(principal(req), uuid.parse(param("id")(req))));
}

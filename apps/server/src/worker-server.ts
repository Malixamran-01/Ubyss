import type { Ubyss } from "@ubyss/core";
import Fastify, { type FastifyInstance } from "fastify";
import { metricsReply } from "./routes/production";
import { instrument } from "./monitoring";

/**
 * What a worker process listens on (MVP item 42): its health, for the orchestrator that runs it, and the
 * metrics. Workers serve no people and no agents; API processes do.
 */
export async function workerServer(ubyss: Ubyss, metricsToken: string | null): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: "warn" } });
  const scrape = instrument(app, ubyss);
  app.get("/v1/health", async (_req, reply) => {
    try {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        ubyss.db.query("select 1"),
        new Promise((_, fail) => (timer = setTimeout(() => fail(new Error("timeout")), 3_000))),
      ]).finally(() => clearTimeout(timer));
    } catch {
      return reply.code(503).send({ ok: false, role: "worker", error: "The database is not answering" });
    }
    return { ok: true, role: "worker", db: ubyss.db.kind };
  });
  app.get("/metrics", (req, reply) => metricsReply(scrape, metricsToken, req, reply));
  return app;
}

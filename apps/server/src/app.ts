import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import { NodeCallError, type ApiErrorDto } from "@ubyss/contract";
import { UbyssError, type Ubyss } from "@ubyss/core";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { ZodError } from "zod";
import { registerGuard } from "./auth/guard";
import { BridgeHub } from "./bridge";
import { IdentityProviders } from "./auth/oidc";
import type { SamlSignIn } from "./auth/saml";
import { Relay } from "./relay";
import type { RemoteAccess } from "./remote-access";
import { phoneRoutes } from "./routes/phones";
import { registerRealtime } from "./realtime";
import { authRoutes } from "./routes/auth";
import { gatewayRoutes } from "./routes/gateway";
import { productionRoutes } from "./routes/production";
import { instrument } from "./monitoring";
import { adminRoutes } from "./routes/admin";
import { channelRoutes } from "./routes/channels";
import { hookRoutes } from "./routes/hooks";
import { orgRoutes } from "./routes/org";
import { notificationRoutes } from "./routes/notifications";
import { moduleRoutes } from "./routes/modules";
import { speechRoutes } from "./routes/speech";
import { LocalSpeech } from "./speech-model";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workRoutes } from "./routes/work";
import { localRoutes, runnerRoutes } from "./routes/local";
import type { LocalModels } from "@ubyss/module-local-models";
import { ModuleUploads } from "./uploads";
import type { Marketplace } from "./marketplace";

export interface AppOptions {
  ubyss: Ubyss;
  /** Bearer token for /metrics (UBYSS_METRICS_TOKEN); null or absent keeps metrics off. */
  metricsToken?: string | null;
  /** Outside sign-in providers; none by default. */
  providers?: IdentityProviders;
  /** SAML sign-in, when set up (ACC-001). */
  saml?: SamlSignIn | null;
  /** Base URL people reach the app at, for invite links and sign-in callbacks. */
  publicUrl?: string;
  /** Mark cookies Secure. On when the public URL is https. */
  secureCookies?: boolean;
  /** Phase 8: the brand the app shows, sites that may frame it, and the secret embedded sign-ins are signed with. */
  brand?: { name: string; logo: string | null; accent: string | null; poweredBy: boolean };
  embedOrigins?: string[];
  embedSecret?: string | null;
  /** Required to set up an instance listening beyond localhost. */
  setupCode?: string | null;
  webDist?: string | null;
  /** Told about every route as it is added; the skill's API reference is generated from this. */
  onRoute?: (route: { method: string | string[]; url: string; config?: unknown }) => void;
  logger?: boolean;
  /** Modules installed from the app. Without it the feature is off. */
  uploads?: ModuleUploads;
  marketplace?: Marketplace;
  /** Local Bridge hub; pass the one the bridge dock module was made with. */
  bridge?: BridgeHub;
  /** Local models run by Ubyss. Without it the /v1/local routes are not there. */
  localModels?: LocalModels;
  /** Lets paired phones reach a Ubyss on this computer. Without it phones need an https address. */
  remote?: RemoteAccess;
  /** Pass bytes between phones and computers that connect out to here (UBYSS_RELAY=on). */
  relay?: boolean;
  /** On-device speech downloaded from Settings. Without it only a copy in the web build is served. */
  speech?: LocalSpeech;
}

declare module "fastify" {
  interface FastifyInstance {
    routeTable: { method: string; url: string; guard: unknown }[];
  }
}

function problem(reply: FastifyReply, body: ApiErrorDto) {
  return reply.code(body.status).type("application/problem+json").send(body);
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const { ubyss } = opts;
  const publicUrl = (opts.publicUrl ?? "http://localhost:8787").replace(/\/+$/, "");
  const providers = opts.providers ?? new IdentityProviders([], publicUrl);
  const app = Fastify({
    logger: opts.logger
      ? {
          // Structured JSON logs; secrets never reach them (OBS-002, SEC-002).
          redact: ["req.headers.authorization", "req.headers.cookie", 'res.headers["set-cookie"]'],
        }
      : false,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: ubyss.plans.edition === "local" ? true : process.env.UBYSS_BEHIND_PROXY === "true" ? (_address:string, hop:number)=>hop===0 : false,
  });
  if (opts.onRoute) app.addHook("onRoute", (route) => opts.onRoute!({ method: route.method, url: route.url, config: route.config }));

  await app.register(cookie);
  await app.register(cors, { origin: [/^http:\/\/localhost(:\d+)?$/, /^http:\/\/127\.0\.0\.1(:\d+)?$/], credentials: true });
  await app.register(websocket);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof UbyssError) {
      return problem(reply, {
        type: "about:blank",
        title: err.title,
        status: err.status,
        ...(err.detail ? { detail: err.detail } : {}),
        ...(err.errors ? { errors: err.errors } : {}),
      });
    }
    if (err instanceof ZodError) {
      const errors = err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`);
      return problem(reply, { type: "about:blank", title: "The request is not valid", status: 422, detail: errors.join(" "), errors });
    }
    if (err instanceof NodeCallError) {
      return problem(reply, { type: "about:blank", title: "The outside system failed", status: 502, detail: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return problem(reply, { type: "about:blank", title: (err as Error).message, status });
    app.log.error(err);
    // Kept for the organisation's owners to see in Settings, Feedback (ACC-008).
    void ubyss.feedback
      .serverError(req.principal ?? null, { message: (err as Error).message ?? String(err), ...((err as Error).stack ? { stack: (err as Error).stack! } : {}), method: req.method, url: req.url })
      .catch(() => undefined);
    return problem(reply, { type: "about:blank", title: "Something went wrong", status: 500 });
  });

  // Route table for the guard inventory test (ACC-005).
  const routeTable: { method: string; url: string; guard: unknown }[] = [];
  app.addHook("onRoute", (r) => {
    for (const method of [r.method].flat()) routeTable.push({ method, url: r.url, guard: (r.config as { guard?: unknown } | undefined)?.guard });
  });
  app.decorate("routeTable", routeTable);

  registerGuard(app, ubyss);
  const scrape = instrument(app, ubyss);

  // Health: answers 503 when the database does not, so a load balancer stops sending work here.
  app.get("/v1/health", { config: { guard: { auth: "public" } } }, async (_req, reply) => {
    try {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        ubyss.db.query("select 1"),
        new Promise((_, fail) => (timer = setTimeout(() => fail(new Error("timeout")), 3_000))),
      ]).finally(() => clearTimeout(timer));
    } catch {
      return reply.code(503).send({ ok: false, db: ubyss.db.kind, error: "The database is not answering" });
    }
    return { ok: true, db: ubyss.db.kind, seq: ubyss.bus.lastSeq };
  });
  authRoutes(app, { ubyss, providers, saml: opts.saml ?? null, secureCookies: opts.secureCookies ?? publicUrl.startsWith("https://"), setupCode: opts.setupCode ?? null });
  orgRoutes(app, ubyss, publicUrl);
  // Before the catalogue routes, so /v1/modules/uploads is not read as a module id.
  moduleRoutes(app, opts.uploads ?? new ModuleUploads(ubyss, "", false), opts.marketplace);
  workRoutes(app, ubyss);
  speechRoutes(app, ubyss, opts.speech ?? new LocalSpeech(join(tmpdir(), "ubyss-no-speech"), opts.webDist ? [opts.webDist] : []));
  if (opts.localModels) localRoutes(app, opts.localModels);
  runnerRoutes(app);
  notificationRoutes(app, ubyss);
  hookRoutes(app, ubyss);
  channelRoutes(app, ubyss);
  gatewayRoutes(app, ubyss);
  productionRoutes(app, ubyss, { metricsToken: opts.metricsToken ?? null, scrape });
  adminRoutes(app, ubyss, {
    brand: opts.brand ?? { name: "Ubyss", logo: null, accent: null, poweredBy: true },
    embedOrigins: opts.embedOrigins ?? [],
    embedSecret: opts.embedSecret ?? null,
    secureCookies: opts.secureCookies ?? publicUrl.startsWith("https://"),
  });
  (opts.bridge ?? new BridgeHub()).routes(app, ubyss);
  registerRealtime(app, ubyss);
  phoneRoutes(app, ubyss, publicUrl, opts.remote ?? null);
  if (opts.relay) new Relay().routes(app);
  if (opts.remote) await opts.remote.attach(app);

  if (opts.webDist) {
    // Wildcard mode looks files up per request, so a rebuilt web app is served without a restart.
    await app.register(fastifyStatic, { root: opts.webDist, wildcard: true });
  }
  app.setNotFoundHandler((req, reply) => {
    // A missing file (a speech model that isn't installed, an old asset) is a 404, never the app's page.
    const path = req.url.split("?")[0]!;
    // Public pages (a form, a chat, an ask step's reply link) carry tokens that may hold a dot: never files.
    const isFile = /^\/(speech|assets)\//.test(path) || (!/^\/[fcr]\/[^/]+$/.test(path) && /\.[a-z0-9]+$/i.test(path));
    if (path.startsWith("/v1/") || isFile || !opts.webDist) return problem(reply, { type: "about:blank", title: "Not found", status: 404 });
    // An embedded chat's page may be framed by the sites its trigger names, and only by them (MVP item 30).
    const chat = /^\/c\/([^/]+)$/.exec(path)?.[1];
    if (chat) {
      return ubyss.chats.origins(decodeURIComponent(chat)).then((origins) => {
        void reply.header("content-security-policy", `frame-ancestors 'self'${origins?.length ? " " + origins.join(" ") : ""}`);
        return reply.sendFile("index.html");
      });
    }
    // The app may be framed by the sites the server admin lists (MVP item 52); otherwise only by itself.
    if (opts.embedOrigins?.length) void reply.header("content-security-policy", `frame-ancestors 'self' ${opts.embedOrigins.join(" ")}`);
    else void reply.header("x-frame-options", "SAMEORIGIN");
    return reply.sendFile("index.html");
  });

  return app;
}

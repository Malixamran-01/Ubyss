import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { providersFromEnv, type ProviderConfig } from "./auth/oidc";

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(here, "../../..");

export interface ServerConfig {
  host: string;
  port: number;
  databaseUrl: string;
  dataDir: string;
  masterKey: Buffer;
  /** Base URL people reach the app at; invite links and sign-in callbacks use it. */
  publicUrl: string;
  /** Needed to set up an instance that listens beyond localhost, printed in the log. */
  setupCode: string | null;
  providers: ProviderConfig[];
  signupDomains: string[];
  webDist: string | null;
  /** Email digests need SMTP; unset means no email. */
  smtp: { url: string; from: string } | null;
  vapidSubject: string | undefined;
  pushHosts: string[] | undefined;
  /** Origins passkeys may be used from: the public URL plus UBYSS_WEBAUTHN_ORIGINS (e.g. a dev server). */
  webauthnOrigins: string[];
  /** Commands sidecar connections may start (UBYSS_SIDECARS, separated by ";"), or "*". None by default. */
  sidecars: string[];
  /** OpenTelemetry collector for finished traces (UBYSS_OTLP_ENDPOINT), with optional headers. */
  otlp: { endpoint: string; headers: Record<string, string> } | null;
  /** Owners may install modules from the app (UBYSS_MODULE_UPLOADS=on). Off by default: it runs their code on this server. */
  moduleUploads: boolean;
  /** The module marketplace's signed list (UBYSS_MARKETPLACE_URL) and the keys trusted to sign it (UBYSS_MARKETPLACE_KEYS, "id:base64" separated by commas). */
  marketplace: { url: string | null; keys: string[] };
  /** Command-line agents this server may run (UBYSS_CLI_AGENTS: claude-code, codex, or * for any command). None by default. */
  cliAgents: string[];
  /** The one folder notes connections may read (UBYSS_KNOWLEDGE_DIR); `<data dir>/knowledge` by default. */
  knowledgeDir: string;
  /** Folder of modules to install at start (UBYSS_MODULES_DIR); `<data dir>/modules` by default. */
  modulesDir: string;
  /** More modules to install: package names or paths (UBYSS_MODULES, comma-separated). */
  moduleSpecs: string[];
  /** The MCP registry the plugin directory searches (UBYSS_MCP_REGISTRY); "off" for servers that may not reach the internet. */
  mcpRegistry: string | null;
  /** Refresh model prices from LiteLLM and OpenRouter daily (UBYSS_MODEL_CATALOG=off for servers that may not reach the internet). */
  modelCatalog: boolean;
  /** Local models run by Ubyss (UBYSS_LOCAL_MODELS=off turns them off). */
  localModels: boolean;
  /** Where downloaded models go (UBYSS_MODELS_DIR); `<data dir>/models` by default. */
  modelsDir: string;
  /** Most disk Ubyss's own models may take (UBYSS_MODELS_QUOTA_GB, 200 by default). */
  modelsQuotaBytes: number;
  /** Local model calls answered at once (UBYSS_LOCAL_CONCURRENCY). */
  localConcurrency: number | undefined;
  /**
   * What this process does (UBYSS_ROLE, MVP item 42): "all" (one process, the default), "api" (serves people and
   * agents, advances no task) or "worker" (advances tasks; one worker also runs schedules, polling and sweeps).
   */
  role: "all" | "api" | "worker";
  /** Tasks one worker process advances at once (UBYSS_WORKER_CONCURRENCY, 4 by default). */
  workerConcurrency: number | undefined;
  /** Bearer token for /metrics (UBYSS_METRICS_TOKEN). Unset: metrics are off. */
  metricsToken: string | null;
  /** Remove finished tasks' contents after this many days unless a task type says otherwise (UBYSS_RUN_RETENTION_DAYS). */
  retentionDays: number | null;
  /** Hosts log streams may reach on a private network (UBYSS_LOG_STREAM_PRIVATE_HOSTS, comma-separated, or *). */
  logStreamPrivateHosts: string[];
  /** Phase 8: private hosts outside secret stores may be on (UBYSS_SECRET_STORE_PRIVATE_HOSTS), and how often values are read again. */
  secretStorePrivateHosts: string[];
  /** UBYSS_PRIVATE_EGRESS: private addresses connections may reach. Unset: all on your own server, none in the cloud. */
  privateEgress: "all" | string[] | null;
  secretStoreRefreshSeconds: number;
  /** The name, logo and accent the app shows (MVP item 52, UBYSS_BRAND_*). */
  brand: { name: string; logo: string | null; accent: string | null; poweredBy: boolean };
  /** Sites that may show the app in a frame (UBYSS_EMBED_ORIGINS), and the secret their server signs sign-ins with (UBYSS_EMBED_SECRET). */
  embedOrigins: string[];
  /** This server relays phones to computers that connect out to it (UBYSS_RELAY). */
  relay: boolean;
  /** The relay this computer connects out to while remote access is on. */
  relayUrl: string | null;
  /** The port paired phones use on this computer's own network, open only while remote access is on. */
  remotePort: number;
  /** Addresses to give phones instead of the ones found here, for a Ubyss in a container. */
  remoteHosts: string[];
  embedSecret: string | null;
}

/** A logo: an https or data: URL as it is, or a file read into a data: URL (256 KB at most). */
function brandLogo(raw: string | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  if (/^https:\/\//i.test(v) || /^data:image\/(png|svg\+xml|jpeg|webp);base64,/i.test(v)) return v;
  const type = ({ png: "image/png", svg: "image/svg+xml", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" } as Record<string, string>)[v.split(".").pop()!.toLowerCase()];
  if (!type) throw new Error("UBYSS_BRAND_LOGO must be an https URL, a data: URL, or a .png, .svg, .jpg or .webp file.");
  const bytes = readFileSync(v);
  if (bytes.length > 256 * 1024) throw new Error("UBYSS_BRAND_LOGO is over 256 KB.");
  return `data:${type};base64,${bytes.toString("base64")}`;
}

function embedOrigins(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((o) => {
      const u = new URL(o);
      if (u.protocol !== "https:" && u.hostname !== "localhost") throw new Error(`UBYSS_EMBED_ORIGINS: ${o} must be an https origin.`);
      return u.origin;
    });
}

/** UBYSS_PRIVATE_EGRESS: "all", "none", or a comma list of private hosts connections may reach. */
function privateEgressFrom(raw: string | undefined): "all" | string[] | null {
  const v = raw?.trim().toLowerCase();
  if (!v) return null;
  if (v === "all" || v === "*") return "all";
  if (v === "none") return [];
  return v.split(",").map((h) => h.trim()).filter(Boolean);
}

function roleFrom(raw: string | undefined): ServerConfig["role"] {
  const v = (raw ?? "all").trim().toLowerCase();
  if (v === "all" || v === "api" || v === "worker") return v;
  throw new Error(`UBYSS_ROLE must be all, api or worker, not "${raw}".`);
}

/** UBYSS_RELAY_URL: the hosted Ubyss whose relay phones use to reach this computer, as a WebSocket address. */
function relayUrl(raw: string | undefined): string | null {
  const v = raw?.trim().replace(/\/+$/, "");
  if (!v) return null;
  const u = new URL(v);
  const secure = u.protocol === "https:" || u.protocol === "wss:";
  if (!secure && !isLocal(u.hostname)) throw new Error(`UBYSS_RELAY_URL must be an https address, not "${raw}".`);
  return `${secure ? "wss" : "ws"}://${u.host}${u.pathname.replace(/\/+$/, "")}`;
}

const isLocal = (host: string) => ["127.0.0.1", "localhost", "::1"].includes(host);

/** Lite-profile defaults: PGlite in ./data, bound to localhost, no outside services (PROF-003). */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const dataDir = resolve(env.UBYSS_DATA_DIR ?? resolve(repoRoot, "data"));
  mkdirSync(dataDir, { recursive: true });
  const webDist = resolve(env.UBYSS_WEB_DIST ?? resolve(repoRoot, "apps/web/dist"));
  const host = env.HOST ?? "127.0.0.1";
  const port = Number(env.PORT ?? 8787);
  return {
    host,
    port,
    databaseUrl: env.UBYSS_DATABASE_URL ?? `pglite:${resolve(dataDir, "pglite")}`,
    dataDir,
    masterKey: loadMasterKey(env, dataDir),
    publicUrl: (env.UBYSS_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, ""),
    setupCode: env.UBYSS_SETUP_CODE ?? (isLocal(host) ? null : String(randomInt(100_000, 1_000_000))),
    providers: providersFromEnv(env),
    signupDomains: (env.UBYSS_SIGNUP_DOMAINS ?? "")
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean),
    webDist: existsSync(resolve(webDist, "index.html")) ? webDist : null,
    smtp: env.UBYSS_SMTP_URL ? { url: env.UBYSS_SMTP_URL, from: env.UBYSS_MAIL_FROM ?? "Ubyss <ubyss@localhost>" } : null,
    vapidSubject: env.UBYSS_VAPID_SUBJECT,
    webauthnOrigins: [
      new URL(env.UBYSS_PUBLIC_URL ?? `http://localhost:${port}`).origin,
      ...(env.UBYSS_WEBAUTHN_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean),
    ],
    pushHosts: env.UBYSS_PUSH_HOSTS ? env.UBYSS_PUSH_HOSTS.split(",").map((h) => h.trim()).filter(Boolean) : undefined,
    otlp: env.UBYSS_OTLP_ENDPOINT
      ? {
          endpoint: env.UBYSS_OTLP_ENDPOINT,
          // "name=value,name=value", as in OTEL_EXPORTER_OTLP_HEADERS.
          headers: Object.fromEntries(
            (env.UBYSS_OTLP_HEADERS ?? "")
              .split(",")
              .map((pair) => pair.split("="))
              .filter((kv) => kv.length >= 2 && kv[0]!.trim())
              .map(([k, ...v]) => [k!.trim(), v.join("=").trim()]),
          ),
        }
      : null,
    moduleUploads: ["1", "true", "on", "yes"].includes((env.UBYSS_MODULE_UPLOADS ?? "").trim().toLowerCase()),
    marketplace: {
      url: env.UBYSS_MARKETPLACE_URL?.trim() || null,
      keys: (env.UBYSS_MARKETPLACE_KEYS ?? "").split(",").map((k) => k.trim()).filter(Boolean),
    },
    cliAgents: (env.UBYSS_CLI_AGENTS ?? "")
      .split(",")
      .map((a) => a.trim())
      .filter(Boolean),
    knowledgeDir: resolve(env.UBYSS_KNOWLEDGE_DIR ?? resolve(dataDir, "knowledge")),
    modulesDir: resolve(env.UBYSS_MODULES_DIR ?? resolve(dataDir, "modules")),
    moduleSpecs: (env.UBYSS_MODULES ?? "")
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean),
    localModels: !["0", "false", "off", "no"].includes((env.UBYSS_LOCAL_MODELS ?? "").trim().toLowerCase()),
    modelsDir: resolve(env.UBYSS_MODELS_DIR ?? resolve(dataDir, "models")),
    modelsQuotaBytes: Math.max(1, Number(env.UBYSS_MODELS_QUOTA_GB) || 200) * 2 ** 30,
    localConcurrency: Number(env.UBYSS_LOCAL_CONCURRENCY) > 0 ? Math.min(16, Math.floor(Number(env.UBYSS_LOCAL_CONCURRENCY))) : undefined,
    modelCatalog: env.UBYSS_MODEL_CATALOG !== "off",
    role: roleFrom(env.UBYSS_ROLE),
    workerConcurrency: Number(env.UBYSS_WORKER_CONCURRENCY) > 0 ? Math.min(256, Math.floor(Number(env.UBYSS_WORKER_CONCURRENCY))) : undefined,
    metricsToken: env.UBYSS_METRICS_TOKEN?.trim() || null,
    retentionDays: Number(env.UBYSS_RUN_RETENTION_DAYS) > 0 ? Math.floor(Number(env.UBYSS_RUN_RETENTION_DAYS)) : null,
    logStreamPrivateHosts: (env.UBYSS_LOG_STREAM_PRIVATE_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
    secretStorePrivateHosts: (env.UBYSS_SECRET_STORE_PRIVATE_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
    privateEgress: privateEgressFrom(env.UBYSS_PRIVATE_EGRESS),
    secretStoreRefreshSeconds: Number(env.UBYSS_SECRET_STORE_REFRESH) >= 30 ? Math.floor(Number(env.UBYSS_SECRET_STORE_REFRESH)) : 300,
    brand: {
      name: env.UBYSS_BRAND_NAME?.trim().slice(0, 40) || "Ubyss",
      logo: brandLogo(env.UBYSS_BRAND_LOGO),
      accent: /^#[0-9a-f]{6}$/i.test(env.UBYSS_BRAND_ACCENT?.trim() ?? "") ? env.UBYSS_BRAND_ACCENT!.trim().toLowerCase() : null,
      poweredBy: !["0", "false", "off", "no"].includes((env.UBYSS_BRAND_POWERED_BY ?? "").trim().toLowerCase()),
    },
    relay: ["1", "true", "on", "yes"].includes((env.UBYSS_RELAY ?? "").trim().toLowerCase()),
    relayUrl: relayUrl(env.UBYSS_RELAY_URL),
    remotePort: Number(env.UBYSS_REMOTE_PORT) > 0 ? Math.floor(Number(env.UBYSS_REMOTE_PORT)) : 8788,
    remoteHosts: (env.UBYSS_REMOTE_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean),
    embedOrigins: embedOrigins(env.UBYSS_EMBED_ORIGINS),
    embedSecret: (() => {
      const s = env.UBYSS_EMBED_SECRET?.trim();
      if (s && s.length < 32) throw new Error("UBYSS_EMBED_SECRET must be at least 32 characters.");
      return s || null;
    })(),
    mcpRegistry: env.UBYSS_MCP_REGISTRY === "off" ? null : (env.UBYSS_MCP_REGISTRY ?? "https://registry.modelcontextprotocol.io"),
    sidecars: (env.UBYSS_SIDECARS ?? "")
      .split(";")
      .map((c) => c.trim())
      .filter(Boolean),
  };
}

function loadMasterKey(env: NodeJS.ProcessEnv, dataDir: string): Buffer {
  if (env.UBYSS_MASTER_KEY) {
    const key = Buffer.from(env.UBYSS_MASTER_KEY, "base64");
    if (key.length !== 32) throw new Error("UBYSS_MASTER_KEY must be 32 bytes, base64-encoded.");
    return key;
  }
  // Self-host default: a local master key file (SRS 8.1). Back it up; without it secrets cannot be read.
  const file = resolve(dataDir, "master.key");
  if (existsSync(file)) return Buffer.from(readFileSync(file, "utf8").trim(), "base64");
  const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
  try {
    // "wx": only one of several servers starting together on a fresh volume makes it; the others read it.
    writeFileSync(file, key.toString("base64"), { mode: 0o600, flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    for (let i = 0; i < 50; i++) {
      const text = readFileSync(file, "utf8").trim();
      if (text) return Buffer.from(text, "base64");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    throw new Error(`${file} is empty.`);
  }
  return key;
}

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
  writeFileSync(file, key.toString("base64"), { mode: 0o600 });
  return key;
}

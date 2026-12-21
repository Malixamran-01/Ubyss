import "./legacy-env";
import { createUbyss, remoteSigningKey, serverStoreFrom, smtpMailer } from "@ubyss/core";
import { createDb } from "@ubyss/db";
import a2a from "@ubyss/module-a2a";
import anthropic from "@ubyss/module-anthropic";
import { cliAgent } from "@ubyss/module-cli-agent";
import ollama from "@ubyss/module-ollama";
import chatgptPlan from "@ubyss/module-chatgpt-plan";
import { LocalModels, localModels } from "@ubyss/module-local-models";
import mcp from "@ubyss/module-mcp";
import httpApi from "@ubyss/module-http-api";
import mockModel from "@ubyss/module-mock-model";
import n8n from "@ubyss/module-n8n";
import { notesModule } from "@ubyss/module-notes";
import { cloudStorage } from "@ubyss/module-cloud-storage";
import searchEndpoint from "@ubyss/module-search-endpoint";
import slack from "@ubyss/module-slack";
import telegram from "@ubyss/module-telegram";
import github from "@ubyss/module-github";
import feed from "@ubyss/module-feed";
import signedWebhook from "@ubyss/module-signed-webhook";
import { speechModules } from "./speech";
import email, { gmail } from "@ubyss/module-email";
import openaiCompatible, { modelStudioMedia } from "@ubyss/module-openai-compatible";
import { remoteDock } from "@ubyss/module-remote-dock";
import { ed25519Signer } from "@ubyss/module-sdk";
import { sidecarDock } from "@ubyss/module-sidecar-dock";
import webhookWorkflow from "@ubyss/module-webhook-workflow";
import { buildApp } from "./app";
import { BridgeHub, bridgeDock } from "./bridge";
import { IdentityProviders } from "./auth/oidc";
import { SamlSignIn, samlFromEnv } from "./auth/saml";
import { loadConfig, repoRoot } from "./config";
import { LocalSpeech } from "./speech-model";
import { loadInstalledModules } from "./modules";
import { ModuleUploads } from "./uploads";
import { join, resolve } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

/** This server's stable, opaque id for Sign in with ChatGPT: made once, kept in the data folder. */
function hostIdIn(dataDir: string): string {
  const file = join(dataDir, "chatgpt-host-id");
  try {
    const id = readFileSync(file, "utf8").trim();
    if (/^urn:uuid:[0-9a-f-]{36}$/.test(id)) return id;
  } catch {
    /* not made yet */
  }
  const id = `urn:uuid:${randomUUID()}`;
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, id, { mode: 0o600 });
  return id;
}

const config = loadConfig();
const db = await createDb(config.databaseUrl);
const bridge = new BridgeHub();
// Remote modules can trust this server by its public key, so no secret has to be shared with them.
const remoteSigner = ed25519Signer(remoteSigningKey(config.masterKey));
// One engine for every Local models connection; the native library loads on first use.
const local = new LocalModels({ modelsDir: config.modelsDir, enabled: config.localModels, quotaBytes: config.modelsQuotaBytes, concurrency: config.localConcurrency });
const ubyss = await createUbyss({
  db,
  modules: [anthropic, openaiCompatible, modelStudioMedia, chatgptPlan, ollama, localModels(local), mcp, httpApi, mockModel, cliAgent({ allowed: config.cliAgents }), a2a, n8n, notesModule({ baseDir: config.knowledgeDir }), searchEndpoint, webhookWorkflow, slack, telegram, email, gmail, ...speechModules(process.env.UBYSS_SPEECH_URL, process.env.UBYSS_SPEECH_MODEL), github, feed, signedWebhook, remoteDock({ signer: remoteSigner }), sidecarDock({ allowed: config.sidecars }), bridgeDock(bridge), ...cloudStorage],
  // Where file bytes live (MVP item 10): UBYSS_FILES = db (default) | disk | s3; UBYSS_WORKSPACE_STORAGE_MB caps each workspace.
  files: {
    store: serverStoreFrom(process.env, config.dataDir),
    ...(process.env.UBYSS_WORKSPACE_STORAGE_MB ? { workspaceLimitBytes: Number(process.env.UBYSS_WORKSPACE_STORAGE_MB) * 1024 * 1024 } : {}),
  },
  orchestrator: { publicUrl: config.publicUrl },
  gmail: { clientId: process.env.UBYSS_GMAIL_CLIENT_ID ?? "", clientSecret: process.env.UBYSS_GMAIL_CLIENT_SECRET ?? "" },
  plugins: { registry: config.mcpRegistry, publicUrl: config.publicUrl, hostId: hostIdIn(config.dataDir) },
  ...(config.modelCatalog ? {} : { catalog: false as const }),
  masterKey: config.masterKey,
  signupDomains: config.signupDomains,
  ...(config.otlp ? { otel: config.otlp } : {}),
  webauthn: { rpId: new URL(config.publicUrl).hostname, rpName: "Ubyss", origins: config.webauthnOrigins },
  notifications: {
    publicUrl: config.publicUrl,
    ...(config.smtp ? { mailer: smtpMailer(config.smtp.url, config.smtp.from) } : {}),
    ...(config.vapidSubject ? { vapidSubject: config.vapidSubject } : {}),
    ...(config.pushHosts ? { pushHosts: config.pushHosts } : {}),
  },
});
// Modules the server admin added (MOD-002): no change to Ubyss, and a broken one is skipped, not fatal.
const installed = await loadInstalledModules({ dir: config.modulesDir, specs: config.moduleSpecs, taken: ubyss.registry.list().map((m) => m.id) });
for (const { module } of installed.modules) ubyss.registry.install(module, "installed");
// Modules owners installed from the app run in their own processes, never inside the server.
const uploads = new ModuleUploads(ubyss, resolve(config.modulesDir, "uploaded"), config.moduleUploads);
const restored = await uploads.loadAll();
await ubyss.bootstrapOwner();
ubyss.startBackground();

// SAML (ACC-001): a broken setup stops the server with the reason, rather than a sign-in button that fails.
const samlSettings = await samlFromEnv(process.env, config.publicUrl);
const saml = samlSettings ? new SamlSignIn(samlSettings) : null;

const app = await buildApp({
  ubyss,
  providers: new IdentityProviders(config.providers, config.publicUrl),
  saml,
  publicUrl: config.publicUrl,
  setupCode: config.setupCode,
  webDist: config.webDist,
  logger: true,
  bridge,
  uploads,
  localModels: local,
  // Downloaded from Settings into the data folder; a development copy in the web app is served too.
  speech: new LocalSpeech(config.dataDir, [config.webDist, resolve(repoRoot, "apps/web/public")].filter((d): d is string => !!d)),
});
await app.listen({ host: config.host, port: config.port });

console.log(`Ubyss is running on ${config.publicUrl} (listening on ${config.host}:${config.port}, database: ${db.kind})`);
if (await ubyss.accounts.setupRequired()) {
  console.log(`First run: open ${config.publicUrl} to create the owner account.`);
  if (config.setupCode) console.log(`Setup code: ${config.setupCode}  (needed because this server listens beyond localhost)`);
}
if (config.providers.length) console.log(`Sign-in providers: ${config.providers.map((p) => p.name).join(", ")}`);
if (saml) {
  console.log(`SAML sign-in: ${saml.settings.name}. Give your identity provider ${saml.settings.metadataUrl}`);
  for (const c of saml.summary().certificates) if (c.daysLeft < 30) console.warn(`SAML: the identity provider's certificate expires in ${c.daysLeft} days (${c.expiresAt}).`);
}
for (const { module, from } of installed.modules) console.log(`Installed module ${module.manifest.id}@${module.manifest.version} (${module.manifest.ports.join(", ")}) from ${from}`);
if (config.moduleUploads) console.log(`Owners may install modules from the app (UBYSS_MODULE_UPLOADS). ${restored.loaded.length} restored.`);
for (const p of restored.problems) console.warn(`Uploaded module not loaded: ${p.file}: ${p.reason}`);
for (const p of installed.problems) console.warn(`Module not installed: ${p.from}: ${p.reason}`);
if (config.otlp) console.log(`Finished traces are sent to ${config.otlp.endpoint} (OpenTelemetry).`);
if (config.sidecars.length) console.log(`Sidecar modules allowed: ${config.sidecars.includes("*") ? "any command" : `${config.sidecars.length} command(s)`}.`);
if (!config.webDist) console.log("Web app not built: run `npm run dev:web` for the dev UI, or `npm run build:web`.");

let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  // Open sockets must not keep the process alive forever.
  setTimeout(() => process.exit(0), 5_000).unref();
  await app.close();
  await local.close();
  await ubyss.stop();
  await db.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
// Started by the desktop app: Windows has no SIGTERM, so it asks over IPC, and the database still closes cleanly.
process.on("message", (m) => {
  if (m === "shutdown") void shutdown();
});
process.channel?.unref();

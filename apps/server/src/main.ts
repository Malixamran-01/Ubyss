import "./legacy-env";
import { parseEdition, createUbyss, internalUrl, remoteSigningKey, serverStoreFrom, smtpMailer, starterFromEnv } from "@ubyss/core";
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
import databaseRows from "@ubyss/module-database-rows";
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
import { workerServer } from "./worker-server";
import { BridgeHub, bridgeDock } from "./bridge";
import { IdentityProviders } from "./auth/oidc";
import { SamlSignIn, samlFromEnv } from "./auth/saml";
import { loadConfig, repoRoot } from "./config";
import { RemoteAccess } from "./remote-access";
import { LocalSpeech } from "./speech-model";
import { loadInstalledModules } from "./modules";
import { ModuleUploads } from "./uploads";
import { Marketplace } from "./marketplace";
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
const starter = starterFromEnv(process.env);
const ubyss = await createUbyss({
  edition: parseEdition(process.env.UBYSS_EDITION),
  registration: {mode:process.env.UBYSS_REGISTRATION,maxOrgs:process.env.UBYSS_MAX_ORGS_PER_USER},
  ...(config.privateEgress ? { egress: { privateHosts: config.privateEgress } } : {}),
  db,
  modules: [anthropic, openaiCompatible, modelStudioMedia, chatgptPlan, ollama, localModels(local), mcp, httpApi, mockModel, cliAgent({ allowed: config.cliAgents }), a2a, n8n, notesModule({ baseDir: config.knowledgeDir }), searchEndpoint, webhookWorkflow, slack, telegram, email, gmail, ...speechModules(process.env.UBYSS_SPEECH_URL, process.env.UBYSS_SPEECH_MODEL), github, feed, databaseRows, signedWebhook, remoteDock({ signer: remoteSigner }), sidecarDock({ allowed: config.sidecars }), bridgeDock(bridge), ...cloudStorage],
  // Where file bytes live (MVP item 10): UBYSS_FILES = db (default) | disk | s3; UBYSS_WORKSPACE_STORAGE_MB caps each workspace.
  files: {
    store: serverStoreFrom(process.env, config.dataDir),
    disk: serverStoreFrom({ ...process.env, UBYSS_FILES: "disk" }, config.dataDir)!,
    ...(process.env.UBYSS_WORKSPACE_STORAGE_MB ? { workspaceLimitBytes: Number(process.env.UBYSS_WORKSPACE_STORAGE_MB) * 1024 * 1024 } : {}),
  },
  orchestrator: { publicUrl: config.publicUrl },
  gmail: { clientId: process.env.UBYSS_GMAIL_CLIENT_ID ?? "", clientSecret: process.env.UBYSS_GMAIL_CLIENT_SECRET ?? "" },
  plugins: { registry: config.mcpRegistry, publicUrl: config.publicUrl, hostId: hostIdIn(config.dataDir) },
  ...(config.modelCatalog ? {} : { catalog: false as const }),
  // Starter connections for every organisation, from UBYSS_STARTER_CONNECTIONS (MVP item 40).
  ...(starter ? { starter } : {}),
  masterKey: config.masterKey,
  // Phase 7: a default retention, and private hosts log streams may reach (a syslog server on this network).
  production: { retentionDays: config.retentionDays, logStreams: { privateHosts: config.logStreamPrivateHosts } },
  // Phase 8: secret stores, Git working copies in the data folder, and facts the security check reads.
  admin: {
    secretStores: { privateHosts: config.secretStorePrivateHosts, refreshSeconds: config.secretStoreRefreshSeconds },
    gitDir: resolve(config.dataDir, "git"),
    // Repositories on this machine (file://), for tests and a local mirror only.
    ...(process.env.UBYSS_GIT_FILE_REMOTES === "1" ? { allowFileRemotes: true } : {}),
    instance: { publicUrl: config.publicUrl, moduleUploads: config.moduleUploads, sidecars: config.sidecars, cliAgents: config.cliAgents, metricsToken: config.metricsToken, signupDomains: config.signupDomains },
  },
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
// Reviewed modules from a signed list (MVP item 41), installed through the same checks as uploads.
const marketplace = new Marketplace(uploads, { url: config.marketplace.url, keys: config.marketplace.keys, dir: resolve(config.modulesDir, "uploaded") });
const restored = await uploads.loadAll();
await ubyss.bootstrapOwner();
// One process does everything by default; UBYSS_ROLE=api or worker splits the work (MVP item 42).
ubyss.startBackground({
  role: config.role,
  ...(config.workerConcurrency ? { concurrency: config.workerConcurrency } : {}),
  ...(config.role === "worker" ? {} : { processUrl: internalUrl(config.port) }),
});
// Workers run bridge steps too: they reach devices through the API process holding each one's socket.
bridge.attach(ubyss.devices);
if (config.role !== "all") {
  bridge.join(db, ubyss.processes()!, config.masterKey);
  // Modules an owner installs through one process reach the others from the shared folder.
  setInterval(() => void uploads.sync().catch(() => {}), 30_000).unref();
}
if (config.role === "worker") {
  const app = await workerServer(ubyss, config.metricsToken);
  await app.listen({ host: config.host, port: config.port });
  console.log(`Ubyss worker ${ubyss.processes()!.id} is advancing tasks (${config.workerConcurrency ?? 4} at once; health on ${config.host}:${config.port}, database: ${db.kind})`);
  const shutdown = async () => {
    await ubyss.stop();
    await app.close();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
} else {

// SAML (ACC-001): a broken setup stops the server with the reason, rather than a sign-in button that fails.
const samlSettings = await samlFromEnv(process.env, config.publicUrl);
const saml = samlSettings ? new SamlSignIn(samlSettings) : null;

const app = await buildApp({
  ubyss,
  metricsToken: config.metricsToken,
  brand: config.brand,
  embedOrigins: config.embedOrigins,
  embedSecret: config.embedSecret,
  providers: new IdentityProviders(config.providers, config.publicUrl),
  saml,
  publicUrl: config.publicUrl,
  setupCode: config.setupCode,
  webDist: config.webDist,
  logger: true,
  bridge,
  uploads,
  marketplace,
  localModels: local,
  relay: config.relay,
  // Phones reach a Ubyss on this computer only after an owner turns it on in Settings.
  ...(ubyss.plans.edition === "local" ? { remote: new RemoteAccess(ubyss, { file: join(config.dataDir, "remote-access.json"), port: config.remotePort, relayUrl: config.relayUrl, hosts: config.remoteHosts }) } : {}),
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
}

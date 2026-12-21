import { sweepUploads } from "./files";
import { configureFileLinks, FileLinks, sweepLinks } from "./file-links";
import { configureFileStore, sweepTombstones, DEFAULT_WORKSPACE_LIMIT, type BlobStore } from "./file-store";
import { WorkspaceStorage } from "./storage";
import { Search } from "./search";
import { AgentConnects } from "./agent-connects";
import { Feedback } from "./feedback";
import { PasswordResets } from "./password-resets";
import { KEY_SALT } from "./legacy";
import { newId } from "@ubyss/contract";
import { migrate, type Db } from "@ubyss/db";
import { PostgresEngine, type EngineWorker, type ExecutionEngine, type WorkerOptions } from "@ubyss/engine";
import type { UbyssModule } from "@ubyss/module-sdk";
import { Access } from "./access";
import { Channels } from "./channels";
import { Accounts } from "./accounts";
import { Connections } from "./connections";
import { ModelCatalog, type CatalogSource } from "./catalog";
import { bridgeSigningKey, Devices } from "./devices";
import type { Actor } from "./errors";
import { EventBus, OutboxRelay } from "./events";
import { Insights } from "./insights";
import { ModuleRegistry } from "./modules";
import { SecondFactors, type WebAuthnConfig } from "./mfa";
import { Notifier, type NotifierOptions } from "./notifications";
import { Orchestrator, type OrchestratorOptions } from "./orchestrator";
import { OtelExporter, type OtelOptions } from "./otel";
import { Policies } from "./policies";
import { SecretVault } from "./secrets";
import { Variables } from "./variables";
import { CodeTry } from "./code-try";
import { Triggers } from "./triggers";
import { configureCause } from "./cause";
import { hkdfSync } from "node:crypto";
import { OAuthFlows } from "./oauth";
import { DEFAULT_REGISTRY, McpDirectory, Plugins } from "./plugins";
import { Workspaces } from "./workspaces";

export interface UbyssOptions {
  db: Db;
  modules: UbyssModule[];
  /** 32-byte master key that wraps every data key. */
  masterKey: Buffer;
  /** Base fetch for modules (tests pass a fake outside system). */
  fetch?: typeof fetch;
  orchestrator?: OrchestratorOptions;
  /** Verified emails on these domains may join the first org as viewers without an invite. */
  signupDomains?: string[];
  /** Email, push and link settings for notifications (NOTE-003). */
  notifications?: NotifierOptions;
  /** Send finished traces to an OpenTelemetry collector. Off when unset. */
  otel?: OtelOptions;
  /** Relying party for passkeys (ACC-002). Defaults to localhost. */
  webauthn?: WebAuthnConfig;
  /** Where file bytes go (MVP item 10): the server's store (null keeps them in the database) and the default workspace limit. */
  files?: { store?: BlobStore | null; workspaceLimitBytes?: number };
  /** The plugin catalogue: the MCP registry to search (null turns the directory off), and the base URL OAuth sign-ins return to. */
  gmail?: { clientId: string; clientSecret: string };
  plugins?: { registry?: string | null; publicUrl?: string; /** Sign in with ChatGPT: this host's stable, opaque id. */ hostId?: string };
  /** Where the model catalog fetches prices (null turns a list off); `false` turns refreshing off. */
  catalog?: { urls?: Partial<Record<CatalogSource, string | null>> } | false;
}

export interface Ubyss {
  db: Db;
  bus: EventBus;
  relay: OutboxRelay;
  registry: ModuleRegistry;
  engine: ExecutionEngine;
  connections: Connections;
  /** Prices, limits and abilities of models from public lists (COST-008). */
  catalog: ModelCatalog;
  workspaces: Workspaces;
  orchestrator: Orchestrator;
  /** Schedules and webhooks that start tasks. */
  triggers: Triggers;
  /** Chats and email lists linked to workspaces: results out, tasks and answers in. */
  channels: Channels;
  /** What tasks may use: allow, ask first, never. */
  policies: Policies;
  /** Traces, spend and the audit trail. */
  insights: Insights;
  accounts: Accounts;
  access: Access;
  notifier: Notifier;
  /** "Forgot password" links (ACC-007). */
  passwordResets: PasswordResets;
  /** Feedback people send and errors the app and server catch (ACC-008). */
  feedback: Feedback;
  variables: Variables;
  codeTry: CodeTry;
  /** Agents connecting by code, approved by a signed-in person (RFC 8628). */
  agentConnects: AgentConnects;
  mfa: SecondFactors;
  /** Local Bridge devices (SRS 8.8). */
  devices: Devices;
  plugins: Plugins;
  oauth: OAuthFlows;
  /** Tasks and workflows across every workspace the caller can see. */
  search: Search;
  fileLinks: FileLinks;
  storage: WorkspaceStorage;
  /** Make sure an owner org and user exist; returns them. Single-user until accounts land (ACC-001). */
  bootstrapOwner(input?: { email?: string; name?: string; orgName?: string }): Promise<Actor>;
  /** Start the engine worker, the outbox relay and periodic health checks. */
  startBackground(opts?: WorkerOptions & { healthCheckMs?: number }): EngineWorker;
  stop(): Promise<void>;
}

export async function createUbyss(opts: UbyssOptions): Promise<Ubyss> {
  await migrate(opts.db);
  const bus = new EventBus();
  const relay = new OutboxRelay(opts.db, bus);
  const registry = new ModuleRegistry(opts.modules);
  const vault = new SecretVault(opts.masterKey);
  const engine = new PostgresEngine(opts.db);
  const connections = new Connections(opts.db, registry, vault, opts.fetch);
  const catalog = new ModelCatalog(opts.db, { ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.catalog ? opts.catalog : {}) });
  connections.runtime.catalog = catalog;
  await catalog.load().catch(() => {});
  const workspaces = new Workspaces(opts.db);
  const orchestrator = new Orchestrator(opts.db, engine, connections, bus, opts.orchestrator);
  const insights = new Insights(opts.db);
  const publicUrl = opts.notifications?.publicUrl ?? opts.plugins?.publicUrl ?? "http://localhost:8787";
  configureFileLinks({ key: Buffer.from(hkdfSync("sha256", opts.masterKey, KEY_SALT, "file-link-key", 32)), publicUrl });
  const fileLinks = new FileLinks(opts.db);
  configureFileStore({
    server: opts.files?.store ?? null,
    defaultLimit: opts.files?.workspaceLimitBytes ?? DEFAULT_WORKSPACE_LIMIT,
    connection: (orgId, id) => connections.storagePort(orgId, id),
  });
  const storage = new WorkspaceStorage(opts.db, connections);
  configureCause({ key: Buffer.from(hkdfSync("sha256", opts.masterKey, KEY_SALT, "trigger-cause-key", 32)), publicUrl });
  const triggers = new Triggers(opts.db, orchestrator, connections, registry, { publicUrl, masterKey: opts.masterKey });
  const channels = new Channels(opts.db, connections, registry, orchestrator, { publicUrl, masterKey: opts.masterKey });
  const policies = new Policies(opts.db);
  const otel = opts.otel ? new OtelExporter(opts.db, insights, opts.otel) : undefined;
  const mfa = new SecondFactors(opts.db, vault, opts.webauthn ?? { rpId: "localhost", rpName: "Ubyss", origins: ["http://localhost:8787"] });
  const accounts = new Accounts(opts.db, { signupDomains: opts.signupDomains ?? [], mfa });
  const access = new Access();
  const search = new Search(opts.db);
  const devices = new Devices(opts.db, bridgeSigningKey(opts.masterKey));
  const notifier = new Notifier(opts.db, bus, vault, { ...(opts.fetch ? { fetch: opts.fetch } : {}), ...opts.notifications });
  const plugins = new Plugins(opts.db, new McpDirectory(opts.plugins?.registry === undefined ? DEFAULT_REGISTRY : opts.plugins.registry, opts.fetch));
  const oauth = new OAuthFlows(opts.plugins?.publicUrl ?? opts.notifications?.publicUrl ?? "http://localhost:8787", opts.fetch, opts.plugins?.hostId, opts.gmail);
  connections.oauth = oauth;

  let worker: EngineWorker | undefined;
  let healthTimer: NodeJS.Timeout | undefined;
  let uploadsTimer: NodeJS.Timeout | undefined;
  let owner: Actor | undefined;

  return {
    db: opts.db,
    bus,
    relay,
    registry,
    engine,
    connections,
    catalog,
    workspaces,
    orchestrator,
    triggers,
    channels,
    policies,
    insights,
    accounts,
    access,
    notifier,
    passwordResets: new PasswordResets(opts.db, { mailer: opts.notifications?.mailer, publicUrl }),
    feedback: new Feedback(opts.db, { mailer: opts.notifications?.mailer, publicUrl }),
    variables: new Variables(opts.db, vault),
    codeTry: new CodeTry(opts.db),
    agentConnects: new AgentConnects(opts.db, accounts, publicUrl),
    mfa,
    devices,
    plugins,
    oauth,
    search,
    fileLinks,
    storage,

    async bootstrapOwner(input = {}) {
      const [existing] = await opts.db.query<{ org_id: string; user_id: string }>(
        `select org_id, user_id from memberships where role = 'owner' order by org_id limit 1`,
      );
      if (existing) {
        owner = { orgId: existing.org_id, userId: existing.user_id };
        return owner;
      }
      const orgId = newId();
      const userId = newId();
      await opts.db.tx(async (q) => {
        await q.query(`insert into orgs (id, name) values ($1, $2)`, [orgId, input.orgName ?? "My organisation"]);
        await q.query(`insert into users (id, email, name) values ($1, $2, $3)`, [userId, input.email ?? "owner@localhost", input.name ?? "Owner"]);
        await q.query(`insert into memberships (org_id, user_id, role) values ($1, $2, 'owner')`, [orgId, userId]);
      });
      owner = { orgId, userId };
      return owner;
    },

    startBackground(workerOpts = {}) {
      relay.start();
      notifier.start();
      channels.start(bus);
      otel?.start();
      // Schedules, kept events and sources that poll. Each schedule moves its own clock before it starts anything.
      triggers.start();
      if (opts.catalog !== false) catalog.start();
      if (opts.plugins?.registry) plugins.sync.start();
      worker = engine.startWorker(orchestrator.advance, workerOpts);
      const every = workerOpts.healthCheckMs ?? 10 * 60_000;
      if (every > 0) {
        healthTimer = setInterval(() => {
          if (owner) void connections.checkAll(owner).catch(() => {});
        }, every);
      }
      // Uploads no task claimed within a day go, once an hour.
      const sweep = () => {
        void sweepUploads(opts.db).catch(() => {});
        void sweepLinks(opts.db).catch(() => {});
        void sweepTombstones(opts.db).catch(() => {});
      };
      sweep();
      uploadsTimer = setInterval(sweep, 60 * 60_000);
      uploadsTimer.unref?.();
      return worker;
    },

    async stop() {
      clearInterval(healthTimer);
      clearInterval(uploadsTimer);
      catalog.stop();
      await plugins.sync.stop();
      await triggers.stop();
      await worker?.stop();
      otel?.stop();
      await notifier.stop();
      await channels.stop();
      await relay.stop();
    },
  };
}

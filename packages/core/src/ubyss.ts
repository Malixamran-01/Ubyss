import { Plans, parseEdition } from "./plans";
import { UbyssError } from "./errors";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EditorAssistant } from "./assistant";
import { McpTools } from "./mcp";
import { Asks } from "./asks";
import { Chats } from "./chats";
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
import { FieldOptions } from "./field-options";
import { StepSettings } from "./step-settings";
import { CodeTry } from "./code-try";
import { Triggers } from "./triggers";
import { configureCause } from "./cause";
import { hkdfSync } from "node:crypto";
import { OAuthFlows } from "./oauth";
import { DEFAULT_REGISTRY, McpDirectory, Plugins } from "./plugins";
import { Workspaces } from "./workspaces";
import { Evals } from "./evals";
import { Starters, type StarterConfig } from "./starter";
import { Credentials } from "./credentials";
import { Lease, Leadership, ProcessRegistry, prometheusMetrics, Retention, RunLimits, TaskTypeInsights, type ServerRole } from "./production";
import { LogStreams, type LogStreamOptions } from "./log-streams";
import { SecretStores } from "./secret-stores";
import { SecurityCheck, type InstanceFacts } from "./security-check";
import { GitSync } from "./git-sync";

export interface UbyssOptions {
  registration?: import("./registration").RegistrationOptions;
  edition?: import("@ubyss/contract").Edition;
  db: Db;
  modules: UbyssModule[];
  /** 32-byte master key that wraps every data key. */
  masterKey: Buffer;
  /**
   * Which private addresses connections may reach (UBYSS_PRIVATE_EGRESS): "all", or only these hosts. Defaults to
   * "all" on a server you run yourself and to none in the cloud edition; cloud metadata is always refused.
   */
  egress?: { privateHosts: "all" | string[] };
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
  files?: { store?: BlobStore | null; disk?: BlobStore; workspaceLimitBytes?: number };
  /** The plugin catalogue: the MCP registry to search (null turns the directory off), and the base URL OAuth sign-ins return to. */
  gmail?: { clientId: string; clientSecret: string };
  plugins?: { registry?: string | null; publicUrl?: string; /** Sign in with ChatGPT: this host's stable, opaque id. */ hostId?: string };
  /** Where the model catalog fetches prices (null turns a list off); `false` turns refreshing off. */
  catalog?: { urls?: Partial<Record<CatalogSource, string | null>> } | false;
  /** Starter connections the server keeps in every organisation, and the allowance on them (MVP item 40). */
  starter?: StarterConfig;
  /** Phase 7: the server's default retention in days, and where log streams may send. */
  production?: { retentionDays?: number | null; logStreams?: LogStreamOptions };
  /** Phase 8: private hosts outside secret stores may be on, and how often their values are read again. */
  admin?: { secretStores?: { privateHosts?: string[]; refreshSeconds?: number }; instance?: InstanceFacts; gitDir?: string; allowFileRemotes?: boolean };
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
  plans: Plans;
  accounts: Accounts;
  access: Access;
  notifier: Notifier;
  /** "Forgot password" links (ACC-007). */
  passwordResets: PasswordResets;
  /** Feedback people send and errors the app and server catch (ACC-008). */
  feedback: Feedback;
  variables: Variables;
  codeTry: CodeTry;
  /** Choices for select fields that read them from an API. */
  fieldOptions: FieldOptions;
  /** Settings a task can change for one run, found from the tools its steps call. */
  stepSettings: StepSettings;
  /** The editor assistant: drafts task types and explains failed steps (MVP item 26). */
  assistant: EditorAssistant;
  /** Task types as MCP tools, at /v1/mcp (MVP item 33). */
  mcp: McpTools;
  /** Questions from ask steps and their reply links (MVP item 31). */
  asks: Asks;
  /** Embedded chats' conversations (MVP item 30). */
  chats: Chats;
  /** Datasets, scored runs and their comparison (MVP item 39). */
  evals: Evals;
  /** Starter connections and each organisation's allowance (MVP item 40). */
  starters: Starters;
  /** Saved credentials connections use by reference. */
  credentials: Credentials;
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
  /** The organisation's limit on tasks running at once (MVP item 43). */
  runLimits: RunLimits;
  /** Removes the contents of finished tasks their task type no longer keeps (MVP item 44). */
  retention: Retention;
  /** Runs, failures, run time and time saved per task type (MVP item 45). */
  taskInsights: TaskTypeInsights;
  /** Audit events and task outcomes sent to webhooks, syslog and Sentry (MVP item 46). */
  logStreams: LogStreams;
  secretStores: SecretStores;
  securityCheck: SecurityCheck;
  git: GitSync;
  /**
   * Start background work. role "all" (one process) does everything; "api" serves and advances nothing;
   * "worker" advances tasks, and one worker at a time runs the loops that must run once (MVP item 42).
   */
  startBackground(opts?: WorkerOptions & { healthCheckMs?: number; role?: ServerRole; processUrl?: string }): EngineWorker;
  /** This process's role, once started. */
  role(): ServerRole;
  /** The processes serving this Ubyss, once started. */
  processes(): ProcessRegistry | null;
  /** The Prometheus text for /metrics (MVP item 46). */
  metrics(): Promise<string>;
  stop(): Promise<void>;
}

export async function createUbyss(opts: UbyssOptions): Promise<Ubyss> {
  const plans = new Plans(opts.db, parseEdition(opts.edition));
  await migrate(opts.db);
  await plans.initialize();
  const bus = new EventBus();
  const relay = new OutboxRelay(opts.db, bus);
  const registry = new ModuleRegistry(opts.modules);
  const vault = new SecretVault(opts.masterKey);
  const engine = new PostgresEngine(opts.db);
  const connections = new Connections(opts.db, registry, vault, opts.fetch);
  // Tests that pass their own fetch fake the outside world, so addresses are only checked for the real one.
  if (opts.egress || !opts.fetch) connections.egress = { privateHosts: opts.egress?.privateHosts ?? (plans.edition === "cloud" ? [] : "all") };
  // Saved credentials: connections point at them, and a rotated one rebuilds every connection that uses it.
  const credentials = new Credentials(opts.db, vault, registry, (ids) => ids.forEach((id) => connections.runtime.evict(id)));
  connections.credentials = credentials;
  // Outside secret stores (MVP item 47): values are read when a connection is built and again every few minutes.
  const secretStores = new SecretStores(opts.db, vault, { ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.admin?.secretStores ?? {}) });
  connections.secretStores = secretStores;
  credentials.secretStores = secretStores;
  let secretsTimer: NodeJS.Timeout | undefined;
  const catalog = new ModelCatalog(opts.db, { ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.catalog ? opts.catalog : {}) });
  connections.runtime.catalog = catalog;
  await catalog.load().catch(() => {});
  const workspaces = new Workspaces(opts.db);
  workspaces.connections = connections;
  // Git environments (MVP item 48): a read-only instance takes task type changes from Git only.
  const git = new GitSync(opts.db, vault, workspaces, { dir: opts.admin?.gitDir ?? join(tmpdir(), "ubyss-git"), ...(opts.admin?.allowFileRemotes ? { allowFileRemotes: true } : {}) });
  workspaces.editGuard = async (actor) => {
    if (!(actor as { gitPull?: boolean }).gitPull && (await git.readOnly(actor.orgId)))
      throw new UbyssError(403, "Changes come from Git here", "This instance takes task types from Git only. Change them in your development instance and push.");
  };
  const orchestrator = new Orchestrator(opts.db, engine, connections, bus, { ...opts.orchestrator, edition: plans.edition });
  const insights = new Insights(opts.db);
  const publicUrl = opts.notifications?.publicUrl ?? opts.plugins?.publicUrl ?? "http://localhost:8787";
  configureFileLinks({ key: Buffer.from(hkdfSync("sha256", opts.masterKey, KEY_SALT, "file-link-key", 32)), publicUrl });
  const fileLinks = new FileLinks(opts.db, plans);
  configureFileStore({
    server: opts.files?.store ?? null,
    disk: opts.files?.disk,
    defaultLimit: opts.files?.workspaceLimitBytes ?? DEFAULT_WORKSPACE_LIMIT,
    connection: (orgId, id, tx) => connections.storagePort(orgId, id, tx),
  });
  const storage = new WorkspaceStorage(opts.db, connections);
  configureCause({ key: Buffer.from(hkdfSync("sha256", opts.masterKey, KEY_SALT, "trigger-cause-key", 32)), publicUrl });
  const triggers = new Triggers(opts.db, orchestrator, connections, registry, { publicUrl, masterKey: opts.masterKey });
  const channels = new Channels(opts.db, connections, registry, orchestrator, { publicUrl, masterKey: opts.masterKey });
  const policies = new Policies(opts.db);
  const stepSettings = new StepSettings(opts.db, connections, policies);
  orchestrator.stepSettings = stepSettings;
  const otel = opts.otel ? new OtelExporter(opts.db, insights, opts.otel) : undefined;
  const mfa = new SecondFactors(opts.db, vault, opts.webauthn ?? { rpId: "localhost", rpName: "Ubyss", origins: ["http://localhost:8787"] });
  const accounts = new Accounts(opts.db, { plans, registration: opts.registration, mailer: opts.notifications?.mailer, signupDomains: opts.signupDomains ?? [], mfa });
  await accounts.registration.initialize();
  const access = new Access();
  const search = new Search(opts.db);
  const devices = new Devices(opts.db, bridgeSigningKey(opts.masterKey));
  const notifier = new Notifier(opts.db, bus, vault, { ...(opts.fetch ? { fetch: opts.fetch } : {}), ...opts.notifications });
  const assistant = new EditorAssistant(opts.db, connections, policies, workspaces);
  const evals = new Evals(opts.db, orchestrator, connections);
  const starters = new Starters(opts.db, connections, opts.starter);
  const asks = new Asks(opts.db, opts.masterKey, publicUrl, () => opts.notifications?.mailer, (stepId, output) => orchestrator.answerAsk(stepId, output));
  orchestrator.asker = asks;
  channels.onEvent = (orgId, connectionId, event) => triggers.fromChannel(orgId, connectionId, event);
  const plugins = new Plugins(opts.db, new McpDirectory(opts.plugins?.registry === undefined ? DEFAULT_REGISTRY : opts.plugins.registry, opts.fetch));
  const oauth = new OAuthFlows(opts.plugins?.publicUrl ?? opts.notifications?.publicUrl ?? "http://localhost:8787", opts.fetch, opts.plugins?.hostId, opts.gmail);
  connections.oauth = oauth;

  let worker: EngineWorker | undefined;
  let processes: ProcessRegistry | null = null;
  let leadership: Leadership | undefined;
  let stopLeading: (() => Promise<void>) | undefined;
  let heldTimer: NodeJS.Timeout | undefined;
  let retentionTimer: NodeJS.Timeout | undefined;
  let streamsTimer: NodeJS.Timeout | undefined;
  const runLimits = new RunLimits(opts.db);
  const retention = new Retention(opts.db, opts.production?.retentionDays ?? null);
  const taskInsights = new TaskTypeInsights(opts.db);
  const logStreams = new LogStreams(opts.db, vault, { ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.production?.logStreams ?? {}) });
  let healthTimer: NodeJS.Timeout | undefined;
  let stopSystemEvents: (() => void) | undefined;
  let uploadsTimer: NodeJS.Timeout | undefined;
  let evalsTimer: NodeJS.Timeout | undefined;
  let startersTimer: NodeJS.Timeout | undefined;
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
    plans,
    accounts,
    access,
    notifier,
    passwordResets: new PasswordResets(opts.db, { mailer: opts.notifications?.mailer, publicUrl }),
    feedback: new Feedback(opts.db, { mailer: opts.notifications?.mailer, publicUrl }),
    variables: new Variables(opts.db, vault),
    codeTry: new CodeTry(opts.db),
    fieldOptions: new FieldOptions(opts.db, connections, policies),
    stepSettings,
    assistant,
    chats: new Chats(opts.db, triggers, assistant),
    evals,
    starters,
    credentials,
    mcp: new McpTools(opts.db, orchestrator, "0.1.0"),
    asks,
    agentConnects: new AgentConnects(opts.db, accounts, publicUrl),
    mfa,
    devices,
    plugins,
    oauth,
    search,
    fileLinks,
    storage,
    runLimits,
    retention,
    taskInsights,
    logStreams,
    secretStores,
    securityCheck: new SecurityCheck(opts.db, opts.admin?.instance ?? {}),
    git,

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
        await plans.provision(q, orgId);
        await q.query(`insert into users (id, email, name) values ($1, $2, $3)`, [userId, input.email ?? "owner@localhost", input.name ?? "Owner"]);
        await q.query(`insert into memberships (org_id, user_id, role) values ($1, $2, 'owner')`, [orgId, userId]);
      });
      owner = { orgId, userId };
      return owner;
    },

    startBackground(workerOpts = {}) {
      const role = workerOpts.role ?? "all";
      // Realtime events reach the browsers connected to this process, so every process relays them.
      relay.start();
      // Each process keeps its own copy of values read from secret stores, so each reads them again.
      secretsTimer = setInterval(() => void secretStores.refresh().catch((err) => console.error("[secret stores] refresh failed", err)), 60_000);
      secretsTimer.unref?.();
      processes = new ProcessRegistry(opts.db, role, workerOpts.processUrl ?? null, workerOpts.workerId);
      void processes.start();
      // An API process serves people and agents and advances no task: workers do (MVP item 42).
      if (role !== "api") {
        notifier.start();
        worker = engine.startWorker(orchestrator.advance, { ...workerOpts, workerId: processes.id });
      }
      const every = workerOpts.healthCheckMs ?? 10 * 60_000;
      // Loops that must run once across every process. A single process runs them itself; split up, the worker
      // holding the "background" lease does, and another takes over within half a minute if it stops.
      const lead = () => {
        channels.start(bus);
        otel?.start();
        // Schedules, kept events and sources that poll. Each schedule moves its own clock before it starts anything.
        triggers.start();
        // Ubyss as an event source: failed tasks, publishes, and this start (MVP item 34).
        stopSystemEvents = triggers.listen(bus);
        void triggers.started().catch(() => {});
        if (opts.catalog !== false) catalog.start();
        if (opts.plugins?.registry) plugins.sync.start();
        if (every > 0) {
          healthTimer = setInterval(() => {
            if (owner) void connections.checkAll(owner).catch(() => {});
          }, every);
        }
        // Drain external deletions every minute, independently of hourly retention.
        let cleaning=false;
        const clean=()=>{
          if(cleaning)return;
          cleaning=true;
          void sweepTombstones(opts.db).catch(err=>console.error("File cleanup failed",err)).finally(()=>{cleaning=false;});
        };
        let nextRetention=0;
        const sweep = () => {
          clean();
          if(Date.now()<nextRetention)return;
          nextRetention=Date.now()+3600000;
          void sweepUploads(opts.db).catch(() => {});
          void sweepLinks(opts.db).catch(() => {});

        };
        sweep();
        uploadsTimer = setInterval(sweep, 60_000);
        uploadsTimer.unref?.();
        // Evaluation rows are scored as their tasks end.
        evalsTimer = setInterval(() => void evals.tick().catch(() => {}), 15_000);
        evalsTimer.unref?.();
        // Starter connections: made in every organisation now, then kept in step (a rotated key, a new organisation).
        void starters.ensureAll().catch(() => {});
        startersTimer = setInterval(() => void starters.ensureAll().catch(() => {}), 10 * 60_000);
        startersTimer.unref?.();
        // Tasks held behind a limit start as places free (MVP item 43).
        heldTimer = setInterval(() => void orchestrator.releaseHeld().catch((err) => console.error("[limits] could not release held tasks", err)), 2_000);
        heldTimer.unref?.();
        // Run-data retention (MVP item 44), once a minute.
        retentionTimer = setInterval(() => void retention.sweep().catch((err) => console.error("[retention] sweep failed", err)), 60_000);
        retentionTimer.unref?.();
        // Log streams (MVP item 46). Each stream is leased, so this is safe anywhere; it runs here to stay quiet elsewhere.
        streamsTimer = setInterval(() => void logStreams.tick().catch((err) => console.error("[log streams] delivery failed", err)), 5_000);
        streamsTimer.unref?.();
      };
      const unlead = async () => {
        clearInterval(healthTimer);
        clearInterval(uploadsTimer);
        clearInterval(evalsTimer);
        clearInterval(startersTimer);
        clearInterval(heldTimer);
        clearInterval(retentionTimer);
        clearInterval(streamsTimer);
        catalog.stop();
        await plugins.sync.stop();
        stopSystemEvents?.();
        stopSystemEvents = undefined;
        await triggers.stop();
        otel?.stop();
        await channels.stop();
      };
      if (role === "all") {
        lead();
        stopLeading = unlead;
      } else if (role === "worker") {
        leadership = new Leadership(new Lease(opts.db, "background", processes.id), lead, unlead);
        leadership.run();
      }
      return (
        worker ?? {
          tick: async () => false,
          drain: async () => 0,
          stop: async () => {},
          inflight: () => 0,
        }
      );
    },

    role: () => processes?.role ?? "all",
    processes: () => processes,
    async metrics() {
      return prometheusMetrics(opts.db, { role: processes?.role ?? "all", processId: processes?.id ?? "local", inflight: worker?.inflight() ?? 0 });
    },

    async stop() {
      clearInterval(secretsTimer);
      if (leadership) await leadership.end();
      else await stopLeading?.();
      await worker?.stop();
      await notifier.stop();
      await relay.stop();
      await processes?.stop();
    },
  };
}

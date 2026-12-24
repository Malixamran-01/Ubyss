import { codeStepSchema, deciderSchema, inputFieldSchema, PLUGIN_CATEGORIES, VARIABLE_KEY, variableInputSchema, type PluginCategory, type WorkspaceDetailDto } from "@ubyss/contract";
import { changeLibrary, libraryState } from "@ubyss/core";
import { credentialInputSchema, credentialPatchSchema, fetchPublic, listCollections, galleryFile, galleryList, UbyssError, LINK_EXPIRY, Logos, MAX_FILE_BYTES, parseListCursor, readFile, saveUpload, workspaceOfFile, type Ubyss, type LogoKind, runSettingsSchema } from "@ubyss/core";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { param, principal, RateLimiter, workspaceOfApproval, workspaceOfTask } from "../auth/guard";
import { isFirstRead, sendFile } from "./send-file";

const uuid = z.string().uuid();
/** One page of a newest-first list: how many, and the cursor of the last item already shown. */
const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  before: z.string().max(80).optional().transform((v, ctx) => {
    if (v === undefined) return undefined;
    const c = parseListCursor(v);
    if (!c) ctx.addIssue({ code: "custom", message: "before is not a list cursor" });
    return c;
  }),
});
const brief = z.record(z.string(), z.string());

/** A budget plan to start a task with (COST-008): a ceiling, and steps moved to another model or effort. */
const taskPlan = z.object({
  budgetUsd: z.number().positive().max(1_000_000).optional(),
  steps: z
    .record(
      z.string().max(60),
      z.object({ connectionId: z.string().uuid(), model: z.string().min(1).max(200), effort: z.enum(["low", "medium", "high", "xhigh", "max"]).nullable().optional() }),
    )
    .optional(),
});

const schemas = {
  connectionCreate: z.object({
    moduleId: z.string(),
    name: z.string().min(1).max(120),
    values: z.record(z.string(), z.unknown()).default({}),
    spendLimitUsd: z.number().positive().nullable().optional(),
    pluginId: z.string().max(200).nullable().optional(),
  }),
  pluginQuery: z.object({
    q: z.string().max(120).optional(),
    category: z.enum(PLUGIN_CATEGORIES.map((c) => c.id) as [PluginCategory, ...PluginCategory[]]).optional(),
    source: z.enum(["featured", "custom", "directory", "all", "free"]).optional(),
    cursor: z.string().max(400).optional(),
  }),
  customPlugin: z.object({
    name: z.string().min(1).max(80),
    description: z.string().max(400).optional(),
    category: z.enum(PLUGIN_CATEGORIES.map((c) => c.id) as [PluginCategory, ...PluginCategory[]]),
    kind: z.enum(["mcp", "api"]),
    url: z.string().url().max(2000),
    auth: z.enum(["oauth", "key", "none"]),
    authType: z.enum(["bearer", "header", "basic", "query"]).optional(),
    authName: z.string().max(80).optional(),
    openapiUrl: z.string().url().max(2000).optional(),
    website: z.string().url().max(2000).optional(),
  }),
  connectionUpdate: z.object({
    callsPerMinute: z.number().int().min(1).max(60000).nullable().optional(),
    name: z.string().min(1).max(120).optional(),
    values: z.record(z.string(), z.unknown()).optional(),
    spendLimitUsd: z.number().positive().nullable().optional(),
  }),
  workspaceCreate: z.object({
    avatar: z.string().max(400000).optional(),
    // Exactly one of these; the service checks.
    templateKey: z.string().optional(),
    answers: z.record(z.string(), z.unknown()).optional(),
    blank: z.boolean().optional(),
    package: z.unknown().optional(),
    name: z.string().max(120).optional(),
    private: z.boolean().optional(),
    defaultNode: z.object({ connectionId: uuid.nullable(), model: z.string().nullable() }).optional(),
  }),
  roleAssign: z.object({
    connectionId: uuid.nullable(),
    model: z.string().min(1).nullable(),
    effort: z.enum(["low", "medium", "high", "xhigh", "max"]).nullable().optional(),
  }),
  budget: z.object({ plannerEnabled: z.boolean().optional(), taskUsd: z.number().positive().optional(), monthUsd: z.number().positive().optional() }),
  rename: z.object({ avatar: z.string().max(400000).optional(), name: z.string().max(80).optional(), description: z.string().max(400).optional() }),
  // The service validates the workflow itself, with messages that name the step.
  taskType: z.object({
    key: z.string().max(60),
    name: z.string().min(1).max(120),
    description: z.string().max(2_000).optional(),
    inputFields: z.array(z.unknown()).max(50),
    workflow: z.unknown(),
  }),
  roleCreate: z.object({
    key: z.string().max(40).optional(),
    name: z.string().min(1).max(120),
    description: z.string().max(2_000).optional(),
    instructions: z.string().max(50_000).optional(),
    port: z.enum(["model@1", "tool@1", "agent@1", "workflow@1", "knowledge@1"]),
  }),
  roleUpdate: z.object({
    name: z.string().min(1).max(120).optional(),
    description: z.string().max(2_000).optional(),
    instructions: z.string().max(50_000).optional(),
  }),
  taskStart: z.object({
    taskTypeId: uuid,
    brief,
    plan: z.lazy(() => taskPlan).optional(),
    settings: z.record(z.string().max(60), z.record(z.string().max(100), z.string().max(2_000))).optional(),
  }),
  estimate: z.object({ taskTypeId: uuid, brief: brief.default({}) }),
  plan: z.object({
    taskTypeId: uuid,
    brief: brief.default({}),
    budgetUsd: z.number().positive().max(1_000_000).nullable().optional(),
    effort: z.enum(["low", "medium", "high", "xhigh", "max"]).nullable().optional(),
    keep: z.array(z.string().max(60)).max(200).optional(),
  }),
  decision: z.object({ decision: z.enum(["approve", "reject", "changes"]), note: z.string().max(10_000).optional() }),
};

/** Idempotency-Key support for POSTs that start work (SRS 8.5). In memory: one instance per Lite install. */
class IdempotencyCache {
  private readonly entries = new Map<string, { at: number; body: unknown }>();
  get(key: string) {
    const hit = this.entries.get(key);
    if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
    this.entries.delete(key);
    return undefined;
  }
  set(key: string, body: unknown) {
    this.entries.set(key, { at: Date.now(), body });
    if (this.entries.size > 5_000) this.entries.delete(this.entries.keys().next().value!);
  }
}

/** Catalog, connections, workspaces, tasks, approvals and the inbox. */
/** The page the sign-in window lands on: it tells the app and closes, or links back when it was not a pop-up. */
function callbackPage(result: { ok: boolean; id: string | null; message: string }): string {
  const data = JSON.stringify({ type: "ubyss-oauth", ...result }).replace(/</g, "\u003c");
  const text = result.message.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${result.ok ? "Signed in" : "Sign-in failed"}</title><meta name="color-scheme" content="dark light">
<style>body{font:14px/1.5 system-ui,sans-serif;background:#0b0b0c;color:#ededed;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:420px;padding:24px}a{color:#9db4f0}</style></head>
<body><main><p>${text}</p><p><a href="/connections">Back to connections</a></p></main>
<script>try{if(window.opener){window.opener.postMessage(${data},"*");window.close()}}catch(e){}</script></body></html>`;
}

export function workRoutes(app: FastifyInstance, ubyss: Ubyss) {
  const connRead0 = { config: { guard: { auth: "user" as const, perm: "connection:read" as const } } };
  const connManage0 = { config: { guard: { auth: "user" as const, perm: "connection:manage" as const } } };
  const idempotency = new IdempotencyCache();
  const idParam = (req: FastifyRequest) => uuid.parse(param("id")(req));
  const wsParam = idParam;
  const evalParam = (req: FastifyRequest) => uuid.parse(param("evalId")(req));
  const taskWs = workspaceOfTask();
  const approvalWs = workspaceOfApproval();

  const startWork = async <T>(req: FastifyRequest, reply: FastifyReply, run: () => Promise<T>) => {
    const key = req.headers["idempotency-key"];
    const cacheKey = typeof key === "string" && key ? `${principal(req).userId}:${req.url}:${key}` : null;
    const hit = cacheKey ? idempotency.get(cacheKey) : undefined;
    if (hit) return reply.code(201).send(hit.body);
    const body = await run();
    if (cacheKey) idempotency.set(cacheKey, body);
    return reply.code(201).send(body);
  };

  // ----------------------------------------------------------------- catalog
  app.get("/v1/modules", { config: { guard: { auth: "user" } } }, async () => ubyss.registry.list());
  app.get("/v1/templates", { config: { guard: { auth: "user" } } }, async () => ubyss.workspaces.templates());

  // ------------------------------------------------------------ plugins
  // The catalogue: featured services and your organisation's own, and the MCP registry searched live.
  app.get("/v1/plugins", connRead0, async (req) => {
    const query = schemas.pluginQuery.parse(req.query);
    return ubyss.plugins.list(principal(req), query);
  });
  app.get("/v1/plugins/resolve", connRead0, async req => ubyss.plugins.sync.resolve(z.object({id:z.string().max(200)}).parse(req.query).id,principal(req).orgId));
  app.post("/v1/plugins/review", { config: { guard: { auth: "user", perm: "org:manage" } } }, async (req,reply) => {
    const body=z.object({id:z.string().max(200),proposal:z.record(z.string(),z.unknown())}).parse(req.body);
    await ubyss.plugins.review(principal(req),body.id,body.proposal);
    return reply.code(204).send();
  });
  // App logos, fetched once and kept: browsers load them from here, never from third parties.
  // Public, as images are; the paths name only public sites and fixed hosts (see Logos).
  const logos = new Logos();
  app.get("/v1/logos/:kind/:value", { config: { guard: { auth: "public" as const } } }, async (req, reply) => {
    const { kind, value } = req.params as { kind: string; value: string };
    if (kind !== "site" && kind !== "github" && kind !== "icon") return reply.code(404).send();
    const logo = await logos.get(kind as LogoKind, value.slice(0, 2048));
    if (!logo) return reply.code(404).header("cache-control", "public, max-age=3600").send();
    return reply
      .header("content-type", logo.type)
      .header("cache-control", "public, max-age=604800, immutable")
      .header("x-content-type-options", "nosniff")
      // An SVG opened on its own must not run anything.
      .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .send(logo.body);
  });
  app.get("/v1/plugins/meta", connRead0, async () => ({ directory: ubyss.plugins.directory.enabled, redirectUri: ubyss.oauth.redirectUri, gmail: ubyss.oauth.gmailEnabled, speechHost: ubyss.registry.has("ubyss/speech-self-hosted") ? ubyss.registry.get("ubyss/speech-self-hosted").manifest.permissions.egress[0] : undefined, chatgptPlan: !!ubyss.oauth.loopback }));
  app.post("/v1/plugins", connManage0, async (req, reply) => reply.code(201).send(await ubyss.plugins.addCustom(principal(req), schemas.customPlugin.parse(req.body))));
  app.delete("/v1/plugins/:id", connManage0, async (req, reply) => {
    await ubyss.plugins.removeCustom(principal(req), (req.params as { id: string }).id);
    return reply.code(204).send();
  });

  // OAuth sign-in for a connection: the app opens the address in a window; the service sends the person back here.
  app.post("/v1/connections/:id/oauth", connManage0, async (req) => {
    const actor = principal(req);
    const id = idParam(req);
    return ubyss.oauth.start(actor, id, await ubyss.connections.oauthTarget(actor, id));
  });
  app.get("/v1/oauth/callback", { config: { guard: { auth: "public" as const } } }, async (req, reply) => {
    const q = req.query as { state?: string; code?: string; error?: string; error_description?: string; client_id?: string };
    let result: { ok: boolean; id: string | null; message: string };
    try {
      if (q.error === "access_denied") throw new Error("Sign-in was cancelled, so nothing changed.");
      if (q.error) throw new Error(q.error_description || q.error);
      if (!q.state || !q.code) throw new Error("The service did not send a sign-in code.");
      const done = await ubyss.oauth.finish(q.state, q.code, q.client_id);
      const target = await ubyss.connections.oauthTarget(done.actor, done.connectionId);
      await ubyss.connections.writeSecrets(done.actor, done.connectionId, done.secrets, target.moduleId === "ubyss/mcp" ? { auth: "oauth" } : {});
      const test = await ubyss.connections.test(done.actor, done.connectionId);
      result = { ok: true, id: done.connectionId, message: test.ok ? "Signed in. The connection works." : `Signed in, but the test failed: ${test.detail}` };
    } catch (err) {
      const e = err as { detail?: string; message?: string };
      result = { ok: false, id: null, message: e.detail || e.message || "Sign-in failed." };
    }
    return reply.type("text/html; charset=utf-8").header("cache-control", "no-store").send(callbackPage(result));
  });

  // ------------------------------------------------------------- connections
  const connRead = { config: { guard: { auth: "user" as const, perm: "connection:read" as const } } };
  const connManage = { config: { guard: { auth: "user" as const, perm: "connection:manage" as const } } };
  app.get("/v1/connections", connRead, async (req) => {
    await ubyss.starters.ensure(principal(req).orgId).catch(() => {});
    return ubyss.connections.list(principal(req));
  });
  // Saved credentials of the organisation: names, kinds, where they may be sent and which connections use them. Never their values.
  app.get("/v1/credentials", connRead, async (req) => ubyss.credentials.list(principal(req)));
  // Save a credential: { name, kind: key|basic|header|oauth-app, service?, values, allowedHosts? }. Secret parts are encrypted.
  app.post("/v1/credentials", connManage, async (req, reply) => reply.code(201).send(await ubyss.credentials.create(principal(req), credentialInputSchema.parse(req.body))));
  // One saved credential, without its secret values.
  app.get("/v1/credentials/:id", connRead, async (req) => ubyss.credentials.get(principal(req), idParam(req)));
  // Rename, rotate (only the parts given change) or limit where a credential may be sent. Connections using it pick it up at once.
  app.patch("/v1/credentials/:id", connManage, async (req) => ubyss.credentials.update(principal(req), idParam(req), credentialPatchSchema.parse(req.body)));
  // Delete a saved credential. Refused while a connection uses it.
  app.delete("/v1/credentials/:id", connManage, async (req, reply) => {
    await ubyss.credentials.remove(principal(req), idParam(req));
    return reply.code(204).send();
  });
  // The organisation's starter allowance: what it may spend on the server's starter connections, and what is left.
  app.get("/v1/starter", connRead, async (req) => (await ubyss.starters.allowance(principal(req).orgId)) ?? { allowanceUsd: 0, spentUsd: 0, leftUsd: 0 });
  app.post("/v1/connections", connManage, async (req, reply) => reply.code(201).send(await ubyss.connections.create(principal(req), schemas.connectionCreate.parse(req.body))));
  app.get("/v1/connections/:id", connRead, async (req) => ubyss.connections.get(principal(req), idParam(req)));
  app.patch("/v1/connections/:id", connManage, async (req) => ubyss.connections.update(principal(req), idParam(req), schemas.connectionUpdate.parse(req.body)));
  app.delete("/v1/connections/:id", connManage, async (req, reply) => {
    await ubyss.connections.remove(principal(req), idParam(req));
    return reply.code(204).send();
  });
  app.post("/v1/connections/:id/test", connManage, async (req) => ubyss.connections.test(principal(req), idParam(req)));
  app.post("/v1/connections/:id/disable", connManage, async (req) => ubyss.connections.setDisabled(principal(req), idParam(req), true));
  app.post("/v1/connections/:id/enable", connManage, async (req) => ubyss.connections.setDisabled(principal(req), idParam(req), false));
  app.get("/v1/connections/:id/models", connRead, async (req) => ubyss.connections.models(principal(req), idParam(req)));
  app.get("/v1/connections/:id/tools", connRead, async (req) => ubyss.connections.tools(principal(req), idParam(req)));
  // Live choices for a tool's typed field, given the values chosen so far: { field, values }.
  app.post("/v1/connections/:id/tools/:tool/options", connRead, async (req) => {
    const body = z.object({ field: z.string().min(1).max(100), values: z.record(z.string(), z.string().max(2_000)).default({}) }).parse(req.body ?? {});
    return ubyss.connections.toolOptions(principal(req), idParam(req), param("tool")(req)!, body.field, body.values);
  });
  app.get("/v1/connections/:id/skills", connRead, async (req) => ubyss.connections.skills(principal(req), idParam(req)));
  app.get("/v1/connections/:id/sources", connRead, async (req) => ubyss.connections.sources(principal(req), idParam(req)));
  app.get("/v1/connections/:id/workflows", connRead, async (req) => ubyss.connections.workflows(principal(req), idParam(req)));

  // -------------------------------------------------------------- workspaces
  const inWs = (perm: "workspace:read" | "workspace:edit" | "task:run") => ({ config: { guard: { auth: "user" as const, perm, workspace: wsParam } } });
  // The vector collections of a workspace, with how many documents and chunks each holds.
  app.get("/v1/workspaces/:id/collections", inWs("workspace:read"), async (req) => listCollections(ubyss.db, wsParam(req)));
  // Evaluation datasets of a workspace, or of one task type (?taskType=<id>), each with its latest run.
  app.get("/v1/workspaces/:id/evals", inWs("workspace:read"), async (req) => {
    const tt = (req.query as { taskType?: string }).taskType;
    return ubyss.evals.list(principal(req), wsParam(req), tt && /^[0-9a-f-]{36}$/i.test(tt) ? tt : undefined);
  });
  // Create an evaluation dataset: { taskTypeId, name, scorer, rows: [{ brief, expected }] }.
  app.post("/v1/workspaces/:id/evals", inWs("workspace:edit"), async (req, reply) => reply.code(201).send(await ubyss.evals.save(principal(req), wsParam(req), null, req.body)));
  // One evaluation dataset with its rows.
  app.get("/v1/workspaces/:id/evals/:evalId", inWs("workspace:read"), async (req) => ubyss.evals.get(principal(req), wsParam(req), evalParam(req)));
  // Replace an evaluation dataset's name, scorer and rows.
  app.put("/v1/workspaces/:id/evals/:evalId", inWs("workspace:edit"), async (req) => ubyss.evals.save(principal(req), wsParam(req), evalParam(req), req.body));
  // Delete an evaluation dataset and its runs.
  app.delete("/v1/workspaces/:id/evals/:evalId", inWs("workspace:edit"), async (req, reply) => {
    await ubyss.evals.remove(principal(req), wsParam(req), evalParam(req));
    return reply.code(204).send();
  });
  // Run every row of a dataset as a task: { target: "saved" | "draft" }. Rows are scored as their tasks end.
  app.post("/v1/workspaces/:id/evals/:evalId/runs", inWs("task:run"), async (req, reply) => {
    const target = (req.body as { target?: string } | null)?.target === "draft" ? "draft" : "saved";
    return reply.code(201).send(await ubyss.evals.start(principal(req), wsParam(req), evalParam(req), target));
  });
  // The latest runs of a dataset, with each row's score, newest first.
  app.get("/v1/workspaces/:id/evals/:evalId/runs", inWs("workspace:read"), async (req) => ubyss.evals.runs(principal(req), wsParam(req), evalParam(req)));
  app.get("/v1/workspaces", { config: { guard: { auth: "user", perm: "workspace:read" } } }, async (req) => ubyss.workspaces.list(principal(req)));
  app.post("/v1/workspaces", { config: { guard: { auth: "user", perm: "workspace:edit" } } }, async (req, reply) =>
    reply.code(201).send(await ubyss.workspaces.create(principal(req), schemas.workspaceCreate.parse(req.body) as Parameters<Ubyss["workspaces"]["create"]>[1])),
  );
  // Preview what the guided builder would make (WS-001); creates nothing.
  app.post("/v1/workspaces/compose", { config: { guard: { auth: "user", perm: "workspace:edit" } } }, async (req) =>
    ubyss.workspaces.compose(req.body as Parameters<Ubyss["workspaces"]["compose"]>[0]),
  );
  // Workspace details carry the caller's effective role, so the UI can show what they may do there.
  const withRole = async (req: FastifyRequest, ws: WorkspaceDetailDto): Promise<WorkspaceDetailDto> => {
    const role = await ubyss.access.workspaceRole(ubyss.db, principal(req), ws.id);
    return role ? { ...ws, yourRole: role } : ws;
  };
  app.get("/v1/workspaces/:id", inWs("workspace:read"), async (req) => withRole(req, await ubyss.workspaces.get(principal(req), wsParam(req))));
  app.get("/v1/workspaces/:id/avatar/:revision", inWs("workspace:read"), async (req, reply) => {
    const image = await ubyss.workspaces.avatarImage(principal(req), wsParam(req), uuid.parse(param("revision")(req)));
    return reply.type("image/webp").header("Cache-Control", "private, max-age=300").send(image);
  });
  app.patch("/v1/workspaces/:id", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.rename(principal(req), wsParam(req), schemas.rename.parse(req.body))),
  );
  app.delete("/v1/workspaces/:id", inWs("workspace:edit"), async (req, reply) => {
    await ubyss.workspaces.archive(principal(req), wsParam(req));
    return reply.code(204).send();
  });
  app.patch("/v1/workspaces/:id/budget", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.updateBudget(principal(req), wsParam(req), schemas.budget.parse(req.body))),
  );
  // Choose who answers "Ask first" rules in a workspace: a model role with criteria, or null for people.
  app.put("/v1/workspaces/:id/permission-decider", inWs("workspace:edit"), async (req) =>
    withRole(
      req,
      await ubyss.workspaces.setPermissionDecider(principal(req), wsParam(req), z.object({ decider: deciderSchema.nullable() }).parse(req.body).decider),
    ),
  );
  app.put("/v1/workspaces/:id/roles/:roleKey", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.assignRole(principal(req), wsParam(req), param("roleKey")(req)!, schemas.roleAssign.parse(req.body))),
  );
  app.get("/v1/workspaces/:id/export", inWs("workspace:edit"), async (req) => ubyss.workspaces.exportPackage(principal(req), wsParam(req)));

  // Editing workflows and roles from the node editor (WF-007), and what a workspace step may call (WF-008).
  type TaskTypeBody = Parameters<Ubyss["workspaces"]["saveTaskType"]>[3];
  const keyParam = (name: string) => (req: FastifyRequest) => z.string().min(1).max(80).parse(param(name)(req));
  app.get("/v1/call-targets", { config: { guard: { auth: "user", perm: "workspace:read" } } }, async (req) => ubyss.workspaces.callTargets(principal(req)));
  // Read the records in one workspace table.
  app.get("/v1/workspaces/:id/store/:table", inWs("workspace:edit"), async req =>
    ubyss.workspaces.store(principal(req), wsParam(req), param("table")(req)!, "list"));
  // Write or delete a workspace record.
  app.post("/v1/workspaces/:id/store/:table", inWs("workspace:edit"), async req => {
    const body = z.object({ operation: z.enum(["set", "delete"]), key: z.string(), value: z.unknown().optional() }).parse(req.body);
    return ubyss.workspaces.store(principal(req), wsParam(req), param("table")(req)!, body.operation, body.key, body.value);
  });

  // A workspace's variables, then the organisation's ones it can read; secrets come back without their value.
  app.get("/v1/workspaces/:id/variables", inWs("workspace:edit"), async (req) => ubyss.variables.listWorkspace(principal(req), wsParam(req)));
  // Add or change a workspace variable; it wins over an organisation variable of the same name in this workspace.
  app.put("/v1/workspaces/:id/variables/:key", inWs("workspace:edit"), async (req) =>
    ubyss.variables.set(principal(req), wsParam(req), z.string().regex(VARIABLE_KEY).parse(param("key")(req)), variableInputSchema.parse(req.body)),
  );
  // Remove a workspace variable.
  app.delete("/v1/workspaces/:id/variables/:key", inWs("workspace:edit"), async (req, reply) => {
    await ubyss.variables.remove(principal(req), wsParam(req), z.string().regex(VARIABLE_KEY).parse(param("key")(req)));
    return reply.code(204).send();
  });

  // Sample data for the editor: the brief, each step's input and output, from the task type's latest task or from `runId`.
  app.get("/v1/workspaces/:id/task-types/:key/sample", inWs("workspace:edit"), async (req) => {
    const q = z.object({ runId: z.uuid().optional() }).parse(req.query ?? {});
    return ubyss.codeTry.sample(principal(req), wsParam(req), keyParam("key")(req), q.runId);
  });
  // The editor assistant drafts a task type from a description with one of the workspace's model roles; nothing is saved.
  const assistLimiter = new RateLimiter(20, 60_000);
  app.post("/v1/workspaces/:id/assistant/draft", inWs("workspace:edit"), async (req) => {
    const p = principal(req);
    assistLimiter.check(`assist:${p.userId}`);
    const body = z.object({ description: z.string().trim().min(3).max(4_000), role: z.string().max(64).optional() }).parse(req.body ?? {});
    return ubyss.assistant.draft(p, wsParam(req), body.role ? { description: body.description, role: body.role } : { description: body.description });
  });
  // The editor assistant explains why a step of a task failed, with a corrected step when the cause is in the step.
  app.post("/v1/workspaces/:id/assistant/explain", inWs("workspace:edit"), async (req) => {
    const p = principal(req);
    assistLimiter.check(`assist:${p.userId}`);
    const body = z.object({ runId: z.uuid(), stepKey: z.string().max(64), role: z.string().max(64).optional() }).parse(req.body ?? {});
    return ubyss.assistant.explain(p, wsParam(req), body.role ? { runId: body.runId, stepKey: body.stepKey, role: body.role } : { runId: body.runId, stepKey: body.stepKey });
  });
  // Offer a task type as a tool at the workspace's MCP address, or stop offering it.
  app.put("/v1/workspaces/:id/task-types/:key/mcp", inWs("workspace:edit"), async (req) =>
    ubyss.workspaces.offerAsTool(principal(req), wsParam(req), keyParam("key")(req), z.object({ on: z.boolean() }).parse(req.body).on),
  );
  // A task type's limit on tasks running at once, which finished tasks keep their contents and for how long, and minutes saved per task.
  app.put("/v1/workspaces/:id/task-types/:key/run-settings", inWs("workspace:edit"), async (req) =>
    ubyss.workspaces.setRunSettings(principal(req), wsParam(req), keyParam("key")(req), runSettingsSchema.parse(req.body)),
  );
  // MCP (Streamable HTTP, stateless): the workspace's offered task types as tools. Send an access token as a bearer.
  app.post("/v1/mcp/:id", { config: { guard: { auth: "user" as const } } }, async (req, reply) => mcpReply(req, reply, undefined));
  // MCP for one task type: only that tool, and get_task.
  app.post("/v1/mcp/:id/:key", { config: { guard: { auth: "user" as const } } }, async (req, reply) => mcpReply(req, reply, keyParam("key")(req)));
  // MCP has no stream to open here: every answer comes back on its POST.
  app.get("/v1/mcp/:id", { config: { guard: { auth: "public" as const } } }, async (_req, reply) => reply.code(405).header("allow", "POST").send());
  const mcpReply = async (req: FastifyRequest, reply: FastifyReply, only: string | undefined) => {
    const p = principal(req);
    // Only tokens: a browser session cannot be turned into tool calls from another site.
    if (p.via === "session") throw new UbyssError(401, "Send an access token", "MCP clients sign in with an access token as a bearer.");
    const out = await ubyss.mcp.handle(p, wsParam(req), req.body, only);
    if (!out) return reply.code(202).send();
    return reply.header("content-type", "application/json").send(out);
  };
  // File a workspace in one folder with tags, to find it in a long list; nothing about how it runs changes.
  const placeSchema = z.object({ folder: z.string().max(60).default(""), tags: z.array(z.string().max(30)).max(12).default([]) });
  app.put("/v1/workspaces/:id/place", inWs("workspace:edit"), async (req) => ubyss.workspaces.placeWorkspace(principal(req), wsParam(req), placeSchema.parse(req.body ?? {})));
  // File a task type in one folder with tags; it is not a new version.
  app.put("/v1/workspaces/:id/task-types/:key/place", inWs("workspace:edit"), async (req) =>
    ubyss.workspaces.placeTaskType(principal(req), wsParam(req), keyParam("key")(req), placeSchema.parse(req.body ?? {})),
  );
  // The template gallery: task type files shipped with the server, to add to a workspace in one click.
  app.get("/v1/task-type-gallery", { config: { guard: { auth: "user", perm: "workspace:read" } } }, async () => galleryList());
  // Add a gallery template to a workspace; roles it calls that the workspace lacks are added unfilled.
  app.post("/v1/workspaces/:id/task-types/gallery/:key", inWs("workspace:edit"), async (req, reply) => {
    const file = galleryFile(keyParam("key")(req));
    if (!file) throw new UbyssError(404, "Template not found");
    return reply.code(201).send(await ubyss.workspaces.importTaskType(principal(req), wsParam(req), file, "From the gallery"));
  });
  // A task type as a file, with the roles its steps call: what Export downloads and Import reads.
  app.get("/v1/workspaces/:id/task-types/:key/export", inWs("workspace:read"), async (req) =>
    ubyss.workspaces.exportTaskType(principal(req), wsParam(req), keyParam("key")(req)),
  );
  // Add a task type from a file (`file`) or a public web address (`url`); roles it calls that the workspace lacks are added unfilled.
  app.post("/v1/workspaces/:id/task-types/import", inWs("workspace:edit"), async (req, reply) => {
    const body = z.union([z.object({ url: z.url().max(2000) }), z.object({ file: z.unknown() })]).parse(req.body ?? {});
    let data: unknown;
    if ("url" in body) {
      const got = await fetchPublic(body.url, { maxBytes: 1_000_000 });
      try {
        data = JSON.parse(got.text);
      } catch {
        throw new UbyssError(422, "This is not a task type file", "The address did not return JSON.");
      }
    } else data = body.file;
    const out = await ubyss.workspaces.importTaskType(principal(req), wsParam(req), data, "url" in body ? `Imported from ${new URL(body.url).host}` : "Imported");
    return reply.code(201).send(out);
  });
  // Test the draft: start a task from it, stopping after `until` when given; pinned outputs stand in for their steps.
  app.post("/v1/workspaces/:id/task-types/:key/test", inWs("workspace:edit"), async (req, reply) => {
    const body = z.object({ brief: z.record(z.string(), z.string().max(100_000)).default({}), until: z.string().max(64).optional() }).parse(req.body ?? {});
    const p = principal(req);
    const tt = (await ubyss.workspaces.get(p, wsParam(req))).taskTypes.find((t) => t.key === keyParam("key")(req));
    if (!tt) throw new UbyssError(404, "Task type not found");
    return startWork(req, reply, () => ubyss.orchestrator.start(p, { workspaceId: wsParam(req), taskTypeId: tt.id, brief: body.brief }, undefined, body.until ? { until: body.until } : {}));
  });
  const tryLimiter = new RateLimiter(60, 60_000);
  const codeTry = codeStepSchema.pick({ code: true, output: true, timeoutMs: true, memoryMb: true, seed: true }).extend({
    input: z.record(z.string(), z.string()).default({}),
    steps: z.record(z.string(), z.string()).default({}),
  });
  // Run a code step's code on sample data, in the task sandbox, without starting a task. Nothing is saved.
  app.post("/v1/workspaces/:id/code/try", inWs("workspace:edit"), async (req) => {
    tryLimiter.check(`code:${principal(req).userId}`);
    return ubyss.codeTry.run(principal(req), wsParam(req), codeTry.parse(req.body));
  });

  const fieldOptionsLimiter = new RateLimiter(120, 60_000);
  // The choices of a select field that reads them from an API ({ role, path, list?, value?, label?, contains? }), loaded through the role's REST API connection.
  app.post("/v1/workspaces/:id/field-options", inWs("workspace:read"), async (req) => {
    fieldOptionsLimiter.check(`fo:${principal(req).userId}`);
    const from = inputFieldSchema.shape.optionsFrom.unwrap().parse(req.body ?? {});
    return ubyss.fieldOptions.load(principal(req), wsParam(req), from);
  });

  // The settings a task can change for one run, found from the tools its steps call: fixed choices, and models a connection can list.
  app.get("/v1/workspaces/:id/task-types/:key/settings", inWs("workspace:read"), async (req) =>
    ubyss.stepSettings.list(principal(req), wsParam(req), keyParam("key")(req)),
  );
  // The choices of one step setting, loaded from its connection ({ step, arg }).
  app.post("/v1/workspaces/:id/task-types/:key/settings/options", inWs("workspace:read"), async (req) => {
    fieldOptionsLimiter.check(`so:${principal(req).userId}`);
    const body = z.object({ step: z.string().min(1).max(60), arg: z.string().min(1).max(100) }).parse(req.body ?? {});
    return ubyss.stepSettings.options(principal(req), wsParam(req), keyParam("key")(req), body.step, body.arg);
  });

  app.post("/v1/workspaces/:id/task-types", inWs("workspace:edit"), async (req, reply) =>
    reply.code(201).send(await withRole(req, await ubyss.workspaces.saveTaskType(principal(req), wsParam(req), null, schemas.taskType.parse(req.body) as TaskTypeBody))),
  );
  app.put("/v1/workspaces/:id/task-types/:key", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.saveTaskType(principal(req), wsParam(req), keyParam("key")(req), schemas.taskType.parse(req.body) as TaskTypeBody)),
  );
  // Save the editor's changes as a draft. Tasks keep running the published version; the draft keeps any problems that stop publishing it.
  app.put("/v1/workspaces/:id/task-types/:key/draft", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.saveDraft(principal(req), wsParam(req), keyParam("key")(req), schemas.taskType.parse(req.body) as TaskTypeBody)),
  );
  // Throw the draft away. The published version stays as it is.
  app.delete("/v1/workspaces/:id/task-types/:key/draft", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.discardDraft(principal(req), wsParam(req), keyParam("key")(req))),
  );
  // Publish the draft as the next version, with an optional note. New tasks and triggers use it from then on.
  app.post("/v1/workspaces/:id/task-types/:key/publish", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.publishDraft(principal(req), wsParam(req), keyParam("key")(req), z.object({ note: z.string().max(200).default("") }).parse(req.body ?? {}).note)),
  );
  // Every published version of a task type, newest first.
  app.get("/v1/workspaces/:id/task-types/:key/versions", inWs("workspace:read"), async (req) =>
    ubyss.workspaces.versions(principal(req), wsParam(req), keyParam("key")(req)),
  );
  // One published version in full, to compare or restore.
  app.get("/v1/workspaces/:id/task-types/:key/versions/:version", inWs("workspace:read"), async (req) =>
    ubyss.workspaces.version(principal(req), wsParam(req), keyParam("key")(req), z.coerce.number().int().min(1).parse(param("version")(req))),
  );
  // Put an old version into the draft. Nothing live changes until the draft is published.
  app.post("/v1/workspaces/:id/task-types/:key/versions/:version/restore", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.restoreVersion(principal(req), wsParam(req), keyParam("key")(req), z.coerce.number().int().min(1).parse(param("version")(req)))),
  );
  app.delete("/v1/workspaces/:id/task-types/:key", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.deleteTaskType(principal(req), wsParam(req), keyParam("key")(req))),
  );
  app.post("/v1/workspaces/:id/roles", inWs("workspace:edit"), async (req, reply) =>
    reply.code(201).send(await withRole(req, await ubyss.workspaces.createRole(principal(req), wsParam(req), schemas.roleCreate.parse(req.body)))),
  );
  app.patch("/v1/workspaces/:id/roles/:roleKey", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.updateRole(principal(req), wsParam(req), keyParam("roleKey")(req), schemas.roleUpdate.parse(req.body))),
  );
  app.delete("/v1/workspaces/:id/roles/:roleKey", inWs("workspace:edit"), async (req) =>
    withRole(req, await ubyss.workspaces.deleteRole(principal(req), wsParam(req), keyParam("roleKey")(req))),
  );

  // ---------------------------------------------------------------- triggers
  // Schedules and webhooks that start tasks. A trigger runs as the person who made it, so making one needs the right to run tasks too.
  const schedule = z.union([
    z.object({ mode: z.literal("cron"), expression: z.string().max(128), timeZone: z.string().max(80) }),
    z.object({ mode: z.literal("interval"), everyMinutes: z.number() }),
    z.object({ mode: z.literal("daily"), at: z.string().max(5), timeZone: z.string().max(64), days: z.array(z.number().int().min(0).max(6)).max(7).optional() }),
  ]);
  const condition = z.object({
    path: z.string().max(200),
    op: z.enum(["is", "is_not", "contains", "not_contains", "starts_with", "exists", "not_exists"]),
    value: z.string().max(500).optional(),
  });
  const filter = z.object({ match: z.enum(["all", "any"]), conditions: z.array(condition).max(20) }).nullable();
  const triggerOptions = z.object({
    webhook: z.object({
      method: z.enum(["GET","POST","PUT","PATCH","DELETE","HEAD","OPTIONS","*"]),
      path: z.string().max(200).regex(/^(?:[a-zA-Z0-9_:-]+(?:\/[a-zA-Z0-9_:-]+)*)?$/),
      auth: z.enum(["url","basic","header","jwt"]),
      origin: z.string().max(256).refine(s => {
        if (!s) return true;
        try { return /^https?:/.test(s) && new URL(s).origin === s; } catch { return false; }
      }),
      respond: z.enum(["accepted","done","step"]),
    }).optional(),
    form: z.object({ title: z.string().max(120), intro: z.string().max(4000).optional(), finish: z.string().max(4000).optional(), redirect: z.string().max(500).optional() }).optional(),
    chat: z.object({ title: z.string().max(120), greeting: z.string().max(2000).optional(), origins: z.array(z.string().max(200)).max(20), roleKey: z.string().max(64).optional() }).optional(),
    onePerSubject: z.boolean().optional(), allowBots: z.boolean().optional(), maxPerHour: z.number().int().min(1).max(600).optional(), holdRepeats: z.boolean().optional() });
  const eventTypes = z.array(z.string().max(120)).max(20);
  const triggerCreate = z.object({
    name: z.string().min(1).max(120),
    kind: z.enum(["schedule", "webhook", "event", "system", "form", "chat"]),
    taskTypeId: uuid,
    schedule: schedule.optional(),
    brief: z.record(z.string(), z.string().max(20_000)).optional(),
    connectionId: uuid.optional(),
    eventTypes: eventTypes.optional(),
    filter: filter.optional(),
    options: triggerOptions.optional(),
  });
  const triggerPatch = z.object({
    name: z.string().min(1).max(120).optional(),
    enabled: z.boolean().optional(),
    schedule: schedule.optional(),
    brief: z.record(z.string(), z.string().max(20_000)).optional(),
    eventTypes: eventTypes.optional(),
    filter: filter.optional(),
    options: triggerOptions.optional(),
  });
  const triggerId = (req: FastifyRequest) => uuid.parse(param("triggerId")(req));
  type TriggerBody = Parameters<Ubyss["triggers"]["create"]>[2];
  type TriggerPatch = Parameters<Ubyss["triggers"]["update"]>[3];
  app.get("/v1/workspaces/:id/triggers", inWs("workspace:read"), async (req) => ubyss.triggers.list(principal(req), wsParam(req)));
  app.post("/v1/workspaces/:id/triggers", inWs("workspace:edit"), async (req, reply) => {
    await ubyss.access.ensure(ubyss.db, principal(req), "task:run", wsParam(req));
    return reply.code(201).send(await ubyss.triggers.create(principal(req), wsParam(req), triggerCreate.parse(req.body) as TriggerBody));
  });
  // Reveal a webhook address and its signing credential to a workspace editor.
  app.get("/v1/workspaces/:id/triggers/:triggerId/address", inWs("workspace:edit"), async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    return ubyss.triggers.hookAddress(principal(req), wsParam(req), triggerId(req));
  });
  app.patch("/v1/workspaces/:id/triggers/:triggerId", inWs("workspace:edit"), async (req) =>
    ubyss.triggers.update(principal(req), wsParam(req), triggerId(req), triggerPatch.parse(req.body) as TriggerPatch),
  );
  app.delete("/v1/workspaces/:id/triggers/:triggerId", inWs("workspace:edit"), async (req, reply) => {
    await ubyss.triggers.remove(principal(req), wsParam(req), triggerId(req));
    return reply.code(204).send();
  });
  app.post("/v1/workspaces/:id/triggers/:triggerId/fire", inWs("task:run"), async (req, reply) => reply.code(201).send(await ubyss.triggers.fireNow(principal(req), wsParam(req), triggerId(req))));
  // What each kept event did for a trigger (newest first; `limit` and `before`, a cursor, page back), a dry run with the latest event or the sample, and starting one again.
  app.get("/v1/workspaces/:id/triggers/:triggerId/events", inWs("workspace:read"), async (req) => {
    const q = pageQuery.parse(req.query);
    return ubyss.triggers.events(principal(req), wsParam(req), triggerId(req), { ...(q.limit ? { limit: q.limit } : {}), ...(q.before ? { before: q.before } : {}) });
  });
  app.post("/v1/workspaces/:id/triggers/:triggerId/test", inWs("workspace:read"), async (req) => ubyss.triggers.test(principal(req), wsParam(req), triggerId(req)));
  app.post("/v1/workspaces/:id/triggers/:triggerId/events/:eventId/replay", inWs("task:run"), async (req, reply) =>
    reply.code(201).send(await ubyss.triggers.replay(principal(req), wsParam(req), triggerId(req), uuid.parse(param("eventId")(req)))),
  );
  // Connections that send events, and pointing one at Ubyss.
  app.get("/v1/trigger-sources", { config: { guard: { auth: "user" } } }, async (req) => {
    const p = principal(req);
    return ubyss.triggers.sources(p, await ubyss.access.can(ubyss.db, p, "connection:manage"));
  });
  app.post("/v1/trigger-sources/:connectionId/register", { config: { guard: { auth: "user", perm: "connection:manage" } } }, async (req) =>
    ubyss.triggers.register(principal(req), uuid.parse(param("connectionId")(req))),
  );

  // ---------------------------------------------------------------- policies
  // What tasks may use (SRS 4.12). A workspace's editors set its rules; only the organisation's managers set rules for everyone.
  const policySet = z.object({ connectionId: uuid, tool: z.string().max(200).nullable().optional(), effect: z.enum(["allow", "ask", "deny", "default"]) });
  app.get("/v1/workspaces/:id/policies", inWs("workspace:read"), async (req) => ubyss.policies.forWorkspace(principal(req), wsParam(req)));
  app.put("/v1/workspaces/:id/policies", inWs("workspace:edit"), async (req) => {
    await ubyss.policies.set(principal(req), { workspaceId: wsParam(req), ...policySet.parse(req.body) });
    return ubyss.policies.forWorkspace(principal(req), wsParam(req));
  });
  app.get("/v1/org/policies", { config: { guard: { auth: "user", perm: "connection:read" } } }, async (req) => ubyss.policies.forOrg(principal(req)));
  app.put("/v1/org/policies", { config: { guard: { auth: "user", perm: "org:manage" } } }, async (req) => {
    await ubyss.policies.set(principal(req), { workspaceId: null, ...policySet.parse(req.body) });
    return ubyss.policies.forOrg(principal(req));
  });

  // ------------------------------------------------------------------- tasks
  // A workspace's tasks: every one in progress plus the newest finished ones; `before` (a cursor) pages back through older finished tasks.
  app.get("/v1/workspaces/:id/library/state", inWs("workspace:read"), async req =>
    libraryState(ubyss.db, principal(req), wsParam(req)));
  app.post("/v1/workspaces/:id/library/state", inWs("workspace:read"), async req => {
    const id = z.uuid();
    const name = z.string().trim().min(1).max(80);
    const change = z.discriminatedUnion("action", [
      z.object({action:z.literal("create"), name, item:z.object({id,taskId:id}).optional()}),
      z.object({action:z.literal("rename"), id, name}),
      z.object({action:z.literal("delete"), id}),
      z.object({action:z.literal("bookmark"), id, taskId:id, value:z.boolean()}),
      z.object({action:z.literal("move"), id, taskId:id, folder:id.nullable()}),
      z.object({action:z.literal("import"), ids:z.array(id).min(1).max(500)}),
    ]).parse(req.body);
    return changeLibrary(ubyss.db, principal(req), wsParam(req), change);
  });
  app.post("/v1/workspaces/:id/library", inWs("workspace:read"), async (req) => {
    const query = z.object({
      kind: z.enum(["all", "image", "video", "audio", "file", "text"]),
      search: z.string().max(256), oldest: z.boolean(),
      bookmarked: z.boolean().optional(), folder: z.uuid().optional(),
      offset: z.number().int().nonnegative(),
    }).parse(req.body);
    return ubyss.orchestrator.library(principal(req), wsParam(req), query);
  });
  app.get("/v1/workspaces/:id/tasks", inWs("workspace:read"), async (req) => {
    const q = pageQuery.parse(req.query);
    return ubyss.orchestrator.list(principal(req), wsParam(req), { ...(q.limit ? { limit: q.limit } : {}), ...(q.before ? { before: q.before } : {}) });
  });
  // How many of a workspace's tasks started in the last `days` days (default 30) are done, waiting, running or stopped, and what they cost.
  app.get("/v1/workspaces/:id/tasks/totals", inWs("workspace:read"), async (req) => {
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(req.query);
    return ubyss.orchestrator.totals(principal(req), wsParam(req), days);
  });
  // Hosted forms (MVP item 29): anyone with the address may read and send one, a few times an hour.
  const formSends = new RateLimiter(30, 60 * 60_000);
  const formFiles = new RateLimiter(30, 60 * 60_000);
  // A hosted form: its title, intro and fields. The address is the permission.
  app.get("/v1/forms/:token", { config: { guard: { auth: "public" as const } } }, async (req) => ubyss.triggers.form(param("token")(req)!));
  // Send a hosted form's answers; a task starts from them. Answers are checked like any brief.
  app.post("/v1/forms/:token", { config: { guard: { auth: "public" as const } } }, async (req) => {
    formSends.check(`${req.ip}:${param("token")(req)}`);
    const { answers } = z.object({ answers: z.record(z.string(), z.string().max(50_000)) }).parse(req.body);
    return ubyss.triggers.submitForm(param("token")(req)!, answers);
  });
  // Embedded chats (MVP item 30): the chat page talks to these; the address is the permission, and each
  // conversation's secret (sent as x-chat-secret) keeps one visitor's talk from another's.
  const chatOpens = new RateLimiter(20, 60 * 60_000);
  const chatSends = new RateLimiter(60, 60 * 60_000);
  const chatSecret = (req: FastifyRequest) => String(req.headers["x-chat-secret"] ?? "").slice(0, 100);
  // A chat's title and greeting, by its address.
  app.get("/v1/chats/:token", { config: { guard: { auth: "public" as const } } }, async (req) => ubyss.chats.info(param("token")(req)!));
  // Start a conversation in a chat: returns its id and a secret, shown once.
  app.post("/v1/chats/:token/sessions", { config: { guard: { auth: "public" as const } } }, async (req, reply) => {
    chatOpens.check(`${req.ip}`);
    return reply.code(201).send(await ubyss.chats.open(param("token")(req)!));
  });
  // A conversation's messages, with replies filled in as their tasks finish.
  app.get("/v1/chats/:token/sessions/:sessionId/messages", { config: { guard: { auth: "public" as const } } }, async (req) =>
    ubyss.chats.messages(param("token")(req)!, uuid.parse(param("sessionId")(req)), chatSecret(req)),
  );
  // Write in a conversation: { text }. The reply arrives later, pending until then.
  app.post("/v1/chats/:token/sessions/:sessionId/messages", { config: { guard: { auth: "public" as const } } }, async (req) => {
    chatSends.check(`${req.ip}:${param("token")(req)}`);
    const { text } = z.object({ text: z.string().min(1).max(4_000) }).parse(req.body ?? {});
    return ubyss.chats.send(param("token")(req)!, uuid.parse(param("sessionId")(req)), chatSecret(req), text);
  });
  // Follow a conversation as server-sent events: a "messages" event on each change, "idle" once no reply is pending.
  app.get("/v1/chats/:token/sessions/:sessionId/stream", { config: { guard: { auth: "public" as const } } }, async (req, reply) => {
    const token = param("token")(req)!;
    const sessionId = uuid.parse(param("sessionId")(req));
    const secret = chatSecret(req);
    let last = JSON.stringify(await ubyss.chats.messages(token, sessionId, secret));
    reply.hijack();
    reply.raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no" });
    reply.raw.write(`event: messages\ndata: ${last}\n\n`);
    let open = true;
    req.raw.on("close", () => (open = false));
    const until = Date.now() + 10 * 60_000;
    while (open && Date.now() < until) {
      if (!(JSON.parse(last) as { status: string }[]).some((m) => m.status === "pending")) break;
      await new Promise((r) => setTimeout(r, 1_000));
      const now = JSON.stringify(await ubyss.chats.messages(token, sessionId, secret).catch(() => []));
      if (now !== last) {
        last = now;
        reply.raw.write(`event: messages\ndata: ${now}\n\n`);
      } else reply.raw.write(": still waiting\n\n");
    }
    if (open) reply.raw.end("event: idle\ndata: {}\n\n");
  });

  // Ask steps (MVP item 31): the reply page reads and answers a question by its one-time link.
  const askReplies = new RateLimiter(30, 60 * 60_000);
  // A question from an ask step, by its link. The link is the permission.
  app.get("/v1/asks/:token", { config: { guard: { auth: "public" as const } } }, async (req) => ubyss.asks.view(param("token")(req)!));
  // Answer a question from an ask step: { answer } in words or a choice, or { answers } for fields. Works once.
  app.post("/v1/asks/:token", { config: { guard: { auth: "public" as const } } }, async (req, reply) => {
    askReplies.check(`${req.ip}`);
    const body = z.object({ answer: z.string().max(20_000).optional(), answers: z.record(z.string(), z.string().max(20_000)).optional() }).parse(req.body ?? {});
    await ubyss.asks.answer(param("token")(req)!, body);
    return reply.code(204).send();
  });
  const uploads = new RateLimiter(120, 60 * 60_000);
  void app.register(async (scope) => {
    // Reject excess simultaneous Cloud bodies before Fastify buffers them.
    // Keep the slot until the request ends, including aborts and parse errors.
    if(ubyss.plans.edition==="cloud"){
      const pending=new Set<FastifyRequest>();
      scope.addHook("preParsing",async(req,reply,payload)=>{
        if(pending.size>=4)throw new UbyssError(429,"Upload capacity reached","Try the upload again shortly.");
        pending.add(req);
        const release=()=>{pending.delete(req);};
        reply.raw.once("close",release);
        reply.raw.once("finish",release);
        return payload;
      });
    }
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: MAX_FILE_BYTES }, (_req, body, done) => done(null, body));
    // A file for a hosted form's file field: the raw bytes as the body, its type as Content-Type, ?name= its file name.
    scope.post("/v1/forms/:token/files", { config: { guard: { auth: "public" as const } }, bodyLimit: MAX_FILE_BYTES }, async (req, reply) => {
      formFiles.check(`${req.ip}:${param("token")(req)}`);
      const { name } = z.object({ name: z.string().max(200).default("file") }).parse(req.query ?? {});
      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      return reply.code(201).send(await ubyss.triggers.formUpload(param("token")(req)!, { name, mimeType: String(req.headers["content-type"] ?? ""), data }));
    });
    // Upload a file for a brief's file field: the raw bytes as the body, its type as Content-Type, ?name= its file name. At most 50 MB.
    scope.post("/v1/workspaces/:id/files", { ...inWs("task:run"), bodyLimit: MAX_FILE_BYTES }, async (req, reply) => {
      const p = principal(req);
      uploads.check(`${p.userId}`);
      const { name } = z.object({ name: z.string().max(200).default("file") }).parse(req.query ?? {});
      const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const file = await saveUpload(ubyss.db, { plans: ubyss.plans, orgId: p.orgId, workspaceId: wsParam(req) }, { name, mimeType: String(req.headers["content-type"] ?? ""), data });
      return reply.code(201).send(file);
    });
  });
  app.post("/v1/workspaces/:id/tasks", inWs("task:run"), async (req, reply) => {
    const body = schemas.taskStart.parse(req.body);
    return startWork(req, reply, () => ubyss.orchestrator.start(principal(req), { workspaceId: wsParam(req), ...body }));
  });
  app.post("/v1/workspaces/:id/estimate", inWs("workspace:read"), async (req) => {
    const body = schemas.estimate.parse(req.body ?? {});
    return ubyss.orchestrator.estimate(principal(req), wsParam(req), body.taskTypeId, body.brief);
  });
  // Plan a task's spend: expected cost per model step, the total at each effort, and the cheaper models or lower effort that fit a budget.
  app.post("/v1/workspaces/:id/plan", inWs("workspace:read"), async (req) => {
    const body = schemas.plan.parse(req.body ?? {});
    return ubyss.orchestrator.budgetPlan(principal(req), wsParam(req), body.taskTypeId, {
      brief: body.brief,
      ...(body.budgetUsd !== undefined ? { budgetUsd: body.budgetUsd } : {}),
      ...(body.effort !== undefined ? { effort: body.effort } : {}),
      ...(body.keep ? { keep: body.keep } : {}),
    });
  });
  // Search the model catalog: prices per 1M tokens, context and output limits, and abilities, from LiteLLM and OpenRouter.
  app.get("/v1/model-catalog", connRead, async (req) => {
    const q = z.object({ q: z.string().max(200).default(""), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query ?? {});
    return { models: ubyss.catalog.search(q.q, q.limit), ...ubyss.catalog.status() };
  });
  // Refresh the model catalog's prices now instead of waiting for the daily refresh.
  app.post("/v1/model-catalog/refresh", { config: { guard: { auth: "user", perm: "org:manage" } } }, async () => {
    await ubyss.catalog.sync(true);
    return ubyss.catalog.status();
  });
  app.get("/v1/tasks", { config: { guard: { auth: "user", perm: "workspace:read" } } }, async (req) => ubyss.orchestrator.listActive(principal(req)));
  // A file a step made. Only people who can see the task's workspace get the bytes.
  const fileWs = (req: FastifyRequest, c: Ubyss, p: ReturnType<typeof principal>) => workspaceOfFile(c.db, p.orgId, uuid.parse(param("id")(req)));
  app.get("/v1/files/:id", { config: { guard: { auth: "user", perm: "workspace:read", workspace: fileWs } } }, async (req, reply) => {
    const file = await readFile(ubyss.db, principal(req).orgId, uuid.parse(param("id")(req)));
    return sendFile(req, reply, file, { cache: "private, max-age=86400, immutable" });
  });

  // ----------------------------------------------------------------- storage
  // A workspace's file storage: bytes used and its limit, where new files go (the server or a storage connection), and space left on that account.
  app.get("/v1/workspaces/:id/storage", inWs("workspace:read"), async (req) => ubyss.storage.get(principal(req), wsParam(req)));
  // Send a workspace's new files to a storage connection (connectionId), or back to the server (null). Ubyss writes, reads and deletes a test file first. Files already kept stay where they are.
  app.put("/v1/workspaces/:id/storage", inWs("workspace:edit"), async (req) =>
    ubyss.storage.set(principal(req), wsParam(req), z.object({ connectionId: uuid.nullable() }).parse(req.body)),
  );
  // Set a workspace's storage limit in bytes (1 MB to 1 TB), or null for the server's default. Organisation admins only.
  app.put("/v1/workspaces/:id/storage/limit", { config: { guard: { auth: "user", perm: "org:manage" } } }, async (req) =>
    ubyss.storage.set(principal(req), wsParam(req), { limitBytes: z.object({ limitBytes: z.number().int().positive().nullable() }).parse(req.body).limitBytes }),
  );

  // ------------------------------------------------------------ public links
  const linkExpiry = z.enum(Object.keys(LINK_EXPIRY) as [keyof typeof LINK_EXPIRY, ...(keyof typeof LINK_EXPIRY)[]]);
  const linkWs = (req: FastifyRequest, c: Ubyss, p: ReturnType<typeof principal>) => c.fileLinks.workspaceOf(p.orgId, uuid.parse(param("id")(req)));
  // Make a public link to a task file: anyone with the address can open it until it ends (expiresIn 1h, 1d, 7d or 30d) or is revoked. The workspace must allow public links.
  app.post("/v1/files/:id/links", { config: { guard: { auth: "user", perm: "task:run", workspace: fileWs } } }, async (req, reply) => {
    const { expiresIn } = z.object({ expiresIn: linkExpiry.default("7d") }).parse(req.body ?? {});
    return reply.code(201).send(await ubyss.fileLinks.create(principal(req), uuid.parse(param("id")(req)), expiresIn));
  });
  // The public links to one file that still work.
  app.get("/v1/files/:id/links", { config: { guard: { auth: "user", perm: "workspace:read", workspace: fileWs } } }, async (req) =>
    ubyss.fileLinks.list(principal(req).orgId, { fileId: uuid.parse(param("id")(req)) }),
  );
  // Every public link in a workspace that still works, newest first, with how often each was opened.
  app.get("/v1/workspaces/:id/links", inWs("workspace:read"), async (req) => ubyss.fileLinks.list(principal(req).orgId, { workspaceId: wsParam(req) }));
  // Revoke a public link: it stops working at once.
  app.delete("/v1/links/:id", { config: { guard: { auth: "user", perm: "task:run", workspace: linkWs } } }, async (req, reply) => {
    await ubyss.fileLinks.revoke(principal(req), uuid.parse(param("id")(req)));
    return reply.code(204).send();
  });
  // Allow or stop public links in a workspace. Turning them off revokes every link it has.
  app.put("/v1/workspaces/:id/public-links", inWs("workspace:edit"), async (req) =>
    ubyss.fileLinks.setEnabled(principal(req), wsParam(req), z.object({ enabled: z.boolean() }).parse(req.body).enabled),
  );
  const opens = new RateLimiter(600, 5 * 60_000);
  const openLink = async (req: FastifyRequest, reply: FastifyReply) => {
    opens.check(`link:${req.ip}`);
    const file = await ubyss.fileLinks.open(String((req.params as { token?: string }).token ?? ""), isFirstRead(req));
    if (!file) {
      return reply.code(404).header("cache-control", "no-store").header("x-robots-tag", "noindex").type("text/plain; charset=utf-8").send("This link has ended or does not exist.");
    }
    const left = Math.max(0, Math.floor((file.expiresAt.getTime() - Date.now()) / 1000));
    return sendFile(req, reply, file, {
      cache: `private, max-age=${Math.min(60, left)}`,
      extra: { "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "cross-origin-resource-policy": "cross-origin" },
    });
  };
  // Open a public link. No sign-in; a link that ended, was revoked or never existed is the same 404.
  app.get("/p/:token/:name", { config: { guard: { auth: "public" } } }, openLink);
  // Open a public link without the file name on the end.
  app.get("/p/:token", { config: { guard: { auth: "public" } } }, openLink);
  app.get("/v1/tasks/:id", { config: { guard: { auth: "user", perm: "workspace:read", workspace: taskWs } } }, async (req) =>
    ubyss.orchestrator.get(principal(req), uuid.parse(param("id")(req))),
  );
  // One trace for the whole tree the task belongs to: sub-tasks and every outside system (MESH-009).
  app.get("/v1/tasks/:id/trace", { config: { guard: { auth: "user", perm: "workspace:read", workspace: taskWs } } }, async (req) =>
    ubyss.insights.trace(principal(req), uuid.parse(param("id")(req))),
  );
  // Save or replace your quality rating for a completed text step.
  app.put("/v1/tasks/:id/steps/:stepId/rating", { config: { guard: { auth: "user", perm: "task:run", workspace: taskWs } } }, async (req) => {
    const score = z.number().int().min(0).max(100);
    const rating = z.object({ requirements: score, grounding: score.nullable(), creativity: score.nullable() }).parse(req.body);
    return ubyss.orchestrator.rateOutput(principal(req), uuid.parse(param("id")(req)), uuid.parse(param("stepId")(req)), rating);
  });
  // Resume a failed or cancelled task where it stopped: finished steps keep their results, the rest runs again.
  app.post("/v1/tasks/:id/resume", { config: { guard: { auth: "user", perm: "task:run", workspace: taskWs } } }, async (req) =>
    ubyss.orchestrator.resume(principal(req), uuid.parse(param("id")(req)), z.object({ workflow: z.enum(["saved", "original"]).optional() }).parse(req.body ?? {})),
  );
  // Release a webhook wait once using the task and step attempt IDs.
  app.post("/v1/tasks/:id/waits/:stepId", { config: { guard: { auth: "user", perm: "task:run", workspace: taskWs } } }, async req =>
    ubyss.orchestrator.releaseWait(principal(req), uuid.parse(param("id")(req)), uuid.parse(param("stepId")(req)), z.string().max(64000).parse(JSON.stringify(req.body ?? null))),
  );
  app.post("/v1/tasks/:id/cancel", { config: { guard: { auth: "user", perm: "task:run", workspace: taskWs } } }, async (req) =>
    ubyss.orchestrator.cancel(principal(req), uuid.parse(param("id")(req))),
  );
  app.post("/v1/approvals/:id", { config: { guard: { auth: "user", perm: "approval:decide", workspace: approvalWs } } }, async (req) =>
    ubyss.orchestrator.decide(principal(req), uuid.parse(param("id")(req)), schemas.decision.parse(req.body)),
  );

  // ---------------------------------------------------------------- insights
  app.get("/v1/insights/usage", { config: { guard: { auth: "user", perm: "workspace:read" } } }, async (req) => {
    const q = z.object({ days: z.coerce.number().int().optional() }).parse(req.query);
    return ubyss.insights.usage(principal(req), q.days ?? 30);
  });
  app.get("/v1/insights/map", { config: { guard: { auth: "user", perm: "workspace:read" } } }, async (req) => {
    const q = z.object({ days: z.coerce.number().int().optional() }).parse(req.query);
    return ubyss.insights.map(principal(req), q.days ?? 30);
  });
  // The tasks behind one line of the map.
  app.get("/v1/insights/map/tasks", { config: { guard: { auth: "user", perm: "workspace:read" } } }, async (req) => {
    const q = z
      .object({ days: z.coerce.number().int().optional(), workspace: uuid.optional(), connection: uuid.optional(), from: uuid.optional(), to: uuid.optional() })
      .parse(req.query);
    const line = q.workspace && q.connection ? { kind: "call" as const, workspaceId: q.workspace, connectionId: q.connection } : q.from && q.to ? { kind: "handoff" as const, fromWorkspaceId: q.from, toWorkspaceId: q.to } : null;
    if (!line) throw new UbyssError(422, "The request is not valid", "Give a workspace and a connection, or the workspaces work was handed from and to.");
    return ubyss.insights.mapTasks(principal(req), line, q.days ?? 30);
  });
  // The audit trail names people and what they did across the organisation, so only its managers read it.
  app.get("/v1/audit", { config: { guard: { auth: "user", perm: "org:manage" } } }, async (req) => {
    const q = z.object({ area: z.string().max(40).optional(), before: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).parse(req.query);
    return ubyss.insights.audit(principal(req), {
      ...(q.area ? { area: q.area } : {}),
      ...(q.before ? { before: q.before } : {}),
      ...(q.limit ? { limit: q.limit } : {}),
    });
  });

  // ------------------------------------------------------------------- inbox (the caller's own items)
  // Search tasks (title, brief and result) and workflows across every workspace you can see, best match first.
  app.get("/v1/search", { config: { guard: { auth: "user" as const, perm: "workspace:read" as const } } }, async (req) => {
    const q = z
      .object({ q: z.string().max(200).default(""), workspaceId: uuid.optional(), limit: z.coerce.number().int().min(1).max(30).optional() })
      .parse(req.query);
    return ubyss.search.run(principal(req), { q: q.q, ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}), ...(q.limit ? { limit: q.limit } : {}) });
  });

  // Your inbox, newest first. Without `limit`: open items and the last week. With `limit`: one page of a view (needs, done, problems, attention) from `before`.
  app.get("/v1/inbox", { config: { guard: { auth: "user" } } }, async (req) => {
    const q = req.query as { kind?: string; workspaceId?: string };
    const page = pageQuery.extend({ view: z.enum(["needs", "done", "problems", "attention"]).optional() }).parse(req.query);
    return ubyss.orchestrator.inbox(principal(req), {
      ...(q.kind ? { kind: q.kind } : {}),
      ...(q.workspaceId ? { workspaceId: uuid.parse(q.workspaceId) } : {}),
      ...(page.limit ? { limit: page.limit } : {}),
      ...(page.before ? { before: page.before } : {}),
      ...(page.view ? { view: page.view } : {}),
    });
  });
  // How many items each inbox view holds, over all time, optionally in one workspace.
  app.get("/v1/inbox/counts", { config: { guard: { auth: "user" } } }, async (req) => {
    const q = req.query as { workspaceId?: string };
    return ubyss.orchestrator.inboxCounts(principal(req), q.workspaceId ? uuid.parse(q.workspaceId) : undefined);
  });
  // Marks every unread result, problem and budget note read (approvals and questions stay until answered).
  app.post("/v1/inbox/read-all", { config: { guard: { auth: "user" } } }, async (req) => {
    const body = z.object({ workspaceId: uuid.optional() }).parse(req.body ?? {});
    return ubyss.orchestrator.markAllRead(principal(req), body.workspaceId);
  });
  app.post("/v1/inbox/:id/read", { config: { guard: { auth: "user" } } }, async (req) => ubyss.orchestrator.markRead(principal(req), uuid.parse(param("id")(req))));
}

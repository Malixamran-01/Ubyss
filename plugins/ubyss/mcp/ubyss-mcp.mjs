#!/usr/bin/env node
// Ubyss MCP server: lets Claude Code, Codex or any MCP client operate a Ubyss server through its API.
// No dependencies; needs Node 18 or later. Talks MCP over stdio (one JSON-RPC message per line).
//
// The address and token come from the plugin's settings (UBYSS_PLUGIN_URL and UBYSS_PLUGIN_TOKEN, filled
// by Claude Code), or for other clients from the environment:
//   UBYSS_URL    the server, e.g. http://localhost:8787 (the default)
//   UBYSS_TOKEN  an access token (cnc_...) from Settings > Access tokens. Its scopes limit what this can do.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const VERSION = "0.2.10";
// A setting left empty, or a placeholder the client did not fill, falls back to the environment.
const setting = (v) => (v && !v.includes("${") ? v.trim() : "");
const BASE = (setting(process.env.UBYSS_PLUGIN_URL) || process.env.UBYSS_URL || process.env.CONCLAVE_URL || "http://localhost:8787").replace(/\/+$/, "");
const TOKEN = setting(process.env.UBYSS_PLUGIN_TOKEN) || process.env.UBYSS_TOKEN || process.env.CONCLAVE_TOKEN || "";
const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "ubyss");
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** Calls the Ubyss API. Answers with the parsed body, or a problem the agent can read. */
async function api(method, path, body) {
  if (!TOKEN) throw new Error("No Ubyss token. Make an access token in Ubyss under Settings > Access tokens, then enter it in the plugin's settings (or set UBYSS_TOKEN for other clients).");
  if (!path.startsWith("/v1/")) throw new Error("Paths start with /v1/, as in the API reference.");
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : { "content-type": "application/json" }), "user-agent": `ubyss-mcp/${VERSION}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    const cause = err?.cause?.code ?? err?.cause?.message ?? err?.message ?? String(err);
    throw new Error(`Could not reach Ubyss at ${BASE} (${cause}). Check the address in the plugin's settings and that Ubyss is running.`);
  }
  const text = await res.text();
  let data = text;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON: keep the text */
  }
  if (!res.ok) {
    const p = data && typeof data === "object" ? data : {};
    const hint =
      res.status === 401
        ? " The token was not accepted: it may be mistyped, revoked or expired. Make a new one under Settings > Access tokens and enter it in the plugin's settings."
        : res.status === 403
          ? " The token or its maker lacks the permission for this; ask the user whether to give it that scope, do not work around it."
          : "";
    throw new Error(`${res.status} ${p.title ?? res.statusText}${p.detail ? `: ${p.detail}` : ""}${hint}`);
  }
  return data;
}

const id = { type: "string", description: "An id (uuid)." };
const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const enc = encodeURIComponent;

/** The tools. Each wraps one route; ubyss_request reaches every other one. */
const TOOLS = [
  {
    name: "ubyss_guide",
    description: "Read the Ubyss guide: how it works, the workflow format, exact recipes, every API route, or an example. Read 'skill' first if you have not used Ubyss before.",
    inputSchema: obj({ topic: { type: "string", enum: ["skill", "concepts", "workflows", "recipes", "api", "schema", "examples"] } }, ["topic"]),
    readOnly: true,
    run: ({ topic }) => {
      const file = { skill: "SKILL.md", concepts: "reference/concepts.md", workflows: "reference/workflows.md", recipes: "reference/recipes.md", api: "reference/api.md", schema: "reference/workflow.schema.json" }[topic];
      if (file) return readFileSync(join(SKILL, file), "utf8");
      const dir = join(SKILL, "examples");
      return readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => `// ${f}\n${readFileSync(join(dir, f), "utf8")}`)
        .join("\n");
    },
  },
  { name: "ubyss_me", description: "Who the token acts as: the person, their organisation and permissions.", inputSchema: obj({}), readOnly: true, run: () => api("GET", "/v1/me") },
  { name: "ubyss_list_workspaces", description: "Workspaces the token can see.", inputSchema: obj({}), readOnly: true, run: () => api("GET", "/v1/workspaces") },
  {
    name: "ubyss_get_workspace",
    description: "A workspace in full: roles and what fills them, task types with their workflows and ids, budget, and your role there.",
    inputSchema: obj({ workspaceId: id }, ["workspaceId"]),
    readOnly: true,
    run: ({ workspaceId }) => api("GET", `/v1/workspaces/${enc(workspaceId)}`),
  },
  {
    name: "ubyss_list_connections",
    description: "Connections (models, tools, agents, workflows, knowledge) and their state. With connectionId and offers, what that connection offers on its port.",
    inputSchema: obj({ connectionId: id, offers: { type: "string", enum: ["models", "tools", "skills", "workflows", "sources"] } }),
    readOnly: true,
    run: ({ connectionId, offers }) => (connectionId && offers ? api("GET", `/v1/connections/${enc(connectionId)}/${offers}`) : api("GET", "/v1/connections")),
  },
  {
    name: "ubyss_save_task_type",
    description:
      "Create a task type (a workflow) in a workspace, or replace one when replaceKey is given. taskType is { key, name, description?, inputFields, workflow } as in ubyss_guide 'workflows'. Replacing rewrites it for everyone: read it first and keep its layout and notes.",
    inputSchema: obj({ workspaceId: id, taskType: { type: "object" }, replaceKey: { type: "string" } }, ["workspaceId", "taskType"]),
    run: ({ workspaceId, taskType, replaceKey }) =>
      replaceKey ? api("PUT", `/v1/workspaces/${enc(workspaceId)}/task-types/${enc(replaceKey)}`, taskType) : api("POST", `/v1/workspaces/${enc(workspaceId)}/task-types`, taskType),
  },
  {
    name: "ubyss_estimate",
    description: "What a task would likely cost, per step, before starting it.",
    inputSchema: obj({ workspaceId: id, taskTypeId: id, brief: { type: "object", additionalProperties: { type: "string" } } }, ["workspaceId", "taskTypeId"]),
    readOnly: true,
    run: ({ workspaceId, taskTypeId, brief }) => api("POST", `/v1/workspaces/${enc(workspaceId)}/estimate`, { taskTypeId, brief: brief ?? {} }),
  },
  {
    name: "ubyss_start_task",
    description: "Start a task: a run of a task type with a brief (its input fields). Spends money; estimate first when cost matters.",
    inputSchema: obj({ workspaceId: id, taskTypeId: id, brief: { type: "object", additionalProperties: { type: "string" } } }, ["workspaceId", "taskTypeId", "brief"]),
    run: ({ workspaceId, taskTypeId, brief }) => api("POST", `/v1/workspaces/${enc(workspaceId)}/tasks`, { taskTypeId, brief }),
  },
  {
    name: "ubyss_get_task",
    description: "A task's status, steps, output and cost so far. With trace, every call, node, cost, rule decision and approval.",
    inputSchema: obj({ taskId: id, trace: { type: "boolean" } }, ["taskId"]),
    readOnly: true,
    run: ({ taskId, trace }) => api("GET", `/v1/tasks/${enc(taskId)}${trace ? "/trace" : ""}`),
  },
  {
    name: "ubyss_cancel_task",
    description: "Cancel a task and everything under it. Money held for unfinished steps is released.",
    inputSchema: obj({ taskId: id }, ["taskId"]),
    destructive: true,
    run: ({ taskId }) => api("POST", `/v1/tasks/${enc(taskId)}/cancel`),
  },
  {
    name: "ubyss_resume_task",
    description:
      "Resume a failed or cancelled task where it stopped. Steps that finished keep their results and are not paid for again; the step that failed, and what follows it, runs again, and a failed sub-task carries on in place. workflow \"saved\" (default) uses edits made to the workflow since the task ran; \"original\" runs it as it was. Prefer this to starting the task again.",
    inputSchema: obj({ taskId: id, workflow: { type: "string", enum: ["saved", "original"] } }, ["taskId"]),
    run: ({ taskId, workflow }) => api("POST", `/v1/tasks/${enc(taskId)}/resume`, workflow ? { workflow } : {}),
  },
  {
    name: "ubyss_search",
    description:
      "Find earlier work across every workspace the user can see: tasks by title, brief and result (with a snippet), and workflows. Matches word starts and small typos; best match first.",
    inputSchema: obj({ q: { type: "string" }, workspaceId: id, limit: { type: "integer", minimum: 1, maximum: 30 } }, ["q"]),
    readOnly: true,
    run: ({ q, workspaceId, limit }) => {
      const query = new URLSearchParams({ q, ...(workspaceId ? { workspaceId } : {}), ...(limit ? { limit: String(limit) } : {}) });
      return api("GET", `/v1/search?${query}`);
    },
  },
  { name: "ubyss_inbox", description: "What waits on people: approvals and agents' questions, with their task and step.", inputSchema: obj({}), readOnly: true, run: () => api("GET", "/v1/inbox") },
  {
    name: "ubyss_decide",
    description:
      "Decide an approval: approve, reject, or changes (re-runs the steps it revises with the note as feedback). To answer an agent's question, approve with the answer as the note. Only when the user asked you to decide this one. Needs the token scope approval:decide.",
    inputSchema: obj({ approvalId: id, decision: { type: "string", enum: ["approve", "reject", "changes"] }, note: { type: "string" } }, ["approvalId", "decision"]),
    run: ({ approvalId, decision, note }) => api("POST", `/v1/approvals/${enc(approvalId)}`, { decision, ...(note ? { note } : {}) }),
  },
  {
    name: "ubyss_request",
    description:
      "Call any Ubyss API route (see ubyss_guide 'api' and 'recipes'): roles, budgets, rules, triggers, channels, insights and the rest. path starts with /v1/.",
    inputSchema: obj({ method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"] }, path: { type: "string" }, body: {} }, ["method", "path"]),
    destructive: true,
    run: ({ method, path, body }) => api(method, path, body),
  },
];

const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

async function handle(msg) {
  const { id: rid, method, params } = msg;
  switch (method) {
    case "initialize":
      return {
        protocolVersion: PROTOCOLS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "ubyss", version: VERSION },
        instructions: "Operate Ubyss: build workflows, run tasks, answer approvals, read costs. Call ubyss_guide with topic 'skill' first.",
      };
    case "ping":
      return {};
    case "tools/list":
      return {
        tools: TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { readOnlyHint: !!t.readOnly, destructiveHint: !!t.destructive, openWorldHint: false },
        })),
      };
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) throw Object.assign(new Error(`Unknown tool ${params?.name}`), { code: -32602 });
      try {
        const out = await tool.run(params.arguments ?? {});
        return { content: [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out, null, 2) }] };
      } catch (err) {
        return { content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }], isError: true };
      }
    }
    default:
      if (rid === undefined) return undefined; // a notification
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ id: null, error: { code: -32700, message: "Parse error" } });
  }
  try {
    const result = await handle(msg);
    if (msg.id !== undefined && result !== undefined) send({ id: msg.id, result });
  } catch (err) {
    if (msg.id !== undefined) send({ id: msg.id, error: { code: err.code ?? -32603, message: err.message } });
  }
});

#!/usr/bin/env node
// Ubyss MCP server: lets Claude Code, Codex or any MCP client operate a Ubyss server through its API.
// No dependencies; needs Node 18 or later. Talks MCP over stdio (one JSON-RPC message per line).
//
// The plugin has no settings form (the Claude desktop app does not start plugins whose form it cannot fill).
// The address: UBYSS_URL, else the one ubyss_connect saved, else http://localhost:8787.
// The token: UBYSS_TOKEN, else the one ubyss_connect saved for that address.
// ubyss_connect needs no copying: it asks Ubyss for a code, the person approves it on Ubyss's /connect page
// (OAuth 2.0 device authorization, RFC 8628), and the token is saved for this computer's user only in
// ~/.ubyss/mcp-tokens.json, one per server address.
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const VERSION = "0.3.12";
// A setting left empty, or a placeholder the client did not fill, falls back to the environment.
const setting = (v) => (v && !v.includes("${") ? v.trim() : "");
const clean = (u) => u.trim().replace(/\/+$/, "");
const STORE = process.env.UBYSS_MCP_TOKEN_FILE || join(homedir(), ".ubyss", "mcp-tokens.json");
const readStore = () => {
  try {
    return JSON.parse(readFileSync(STORE, "utf8"));
  } catch {
    return {};
  }
};
const writeStore = (all) => {
  mkdirSync(dirname(STORE), { recursive: true, mode: 0o700 });
  writeFileSync(STORE, JSON.stringify(all, null, 2), { mode: 0o600 });
  try {
    chmodSync(STORE, 0o600);
  } catch {
    /* Windows keeps the file in the user's own profile */
  }
};
const GIVEN = setting(process.env.UBYSS_PLUGIN_TOKEN) || process.env.UBYSS_TOKEN || process.env.CONCLAVE_TOKEN || "";
const GIVEN_URL = setting(process.env.UBYSS_PLUGIN_URL) || process.env.UBYSS_URL || process.env.CONCLAVE_URL || "";
let BASE = clean(GIVEN_URL || readStore()._default || "http://localhost:8787");
let TOKEN = GIVEN || readStore()[BASE]?.token || "";
const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..", "skills", "ubyss");
const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** Calls the Ubyss API. Answers with the parsed body, or a problem the agent can read. */
async function api(method, path, body) {
  if (!TOKEN && pending) throw new Error(waitingText(pending));
  if (!TOKEN) throw new Error(`Not connected to Ubyss at ${BASE} yet. Call ubyss_connect: it opens a page in Ubyss where the user allows this, and no token is copied by hand.`);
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
    throw new Error(`Could not reach Ubyss at ${BASE} (${cause}). Check that Ubyss is running there; for another address, call ubyss_connect with url.`);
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
        ? " The token was not accepted: it may have been removed or expired. Call ubyss_connect to connect again."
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

/** Opens a page in the person's browser, where the system allows it. */
function openBrowser(url) {
  if (process.env.UBYSS_MCP_NO_BROWSER) return false;
  // Detached, so the browser outlives this server and nothing waits for it. On Windows, "start" hands the
  // address to the default browser. cmd.exe is named by its full path: Claude starts plugins with a PATH that
  // can leave out System32, and then a bare "cmd.exe" is not found.
  const [cmd, args] =
    process.platform === "win32"
      ? [join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "cmd.exe"), ["/d", "/c", "start", '""', `"${url}"`]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: process.platform === "win32" });
    child.on("error", () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function plain(method, path, body) {
  const res = await fetch(BASE + path, { method, headers: { "content-type": "application/json", "x-requested-with": "ubyss", "user-agent": `ubyss-mcp/${VERSION}` }, body: JSON.stringify(body ?? {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${data.title ?? res.statusText}${data.detail ? `: ${data.detail}` : ""}`);
  return data;
}

/**
 * A connect request waiting for the person. ubyss_connect answers at once with the link and code (clients give a
 * tool only seconds), and this keeps asking Ubyss in the background until the person allows it, says no, or the
 * code expires; then the token is saved and every tool works.
 */
let pending = null;
/** What became of the last request, for the next ubyss_connect or tool call to report. */
let outcome = "";

function waitInBackground(p) {
  let interval = p.interval * 1000;
  const tick = async () => {
    if (pending !== p) return;
    if (Date.now() > p.expiresAt) {
      pending = null;
      outcome = "The code expired before it was approved. Call ubyss_connect again for a new one.";
      return;
    }
    let r;
    try {
      r = await plain("POST", "/v1/auth/device/token", { deviceCode: p.deviceCode });
    } catch {
      r = { status: "pending" }; // Ubyss restarting or the network blinking: keep asking
    }
    if (pending !== p) return;
    if (r.status === "slow_down") interval += 2000;
    if (r.status === "denied") {
      pending = null;
      outcome = "The user chose not to allow this in Ubyss. Nothing was connected.";
      return;
    }
    if (r.status === "expired") {
      pending = null;
      outcome = "The code expired before it was approved. Call ubyss_connect again for a new one.";
      return;
    }
    if (r.status === "approved") {
      pending = null;
      TOKEN = r.token;
      if (!GIVEN) writeStore({ ...readStore(), [BASE]: { token: r.token, org: r.orgName, user: r.userName, scopes: r.scopes, expiresAt: r.expiresAt, savedAt: new Date().toISOString() } });
      outcome = `Connected to Ubyss at ${BASE} as ${r.userName} in ${r.orgName.replace(/\.$/, "")}. It may: ${r.scopes.join(", ")}. The token lasts until ${r.expiresAt?.slice(0, 10) ?? "it is removed"} and can be removed any time in Ubyss under Settings > Access tokens.`;
      return;
    }
    setTimeout(tick, interval).unref?.();
  };
  setTimeout(tick, interval);
}

const waitingText = (p) =>
  `Waiting for the user to approve this in Ubyss. Show them this link and code: ${p.verificationUriComplete} (code ${p.userCode}). ${p.opened ? "A browser page was opened too, but it may not have appeared. " : ""}They open it while signed in to Ubyss, check the code matches, untick anything you should not do, and choose Allow. The plugin picks up the approval by itself within seconds; when they say they are done, call ubyss_connect (or any tool) again. The code works for ${Math.max(1, Math.round((p.expiresAt - Date.now()) / 60_000))} more minutes.`;

async function connect({ again, url }) {
  if (url) {
    let next;
    try {
      next = new URL(url);
    } catch {
      throw new Error(`"${url}" is not an address. Give the one you open Ubyss at, such as https://ubyss.example.com.`);
    }
    if (!/^https?:$/.test(next.protocol)) throw new Error("The address starts with https:// (or http:// on this computer).");
    const chosen = clean(next.origin);
    if (chosen !== BASE) {
      BASE = chosen;
      TOKEN = GIVEN || readStore()[BASE]?.token || "";
      pending = null;
      outcome = "";
    }
    // Remembered for the next sessions too, unless UBYSS_URL fixes the address.
    if (!GIVEN_URL) writeStore({ ...readStore(), _default: BASE });
  }
  if (TOKEN && !again) {
    try {
      const me = await api("GET", "/v1/me");
      const done = outcome.startsWith("Connected") ? outcome : `Connected to Ubyss at ${BASE} as ${me.user?.name} in ${String(me.org?.name ?? "").replace(/\.$/, "")}.`;
      outcome = "";
      return `${done}${GIVEN ? " (The token comes from UBYSS_TOKEN.)" : " To connect as someone else, call ubyss_connect with again: true."}`;
    } catch {
      /* the saved token stopped working: connect again */
    }
  }
  if (pending && pending.expiresAt > Date.now() && !again) return waitingText(pending);
  if (outcome && !again) {
    const said = outcome;
    outcome = "";
    if (!said.startsWith("Connected")) return `${said}`;
  }
  let start;
  try {
    start = await plain("POST", "/v1/auth/device", { clientName: `Claude Code on ${hostname()}`.slice(0, 60) });
  } catch (err) {
    throw new Error(`Could not reach Ubyss at ${BASE} (${err.cause?.code ?? err.message}). Check that Ubyss is running there; for another address, call ubyss_connect with url.`);
  }
  pending = { ...start, expiresAt: Date.now() + start.expiresIn * 1000, opened: openBrowser(start.verificationUriComplete) };
  outcome = "";
  waitInBackground(pending);
  return waitingText(pending);
}

/** The tools. Each wraps one route; ubyss_request reaches every other one. */
const TOOLS = [
  {
    name: "ubyss_connect",
    description:
      "Connect this plugin to Ubyss without copying a token. Answers at once with a link and a code: show both to the user, who opens the link while signed in to Ubyss and chooses Allow. The plugin picks up the approval in the background and saves the token for this computer; call ubyss_connect again after the user says they are done to confirm. Use it when another tool says it is not connected, or when the user asks to connect.",
    inputSchema: obj({
      url: { type: "string", description: "The Ubyss address, if it is not http://localhost:8787 (for example https://ubyss.example.com). Remembered for later sessions." },
      again: { type: "boolean", description: "Connect again even if a token works (to switch person or organisation)." },
    }),
    run: connect,
  },
  {
    name: "ubyss_disconnect",
    description: "Forget the token saved for this Ubyss address on this computer. Remove it in Ubyss under Settings > Access tokens too, so it stops working.",
    inputSchema: obj({}),
    destructive: true,
    run: () => {
      const all = readStore();
      const had = !!all[BASE];
      delete all[BASE];
      writeStore(all);
      if (!GIVEN) TOKEN = "";
      return had ? `Forgot the saved token for ${BASE}. Remove it in Ubyss under Settings > Access tokens so it stops working.` : `No token was saved for ${BASE}.`;
    },
  },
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
        instructions: `Operate Ubyss: build workflows, run tasks, answer approvals, read costs. Call ubyss_guide with topic 'skill' first.${TOKEN ? "" : " Not connected yet: call ubyss_connect, which asks the user to approve it in Ubyss."}`,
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

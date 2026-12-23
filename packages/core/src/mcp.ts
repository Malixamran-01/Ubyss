import type { InputField, RunStatus } from "@ubyss/contract";
import type { Db } from "@ubyss/db";
import { Access, type Principal } from "./access";
import { UbyssError } from "./errors";
import type { Orchestrator } from "./orchestrator";

/**
 * Task types as MCP tools (MVP item 33). Stateless Streamable HTTP: each POST is one JSON-RPC message (or a batch)
 * answered with one JSON reply, so any server behind any load balancer can take any request. A task type is a tool
 * once someone offers it; its brief fields are the tool's input schema. Calls run as the token's owner.
 */

export const MCP_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"] as const;
/** How long a call waits for its task before answering with the task's id instead. */
const WAIT_MS = 25_000;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}
export interface McpReply {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

interface ToolRow {
  id: string;
  key: string;
  name: string;
  description: string;
  input_fields: InputField[];
}

/** A tool name MCP clients accept: letters, digits, _ and -, at most 64. */
export const toolName = (key: string) => key.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);

/** The JSON Schema of a brief: each field a string, files as their link or id. */
export function briefSchema(fields: InputField[]): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const f of fields) {
    properties[f.key] = {
      type: "string",
      title: f.label,
      ...(f.type === "file" ? { description: "A file id from this workspace, or a public link" } : f.placeholder ? { description: f.placeholder } : {}),
      ...(f.default ? { default: f.default } : {}),
    };
  }
  const required = fields.filter((f) => f.required && !f.default).map((f) => f.key);
  return { type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

const GET_TASK = {
  name: "get_task",
  title: "Read a task",
  description: "The status and result of a task a tool started, by its id. Use it when a call answered before the task finished.",
  inputSchema: { type: "object", properties: { taskId: { type: "string" } }, required: ["taskId"], additionalProperties: false },
  annotations: { readOnlyHint: true },
};

export class McpTools {
  private readonly access = new Access();
  constructor(
    private readonly db: Db,
    private readonly orchestrator: Orchestrator,
    private readonly version: string,
    private readonly waitMs = WAIT_MS,
  ) {}

  /** Answer one POST body. Notifications get nothing back (the route answers 202). */
  async handle(p: Principal, workspaceId: string, body: unknown, only?: string): Promise<McpReply | McpReply[] | null> {
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => this.one(p, workspaceId, m, only)))).filter((r): r is McpReply => !!r);
      return out.length ? out : null;
    }
    return this.one(p, workspaceId, body, only);
  }

  private async one(p: Principal, workspaceId: string, raw: unknown, only?: string): Promise<McpReply | null> {
    const msg = raw as Partial<Request>;
    const id = msg && (typeof msg.id === "string" || typeof msg.id === "number") ? msg.id : null;
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return { jsonrpc: "2.0", id, error: { code: -32600, message: "Not a JSON-RPC 2.0 request" } };
    // Notifications (no id) need no answer.
    if (msg.id === undefined) return null;
    try {
      return { jsonrpc: "2.0", id, result: await this.call(p, workspaceId, msg.method, msg.params ?? {}, only) };
    } catch (err) {
      if (err instanceof RpcError) return { jsonrpc: "2.0", id, error: { code: err.code, message: err.message } };
      if (err instanceof UbyssError) return { jsonrpc: "2.0", id, error: { code: err.status === 403 ? -32001 : -32602, message: err.detail ?? err.title } };
      throw err;
    }
  }

  private async call(p: Principal, workspaceId: string, method: string, params: Record<string, unknown>, only?: string): Promise<unknown> {
    switch (method) {
      case "initialize": {
        const asked = String(params.protocolVersion ?? "");
        return {
          protocolVersion: (MCP_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "ubyss", title: "Ubyss", version: this.version },
          instructions: "Each tool starts a task in this Ubyss workspace and returns its result. Tasks may cost money and may wait for a person's approval; get_task reads one later.",
        };
      }
      case "ping":
        return {};
      case "tools/list": {
        const rows = await this.tools(p, workspaceId, only);
        return {
          tools: [
            ...rows.map((t) => ({
              name: toolName(t.key),
              title: t.name,
              description: (t.description || `Run the ${t.name} task`).slice(0, 1000),
              inputSchema: briefSchema(t.input_fields),
            })),
            GET_TASK,
          ],
        };
      }
      case "tools/call": {
        const name = String(params.name ?? "");
        const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        if (name === "get_task") return this.read(p, workspaceId, String(args.taskId ?? ""));
        const tool = (await this.tools(p, workspaceId, only)).find((t) => toolName(t.key) === name);
        if (!tool) throw new RpcError(-32602, `Unknown tool: ${name}`);
        await this.access.ensure(this.db, p, "task:run", workspaceId);
        const brief: Record<string, string> = {};
        for (const f of tool.input_fields) {
          const v = args[f.key];
          if (v !== undefined && v !== null) brief[f.key] = typeof v === "string" ? v : JSON.stringify(v);
        }
        const missing = tool.input_fields.filter((f) => f.required && !f.default && !brief[f.key]?.trim());
        if (missing.length) return text(`Fill in ${missing.map((f) => f.key).join(", ")}.`, true);
        const run = await this.orchestrator.start(p, { workspaceId, taskTypeId: tool.id, brief });
        return this.wait(p, workspaceId, run.id);
      }
      default:
        throw new RpcError(-32601, `Unknown method: ${method}`);
    }
  }

  private async tools(p: Principal, workspaceId: string, only?: string): Promise<ToolRow[]> {
    await this.access.ensure(this.db, p, "workspace:read", workspaceId);
    return this.db.query<ToolRow>(
      `select t.id, t.key, t.name, t.description, t.input_fields from task_types t join workspaces w on w.id = t.workspace_id
        where t.workspace_id = $1 and w.org_id = $2 and t.mcp and t.archived_at is null and ($3::text is null or t.key = $3) order by t.name`,
      [workspaceId, p.orgId, only ?? null],
    );
  }

  /** Wait for the task to end, up to a limit; then answer with what there is. */
  private async wait(p: Principal, workspaceId: string, runId: string): Promise<unknown> {
    const until = Date.now() + this.waitMs;
    for (;;) {
      const done = await this.read(p, workspaceId, runId);
      if (done.structuredContent.status !== "queued" && done.structuredContent.status !== "running") return done;
      if (Date.now() > until) return done;
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  private async read(p: Principal, workspaceId: string, runId: string) {
    await this.access.ensure(this.db, p, "workspace:read", workspaceId);
    const [r] = await this.db.query<{ id: string; status: RunStatus; output: string | null; error: string | null }>(
      `select r.id, r.status, r.output, r.error from runs r where r.id = $1 and r.workspace_id = $2 and r.org_id = $3`,
      [runId, workspaceId, p.orgId],
    );
    if (!r) throw new RpcError(-32602, "No such task in this workspace");
    const output = r.output;
    const status = r.status;
    const message =
      status === "succeeded"
        ? (output ?? "Done")
        : status === "failed"
          ? `The task failed${r.error ? `: ${r.error}` : ""}`
          : status === "waiting"
            ? `Waiting for a person in Ubyss (an approval or a question). Task ${r.id}; read it later with get_task.`
            : status === "cancelled"
              ? "The task was stopped"
              : `Still running. Task ${r.id}; read it later with get_task.`;
    return { ...text(message, status === "failed"), structuredContent: { taskId: r.id, status, output } as Record<string, Json> };
  }
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], isError });


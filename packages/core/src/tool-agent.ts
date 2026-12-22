import type { ChatMessage, ModelTool, ModelToolCall } from "@ubyss/contract";
import { readJson } from "./render";
import type { Queryable } from "@ubyss/db";

/**
 * Helpers for the built-in agent step (MVP item 37): the names tools are offered under, the JSON protocol for
 * models without native tool calls, and memory kept by key.
 */

/** A tool the agent may call, and where the call goes. */
export type AgentTarget =
  | { kind: "tool"; name: string; connectionId: string; connectionName: string; tool: string; ask: boolean; schema: Record<string, unknown>; description: string; askReason: string }
  | { kind: "task"; name: string; taskType: string; taskTypeName: string; description: string; schema: Record<string, unknown> };

/** What the step keeps in run_steps.input between turns, so a pause (an approval, a sub-task) can resume. */
export interface AgentState {
  messages: ChatMessage[];
  turns: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
  fixed: boolean;
  /** Calls made so far, for the trace. */
  calls: { name: string; ok: boolean; note?: string }[];
  /** The round of calls being worked through, and the results so far. */
  round?: { calls: ModelToolCall[]; results: { id: string; content: string; isError?: boolean }[] };
  /** What the step waits on. */
  waiting?: { kind: "ask"; callId: string } | { kind: "task"; callId: string; runId: string };
  /** Calls a person allowed in this step, by tool name. */
  allowed: string[];
}

export const newAgentState = (messages: ChatMessage[]): AgentState => ({ messages, turns: 0, costUsd: 0, tokensIn: 0, tokensOut: 0, fixed: false, calls: [], allowed: [] });

/** Tool names models accept: letters, digits, _ and -, at most 64. Clashes get a number. */
export function toolName(raw: string, taken: Set<string>): string {
  const base = raw.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "tool";
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base.slice(0, 58)}_${i}`;
  taken.add(name);
  return name;
}

export const asModelTool = (t: AgentTarget): ModelTool => ({ name: t.name, description: t.description.slice(0, 1_000), inputSchema: t.schema });

/** For a model without native tool calls: the tools and the answer format, as instructions. */
export function protocolNote(tools: ModelTool[]): string {
  if (!tools.length) return "";
  const list = tools.map((t) => `- ${t.name}: ${t.description || "no description"}\n  inputs: ${JSON.stringify(t.inputSchema).slice(0, 2_000)}`).join("\n");
  return [
    "",
    "---",
    "You can call these tools:",
    list,
    "",
    'To call tools, answer with only a JSON object: {"tool_calls": [{"name": "<tool>", "arguments": {...}}]}.',
    "You will get their results, and can call more. When you are done, answer normally, without that object.",
  ].join("\n");
}

/** Tool calls written in the JSON protocol, or none when the answer is the final one. */
export function readProtocolCalls(text: string, names: Set<string>, turn: number): ModelToolCall[] {
  const parsed = readJson(text) as { tool_calls?: unknown } | undefined;
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.tool_calls)) return [];
  const calls: ModelToolCall[] = [];
  for (const [i, c] of parsed.tool_calls.entries()) {
    const call = c as { name?: unknown; arguments?: unknown };
    if (typeof call.name !== "string" || !names.has(call.name)) continue;
    const args = call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments) ? (call.arguments as Record<string, unknown>) : {};
    calls.push({ id: `t${turn}_${i}`, name: call.name, args });
  }
  return calls.slice(0, 10);
}

/** Messages for a model without native calls: calls and results as plain text. */
export function asPlainMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) =>
    m.toolCalls?.length
      ? { role: "assistant", content: JSON.stringify({ tool_calls: m.toolCalls.map((c) => ({ name: c.name, arguments: c.args })) }) }
      : m.toolResults?.length
        ? { role: "user", content: m.toolResults.map((r) => `Result of ${r.id}${r.isError ? " (failed)" : ""}:\n${r.content}`).join("\n\n") }
        : m,
  );
}

/** A tool result as text the model reads, cut to a size that fits a context. */
export function resultText(value: unknown, limit = 20_000): string {
  const text = typeof value === "string" ? value : (JSON.stringify(value, null, 1) ?? "");
  return text.length > limit ? `${text.slice(0, limit)}\n… (${text.length - limit} more characters cut)` : text;
}

/** The messages remembered under a key, oldest first. */
export async function loadMemory(q: Queryable, workspaceId: string, key: string): Promise<ChatMessage[]> {
  const [row] = await q.query<{ messages: ChatMessage[] }>(`select messages from agent_memory where workspace_id = $1 and key = $2`, [workspaceId, key.slice(0, 200)]);
  return Array.isArray(row?.messages) ? row.messages : [];
}

/**
 * Keep the newest messages under the key. Only plain turns are kept (the brief and the answers): tool calls and
 * their results stay in the task's trace, so memory never replays a call.
 */
export async function saveMemory(q: Queryable, workspaceId: string, key: string, messages: ChatMessage[], window: number): Promise<void> {
  const plain = messages.filter((m) => !m.toolCalls?.length && !m.toolResults?.length && m.content).map((m) => ({ role: m.role, content: m.content.slice(0, 20_000) }));
  await q.query(
    `insert into agent_memory (workspace_id, key, messages, updated_at) values ($1, $2, $3::jsonb, now())
     on conflict (workspace_id, key) do update set messages = excluded.messages, updated_at = now()`,
    [workspaceId, key.slice(0, 200), JSON.stringify(plain.slice(-window))],
  );
}

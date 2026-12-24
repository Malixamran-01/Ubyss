import type { Db } from "@ubyss/db";
import { newId, type InputField, type ToolOption } from "@ubyss/contract";
import type { Connections } from "./connections";
import { UbyssError, type Actor } from "./errors";
import { decide, type Policies } from "./policies";

export type OptionsFrom = NonNullable<InputField["optionsFrom"]>;

/** Reads a dotted path such as "data" or "result.items" from a JSON value. */
function at(value: unknown, path: string): unknown {
  return path.split(".").filter(Boolean).reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), value);
}

/** The list in an answer: the named path, else the answer itself, else the first of data, items, models or results that is a list. */
export function listIn(body: unknown, path?: string): unknown[] {
  if (path) {
    const found = at(body, path);
    return Array.isArray(found) ? found : [];
  }
  if (Array.isArray(body)) return body;
  for (const k of ["data", "items", "models", "results"]) {
    const found = at(body, k);
    if (Array.isArray(found)) return found;
  }
  return [];
}

/** Turns an API's list into choices: strings as they are, objects by their value and label fields. Duplicates go, order stays. */
export function toOptions(list: unknown[], from: Pick<OptionsFrom, "value" | "label" | "contains">): ToolOption[] {
  const valueKey = from.value || "id";
  const labelKey = from.label || valueKey;
  const needle = from.contains?.trim().toLowerCase();
  const seen = new Set<string>();
  const out: ToolOption[] = [];
  for (const item of list) {
    const raw = typeof item === "object" && item !== null ? at(item, valueKey) : item;
    if (raw === undefined || raw === null || typeof raw === "object") continue;
    const value = String(raw).slice(0, 200);
    if (!value || seen.has(value)) continue;
    const labelRaw = typeof item === "object" && item !== null ? at(item, labelKey) : item;
    const label = labelRaw === undefined || labelRaw === null || typeof labelRaw === "object" ? value : String(labelRaw).slice(0, 200);
    if (needle && !value.toLowerCase().includes(needle) && !label.toLowerCase().includes(needle)) continue;
    seen.add(value);
    out.push({ value, label });
    if (out.length >= 1_000) break;
  }
  return out;
}

/**
 * The choices of a select field that reads them from an API: a GET through a workspace role filled by a REST API
 * connection, with its saved sign-in. The workspace's and organisation's rules apply, and answers are kept a minute.
 */
export class FieldOptions {
  private cache = new Map<string, { at: number; options: ToolOption[] }>();

  constructor(
    private readonly db: Db,
    private readonly connections: Connections,
    private readonly policies: Policies,
  ) {}

  async load(actor: Actor, workspaceId: string, from: OptionsFrom): Promise<ToolOption[]> {
    const [role] = await this.db.query<{ name: string; connection_id: string | null; org_id: string; module_id: string | null; conn_name: string | null }>(
      `select r.name, r.connection_id, w.org_id, c.module_id, c.name as conn_name
         from roles r join workspaces w on w.id = r.workspace_id left join connections c on c.id = r.connection_id
        where r.workspace_id = $1 and r.key = $2`,
      [workspaceId, from.role],
    );
    if (!role) throw new UbyssError(404, "Role not found", `This workspace has no role "${from.role}".`);
    if (!role.connection_id) throw new UbyssError(409, "Role not filled", `${role.name} has no connection yet.`);
    if (role.module_id !== "ubyss/http-api") throw new UbyssError(409, "Not a REST API", `${role.name} must use a REST API connection to load choices.`);

    const { org, workspace } = await this.policies.sourcesFor(this.db, role.org_id, workspaceId);
    const policy = decide([org, workspace], { connectionId: role.connection_id, connectionName: role.conn_name ?? role.name, tool: "request", sensitive: false, approvedBefore: false });
    if (!policy.allowed) throw new UbyssError(403, "Not allowed", policy.reason);

    const key = `${role.connection_id}|${from.path}|${from.list ?? ""}|${from.value ?? ""}|${from.label ?? ""}|${from.contains ?? ""}`;
    const kept = this.cache.get(key);
    if (kept && Date.now() - kept.at < 60_000) return kept.options;

    const { instance } = await this.connections.instance({ ...actor, workspaceId }, role.connection_id);
    if (!instance.ports.tool) throw new UbyssError(409, "No tools", `${role.conn_name} gives no tools.`);
    const callId = newId();
    let data: unknown;
    try {
      ({ data } = await instance.ports.tool.call("request", { method: "GET", path: from.path, response: "json" }, {
        call: {
          callId,
          runId: callId,
          parentCallId: null,
          depth: 0,
          nodeId: role.connection_id,
          input: { data: { method: "GET", path: from.path } },
          budget: { usd: 0 },
          permissions: [`call:node:${role.connection_id}`, `call:tool:${role.connection_id}:request`],
          trace: { traceparent: `00-${callId.replace(/-/g, "")}-${callId.replace(/-/g, "").slice(0, 16)}-01` },
          idempotencyKey: callId,
        },
        signal: AbortSignal.timeout(20_000),
        emit: () => {},
      }));
    } catch (err) {
      throw new UbyssError(502, "Couldn't load the choices", `${role.conn_name} answered: ${err instanceof Error ? err.message : String(err)}`.slice(0, 400));
    }
    const options = toOptions(listIn(data, from.list), from);
    this.cache.set(key, { at: Date.now(), options });
    if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value!);
    return options;
  }
}

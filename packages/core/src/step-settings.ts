import type { Db } from "@ubyss/db";
import { newId, type StepSettingDto, type ToolInfo, type ToolOption, type WorkflowDefinition } from "@ubyss/contract";
import type { Connections } from "./connections";
import { UbyssError, type Actor } from "./errors";
import { listIn, toOptions } from "./field-options";
import { decide, type Policies } from "./policies";

type Schema = { type?: string; enum?: unknown[]; anyOf?: Schema[]; title?: string; description?: string; properties?: Record<string, Schema>; required?: string[] };

/** A tool that lists models, by its name: list_models, models, get_models. */
const LIST_MODELS = /^(list_?models|get_?models|models)$/i;
/** Arguments that name a model. */
const MODEL_ARG = /^(model|model_?id|modelId)$/;

function enumOf(s: Schema | undefined): string[] | null {
  if (!s) return null;
  const direct = s.enum?.filter((v): v is string | number => typeof v === "string" || typeof v === "number").map(String);
  if (direct?.length) return direct;
  for (const alt of s.anyOf ?? []) {
    const found = enumOf(alt);
    if (found) return found;
  }
  return null;
}

/** A literal the workflow sets, or null when it reads the brief, another step or a variable. */
function literal(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : null;
  return s !== null && !s.includes("{{") ? s : null;
}

/**
 * The arguments to fill a model-listing tool with for one target tool: each required choice takes the option that
 * the target's name contains, so generate_video lists video models. Null when one can't be decided.
 */
function listArgs(list: ToolInfo, target: string): Record<string, string> | null {
  const schema = list.inputSchema as Schema;
  const args: Record<string, string> = {};
  for (const key of schema.required ?? []) {
    const choices = enumOf(schema.properties?.[key]);
    const pick = choices?.find((c) => target.toLowerCase().includes(c.toLowerCase()));
    if (!pick) return null;
    args[key] = pick;
  }
  return args;
}

/** Reads choices out of a tool's answer: structured data first, else JSON text, else one choice per line. */
export function choicesFromAnswer(data: unknown): ToolOption[] {
  let body: unknown = data;
  if (body && typeof body === "object" && ("structured" in body || "text" in body)) {
    const d = body as { structured?: unknown; text?: unknown };
    body = d.structured ?? d.text;
  }
  if (typeof body === "string") {
    const text = body;
    try {
      body = JSON.parse(text);
    } catch {
      return toOptions(text.split("\n").map((l: string) => l.trim()).filter(Boolean), {});
    }
  }
  const list = listIn(body);
  const first = list.find((x) => x && typeof x === "object") as Record<string, unknown> | undefined;
  if (!first) return toOptions(list, {});
  const value = ["id", "model_id", "model", "name", "slug"].find((k) => typeof first[k] === "string" || typeof first[k] === "number");
  if (!value) return [];
  const label = ["display_name", "displayName", "title", "name"].find((k) => k !== value && typeof first[k] === "string");
  const options = toOptions(list, { value, label: label ?? value });
  // A display name alone can hide which id is chosen, so both show.
  return label ? options.map((o) => (o.label === o.value ? o : { ...o, label: `${o.label} · ${o.value}` })) : options;
}

/**
 * Settings a task can change for one run, found from the tools its steps call: arguments with fixed choices, and a
 * model argument where the same connection can list its models. Nothing is set up per connection.
 */
export class StepSettings {
  private cache = new Map<string, { at: number; options: ToolOption[] }>();

  constructor(
    private readonly db: Db,
    private readonly connections: Connections,
    private readonly policies: Policies,
  ) {}

  private async workflowOf(workspaceId: string, taskTypeKey: string): Promise<WorkflowDefinition> {
    const [tt] = await this.db.query<{ workflow: WorkflowDefinition }>(`select workflow from task_types where workspace_id = $1 and key = $2`, [workspaceId, taskTypeKey]);
    if (!tt) throw new UbyssError(404, "Task type not found");
    return tt.workflow;
  }

  private async found(actor: Actor, workspaceId: string, workflow: WorkflowDefinition): Promise<(StepSettingDto & { connectionId: string; list?: { tool: string; args: Record<string, string> } })[]> {
    // The REST API's request tool takes a method, a path and a body, not settings; its choice fields cover it.
    const roles = await this.db.query<{ key: string; name: string; connection_id: string | null; model: string | null }>(
      `select r.key, r.name, r.connection_id, r.model from roles r left join connections c on c.id = r.connection_id
        where r.workspace_id = $1 and r.port = 'tool@1' and c.module_id is distinct from 'ubyss/http-api'`,
      [workspaceId],
    );
    const byKey = new Map(roles.map((r) => [r.key, r]));
    const tools = new Map<string, ToolInfo[]>();
    const out: (StepSettingDto & { connectionId: string; list?: { tool: string; args: Record<string, string> } })[] = [];
    for (const step of workflow.steps) {
      if (step.kind !== "tool" || step.disabled || step.http) continue;
      const role = byKey.get(step.role);
      if (!role?.connection_id || !role.model) continue;
      if (!tools.has(role.connection_id)) {
        const listed = await this.connections.tools({ ...actor, workspaceId }, role.connection_id).catch(() => [] as ToolInfo[]);
        tools.set(role.connection_id, listed);
      }
      const offered = tools.get(role.connection_id)!;
      const tool = offered.find((t) => t.name === role.model);
      const props = (tool?.inputSchema as Schema | undefined)?.properties ?? {};
      const lister = offered.find((t) => LIST_MODELS.test(t.name) && t.name !== role.model);
      for (const [arg, schema] of Object.entries(props)) {
        const current = literal(step.args?.[arg]);
        const base = { step: step.key, stepName: role.name, arg, label: schema.title || arg, ...(schema.description ? { description: schema.description.split("\n")[0]!.trim().slice(0, 200) } : {}), current, connectionId: role.connection_id };
        const fixed = enumOf(schema);
        if (fixed) {
          out.push({ ...base, options: fixed.slice(0, 200) });
          continue;
        }
        if (MODEL_ARG.test(arg) && lister) {
          const args = listArgs(lister, role.model);
          if (args) out.push({ ...base, dynamic: true, list: { tool: lister.name, args } });
        }
      }
    }
    return out;
  }

  /** The settings of a task type's steps, without loading any choices. */
  async list(actor: Actor, workspaceId: string, taskTypeKey: string): Promise<StepSettingDto[]> {
    const found = await this.found(actor, workspaceId, await this.workflowOf(workspaceId, taskTypeKey));
    return found.map(({ connectionId: _c, list: _l, ...dto }) => dto);
  }

  /** The choices of one setting that loads them from its connection. */
  async options(actor: Actor, workspaceId: string, taskTypeKey: string, stepKey: string, arg: string): Promise<ToolOption[]> {
    const found = await this.found(actor, workspaceId, await this.workflowOf(workspaceId, taskTypeKey));
    const setting = found.find((s) => s.step === stepKey && s.arg === arg);
    if (!setting) throw new UbyssError(404, "Setting not found", `Step ${stepKey} has no setting "${arg}".`);
    if (setting.options) return setting.options.map((v) => ({ value: v, label: v }));
    if (!setting.list) return [];

    const [ws] = await this.db.query<{ org_id: string }>(`select org_id from workspaces where id = $1`, [workspaceId]);
    const { org, workspace } = await this.policies.sourcesFor(this.db, ws!.org_id, workspaceId);
    const policy = decide([org, workspace], { connectionId: setting.connectionId, connectionName: setting.stepName, tool: setting.list.tool, sensitive: false, approvedBefore: false });
    if (policy.effect === "deny") throw new UbyssError(403, "Not allowed", policy.reason);

    const key = `${setting.connectionId}|${setting.list.tool}|${JSON.stringify(setting.list.args)}`;
    const kept = this.cache.get(key);
    if (kept && Date.now() - kept.at < 60_000) return kept.options;
    const { instance } = await this.connections.instance({ ...actor, workspaceId }, setting.connectionId);
    if (!instance.ports.tool) return [];
    const callId = newId();
    const hex = callId.replace(/-/g, "");
    let data: unknown;
    try {
      ({ data } = await instance.ports.tool.call(setting.list.tool, setting.list.args, {
        call: {
          callId,
          runId: callId,
          parentCallId: null,
          depth: 0,
          nodeId: setting.connectionId,
          input: { data: setting.list.args },
          budget: { usd: 0 },
          permissions: [`call:node:${setting.connectionId}`, `call:tool:${setting.connectionId}:${setting.list.tool}`],
          trace: { traceparent: `00-${hex}-${hex.slice(0, 16)}-01` },
          idempotencyKey: callId,
        },
        signal: AbortSignal.timeout(20_000),
        emit: () => {},
      }));
    } catch (err) {
      throw new UbyssError(502, "Couldn't load the choices", (err instanceof Error ? err.message : String(err)).slice(0, 400));
    }
    const options = choicesFromAnswer(data);
    this.cache.set(key, { at: Date.now(), options });
    if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value!);
    return options;
  }

  /**
   * Writes the settings a person chose into the task's own copy of the workflow. Only settings this workflow offers
   * are taken; a value outside fixed choices is refused.
   */
  async apply(actor: Actor, workspaceId: string, workflow: WorkflowDefinition, chosen: Record<string, Record<string, string>>): Promise<WorkflowDefinition> {
    const entries = Object.entries(chosen).flatMap(([step, args]) => Object.entries(args).filter(([, v]) => v !== "").map(([arg, value]) => ({ step, arg, value })));
    if (!entries.length) return workflow;
    const found = await this.found(actor, workspaceId, workflow);
    const errors: string[] = [];
    const steps = workflow.steps.map((s) => ({ ...s })) as WorkflowDefinition["steps"];
    for (const e of entries) {
      const setting = found.find((f) => f.step === e.step && f.arg === e.arg);
      if (!setting) {
        errors.push(`Step ${e.step} has no setting "${e.arg}".`);
        continue;
      }
      if (setting.options && !setting.options.includes(e.value)) {
        errors.push(`${setting.label} must be one of: ${setting.options.join(", ")}.`);
        continue;
      }
      const step = steps.find((s) => s.key === e.step);
      if (step && step.kind === "tool") step.args = { ...(step.args ?? {}), [e.arg]: e.value.slice(0, 2_000) };
    }
    if (errors.length) throw new UbyssError(422, "Check the settings", errors.join(" "));
    return { ...workflow, steps };
  }
}

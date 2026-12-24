import { cronDates } from "@ubyss/contract/cron";
import { jwtVerify } from "jose";
import { readFile, saveUpload, fileUrl, stageOutputs, validateUpload } from "./files";
import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { KEY_SALT, LEGACY_CAUSE_HEADER } from "./legacy";
import {
  NodeCallError,
  SYSTEM_EVENTS,
  newId,
  type ChannelRequest,
  type FormSentDto,
  type ChatSettings,
  type FormSettings,
  type PublicFormDto,
  validateBrief,
  withDefaults,
  type ChannelEvent,
  type IncomingEvent,
  type InputField,
  type TriggerCondition,
  type TriggerDto,
  type TriggerEventDto,
  type TriggerFilter,
  type TriggerInput,
  type TriggerOptions,
  type TriggerOutcome,
  type TriggerPortV1,
  type TriggerSchedule,
  type TriggerSourceDto,
  type TriggerTestDto,
} from "@ubyss/contract";
import { iso, json, num, type Db, type Queryable } from "@ubyss/db";
import { Access, isRole, type Principal } from "./access";
import { audit, type Connections } from "./connections";
import { UbyssError, invalid, notFound, type Actor } from "./errors";
import type { ModuleRegistry } from "./modules";
import { localClock } from "./notifications";
import { CAUSE_HEADER, MAX_CHAIN, readCause } from "./cause";
import { echoOf } from "./echoes";
import { isNear, repeatKey, type RepeatKey } from "./repeats";
import { monthStart } from "./workspaces";
import type { ListCursor } from "./dto";
import type { Orchestrator } from "./orchestrator";
import type { EventBus } from "./events";

/**
 * Triggers (SRS 4.11): what starts a task without a person pressing Run.
 * - A schedule starts one at set times.
 * - A webhook starts one when another system calls the trigger's own address.
 * - An event trigger starts one when something happens in a connected system
 *   (an issue opened, a new item in a feed), through a module's trigger port.
 *
 * Webhooks and events go through one inbox: every event is kept first, keyed
 * on the sender's own id, and answered at once; matching happens after. So a
 * sender's retry never starts a second task, a slow workflow never makes the
 * sender time out, and every event can be looked at and started again.
 *
 * Whatever starts it, the task is an ordinary one: it runs as the person who
 * made the trigger, with their permissions, inside the workspace's budgets and
 * rules, and it shows where it came from.
 */
interface TriggerRow {
  token_hash?: string;
  id: string;
  org_id: string;
  workspace_id: string;
  task_type_id: string;
  task_type_name?: string;
  kind: "schedule" | "webhook" | "event" | "system" | "form" | "chat";
  name: string;
  schedule: TriggerSchedule | null;
  brief: Record<string, string>;
  enabled: boolean;
  created_by: string;
  created_by_name?: string | null;
  connection_id: string | null;
  connection_name?: string | null;
  event_types: string[] | null;
  filter: TriggerFilter | null;
  options: TriggerOptions | null;
  last_event_at: Date | null;
  last_fired_at: Date | null;
  next_fire_at: Date | null;
  last_run_id: string | null;
  last_error: string | null;
  created_at: Date;
}

interface EventRow {
  id: string;
  org_id: string;
  source: string;
  external_id: string;
  type: string;
  subject: string | null;
  summary: string | null;
  link: string | null;
  actor: IncomingEvent["actor"] | null;
  data: unknown;
  duplicates: number;
  received_at: Date;
  fingerprint?: string | null;
  simhash?: string | null;
  cause_run_id?: string | null;
  echo_of?: string | null;
}

interface Decision {
  outcome: TriggerOutcome;
  reason: string | null;
  brief: Record<string, string>;
  /** Triggers further up, when a task's own call to this server produced the event. */
  chain?: Hop[];
  /** A loop guard decided, so the trigger should show why. */
  guard?: boolean;
}

/** One trigger in a run's chain: the trigger that started it, then those that started the tasks before it. */
type Hop = {
  trigger?: string;
  kind?: string;
  name?: string;
  subject?: string;
  /** The task whose call set this trigger off. */
  from?: string;
};

/** Near-identical events that may start tasks in an hour before the next is held. */
const REPEATS_PER_HOUR = 2;
/** Tasks every trigger of a workspace may start in ten minutes before the rest are held. */
const BURST_PER_10_MIN = 30;
/** Share of the monthly budget a workspace may spend in an hour before triggers hold their events. */
const HOURLY_SPEND_SHARE = 0.25;

const MIN_INTERVAL = 5;
/** More tasks than this from one trigger in an hour is more likely a loop than work. Past it, events are held. */
const MAX_PER_HOUR = 60;
/** How long events are kept, for the log, for replay and to recognise late retries (senders retry for up to 3 days). */
const KEEP_DAYS = 30;
const POLL_MS = 60_000;
const OPS = new Set<TriggerCondition["op"]>(["is", "is_not", "contains", "not_contains", "starts_with", "exists", "not_exists"]);
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** When a schedule next fires after `from`. Daily times are in the schedule's own time zone. */
export function nextFire(schedule: TriggerSchedule, from: Date): Date {
  if (schedule.mode === "cron") return cronDates(schedule.expression, schedule.timeZone, from, 1)[0]!;
  if (schedule.mode === "interval") return new Date(from.getTime() + Math.max(MIN_INTERVAL, schedule.everyMinutes) * 60_000);
  const [h, m] = schedule.at.split(":").map(Number) as [number, number];
  const target = h * 60 + m;
  const days = schedule.days?.length ? new Set(schedule.days) : null;
  let candidate = new Date(Math.floor(from.getTime() / 60_000) * 60_000);
  for (let i = 0; i < 9; i += 1) {
    const now = localClock(candidate, schedule.timeZone).minutes;
    const ahead = (target - now + 1440) % 1440 || (i === 0 ? 1440 : 0);
    candidate = new Date(candidate.getTime() + ahead * 60_000);
    // A clock change on the way moves the local time; correct for it.
    const drift = target - localClock(candidate, schedule.timeZone).minutes;
    if (drift !== 0 && Math.abs(drift) <= 120) candidate = new Date(candidate.getTime() + drift * 60_000);
    if (candidate > from && (!days || days.has(localClock(candidate, schedule.timeZone).weekday))) return candidate;
    candidate = new Date(candidate.getTime() + 60_000);
  }
  return new Date(from.getTime() + 24 * 3_600_000);
}

/** Read a dotted path ("data.issue.title", "tags.0") out of a value. */
export function readPath(value: unknown, path: string): unknown {
  let at: unknown = value;
  for (const part of path.split(".").filter(Boolean)) at = at && typeof at === "object" ? (at as Record<string, unknown>)[part] : undefined;
  return at;
}

const text = (v: unknown): string => (v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** The fields of an event that filters and the brief can read. */
function eventView(e: Pick<EventRow, "id" | "type" | "subject" | "summary" | "link" | "actor" | "data" | "received_at"> | (IncomingEvent & { received_at?: Date })): Record<string, unknown> {
  return {
    id: "external_id" in e ? (e as EventRow).external_id : e.id,
    type: e.type,
    subject: e.subject ?? null,
    summary: e.summary ?? null,
    link: e.link ?? null,
    actor: e.actor ?? null,
    data: e.data ?? null,
  };
}

/**
 * Fill a brief from what set the trigger off. {{event.field}} reads the event
 * (dots go deeper: {{event.data.issue.title}}, {{event.actor.name}}),
 * {{payload.field}} reads a webhook's JSON or an event's data, and {{date}}
 * and {{time}} are when it fired. Nothing here runs code.
 */
export function fillBrief(templates: Record<string, string>, ctx: { payload?: unknown; event?: unknown; date: string; time: string }): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, template] of Object.entries(templates)) {
    const value = template
      .replace(/\{\{\s*(payload|event)((?:\.[A-Za-z0-9_-]+)*)\s*\}\}/g, (_m, root: string, path: string) => text(readPath(root === "event" ? ctx.event : ctx.payload, path)))
      .replace(/\{\{\s*date\s*\}\}/g, ctx.date)
      .replace(/\{\{\s*time\s*\}\}/g, ctx.time)
      .trim();
    if (value) out[key] = value.slice(0, 20_000);
  }
  return out;
}

/** Does an event's type match one of a trigger's patterns ("issues.opened", "issues.*", "*")? */
export function typeMatches(patterns: string[], type: string): boolean {
  return patterns.some((p) => p === "*" || p === type || (p.endsWith(".*") && type.startsWith(p.slice(0, -1))));
}

const OP_WORDS: Record<TriggerCondition["op"], string> = {
  is: "is",
  is_not: "is not",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  exists: "is there",
  not_exists: "is not there",
};

function holds(c: TriggerCondition, view: Record<string, unknown>): boolean {
  const raw = readPath(view, c.path);
  const present = raw !== undefined && raw !== null && raw !== "";
  const have = (Array.isArray(raw) ? raw.map(text) : [text(raw)]).map((s) => s.toLowerCase());
  const want = (c.value ?? "").toLowerCase();
  switch (c.op) {
    case "exists":
      return present;
    case "not_exists":
      return !present;
    case "is":
      return have.some((s) => s === want);
    case "is_not":
      return !have.some((s) => s === want);
    case "contains":
      return have.some((s) => s.includes(want));
    case "not_contains":
      return !have.some((s) => s.includes(want));
    case "starts_with":
      return have.some((s) => s.startsWith(want));
  }
}

/** Why an event does not pass a filter, or null when it does. Text comparisons ignore case; a list passes when one item does. */
export function filterMiss(filter: TriggerFilter | null | undefined, view: Record<string, unknown>): string | null {
  if (!filter?.conditions.length) return null;
  const say = (c: TriggerCondition) => `${c.path} ${OP_WORDS[c.op]}${c.op === "exists" || c.op === "not_exists" ? "" : ` “${c.value ?? ""}”`}`;
  if (filter.match === "any") return filter.conditions.some((c) => holds(c, view)) ? null : `None of the conditions held (${filter.conditions.map(say).join("; ")})`;
  const failed = filter.conditions.find((c) => !holds(c, view));
  return failed ? `Did not match: ${say(failed)}` : null;
}

function checkSchedule(s: TriggerSchedule | null | undefined): TriggerSchedule {
  if (!s) throw invalid(["Say when it should run."]);
  if (s.mode === "cron") {
    try { cronDates(s.expression, s.timeZone, new Date()); }
    catch { throw invalid(["Check the five cron fields and time zone. Leave at least five minutes between runs."]); }
    return { mode: "cron", expression: s.expression.trim(), timeZone: s.timeZone };
  }
  if (s.mode === "interval") {
    const every = Math.round(Number(s.everyMinutes));
    if (!(every >= MIN_INTERVAL && every <= 7 * 24 * 60)) throw invalid([`Choose between ${MIN_INTERVAL} minutes and a week.`]);
    return { mode: "interval", everyMinutes: every };
  }
  if (s.mode === "daily") {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s.at)) throw invalid(["Give the time as HH:MM, like 08:30."]);
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: s.timeZone });
    } catch {
      throw invalid([`"${s.timeZone}" is not a time zone.`]);
    }
    const days = [...new Set((s.days ?? []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
    return { mode: "daily", at: s.at, timeZone: s.timeZone, ...(days.length && days.length < 7 ? { days } : {}) };
  }
  throw invalid(["Unknown kind of schedule."]);
}

function checkFilter(f: TriggerFilter | null | undefined): TriggerFilter | null {
  if (!f || !f.conditions?.length) return null;
  if (f.conditions.length > 20) throw invalid(["Use at most 20 conditions."]);
  const conditions = f.conditions.map((c) => {
    const path = String(c.path ?? "").trim();
    if (!/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(path)) throw invalid([`“${path}” is not a field. Write it like data.issue.title.`]);
    if (!OPS.has(c.op)) throw invalid(["Unknown kind of condition."]);
    const needsValue = c.op !== "exists" && c.op !== "not_exists";
    return { path, op: c.op, ...(needsValue ? { value: String(c.value ?? "").slice(0, 500) } : {}) };
  });
  return { match: f.match === "any" ? "any" : "all", conditions };
}

function checkOptions(o: TriggerOptions | undefined): TriggerOptions {
  const max = Math.round(Number(o?.maxPerHour ?? MAX_PER_HOUR));
  return {
    ...(o?.webhook ? { webhook: o.webhook } : {}),
    ...(o?.form ? { form: checkForm(o.form) } : {}),
    ...(o?.chat ? { chat: checkChat(o.chat) } : {}),
    onePerSubject: !!o?.onePerSubject,
    allowBots: !!o?.allowBots,
    maxPerHour: Math.min(600, Math.max(1, Number.isFinite(max) ? max : MAX_PER_HOUR)),
    holdRepeats: o?.holdRepeats !== false,
  };
}

/** A chat's settings: sites that may frame it are bare origins (scheme, host, port). */
function checkChat(c: ChatSettings): ChatSettings {
  const origins: string[] = [];
  for (const raw of (c.origins ?? []).slice(0, 20)) {
    const o = String(raw).trim().replace(/\/+$/, "");
    if (!o) continue;
    let url: URL;
    try {
      url = new URL(o);
    } catch {
      throw invalid([`"${o.slice(0, 100)}" is not a site address, like https://example.com.`]);
    }
    if (!/^https?:$/.test(url.protocol) || url.origin !== o) throw invalid([`"${o.slice(0, 100)}" should be a bare site address, like https://example.com.`]);
    origins.push(url.origin);
  }
  const roleKey = String(c.roleKey ?? "").trim();
  return {
    title: String(c.title ?? "").trim().slice(0, 120) || "Chat",
    ...(c.greeting?.trim() ? { greeting: c.greeting.trim().slice(0, 2000) } : {}),
    origins: [...new Set(origins)],
    ...(roleKey ? { roleKey: roleKey.slice(0, 64) } : {}),
  };
}

/** A form's pages around its fields, trimmed to size. A redirect must be a web address. */
function checkForm(f: FormSettings): FormSettings {
  const redirect = String(f.redirect ?? "").trim();
  if (redirect && !/^https?:\/\/\S+$/i.test(redirect)) throw invalid(["The address to go to after sending must start with http:// or https://."]);
  return {
    title: String(f.title ?? "").trim().slice(0, 120) || "Form",
    ...(f.intro?.trim() ? { intro: f.intro.trim().slice(0, 4000) } : {}),
    ...(f.finish?.trim() ? { finish: f.finish.trim().slice(0, 4000) } : {}),
    ...(redirect ? { redirect: redirect.slice(0, 500) } : {}),
  };
}

/** A sender's id for a webhook call, from the headers senders use for it. Without one, each call is its own event. */
function deliveryId(headers: Record<string, string>): string | null {
  for (const h of ["webhook-id", "idempotency-key", "x-idempotency-key", "x-github-delivery", "x-delivery-id", "x-request-id"]) {
    const v = headers[h]?.trim();
    if (v) return v.slice(0, 200);
  }
  return null;
}

const SELECT = `select t.*, tt.name as task_type_name, u.name as created_by_name, k.name as connection_name
  from triggers t join task_types tt on tt.id = t.task_type_id left join users u on u.id = t.created_by left join connections k on k.id = t.connection_id`;

export interface TriggersOptions {
  publicUrl: string;
  masterKey: Buffer | string;
}

class SlotAlreadyTaken extends Error {}

export class Triggers {
  private readonly db: Db;
  private readonly orchestrator: Orchestrator;
  private readonly connections: Connections;
  private readonly registry: ModuleRegistry;
  private readonly publicUrl: string;
  private readonly hookKey: Buffer;
  private readonly access = new Access();
  private busy = false;
  private processing: Promise<number> | undefined;
  private again = false;
  private polling = false;
  private readonly pollBackoff = new Map<string, { failures: number; until: number }>();
  /** Schedule slots that failed for a reason outside the trigger, by trigger: how many times in a row. */
  private readonly slotFailures = new Map<string, number>();
  private timers: NodeJS.Timeout[] = [];

  constructor(db: Db, orchestrator: Orchestrator, connections: Connections, registry: ModuleRegistry, opts: TriggersOptions) {
    this.db = db;
    this.orchestrator = orchestrator;
    this.connections = connections;
    this.registry = registry;
    this.publicUrl = opts.publicUrl.replace(/\/+$/, "");
    this.hookKey = Buffer.from(hkdfSync("sha256", opts.masterKey, KEY_SALT, "trigger-hook-key", 32));
  }

  private dto(r: TriggerRow): TriggerDto {
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      taskTypeId: r.task_type_id,
      taskTypeName: r.task_type_name ?? "",
      kind: r.kind,
      name: r.name,
      schedule: r.schedule,
      brief: r.brief ?? {},
      enabled: r.enabled,
      connectionId: r.connection_id,
      connectionName: r.connection_name ?? null,
      eventTypes: r.event_types ?? [],
      filter: r.filter,
      options: checkOptions(r.options ?? undefined),
      lastEventAt: iso(r.last_event_at),
      createdByName: r.created_by_name ?? null,
      lastFiredAt: iso(r.last_fired_at),
      nextFireAt: r.enabled ? iso(r.next_fire_at) : null,
      lastRunId: r.last_run_id,
      lastError: r.last_error,
      createdAt: iso(r.created_at)!,
    };
  }

  private async row(actor: Actor, workspaceId: string, id: string): Promise<TriggerRow> {
    const [row] = await this.db.query<TriggerRow>(`${SELECT} where t.id = $1 and t.org_id = $2 and t.workspace_id = $3`, [id, actor.orgId, workspaceId]);
    if (!row) throw notFound("Trigger");
    return row;
  }

  async list(actor: Actor, workspaceId: string): Promise<TriggerDto[]> {
    const rows = await this.db.query<TriggerRow>(`${SELECT} where t.org_id = $1 and t.workspace_id = $2 order by t.created_at`, [actor.orgId, workspaceId]);
    return rows.map((r) => this.dto(r));
  }

  private async briefFor(workspaceId: string, taskTypeId: string, brief: Record<string, string> | undefined): Promise<Record<string, string>> {
    const [tt] = await this.db.query<{ input_fields: InputField[] }>(`select input_fields from task_types where id = $1 and workspace_id = $2 and archived_at is null`, [taskTypeId, workspaceId]);
    if (!tt) throw invalid(["Choose a workflow of this workspace."]);
    const known = new Set(tt.input_fields.map((f) => f.key));
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(brief ?? {})) {
      if (!known.has(k)) throw invalid([`The workflow has no field "${k}".`]);
      if (typeof v === "string" && v.trim()) out[k] = v.slice(0, 20_000);
    }
    const missing = tt.input_fields.filter((f) => f.required && !out[f.key]).map((f) => f.label);
    if (missing.length) throw invalid([`Fill in ${missing.join(", ")}: the workflow needs ${missing.length === 1 ? "it" : "them"} to start.`]);
    return out;
  }

  // ------------------------------------------------------------- sources

  private isTriggerModule(moduleId: string): boolean {
    return this.registry.has(moduleId) && this.registry.get(moduleId).manifest.ports.some((p) => p.startsWith("trigger@"));
  }

  private hookToken(connectionId: string): string {
    return createHmac("sha256", this.hookKey).update(connectionId).digest("base64url").slice(0, 32);
  }

  hookPath(connectionId: string): string {
    return `/v1/hooks/events/${connectionId}/${this.hookToken(connectionId)}`;
  }

  /** A connection's trigger port, as one of its organisation's owners would use it. */
  private async port(orgId: string, connectionId: string, userId?: string | null): Promise<{ port: TriggerPortV1; name: string; moduleId: string }> {
    let actorId = userId ?? null;
    // A personal connection (a Gmail mailbox) is only ever opened as the person it belongs to.
    if (!actorId) actorId = (await this.db.query<{ personal_user_id: string | null }>(`select personal_user_id from connections where id = $1`, [connectionId]))[0]?.personal_user_id ?? null;
    if (!actorId) {
      const [owner] = await this.db.query<{ user_id: string }>(`select user_id from memberships where org_id = $1 order by (role = 'owner') desc, user_id limit 1`, [orgId]);
      actorId = owner?.user_id ?? null;
    }
    const [off] = await this.db.query<{ name: string }>(`select name from connections where id = $1 and disabled_at is not null`, [connectionId]);
    if (off) throw new NodeCallError("invalid_request", `${off.name} is turned off.`, false);
    const { instance, row } = await this.connections.instance({ orgId, userId: actorId ?? "" }, connectionId);
    const port = instance.ports.trigger;
    if (!port) throw new NodeCallError("invalid_request", `${row.name} does not send events.`, false);
    return { port, name: row.name, moduleId: row.moduleId };
  }

  /** Connections that send events, with the kinds of event each can send. Only connection managers see webhook addresses. */
  async sources(actor: Actor, canManage: boolean): Promise<TriggerSourceDto[]> {
    const moduleIds = this.registry
      .list()
      .filter((m) => m.ports.some((p) => p.startsWith("trigger@")))
      .map((m) => m.id);
    if (!moduleIds.length) return [];
    const conns = await this.db.query<{ id: string; name: string; module_id: string }>(
      `select id, name, module_id from connections where org_id = $1 and module_id = any($2::text[]) and disabled_at is null order by name`,
      [actor.orgId, moduleIds],
    );
    const unreachable = (() => {
      try {
        return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(this.publicUrl).hostname);
      } catch {
        return true;
      }
    })();
    const out: TriggerSourceDto[] = [];
    for (const c of conns) {
      try {
        const { port } = await this.port(actor.orgId, c.id, actor.userId);
        out.push({
          connectionId: c.id,
          connectionName: c.name,
          moduleName: this.registry.get(c.module_id).manifest.name,
          receiveMode: port.receiveMode,
          eventTypes: port.eventTypes().map((t) => ({ type: t.type, label: t.label, ...(t.description ? { description: t.description } : {}), sample: eventView(t.sample) })),
          hookUrl: port.receiveMode === "webhook" && canManage ? `${this.publicUrl}${this.hookPath(c.id)}` : null,
          hookUnreachable: port.receiveMode === "webhook" && unreachable,
          canRegister: canManage && port.receiveMode === "webhook" && !!port.register,
        });
      } catch {
        // A connection that cannot be opened (a missing secret) is left out; its own card says why.
      }
    }
    return out;
  }

  /** Point the other system at Ubyss's address, when the module can. */
  async register(actor: Actor, connectionId: string): Promise<{ message: string }> {
    const { port, name } = await this.port(actor.orgId, connectionId, actor.userId);
    if (!port.register) throw invalid([`${name} has to be pointed at Ubyss by hand: copy the address into its webhook settings.`]);
    const message = await port.register(`${this.publicUrl}${this.hookPath(connectionId)}`);
    await audit(this.db, actor, "trigger.registered", connectionId, { name });
    return { message };
  }

  // ------------------------------------------------------------- settings

  /** Make a trigger. A webhook's address is returned once; only its hash is kept. */
  async create(actor: Actor, workspaceId: string, input: TriggerInput): Promise<{ trigger: TriggerDto; hookPath: string | null }> {
    const name = input.name?.trim();
    if (!name) throw invalid(["Give the trigger a name."]);
    if (!["schedule", "webhook", "event", "system", "form", "chat"].includes(input.kind)) throw invalid(["A trigger is a schedule, a webhook, an event, a Ubyss event, a form or a chat."]);
    // A chat's message fills the first field it is not told otherwise about; {{payload.history}} has the talk so far.
    if (input.kind === "chat") {
      const [tt] = await this.db.query<{ input_fields: InputField[] }>(`select input_fields from task_types where id = $1 and workspace_id = $2`, [input.taskTypeId, workspaceId]);
      const first = (tt?.input_fields ?? []).find((f) => f.type === "text" || f.type === "longtext");
      const brief = { ...(first ? { [first.key]: "{{payload.message}}" } : {}), ...Object.fromEntries(Object.entries(input.brief ?? {}).filter(([, v]) => v.trim())) };
      input = { ...input, brief, options: { ...input.options, chat: input.options?.chat ?? { title: input.name, origins: [] } } };
    }
    // A form's answers are the brief: each field is filled from the answer of the same name.
    if (input.kind === "form") {
      const [tt] = await this.db.query<{ input_fields: InputField[] }>(`select input_fields from task_types where id = $1 and workspace_id = $2`, [input.taskTypeId, workspaceId]);
      input = { ...input, brief: Object.fromEntries((tt?.input_fields ?? []).map((f) => [f.key, `{{payload.${f.key}}}`])), options: { ...input.options, form: input.options?.form ?? { title: input.name } } };
    }
    const schedule = input.kind === "schedule" ? checkSchedule(input.schedule) : null;
    let connectionId: string | null = null;
    let eventTypes: string[] = [];
    if (input.kind === "event") {
      const [conn] = await this.db.query<{ module_id: string }>(`select module_id from connections where id = $1 and org_id = $2`, [input.connectionId ?? null, actor.orgId]);
      if (!conn || !this.isTriggerModule(conn.module_id)) throw invalid(["Choose a connection that sends events."]);
      connectionId = input.connectionId!;
      // A restricted connection's events reach only workspaces it is shared with (MVP item 49).
      await this.connections.allowInWorkspace(this.db, actor, connectionId, workspaceId);
      eventTypes = [...new Set((input.eventTypes ?? []).map((t) => String(t).trim()).filter((t) => /^[A-Za-z0-9_.:*\/-]{1,120}$/.test(t)))].slice(0, 20);
      if (!eventTypes.length) throw invalid(["Choose at least one kind of event."]);
    }
    if (input.kind === "system") eventTypes = systemTypes(input.eventTypes);
    const filter = input.kind === "schedule" ? null : checkFilter(input.filter);
    const options = checkOptions(input.options);
    const brief = await this.briefFor(workspaceId, input.taskTypeId, input.brief);
    const id = newId();
    const token = input.kind === "webhook" ? this.hookSecret(id, "url") : input.kind === "form" || input.kind === "chat" ? this.hookSecret(id, input.kind) : null;
    await this.db.tx(async (q) => {
      await q.query(
        `insert into triggers (id, org_id, workspace_id, task_type_id, kind, name, schedule, brief, token_hash, created_by, next_fire_at, connection_id, event_types, filter, options)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10, $11, $12, $13::text[], $14::jsonb, $15::jsonb)`,
        [id, actor.orgId, workspaceId, input.taskTypeId, input.kind, name.slice(0, 120), json(schedule), json(brief), token ? hash(token) : null, actor.userId, schedule ? nextFire(schedule, new Date()) : null, connectionId, eventTypes, json(filter), json(options)],
      );
      await audit(q, actor, "trigger.created", workspaceId, { name, kind: input.kind });
    });
    if (input.kind === "form") return { trigger: this.dto(await this.row(actor, workspaceId, id)), hookPath: `/f/${token}` };
    if (input.kind === "chat") return { trigger: this.dto(await this.row(actor, workspaceId, id)), hookPath: `/c/${token}` };
    return { trigger: this.dto(await this.row(actor, workspaceId, id)), hookPath: token ? `/v1/hooks/triggers/${token}` + (options.webhook?.path ? "/" + options.webhook.path : "") : null };
  }

  async update(
    actor: Actor,
    workspaceId: string,
    id: string,
    patch: { name?: string; enabled?: boolean; schedule?: TriggerSchedule; brief?: Record<string, string>; eventTypes?: string[]; filter?: TriggerFilter | null; options?: TriggerOptions },
  ): Promise<TriggerDto> {
    const row = await this.row(actor, workspaceId, id);
    const schedule = row.kind === "schedule" && patch.schedule ? checkSchedule(patch.schedule) : row.schedule;
    const brief = patch.brief ? await this.briefFor(workspaceId, row.task_type_id, patch.brief) : row.brief;
    const enabled = patch.enabled ?? row.enabled;
    const filter = row.kind !== "schedule" && patch.filter !== undefined ? checkFilter(patch.filter) : row.filter;
    const options = patch.options ? checkOptions({ ...row.options, ...patch.options }) : (row.options ?? {});
    if (row.kind === "webhook" && options.webhook && options.webhook.auth !== "url" && row.token_hash !== hash(this.hookSecret(id, "url")))
      throw invalid(["Create a new webhook before enabling extra credentials on this older address."]);
    let eventTypes = row.event_types ?? [];
    if (row.kind === "system" && patch.eventTypes) eventTypes = systemTypes(patch.eventTypes);
    if (row.kind === "event" && patch.eventTypes) {
      eventTypes = [...new Set(patch.eventTypes.map((t) => String(t).trim()).filter((t) => /^[A-Za-z0-9_.:*\/-]{1,120}$/.test(t)))].slice(0, 20);
      if (!eventTypes.length) throw invalid(["Choose at least one kind of event."]);
    }
    await this.db.tx(async (q) => {
      await q.query(
        `update triggers set name = $2, enabled = $3, schedule = $4::jsonb, brief = $5::jsonb, next_fire_at = $6, last_error = case when $3 then last_error else null end,
                event_types = $7::text[], filter = $8::jsonb, options = $9::jsonb where id = $1`,
        [id, (patch.name?.trim() || row.name).slice(0, 120), enabled, json(schedule), json(brief), enabled && schedule ? nextFire(schedule, new Date()) : null, eventTypes, json(filter), json(options)],
      );
      await audit(q, actor, patch.enabled === undefined ? "trigger.updated" : enabled ? "trigger.enabled" : "trigger.disabled", workspaceId, { name: row.name });
    });
    return this.dto(await this.row(actor, workspaceId, id));
  }

  async remove(actor: Actor, workspaceId: string, id: string): Promise<void> {
    const row = await this.row(actor, workspaceId, id);
    await this.db.tx(async (q) => {
      await q.query(`delete from triggers where id = $1`, [id]);
      if (row.kind === "webhook") await q.query(`delete from trigger_events where source = $1`, [`webhook:${id}`]);
      await audit(q, actor, "trigger.deleted", workspaceId, { name: row.name });
    });
  }

  // ------------------------------------------------------------- firing

  /** Start the trigger's task now, as a test. It runs as the person who made the trigger, like any other firing. */
  async fireNow(actor: Actor, workspaceId: string, id: string): Promise<{ runId: string }> {
    const row = await this.row(actor, workspaceId, id);
    if (row.kind === "event") {
      // An event trigger's brief reads the event, so "Run now" uses the latest real one, or the sample.
      const { event } = await this.testEvent(actor, row);
      const view = eventView(event);
      return { runId: await this.fire(row, { payload: view.data, event: view, subject: view.subject as string | null }) };
    }
    return { runId: await this.fire(row, {}) };
  }

  /**
   * A trigger's own address was called. The call is kept and answered at once;
   * matching and starting happen after, so the caller never waits on a
   * workflow. A sender's delivery id (webhook-id, Idempotency-Key,
   * X-GitHub-Delivery) makes its retries harmless.
   */
  private hookSecret(id: string, purpose: string) {
    return createHmac("sha256", this.hookKey).update("webhook/" + purpose + "/" + id).digest("base64url");
  }

  async hookAddress(actor: Actor, workspaceId: string, id: string) {
    const row = await this.row(actor, workspaceId, id);
    if (row.kind === "form") return { path: `/f/${this.hookSecret(id, "form")}`, secret: null };
    if (row.kind === "chat") return { path: `/c/${this.hookSecret(id, "chat")}`, secret: null };
    const token = this.hookSecret(id, "url");
    if (row.kind !== "webhook" || row.token_hash !== hash(token))
      throw invalid(["This older address was saved only as a hash. Create a new trigger to get a reusable address."]);
    const hook = row.options?.webhook;
    return { path: "/v1/hooks/triggers/" + token + (hook?.path ? "/" + hook.path : ""),
      secret: hook && hook.auth !== "url" ? this.hookSecret(row.id, hook.auth) : null };
  }

  // ------------------------------------------------------------- hosted forms (MVP item 29)

  private async formRow(token: string): Promise<{ row: TriggerRow; fields: InputField[] }> {
    const [row] = await this.db.query<TriggerRow & { input_fields: InputField[] }>(
      `select t.*, tt.name as task_type_name, tt.input_fields from triggers t join task_types tt on tt.id = t.task_type_id
        where t.token_hash = $1 and t.kind = 'form' and t.enabled and tt.archived_at is null`,
      [hash(token)],
    );
    if (!row) throw notFound("Form");
    return { row, fields: row.input_fields };
  }

  /** What a public form shows: its title, intro and the task type's live brief fields. */
  async form(token: string): Promise<PublicFormDto> {
    const { row, fields } = await this.formRow(token);
    const form = row.options?.form ?? { title: row.name };
    return { title: form.title, intro: form.intro ?? "", fields, pages: Math.max(1, ...fields.map((f) => f.page ?? 1)) };
  }

  /** A file for a form's file field: kept in the workspace, claimed by the task the form starts. */
  async formUpload(token: string, file: { name: string; mimeType: string; data: Uint8Array }): Promise<{ link: string }> {
    const { row, fields } = await this.formRow(token);
    if (!fields.some((f) => f.type === "file")) throw invalid(["This form takes no files."]);
    const saved = await saveUpload(this.db, { plans: this.orchestrator.plans, orgId: row.org_id, workspaceId: row.workspace_id }, file);
    return { link: fileUrl(saved.id) };
  }

  /**
   * Send a form: the answers are checked like any brief, kept as an event and matched at once, so the
   * person sees the finish page only when a task has started (or the event was held for later).
   */
  /**
   * A chat app's message or button press, for event triggers on its connection (MVP item 32): Telegram pushes
   * these to its channel's address, so the channel hands them on rather than a second webhook competing for it.
   */
  async fromChannel(orgId: string, connectionId: string, e: ChannelEvent): Promise<void> {
    const [listening] = await this.db.query<{ id: string }>(`select id from triggers where connection_id = $1 and kind = 'event' and enabled limit 1`, [connectionId]);
    if (!listening) return;
    const actor = { id: e.from.id, ...(e.from.name ? { name: e.from.name } : {}) };
    const event: IncomingEvent =
      e.kind === "message"
        ? { id: `message:${e.address}:${e.messageId ?? createHash("sha256").update(e.text).digest("hex").slice(0, 16)}`, type: "message.received", subject: e.address, summary: e.text.slice(0, 200), actor,
            data: { chat: e.address, text: e.text, from: e.from, messageId: e.messageId ?? null, thread: e.thread ?? null, replyTo: e.replyTo ?? null, direct: !!e.direct } }
        : { id: `button:${e.ack ?? `${e.address}:${e.messageId}:${e.buttonId}:${e.from.id}`}`, type: "button.pressed", subject: e.address, summary: `Pressed ${e.buttonId}`, actor,
            data: { chat: e.address, button: e.buttonId, from: e.from, messageId: e.messageId ?? null } };
    const stored = await this.store(this.db, orgId, connectionId, [event]);
    if (stored.some((s) => !s.duplicate)) await this.processEvents();
  }

  /** An enabled chat trigger by its address, for the chat page. */
  async chatRow(token: string): Promise<TriggerRow & { chat: ChatSettings }> {
    const [row] = await this.db.query<TriggerRow>(
      `${SELECT} where t.token_hash = $1 and t.kind = 'chat' and t.enabled and tt.archived_at is null`,
      [hash(token)],
    );
    if (!row) throw notFound("Chat");
    return { ...row, chat: row.options?.chat ?? { title: row.name, origins: [] } };
  }

  /** A chat message as an event: the chat trigger starts its task with it. Returns the task, or why none started. */
  async chatEvent(row: TriggerRow, payload: { message: string; history: string; session: string }): Promise<{ runId: string | null; reason: string | null }> {
    const [event] = await this.store(this.db, row.org_id, `chat:${row.id}`, [{ id: newId(), type: "chat.message", summary: payload.message.slice(0, 200), data: payload }]);
    await this.processEvents();
    const [match] = await this.db.query<{ outcome: TriggerOutcome; reason: string | null; run_id: string | null }>(
      `select outcome, reason, run_id from trigger_matches where event_id = $1 and trigger_id = $2`,
      [event!.eventId, row.id],
    );
    return { runId: match?.run_id ?? null, reason: match?.run_id ? null : (match?.reason ?? "The chat could not start a task") };
  }

  async submitForm(token: string, values: Record<string, unknown>): Promise<FormSentDto> {
    const { row, fields } = await this.formRow(token);
    const answers: Record<string, string> = {};
    for (const f of fields) {
      const v = values[f.key];
      if (typeof v === "string" && v !== "") answers[f.key] = v.slice(0, 50_000);
    }
    const problems = validateBrief(fields, withDefaults(fields, answers));
    if (problems.length) throw invalid(problems, "Some answers need another look");
    const [event] = await this.store(this.db, row.org_id, `form:${row.id}`, [{ id: newId(), type: "form.submitted", summary: `${row.options?.form?.title ?? row.name} sent`, data: answers }]);
    await this.processEvents();
    const [match] = await this.db.query<{ outcome: TriggerOutcome; reason: string | null }>(`select outcome, reason from trigger_matches where event_id = $1 and trigger_id = $2`, [event!.eventId, row.id]);
    if (match?.outcome === "failed") throw new UbyssError(503, "This form cannot take answers right now", "Try again later.");
    const form = row.options?.form;
    return { finish: form?.finish ?? "Thank you. Your answers were sent.", redirect: form?.redirect ?? null };
  }

  async acceptHook(token: string, req: { method: string; path: string; origin?: string; authorization?: string; key?: string; payload: unknown; headers: Record<string, string> }) {
    const [row] = await this.db.query<TriggerRow>(SELECT + " where t.token_hash=$1 and t.kind='webhook' and t.enabled", [hash(token)]);
    if (!row) throw notFound("Trigger");
    const hook = row.options?.webhook;
    const method = hook?.method ?? "POST";
    if (hook?.origin && req.origin && req.origin !== hook.origin) throw new UbyssError(403, "Origin refused");
    const expected = (hook?.path || "").split("/");
    const actual = req.path.split("/");
    const params: Record<string, string> = Object.create(null);
    if (expected.length !== actual.length) throw notFound("Trigger");
    for (const [i, segment] of expected.entries()) {
      if (segment.startsWith(":") && actual[i]) params[segment.slice(1)] = actual[i]!;
      else if (segment !== actual[i]) throw notFound("Trigger");
    }
    if (req.method === "OPTIONS" && hook?.origin && req.headers["access-control-request-method"])
      return { preflight: true as const, origin: hook.origin, method };
    if (method !== "*" && method !== req.method) throw new UbyssError(405, "Method refused");
    if (hook && hook.auth !== "url") {
      const secret = this.hookSecret(row.id, hook.auth);
      try {
        if (hook.auth === "jwt") {
          if (!req.authorization?.startsWith("Bearer ")) throw Error();
          await jwtVerify(req.authorization.slice(7), Buffer.from(secret), { algorithms: ["HS256"], requiredClaims: ["exp"] });
        } else {
          const value = hook.auth === "basic" ? req.authorization : req.key;
          const wanted = hook.auth === "basic" ? "Basic " + Buffer.from("ubyss:" + secret).toString("base64") : secret;
          if (!value || !timingSafeEqual(Buffer.from(hash(value)), Buffer.from(hash(wanted)))) throw Error();
        }
      } catch { throw new UbyssError(401, "Webhook credential refused"); }
    }
    const source = "webhook:" + row.id;
    const id = deliveryId(req.headers) ?? newId();
    const upload=Buffer.isBuffer(req.payload) ? {name:"upload",mimeType:req.headers["content-type"]?.split(";")[0]??"",data:req.payload} : undefined;
    // Check known duplicates before allocating remote bytes. The transaction
    // below remains authoritative if the same delivery arrives concurrently.
    if(upload)validateUpload(upload);
    const staged=upload && !(await this.db.query("select 1 from trigger_events where source=$1 and external_id=$2",[source,id])).length
      ? await stageOutputs(this.db,this.orchestrator.plans,row,[upload]) : undefined;
    const kept = await this.db.tx(async q => {
      // Recheck the authorization snapshot under a shared lock. Serialize file uploads
      // for this trigger so two deliveries of the same ID never store two copies.
      const binary = Buffer.isBuffer(req.payload);
      const [live] = await q.query("select 1 from triggers where id=$1 and enabled and options is not distinct from $2::jsonb " +
        (binary ? "for update" : "for share"), [row.id, row.options ? json(row.options) : null]);
      if (!live) throw new UbyssError(409, "Trigger changed during delivery");
      let payload = req.payload;
      if (Buffer.isBuffer(payload)) {
        const [existing] = await q.query<{ id: string }>(
          "update trigger_events set duplicates=duplicates+1 where source=$1 and external_id=$2 returning id", [source, id]);
        if (existing) {
          if(staged?.[0])await q.query("update upload_reservations set expires=now() where id=$1",[staged[0].id]);
          return { eventId: existing.id, duplicate: true };
        }
        const file = await saveUpload(q, { plans: this.orchestrator.plans, orgId: row.org_id, workspaceId: row.workspace_id },upload!,staged?.[0]);
        payload = { file: fileUrl(file.id) };
      }
      if (hook?.path) payload = { ...(typeof payload === "object" && !Array.isArray(payload) ? payload : { body: payload }), params };
      const [event] = await this.store(q, row.org_id, source, [{ id, type: "webhook", data: payload ?? null }],
        readCause(req.headers[CAUSE_HEADER] ?? req.headers[LEGACY_CAUSE_HEADER]));
      return event!;
    });
    this.processSoon();
    return { preflight: false as const, ...kept, origin: hook?.origin, respond: hook?.respond ?? "accepted", triggerId: row.id };
  }

  async hookRun(triggerId: string, eventId: string) {
    const [match] = await this.db.query<{ run_id: string | null; outcome: string }>(
      "select run_id, outcome from trigger_matches where trigger_id=$1 and event_id=$2", [triggerId, eventId]);
    return match?.run_id ?? (match && match.outcome !== "pending" ? false : null);
  }

  async hookResult(triggerId: string, eventId: string, mode: "done" | "step") {
    const [result] = await this.db.query<{ id: string; org_id: string; status: string; output: string; answer: string | null; settings: { status: number; headers: Record<string,string>; file: boolean } | null }>(`
      select r.id,r.org_id,r.status,r.output,s.output as answer,
        (select a from jsonb_array_elements(r.workflow->'steps') a where a->>'key'=s.step_key) as settings
      from trigger_matches m join runs r on r.id=m.run_id
      left join lateral (select output,step_key from run_steps where run_id=r.id and kind='respond' and status='succeeded' order by finished_at limit 1) s on true
      where m.trigger_id=$1 and m.event_id=$2`, [triggerId, eventId]);
    if (!result) return null;
    if (mode === "step" && result.settings) {
      const { status, headers, file } = result.settings;
      if (file) {
        const id = result.answer?.trim().match(/\/v1\/files\/([a-f0-9-]{36})$/)?.[1];
        if (!id || !(await this.db.query("select 1 from files where run_id=$1 and id=$2", [result.id, id])).length) throw notFound("Response file");
        const bytes = await readFile(this.db, result.org_id, id);
        return { status, headers, body: bytes.data };
      }
      return { status, headers, body: result.answer ?? "" };
    }
    if (result.status === "succeeded" && mode === "done") return { status: 200, headers: {}, body: result.output ?? "" };
    if (["failed","cancelled","succeeded"].includes(result.status)) return { status: 502, headers: {}, body: "Workflow did not return a response" };
    return null;
  }

  async receiveWebhook(token: string, payload: unknown, headers: Record<string, string> = {}): Promise<{ eventId: string; duplicate: boolean }> {
    const [row] = await this.db.query<TriggerRow>(`${SELECT} where t.token_hash = $1 and t.kind = 'webhook'`, [hash(token)]);
    if (!row) throw new UbyssError(404, "Unknown trigger", "This address does not start anything. It may have been deleted.");
    if (!row.enabled) throw new UbyssError(409, "This trigger is turned off");
    if (row.options?.webhook) throw new UbyssError(401, "Use the configured webhook method and credentials");
    const external = deliveryId(headers) ?? newId();
    const [stored] = await this.store(this.db, row.org_id, `webhook:${row.id}`, [{ id: external, type: "webhook", data: payload ?? null }], readCause(headers[CAUSE_HEADER] ?? headers[LEGACY_CAUSE_HEADER]));
    this.processSoon();
    return stored!;
  }

  /** A connection's event address was called. Checks the address and the sender's signature, keeps the events, and answers. */
  async receive(connectionId: string, token: string, req: ChannelRequest): Promise<{ status: number; body?: string; contentType?: string }> {
    const expected = Buffer.from(this.hookToken(connectionId));
    const given = Buffer.from(token);
    const unknown = () => new UbyssError(404, "Unknown address", "This address does not belong to a connection that sends events.");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw unknown();
    const [conn] = await this.db.query<{ org_id: string; module_id: string; disabled_at: Date | null }>(`select org_id, module_id, disabled_at from connections where id = $1`, [connectionId]);
    if (!conn || !this.isTriggerModule(conn.module_id)) throw unknown();
    if (conn.disabled_at) throw new UbyssError(409, "This connection is turned off");
    const { port } = await this.port(conn.org_id, connectionId);
    if (!port.receive) throw unknown();
    let receipt: Awaited<ReturnType<NonNullable<TriggerPortV1["receive"]>>>;
    try {
      receipt = await port.receive(req);
    } catch (err) {
      if (err instanceof NodeCallError && err.code === "auth") throw new UbyssError(401, "Not signed", err.message);
      if (err instanceof NodeCallError && err.code === "invalid_request") throw new UbyssError(400, "Not an event", err.message);
      throw err;
    }
    if (receipt.events.length) {
      await this.store(this.db, conn.org_id, connectionId, receipt.events, readCause(req.headers[CAUSE_HEADER] ?? req.headers[LEGACY_CAUSE_HEADER]));
      this.processSoon();
    }
    return receipt.response ?? { status: 200, body: "", contentType: "text/plain" };
  }

  /** Keep events. One already kept (the same id from the same source) only counts as a duplicate. */
  private async store(q: Queryable, orgId: string, source: string, events: IncomingEvent[], cause: string | null = null): Promise<{ eventId: string; duplicate: boolean }[]> {
    const out: { eventId: string; duplicate: boolean }[] = [];
    for (const e of events.slice(0, 500)) {
      const external = String(e.id ?? "").slice(0, 300) || newId();
      const key = repeatKey({ type: String(e.type || "event"), subject: e.subject ?? null, summary: e.summary ?? null, data: e.data });
      // No cause header (most apps drop it): an event repeating what a task just wrote is that task's echo.
      const echo = cause || e.actor?.self || source.startsWith("system:") ? null : await echoOf(q, orgId, { summary: e.summary ?? null, data: e.data }, new Date()).catch(() => null);
      const [row] = await q.query<{ id: string; inserted: boolean }>(
        `insert into trigger_events (id, org_id, source, external_id, type, subject, summary, link, actor, data, fingerprint, simhash, cause_run_id, echo_of)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11, $12, $13, $14)
         on conflict (source, external_id) do update set duplicates = trigger_events.duplicates + 1
         returning id, (xmax = 0) as inserted`,
        [
          newId(),
          orgId,
          source,
          external,
          String(e.type || "event").slice(0, 120),
          e.subject ? String(e.subject).slice(0, 300) : null,
          e.summary ? String(e.summary).slice(0, 500) : null,
          e.link ? String(e.link).slice(0, 1000) : null,
          json(e.actor ?? null),
          json(e.data ?? null),
          key.fingerprint,
          key.simhash,
          cause ?? echo?.rootRunId ?? null,
          echo ? echo.target.slice(0, 200) : null,
        ],
      );
      out.push({ eventId: row!.id, duplicate: !row!.inserted });
    }
    return out;
  }

  /** Match kept events soon, without making the caller wait. */
  private processSoon(): void {
    void this.processEvents().catch((err) => console.error("[triggers] could not match events", err));
  }

  /**
   * Match events that have not been matched yet, oldest first. Each event is
   * leased while it is matched; a worker that dies lets go after two minutes.
   * A match row per event and trigger means a second pass never starts a
   * second task. Returns how many events were matched.
   */
  async processEvents(): Promise<number> {
    if (this.processing) {
      this.again = true;
      return this.processing;
    }
    this.processing = (async () => {
      let total = 0;
      do {
        this.again = false;
        for (;;) {
          const batch = await this.db.query<EventRow>(
            `update trigger_events set leased_until = now() + interval '2 minutes'
              where id in (select id from trigger_events where processed_at is null and (leased_until is null or leased_until < now())
                            order by received_at limit 25 for update skip locked)
              returning *`,
          );
          if (!batch.length) break;
          batch.sort((a, b) => a.received_at.getTime() - b.received_at.getTime());
          for (const ev of batch) {
            try {
              await this.match(ev);
            } catch (err) {
              console.error("[triggers] could not match an event", err);
            }
            await this.db.query(`update trigger_events set processed_at = now(), leased_until = null where id = $1`, [ev.id]);
            total += 1;
          }
        }
      } while (this.again);
      return total;
    })().finally(() => (this.processing = undefined));
    return this.processing;
  }

  /** The triggers an event is for. */
  private async triggersFor(ev: EventRow): Promise<TriggerRow[]> {
    if (ev.source.startsWith("chat:")) return this.db.query<TriggerRow>(`${SELECT} where t.id = $1 and t.kind = 'chat' and t.enabled`, [ev.source.slice("chat:".length)]);
    if (ev.source.startsWith("form:")) return this.db.query<TriggerRow>(`${SELECT} where t.id = $1 and t.kind = 'form' and t.enabled`, [ev.source.slice("form:".length)]);
    if (ev.source.startsWith("system:")) {
      // Ubyss's own events: a task's failure or a publish only reach triggers in that workspace.
      const rows = await this.db.query<TriggerRow>(`${SELECT} where t.kind = 'system' and t.enabled and t.org_id = $1`, [ev.org_id]);
      const ws = (ev.data as { workspaceId?: string } | null)?.workspaceId;
      return rows.filter((r) => typeMatches(r.event_types ?? [], ev.type) && (!ws || r.workspace_id === ws));
    }
    if (ev.source.startsWith("webhook:")) {
      return this.db.query<TriggerRow>(`${SELECT} where t.id = $1 and t.kind = 'webhook' and t.enabled`, [ev.source.slice("webhook:".length)]);
    }
    const rows = await this.db.query<TriggerRow>(`${SELECT} where t.kind = 'event' and t.enabled and t.connection_id = $1 and t.org_id = $2`, [ev.source, ev.org_id]);
    return rows.filter((r) => typeMatches(r.event_types ?? [], ev.type));
  }

  private async match(ev: EventRow): Promise<void> {
    for (const row of await this.triggersFor(ev)) {
      // Claim the pair first: whoever inserts it is the only one who may start a task for it.
      const [claimed] = await this.db.query<{ trigger_id: string }>(
        `insert into trigger_matches (event_id, trigger_id, outcome) values ($1, $2, 'pending') on conflict do nothing returning trigger_id`,
        [ev.id, row.id],
      );
      if (!claimed) continue;
      const decision = await this.decide(row, ev);
      let { outcome, reason } = decision;
      let runId: string | null = null;
      if (outcome === "started") {
        try {
          const view = eventView(ev);
          runId = await this.fire(row, { payload: ev.data, event: view, subject: ev.subject, chain: decision.chain }, new Date(), decision.brief);
        } catch (err) {
          outcome = "failed";
          reason = err instanceof UbyssError ? (err.detail ?? err.title) : err instanceof Error ? err.message : String(err);
        }
      }
      await this.db.query(`update trigger_matches set outcome = $3, reason = $4, run_id = $5 where event_id = $1 and trigger_id = $2`, [ev.id, row.id, outcome, reason?.slice(0, 500) ?? null, runId]);
      await this.db.query(`update triggers set last_event_at = $2 where id = $1`, [row.id, ev.received_at]);
      // A guard that held or cut an event says so on the trigger, so its row warns until a task starts again.
      if (decision.guard) await this.db.query(`update triggers set last_error = $2 where id = $1`, [row.id, reason?.slice(0, 500) ?? null]);
    }
  }

  /**
   * What an event should do to a trigger, checked in this order:
   * 1. Ubyss's own actions never start tasks, so a task cannot set itself off.
   * 2. Bots only when the trigger allows them.
   * 3. The filter.
   * 4. The hourly limit: past it, events are held, never lost.
   * 5. One task at a time per subject, when asked for.
   */
  private async decide(
    row: TriggerRow,
    ev: Pick<EventRow, "id" | "type" | "subject" | "summary" | "link" | "actor" | "data" | "received_at"> & { external_id?: string; fingerprint?: string | null; simhash?: string | null; cause_run_id?: string | null; echo_of?: string | null },
    dry = false,
  ): Promise<Decision> {
    const options = checkOptions(row.options ?? undefined);
    const view = eventView(ev as EventRow);
    const at = new Date();
    const brief = this.briefOf(row, { payload: ev.data, event: view }, at);
    let chain: Hop[] | undefined;
    const done = (outcome: TriggerOutcome, reason: string | null, guard = false): Decision => ({ outcome, reason, brief, ...(chain ? { chain } : {}), ...(guard ? { guard } : {}) });
    if (ev.actor?.self) return done("skipped", "Caused by Ubyss itself, so it cannot start a loop");
    // A task's own call to this server: follow the chain of triggers that led to it.
    if (ev.cause_run_id) {
      const [cause] = await this.db.query<{ root: string; chain: Hop[] | null }>(
        `select r.root_run_id as root, (select trigger_chain from runs where id = r.root_run_id) as chain from runs r where r.id = $1 and r.org_id = $2`,
        [ev.cause_run_id, row.org_id],
      );
      if (cause) {
        const before = cause.chain ?? [];
        if (before.some((h) => h.trigger === row.id)) {
          return done(
            "skipped",
            ev.echo_of
              ? `Repeats what a task this trigger started wrote to ${ev.echo_of}, so starting another would loop`
              : "Sent by a task that this trigger started, so starting another would loop. Tasks it starts must not call its own address",
            true,
          );
        }
        const automatic = before.filter((h) => h.trigger);
        if (automatic.length >= MAX_CHAIN) {
          return done(
            "skipped",
            `Stopped a chain: tasks had already set off ${automatic.length} triggers in a row (${automatic.map((h) => h.name ?? "a trigger").reverse().join(" → ")}). Ubyss stops at ${MAX_CHAIN} so a chain of triggers cannot run on forever`,
            true,
          );
        }
        chain = [{ from: cause.root }, ...before];
      }
    }
    if (ev.actor?.bot && !options.allowBots) return done("skipped", `Made by a bot${ev.actor.name ? ` (${ev.actor.name})` : ""}. Turn on “Bots can start tasks” to allow it`);
    const miss = filterMiss(row.filter, view);
    if (miss) return done("filtered", miss);
    const [recent] = await this.db.query<{ n: string }>(
      `select count(*) as n from runs where workspace_id = $1 and created_at > now() - interval '1 hour' and trigger_chain @> $2::jsonb`,
      [row.workspace_id, json([{ trigger: row.id }])],
    );
    if (num(recent?.n) >= options.maxPerHour!) {
      return done("held", `Held: this trigger already started ${options.maxPerHour} tasks in the last hour. Start it from the log once you know it is not a loop`, true);
    }
    // Near-identical repeats: the same thing again under a new id is how most loops look from outside.
    if (options.holdRepeats) {
      const key: RepeatKey = ev.fingerprint ? { fingerprint: ev.fingerprint, simhash: ev.simhash ?? null } : repeatKey(ev);
      const earlier = await this.db.query<{ fingerprint: string | null; simhash: string | null; received_at: Date }>(
        `select e.fingerprint, e.simhash, e.received_at from trigger_matches m join trigger_events e on e.id = m.event_id
          where m.trigger_id = $1 and m.outcome = 'started' and e.id::text <> $2 and e.received_at > now() - interval '1 hour'
          order by e.received_at desc limit 200`,
        [row.id, ev.id],
      );
      const like = earlier.filter((e) => e.fingerprint && isNear(key, { fingerprint: e.fingerprint, simhash: e.simhash }));
      if (like.length >= REPEATS_PER_HOUR) {
        const last = like[0]!.received_at;
        return done(
          "held",
          `Held as a likely loop: ${like.length} events almost the same as this one started tasks in the last hour, the latest ${Date.now() - last.getTime() < 60_000 ? "moments" : `${Math.round((Date.now() - last.getTime()) / 60_000)} min`} ago. Start it from the log if it is new, or turn off “Hold near-identical repeats”`,
          true,
        );
      }
    }
    // Workspace-wide breakers: many triggers together, or spend running fast.
    const [ws] = await this.db.query<{ burst: string; hour: string; month: string; budget: string }>(
      `select (select count(*) from runs where workspace_id = $1 and created_at > now() - interval '10 minutes' and jsonb_array_length(coalesce(trigger_chain, '[]'::jsonb)) > 0) as burst,
              (select coalesce(sum(cost_usd), 0) from usage_ledger where workspace_id = $1 and at > now() - interval '1 hour') as hour,
              (select coalesce(sum(cost_usd), 0) from usage_ledger where workspace_id = $1 and at >= $2) as month,
              (select budget_month_usd from workspaces where id = $1) as budget`,
      [row.workspace_id, monthStart()],
    );
    if (num(ws?.burst) >= BURST_PER_10_MIN) {
      return done("held", `Held: triggers and chats in this workspace started ${num(ws?.burst)} tasks in the last 10 minutes. Ubyss holds the rest so a loop cannot run away; start them from the log once it looks right`, true);
    }
    const budget = num(ws?.budget);
    if (budget > 0 && num(ws?.hour) >= budget * HOURLY_SPEND_SHARE) {
      return done(
        "held",
        `Held: this workspace spent $${num(ws?.hour).toFixed(2)} in the last hour, over a quarter of its $${budget.toFixed(2)} monthly budget ($${num(ws?.month).toFixed(2)} used). Triggers hold events so a loop cannot spend the rest; start them from the log when it looks right`,
        true,
      );
    }
    if (options.onePerSubject && ev.subject) {
      const [running] = await this.db.query<{ id: string }>(
        `select id from runs where workspace_id = $1 and trigger_chain @> $2::jsonb and status not in ('succeeded', 'failed', 'cancelled') limit 1`,
        [row.workspace_id, json([{ trigger: row.id, subject: ev.subject }])],
      );
      if (running) return done("skipped", `A task for ${ev.subject} is still running`);
    }
    void dry;
    return done("started", null);
  }

  private briefOf(row: TriggerRow, ctx: { payload?: unknown; event?: unknown }, at: Date): Record<string, string> {
    // A form's answers are its brief, whatever fields the task type has gained since the form was made.
    if (row.kind === "form" && ctx.payload && typeof ctx.payload === "object") {
      return Object.fromEntries(Object.entries(ctx.payload as Record<string, unknown>).filter(([, v]) => typeof v === "string")) as Record<string, string>;
    }
    const zone = (row.schedule?.mode === "daily" || row.schedule?.mode === "cron") ? row.schedule.timeZone : "UTC";
    const clock = localClock(at, zone);
    const time = `${String(Math.floor(clock.minutes / 60)).padStart(2, "0")}:${String(clock.minutes % 60).padStart(2, "0")}`;
    return fillBrief(row.brief ?? {}, { ...ctx, date: clock.date, time });
  }

  /** Start every schedule that is due. Returns how many tasks were started. */
  async fireDue(now = new Date()): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    try {
      // JS Date drops microseconds. Round-trip the original instant as PostgreSQL
      // text for every conditional write, leaving the indexed time predicate intact.
      const due = await this.db.query<TriggerRow & { slot_at: string }>(
        `select due.*, due.next_fire_at::text as slot_at from (
           ${SELECT} where t.kind = 'schedule' and t.enabled and t.next_fire_at <= $1
           order by t.next_fire_at limit 50
         ) due order by due.next_fire_at`,
        [now],
      );
      let started = 0;
      for (const row of due) {
        const next = row.schedule ? nextFire(row.schedule, now) : null;
        // A slot while the last task is still at work is skipped, so slow tasks never pile up behind a fast schedule.
        // A task waiting on a person does not count: it costs nothing while it waits.
        const [busy] = await this.db.query<{ id: string }>(
          `select id from runs where workspace_id = $1 and trigger_chain @> $2::jsonb and status in ('queued', 'running') limit 1`,
          [row.workspace_id, json([{ trigger: row.id }])],
        );
        if (busy) {
          await this.db.query(`update triggers set next_fire_at = $3, last_error = $2 where id = $1 and enabled and next_fire_at = $4`, [row.id, "Skipped a run: the task it started last time was still at work. It runs again at the next time", next, row.slot_at]);
          continue;
        }
        try {
          await this.fire(row, {}, now, undefined, undefined, { expected: row.slot_at, next });
          started += 1;
        } catch {
          // The reason is on the trigger for people to read.
        }
      }
      return started;
    } finally {
      this.busy = false;
    }
  }

  private async fire(row: TriggerRow, ctx: { payload?: unknown; event?: unknown; subject?: string | null; chain?: Hop[] }, at = new Date(), brief?: Record<string, string>, as?: Actor, slot?: { expected: string; next: Date | null }): Promise<string> {
    try {
      if (row.connection_id && !(await this.connections.usableIn(this.db, row.connection_id, row.workspace_id))) {
        throw new UbyssError(403, "Not shared with this workspace", `${row.connection_name ?? "Its connection"} is no longer shared with this workspace, so its events don't start tasks here.`);
      }
      let who: Actor | null = as ?? null;
      if (!who) {
        const [member] = await this.db.query<{ role: string }>(`select role from memberships where org_id = $1 and user_id = $2`, [row.org_id, row.created_by]);
        const maker: Principal | null = member && isRole(member.role) ? { orgId: row.org_id, userId: row.created_by, role: member.role, scopes: null, via: "session" } : null;
        if (!maker || !(await this.access.can(this.db, maker, "task:run", row.workspace_id))) {
          throw new UbyssError(403, "Not allowed", `${row.created_by_name ?? "The person who made this trigger"} can no longer run tasks in this workspace. Someone who can should make the trigger again.`);
        }
        who = maker;
      }
      const run = await this.orchestrator.start(who, {
        workspaceId: row.workspace_id,
        taskTypeId: row.task_type_id,
        brief: brief ?? this.briefOf(row, ctx, at),
        trigger: { id: row.id, kind: row.kind, name: row.name, ...(ctx.subject ? { subject: ctx.subject } : {}), ...(ctx.chain?.length ? { chain: ctx.chain } : {}) },
      }, slot ? async (q, runId) => {
        // Claim the exact slot in the run transaction. A rollback leaves it due.
        const claimed = await q.query(
          `update triggers set next_fire_at = $3, last_fired_at = $4, last_run_id = $5, last_error = null
            where id = $1 and enabled and next_fire_at = $2 returning id`,
          [row.id, slot.expected, slot.next, at, runId],
        );
        if (!claimed.length) throw new SlotAlreadyTaken();
      } : undefined);
      this.slotFailures.delete(row.id);
      if (!slot) await this.db.query(`update triggers set last_fired_at = $2, last_run_id = $3, last_error = null where id = $1`, [row.id, at, run.id]);
      return run.id;
    } catch (err) {
      const reason = err instanceof UbyssError ? (err.detail ?? err.title) : err instanceof Error ? err.message : String(err);
      if (err instanceof SlotAlreadyTaken) throw err;
      if (slot) {
        // Permanent validation failures skip this slot. Infrastructure failures retry the slot, backing off
        // (15 s, 30 s, 1 min … at most 15 min), and never past the next slot: then that one is due instead.
        let retryAt: Date | null;
        if (err instanceof UbyssError && err.status < 500) retryAt = slot.next;
        else {
          const failures = (this.slotFailures.get(row.id) ?? 0) + 1;
          this.slotFailures.set(row.id, failures);
          const retry = new Date(at.getTime() + Math.min(15 * 60_000, 15_000 * 2 ** (failures - 1)));
          retryAt = slot.next && retry >= slot.next ? slot.next : retry;
        }
        if (retryAt === slot.next) this.slotFailures.delete(row.id);
        await this.db.query(`update triggers set last_error = $2, next_fire_at = $3 where id = $1 and enabled and next_fire_at = $4`,
          [row.id, reason.slice(0, 500), retryAt, slot.expected]);
      } else await this.db.query(`update triggers set last_error = $2 where id = $1`, [row.id, reason.slice(0, 500)]);
      throw err;
    }
  }

  // ------------------------------------------------------------- the log

  /** What the latest events did for a trigger, newest first. */
  /** What each kept event did, newest first, a page at a time; `before` (a cursor on the receive time) pages back. */
  async events(actor: Actor, workspaceId: string, id: string, opts: { limit?: number; before?: ListCursor } = {}): Promise<TriggerEventDto[]> {
    await this.row(actor, workspaceId, id);
    const params: unknown[] = [id, opts.limit ?? 50];
    // Ordered and compared at the millisecond, the precision a cursor carries through JSON.
    const at = `date_trunc('milliseconds', e.received_at)`;
    let older = "";
    if (opts.before) {
      params.push(opts.before.at, opts.before.id);
      older = ` and (${at}, e.id) < ($3::timestamptz, $4::uuid)`;
    }
    const rows = await this.db.query<EventRow & { outcome: TriggerOutcome; reason: string | null; run_id: string | null; cause_root: string | null; cause_workspace: string | null }>(
      `select e.*, m.outcome, m.reason, m.run_id, c.root_run_id as cause_root, c.workspace_id as cause_workspace
         from trigger_matches m join trigger_events e on e.id = m.event_id
         left join runs c on c.id = e.cause_run_id and c.org_id = e.org_id
        where m.trigger_id = $1${older} order by ${at} desc, e.id desc limit $2`,
      params,
    );
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      subject: r.subject,
      summary: r.summary,
      link: r.link,
      actorName: r.actor?.name ?? null,
      receivedAt: iso(r.received_at)!,
      duplicates: r.duplicates,
      outcome: r.outcome === ("pending" as TriggerOutcome) ? "skipped" : r.outcome,
      reason: r.outcome === ("pending" as TriggerOutcome) ? "Still being matched" : r.reason,
      runId: r.run_id,
      cause: r.cause_root && r.cause_workspace ? { runId: r.cause_root, workspaceId: r.cause_workspace, echoOf: r.echo_of ?? null } : null,
    }));
  }

  /**
   * Start a task from a kept event, whatever it did the first time: one that
   * was held, filtered out or failed. It runs as the person who asked, who
   * needs the right to run tasks here.
   */
  async replay(actor: Actor, workspaceId: string, id: string, eventId: string): Promise<{ runId: string }> {
    const row = await this.row(actor, workspaceId, id);
    const [ev] = await this.db.query<EventRow>(
      `select e.* from trigger_events e join trigger_matches m on m.event_id = e.id where e.id = $1 and m.trigger_id = $2`,
      [eventId, id],
    );
    if (!ev) throw notFound("Event");
    const view = eventView(ev);
    const runId = await this.fire(row, { payload: ev.data, event: view, subject: ev.subject }, new Date(), undefined, actor);
    await this.db.query(`update trigger_matches set outcome = 'started', reason = $3, run_id = $4 where event_id = $1 and trigger_id = $2`, [eventId, id, "Started again from the log", runId]);
    await audit(this.db, actor, "trigger.replayed", workspaceId, { name: row.name, event: ev.summary ?? ev.type });
    return { runId };
  }

  /** The latest real event this trigger could have had, or else the sample of its first kind of event. */
  private async testEvent(actor: Actor, row: TriggerRow): Promise<{ event: IncomingEvent & { received_at?: Date }; usedSample: boolean }> {
    const source = row.kind === "webhook" ? `webhook:${row.id}` : row.kind === "form" || row.kind === "chat" ? `${row.kind}:${row.id}` : row.kind === "system" ? `system:${row.org_id}` : row.connection_id;
    const recent = await this.db.query<EventRow>(`select * from trigger_events where source = $1 and org_id = $2 order by received_at desc limit 50`, [source, row.org_id]);
    const real = row.kind === "event" || row.kind === "system" ? recent.find((e) => typeMatches(row.event_types ?? [], e.type)) : recent[0];
    if (real) {
      return { event: { id: real.external_id, type: real.type, subject: real.subject ?? undefined, summary: real.summary ?? undefined, link: real.link ?? undefined, actor: real.actor ?? undefined, data: real.data, received_at: real.received_at }, usedSample: false };
    }
    if (row.kind === "event" && row.connection_id) {
      const { port } = await this.port(actor.orgId, row.connection_id, actor.userId);
      const types = port.eventTypes();
      const sample = types.find((t) => typeMatches(row.event_types ?? [], t.type)) ?? types[0];
      if (sample) return { event: sample.sample, usedSample: true };
    }
    if (row.kind === "system") {
      const sample = SYSTEM_EVENTS.find((t) => typeMatches(row.event_types ?? [], t.type)) ?? SYSTEM_EVENTS[0];
      return { event: { id: "sample", type: sample.type, summary: sample.label, data: { ...sample.sample, ...("workspaceId" in sample.sample ? { workspaceId: row.workspace_id } : {}) } }, usedSample: true };
    }
    if (row.kind === "webhook") throw invalid(["Nothing has called this address yet, so there is no event to try it with."]);
    if (row.kind === "form") throw invalid(["Nobody has sent the form yet, so there is no answer to try it with."]);
    if (row.kind === "chat") throw invalid(["Nobody has written in the chat yet, so there is no message to try it with."]);
    throw invalid(["There is no event to try it with yet."]);
  }

  /** A dry run: what the latest event (or the sample) would do to this trigger, without starting anything. */
  async test(actor: Actor, workspaceId: string, id: string): Promise<TriggerTestDto> {
    const row = await this.row(actor, workspaceId, id);
    const { event, usedSample } = await this.testEvent(actor, row);
    const decision = await this.decide(row, { id: event.id, type: event.type, subject: event.subject ?? null, summary: event.summary ?? null, link: event.link ?? null, actor: event.actor ?? null, data: event.data, received_at: event.received_at ?? new Date() }, true);
    let reason = decision.reason;
    if (decision.outcome === "started") {
      // Say now if the brief would be missing something the workflow needs.
      try {
        await this.briefFor(workspaceId, row.task_type_id, decision.brief);
      } catch (err) {
        return { outcome: "failed", reason: err instanceof UbyssError ? (err.errors?.join(" ") ?? err.detail ?? err.title) : String(err), brief: decision.brief, usedSample, event: { type: event.type, summary: event.summary ?? null } };
      }
      reason = null;
    }
    return { outcome: decision.outcome, reason, brief: decision.brief, usedSample, event: { type: event.type, summary: event.summary ?? null } };
  }

  // ------------------------------------------------------------- polling

  /**
   * Ask sources that poll what is new. Only connections with a trigger that is
   * on are asked. The cursor and the events it moved past are saved together,
   * so a crash can neither lose events nor keep them twice.
   */
  async pollAll(): Promise<number> {
    if (this.polling) return 0;
    this.polling = true;
    try {
      const moduleIds = this.registry
        .list()
        .filter((m) => m.ports.some((p) => p.startsWith("trigger@")))
        .map((m) => m.id);
      if (!moduleIds.length) return 0;
      const conns = await this.db.query<{ id: string; org_id: string; cursor: string | null; has_cursor: boolean }>(
        `select k.id, k.org_id, cur.cursor, (cur.connection_id is not null) as has_cursor from connections k left join trigger_cursors cur on cur.connection_id = k.id
          where k.module_id = any($1::text[]) and k.disabled_at is null
            and exists (select 1 from triggers t where t.connection_id = k.id and t.kind = 'event' and t.enabled)`,
        [moduleIds],
      );
      let kept = 0;
      for (const conn of conns) {
        const back = this.pollBackoff.get(conn.id);
        if (back && back.until > Date.now()) continue;
        try {
          const { port } = await this.port(conn.org_id, conn.id);
          if (port.receiveMode !== "poll" || !port.poll) continue;
          const got = await port.poll(conn.has_cursor ? conn.cursor : null, { signal: AbortSignal.timeout(30_000) });
          await this.db.tx(async (q) => {
            if (got.events.length) kept += (await this.store(q, conn.org_id, conn.id, got.events)).filter((s) => !s.duplicate).length;
            await q.query(
              `insert into trigger_cursors (connection_id, cursor, updated_at) values ($1, $2, now()) on conflict (connection_id) do update set cursor = excluded.cursor, updated_at = now()`,
              [conn.id, got.cursor],
            );
          });
          this.pollBackoff.delete(conn.id);
        } catch (err) {
          const failures = (back?.failures ?? 0) + 1;
          // Wait longer after each failure, up to an hour, so a broken feed is not hammered.
          this.pollBackoff.set(conn.id, { failures, until: Date.now() + Math.min(3_600_000, POLL_MS * 2 ** (failures - 1)) });
          const reason = err instanceof Error ? err.message : String(err);
          await this.db.query(`update triggers set last_error = $2 where connection_id = $1 and kind = 'event' and enabled`, [conn.id, `Could not check for new events: ${reason}`.slice(0, 500)]);
        }
      }
      if (kept) await this.processEvents();
      return kept;
    } finally {
      this.polling = false;
    }
  }

  /** Forget events older than the keeping period. */
  async cleanup(): Promise<number> {
    const gone = await this.db.query<{ id: string }>(`delete from trigger_events where received_at < now() - ($1 || ' days')::interval and processed_at is not null returning id`, [String(KEEP_DAYS)]);
    // The write journal only needs to outlast an echo's way back.
    await this.db.query(`delete from outbound_writes where at < now() - interval '1 day'`);
    // Claims on the call caps left by a server that stopped mid-step.
    await this.db.query(`delete from call_claims where at < now() - interval '1 day'`);
    // Events every server has relayed: a browser away for longer refetches instead of replaying.
    await this.db.query(`delete from outbox where published_at < now() - interval '1 day'`);
    // Keys of chat events already handled: kept long enough that a chat service re-sending one is still recognised.
    await this.db.query(`delete from channel_inbox where payload is null and received_at < now() - ($1 || ' days')::interval`, [String(KEEP_DAYS)]);
    return gone.length;
  }

  // ---------------------------------------------------------- background

  /** Check schedules twice a minute, match leftover events, poll sources every minute, and tidy up hourly. */
  start(): void {
    const every = (ms: number, fn: () => Promise<unknown>) => {
      const t = setInterval(() => void fn().catch(() => {}), ms);
      t.unref?.();
      this.timers.push(t);
    };
    every(30_000, () => this.fireDue());
    every(15_000, () => this.processEvents());
    every(POLL_MS, () => this.pollAll());
    every(3_600_000, () => this.cleanup());
    void this.processEvents().catch(() => {});
  }

  /**
   * Ubyss as an event source (MVP item 34): a task that failed, a task type published (written to the outbox with
   * the publish), and this server starting. Each is kept like any other event, so filters, limits and the log apply.
   * A failed task's event names it as the cause, so a trigger never restarts after a task it started fails.
   */
  listen(bus: EventBus): () => void {
    return bus.subscribe("*", (env) => {
      const e = env.event;
      if (e.type === "system") {
        void this.systemEvent(e.orgId, { id: `${e.name}:${e.id}`, type: e.name, summary: e.summary, data: { ...(e.data as object), ...(e.workspaceId ? { workspaceId: e.workspaceId } : {}) } }).catch((err) =>
          console.error("[triggers] could not keep a Ubyss event", err),
        );
      } else if (e.type === "run.updated" && e.run.status === "failed" && !e.run.test) {
        void this.taskFailed(e.run.id).catch((err) => console.error("[triggers] could not keep a failed task", err));
      }
    });
  }

  private async systemEvent(orgId: string, ev: IncomingEvent, cause: string | null = null): Promise<void> {
    const [wanted] = await this.db.query(`select 1 from triggers where kind = 'system' and enabled and org_id = $1 limit 1`, [orgId]);
    if (!wanted) return;
    await this.store(this.db, orgId, `system:${orgId}`, [ev], cause);
    this.processSoon();
  }

  private async taskFailed(runId: string): Promise<void> {
    const [r] = await this.db.query<{ org_id: string; workspace_id: string; title: string; key: string; root_run_id: string | null }>(
      `select r.org_id, r.workspace_id, r.title, tt.key, r.root_run_id from runs r join task_types tt on tt.id = r.task_type_id where r.id = $1`,
      [runId],
    );
    // Sub-tasks report through the task that started them.
    if (!r || (r.root_run_id && r.root_run_id !== runId)) return;
    const [step] = await this.db.query<{ key: string; error: string | null }>(
      `select step_key as key, error from run_steps where run_id = $1 and status = 'failed' order by finished_at desc nulls last limit 1`,
      [runId],
    );
    await this.systemEvent(
      r.org_id,
      {
        id: `task.failed:${runId}`,
        type: "task.failed",
        subject: runId,
        summary: `${r.title} failed`,
        link: `/workspaces/${r.workspace_id}/tasks?task=${runId}`,
        data: { workspaceId: r.workspace_id, task: { id: runId, title: r.title, taskType: r.key, link: `/workspaces/${r.workspace_id}/tasks?task=${runId}` }, error: step?.error ?? null, step: step?.key ?? null },
      },
      runId,
    );
  }

  /** "Ubyss started", once per start, for every organisation with a trigger listening. */
  async started(version = ""): Promise<void> {
    const startedAt = new Date().toISOString();
    const orgs = await this.db.query<{ org_id: string }>(`select distinct org_id from triggers where kind = 'system' and enabled and 'ubyss.started' = any(event_types)`);
    for (const o of orgs) await this.systemEvent(o.org_id, { id: `ubyss.started:${startedAt}`, type: "ubyss.started", summary: "Ubyss started", data: { startedAt, version } });
  }

  async stop(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    await this.processing?.catch(() => {});
  }
}

/** The Ubyss events a system trigger may listen for. */
function systemTypes(types: string[] | undefined): string[] {
  const known = new Set<string>(SYSTEM_EVENTS.map((e) => e.type));
  const out = [...new Set((types ?? []).filter((t) => known.has(t)))];
  if (!out.length) throw invalid(["Choose at least one Ubyss event."]);
  return out;
}

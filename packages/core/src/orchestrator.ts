import { Plans } from "./plans";
import type { Asks } from "./asks";
import { accessStore, records } from "./store";
import { calibrator, type Observation } from "./calibration";
import { reviewOutput } from "./quality";
import {
  type AssistantStep,
  type VectorStep,
  type ModelToolCall,
  connectorTaken,
  downstreamOf,
  edgesOf,
  loopBody,
  loopRound,
  newId,
  NodeCallError,
  portForStep,
  testCondition,
  toNodeError,
  topics,
  traceparent,
  truncateWorkflow,
  PINNABLE_KINDS,
  validateBrief,
  withDefaults,
  type PolicyDecisionDto,
  type GatewayCallDto,
  type GatewayContextDto,
  type AgentEvent,
  type AgentRunHandle,
  type FileInput,
  type AgentStep,
  type ApprovalStep,
  type AskStep,
  type BranchStep,
  type CallContext,
  type ExternalStep,
  type ReportedUsage,
  type WorkflowExecution,
  type WorkflowStatus,
  type ClassifyStep,
  type Decider,
  type Edge,
  type Effort,
  type MergeStep,
  type StopStep,
  type TextStep,
  type CodeStep,
  type ImageStep,
  type MediaStep,
  type EstimateDto,
  type ModelInfo,
  type OutputRating,
  type PlanDto,
  type TaskPlanInput,
  type StepSettingsInput,
  type InboxCountsDto,
  type TaskTotalsDto,
  type InboxItemDto,
  type InputField,
  type RoleStep,
  type ToolStep,
  type LookupStep,
  type KnowledgeSearchRequest,
  type Passage,
  type RunDetailDto,
  type RunSummaryDto,
  type Step,
  type WorkflowDefinition,
  type WorkspaceStep,
  fitToolArgs,
  missingInputsText,
} from "@ubyss/contract";
import { createHash, randomBytes } from "node:crypto";
import { json, num, type Db, type Queryable } from "@ubyss/db";
import type { AdvanceOutcome, ExecutionEngine, Signal } from "@ubyss/engine";
import { Access, isRole, type Principal } from "./access";
import { costOf, effectiveMaxTokens, historicalP90, lengthNote, percentile, pricingFor, release, reserve, settle, upperBound } from "./budget";
import { ATTACH_TOKENS, plan as makePlan, type PlanModel, type PlanRole, type StepHistory } from "./planner";
import type { Connections } from "./connections";
import { audit } from "./connections";
import { listLibrary, listActiveRuns, listRuns, taskTotals, loadInboxItem, type ListCursor, loadRunDetail, loadRunSummary, toInboxDto, toStepDto, type InboxRow, type RunRow, type StepRow } from "./dto";
import { budgetBlocked, UbyssError, invalid, notFound, type Actor } from "./errors";
import { claimBriefFiles, fileUrl, loadFiles, saveFiles, stageOutputs, type FileRef } from "./files";
import { emit, type EventBus } from "./events";
import { listItems, readJson, render, today } from "./render";
import { shapeErrors, shapeNote } from "./json-shape";
import { codeSteps, runCode, seedFrom } from "./code-runner";
import { varsFor } from "./variables";
import { mergeLists } from "./merge-lists";
import { editImage, imageMime, imageNames, MAX_IMAGES, type ImageIn, type ImageOut } from "./image-step";
import { describeMedia, MAX_MEDIA_IN_BYTES, runMedia } from "./media-step";
import { cannotRead, fileNote, readAttached, readFileBytes, readFileInputs, readsOf, shapeFiles, takesFilesOf } from "./attachments";
import { decide, Policies, type PolicyRule } from "./policies";
import { monthStart, templatesOf } from "./workspaces";
import { linkedSteps, taskLinks } from "./file-links";
import { withCause } from "./cause";
import { noteWrite } from "./echoes";
import { addChunks, deleteChunks, fileText, hasVectors, htmlText, searchChunks, splitText } from "./vectors";
import { fetchPublic } from "./public-fetch";
import { asModelTool, asPlainMessages, loadMemory, newAgentState, protocolNote, readProtocolCalls, resultText, saveMemory, toolName, type AgentState, type AgentTarget } from "./tool-agent";

export interface OrchestratorOptions {
  edition?: import("@ubyss/contract").Edition;
  /** Loop guard layer 3 (MESH-012): caps per root run. */
  maxCallsPerRun?: number;
  maxCallsPerNode?: number;
  /** How deep sub-tasks may nest, counting the task itself as 0 (WF-008). Bounds recursion. */
  maxDepth?: number;
  /** Sub-tasks one task may start in all, at every depth. */
  maxSubtasks?: number;
  /** Retry policy for role steps that declare none. */
  defaultRetry?: { maxAttempts: number; backoffMs: number; factor: number };
  /** Base URL outside engines call back to (Workflow port callbacks). */
  publicUrl?: string;
  /** How often a run with an agent at work is checked, so a restarted worker picks the watch up again. */
  externalCheckMs?: number;
  /** Loop guard: how many times one node may give an answer to exactly the same input in one task tree. */
  maxIdenticalCalls?: number;
}

type Decision = "approve" | "reject" | "changes";
/** Steps that call a node through a role. */
type CallStep = RoleStep | ToolStep | LookupStep | ClassifyStep | AssistantStep | VectorStep | ExternalStep;
/** Steps that finish without calling anything: they run inside the advance loop. */
type InstantStep = BranchStep | MergeStep | TextStep | StopStep;
/** Finished states whose output later steps can read. A failed step's output is its error, for "On failure" connectors. */
const READABLE = new Set(["succeeded", "skipped", "failed"]);
/** Everything a step reads: its templates, and a code step's source. */
const readsText = (s: Step): string[] => (s.kind === "code" ? [s.code] : templatesOf(s));
function requestBound(step: ToolStep | LookupStep) {
  if (step.kind !== "tool" || !step.http) return 1;
  if (step.http.method === "GET") return step.http.pages;
  if (!step.http.batchSize) return 1;
  try {
    const body: unknown = JSON.parse(step.args.body ?? "");
    if (Array.isArray(body)) return Math.max(1, Math.ceil(body.length / step.http.batchSize));
  } catch { /* A template may resolve to a list only at run time. */ }
  return 50;
}

const CAN_RETRY = (s: Step): s is CallStep => s.kind === "role" || s.kind === "tool" || s.kind === "lookup" || s.kind === "classify" || s.kind === "assistant" || s.kind === "vectors" || s.kind === "agent" || s.kind === "automation";
const isExternal = (s: Step): s is ExternalStep => s.kind === "agent" || s.kind === "automation";
/** What each kind of role is filled with, for messages. */
const PICK: Record<string, string> = { "model@1": "model", "tool@1": "tool", "agent@1": "agent skill", "workflow@1": "workflow", "knowledge@1": "source" };

/** What an agent or automation step keeps in run_steps.input while it waits. */
interface ExternalInput {
  skill?: string;
  workflow?: string;
  text?: string;
  data?: Record<string, unknown>;
  /** The names of files sent with it; the bytes are never kept here. */
  files?: string[];
  handle?: AgentRunHandle;
  execution?: WorkflowExecution;
  /** Latest progress lines, newest last. */
  progress?: string[];
  /** The open question's approval id, while the agent waits for a person. */
  asking?: string;
  question?: string;
  polls?: number;
  nextCheckAt?: string;
  cancelSent?: boolean;
}

/** A signal from a watcher or a callback about one outside run. */
interface ExternalSignal {
  stepId: string;
  event?: AgentEvent;
  status?: WorkflowStatus;
  callback?: { body: unknown; headers: Record<string, string> };
}

interface RoleRow {
  key: string;
  name: string;
  instructions: string;
  connection_id: string | null;
  model: string | null;
  effort: string | null;
}

interface LoadedRun {
  run: RunRow;
  def: WorkflowDefinition;
  rows: StepRow[];
  /** {{vars.key}}: the organisation's variables with the workspace's on top, read once when the run is loaded. */
  vars: Record<string, unknown>;
  /** For each waiting step: time spent waiting on people (approvals, questions), on it or any sub-task under it. */
  waits: Map<string, PersonWait>;
  /** Public links for {{steps.<key>.links}}: file id -> address, or "off" when the workspace does not allow them. */
  links?: Map<string, string> | "off";
}

/** Waiting on a person does not count against a step's time limit. */
interface PersonWait {
  /** Milliseconds people took to answer, overlapping waits counted once. */
  ms: number;
  /** Approvals and questions still unanswered. */
  open: number;
  /** What the open ones are, for messages: "Allow Wiki?". */
  titles: string[];
}

const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
const TERMINAL_SQL = `('succeeded', 'failed', 'cancelled')`;

/** What a workspace step resolved to when it started; kept in run_steps.input. */
interface CallInput {
  workspaceId: string;
  workspaceName: string;
  taskTypeId: string;
  taskTypeName: string;
  /** Planned runs: the count for times, the items for each, the most for until. */
  total: number;
  items: unknown[] | null;
}

interface CallTarget {
  workspaceId: string;
  workspaceName: string;
  taskTypeId: string;
  taskTypeName: string;
  inputFields: InputField[];
  workflow: WorkflowDefinition;
  budgetTaskUsd: number;
  budgetMonthUsd: number;
}

interface ChildRow {
  id: string;
  status: string;
  output: string | null;
  error: string | null;
  iteration: number;
  cost_usd: string;
}

/**
 * The orchestrator interprets workflow definitions on top of the execution
 * engine. Each step's result is checkpointed in run_steps, so a crashed or
 * redeployed worker resumes from the last finished step (REL-002).
 */
/** A claim on the call caps older than this is from a server that stopped mid-step, and no longer counts. */
const CLAIM_HOURS = 2;

/** The inbox views. "Attention" is what Home shows: open asks, and problems no one has read yet. */
export type InboxView = "needs" | "done" | "problems" | "attention";
const INBOX_VIEWS: Record<InboxView, string> = {
  needs: `(i.kind in ('approval', 'question') and not i.resolved)`,
  done: `i.kind = 'result'`,
  problems: `i.kind in ('problem', 'budget')`,
  attention: `(not i.resolved and (i.kind in ('approval', 'question') or (i.read_at is null and i.kind in ('problem', 'budget'))))`,
};
const INBOX_UNREAD = `(i.read_at is null and not i.resolved and i.kind not in ('approval', 'question'))`;
const INBOX_MS = `date_trunc('milliseconds', i.created_at)`;

export class Orchestrator {
  readonly plans: Plans;
  /** Writes settings a person chose for one task into its copy of the workflow. */
  stepSettings?: { apply(actor: Actor, workspaceId: string, workflow: WorkflowDefinition, chosen: StepSettingsInput): Promise<WorkflowDefinition> };
  private readonly db: Db;
  private readonly engine: ExecutionEngine;
  private readonly connections: Connections;
  private readonly bus: EventBus;
  private readonly opts: Required<OrchestratorOptions>;
  /** In-flight calls per run, so cancel can abort them (TASK-005). */
  private readonly inflight = new Map<string, Set<AbortController>>();
  /** Approvals a model is deciding right now, in this process. */
  private readonly deciding = new Set<string>();
  private readonly access = new Access();
  /** Agent runs this process is watching, by step row id. */
  private readonly watchers = new Map<string, AbortController>();
  private readonly policies: Policies;
  /** What the rules said about a step about to run, until it is written to the step row. */
  private readonly decisions = new Map<string, PolicyDecisionDto>();

  constructor(db: Db, engine: ExecutionEngine, connections: Connections, bus: EventBus, opts: OrchestratorOptions = {}) {
    this.db = db;
    this.engine = engine;
    this.connections = connections;
    this.bus = bus;
    this.policies = new Policies(db);
    this.plans = new Plans(db, opts.edition ?? "local");
    this.opts = {
      edition: opts.edition ?? "local",
      maxCallsPerRun: opts.maxCallsPerRun ?? 200,
      maxCallsPerNode: opts.maxCallsPerNode ?? 10,
      maxDepth: opts.maxDepth ?? 5,
      maxSubtasks: opts.maxSubtasks ?? 100,
      defaultRetry: opts.defaultRetry ?? { maxAttempts: 3, backoffMs: 1_000, factor: 2 },
      publicUrl: (opts.publicUrl ?? "http://localhost:8787").replace(/\/+$/, ""),
      externalCheckMs: opts.externalCheckMs ?? 30_000,
      maxIdenticalCalls: opts.maxIdenticalCalls ?? 3,
    };
  }

  // ------------------------------------------------------------------ queries

  async get(actor: Actor, runId: string): Promise<RunDetailDto> {
    const detail = await loadRunDetail(this.db, actor.orgId, runId, actor.userId);
    if (!detail) throw notFound("Task");
    return detail;
  }

  async rateOutput(actor: Actor, runId: string, stepId: string, rating: OutputRating): Promise<OutputRating> {
    return this.db.tx(async q => {
      const [row] = await q.query<Pick<RunRow, "workflow"> & { step_key: string }>(
        `select r.workflow, s.step_key from runs r join run_steps s on s.run_id = r.id
         join workspaces w on w.id = r.workspace_id and w.planner_enabled
         where r.org_id = $1 and r.id = $2 and s.id = $3 and s.status = 'succeeded'
           and s.kind = 'role' and s.output is not null for update of s`, [actor.orgId, runId, stepId]);
      if (!row) throw notFound("Completed step");
      const step = row.workflow.steps.find(s => s.key === row.step_key);
      if (step?.kind !== "role" || !["text", "json"].includes(step.output)) throw invalid(["Only text and JSON outputs can be rated."]);
      await q.query(
        `insert into output_ratings (step_id, user_id, requirements, grounding, creativity) values ($1,$2,$3,$4,$5)
         on conflict (step_id,user_id) do update set requirements = excluded.requirements,
           grounding = excluded.grounding, creativity = excluded.creativity`,
        [stepId, actor.userId, rating.requirements, rating.grounding, rating.creativity]);
      return rating;
    });
  }

  list(actor: Actor, workspaceId: string, opts: { limit?: number; before?: ListCursor } = {}): Promise<RunSummaryDto[]> {
    return listRuns(this.db, actor.orgId, workspaceId, opts);
  }

  /** Activity's overview: the workspace's tasks of the last `days` days, counted on the server so it covers all of them. */
  totals(actor: Actor, workspaceId: string, days: number): Promise<TaskTotalsDto> {
    return taskTotals(this.db, actor.orgId, workspaceId, days);
  }

  library(actor: Actor, workspaceId: string, query: import("@ubyss/contract").LibraryQuery) {
    return listLibrary(this.db, actor.orgId, actor.userId, workspaceId, query);
  }

  listActive(actor: Actor): Promise<RunSummaryDto[]> {
    return listActiveRuns(this.db, actor.orgId, actor.userId);
  }

  /**
   * The inbox, newest first. Without `limit` it is the recent working set (everything open, and what was
   * settled in the last week, at most 200). With `limit` it is one page of the whole history in one view,
   * continued from `before`.
   */
  async inbox(
    actor: Actor,
    filter: { kind?: string; workspaceId?: string; includeResolved?: boolean; view?: InboxView; before?: ListCursor; limit?: number } = {},
  ): Promise<InboxItemDto[]> {
    const params: unknown[] = [actor.userId, actor.orgId];
    let where = `i.user_id = $1 and i.org_id = $2`;
    if (filter.limit) {
      if (filter.view) where += ` and ${INBOX_VIEWS[filter.view]}`;
      if (filter.workspaceId) {
        params.push(filter.workspaceId);
        where += ` and i.workspace_id = $${params.length}`;
      }
      if (filter.before) {
        params.push(filter.before.at, filter.before.id);
        where += ` and (${INBOX_MS}, i.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
      }
      params.push(filter.limit);
      const page = await this.db.query<InboxRow>(
        `select i.*, w.name as workspace_name from inbox_items i left join workspaces w on w.id = i.workspace_id
          where ${where} order by ${INBOX_MS} desc, i.id desc limit $${params.length}`,
        params,
      );
      return page.map(toInboxDto);
    }
    if (filter.kind) {
      params.push(filter.kind);
      where += ` and i.kind = $${params.length}`;
    }
    if (filter.workspaceId) {
      params.push(filter.workspaceId);
      where += ` and i.workspace_id = $${params.length}`;
    }
    if (!filter.includeResolved) where += ` and (i.resolved = false or i.created_at > now() - interval '7 days')`;
    const rows = await this.db.query<InboxRow>(
      `select i.*, w.name as workspace_name from inbox_items i left join workspaces w on w.id = i.workspace_id
        where ${where} order by i.resolved, i.created_at desc limit 200`,
      params,
    );
    return rows.map(toInboxDto);
  }

  /** How many items each inbox view holds, over the whole history, for the tabs and Home. */
  async inboxCounts(actor: Actor, workspaceId?: string): Promise<InboxCountsDto> {
    const params: unknown[] = [actor.userId, actor.orgId];
    let where = `i.user_id = $1 and i.org_id = $2`;
    if (workspaceId) {
      params.push(workspaceId);
      where += ` and i.workspace_id = $3`;
    }
    const [row] = await this.db.query<Record<keyof InboxCountsDto, string>>(
      `select count(*) as all,
         count(*) filter (where ${INBOX_VIEWS.needs}) as needs,
         count(*) filter (where ${INBOX_VIEWS.done}) as done,
         count(*) filter (where ${INBOX_VIEWS.problems}) as problems,
         count(*) filter (where ${INBOX_VIEWS.attention}) as attention,
         count(*) filter (where ${INBOX_UNREAD}) as unread
       from inbox_items i where ${where}`,
      params,
    );
    return {
      all: Number(row?.all ?? 0), needs: Number(row?.needs ?? 0), done: Number(row?.done ?? 0),
      problems: Number(row?.problems ?? 0), attention: Number(row?.attention ?? 0), unread: Number(row?.unread ?? 0),
    };
  }

  /** Marks every unread note read (results, problems, budget), in one workspace or all; never approvals or questions. */
  async markAllRead(actor: Actor, workspaceId?: string): Promise<{ marked: number }> {
    return this.db.tx(async (q) => {
      const params: unknown[] = [actor.userId, actor.orgId];
      let where = `i.user_id = $1 and i.org_id = $2 and ${INBOX_UNREAD}`;
      if (workspaceId) {
        params.push(workspaceId);
        where += ` and i.workspace_id = $3`;
      }
      const rows = await q.query<{ id: string }>(`update inbox_items i set read_at = now() where ${where} returning i.id`, params);
      for (const r of rows) await this.emitInbox(q, actor.userId, r.id);
      return { marked: rows.length };
    });
  }

  async markRead(actor: Actor, itemId: string): Promise<InboxItemDto> {
    await this.db.tx(async (q) => {
      const updated = await q.query(`update inbox_items set read_at = coalesce(read_at, now()) where id = $1 and user_id = $2 returning id`, [
        itemId,
        actor.userId,
      ]);
      if (updated.length === 0) throw notFound("Inbox item");
      await this.emitInbox(q, actor.userId, itemId);
    });
    return (await loadInboxItem(this.db, itemId))!;
  }

  /** Cost and time estimate shown before Run (TASK-002, COST-007). */
  async estimate(actor: Actor, workspaceId: string, taskTypeId: string, brief: Record<string, string> = {}): Promise<EstimateDto> {
    const tt = await this.taskType(this.db, actor, workspaceId, taskTypeId);
    const history = await this.db.query<{ cost_usd: string; seconds: string | null }>(
      `select cost_usd, extract(epoch from (finished_at - started_at)) as seconds
         from runs where task_type_id = $1 and status = 'succeeded' order by finished_at desc limit 20`,
      [tt.id],
    );
    if (history.length > 0) {
      const costs = history.map((h) => num(h.cost_usd));
      const seconds = history.map((h) => num(h.seconds)).filter((s) => s > 0);
      return {
        medianUsd: percentile(costs, 50),
        p90Usd: percentile(costs, 90),
        confidence: history.length < 5 ? "low" : history.length < 20 ? "medium" : "high",
        basis: `Median and p90 of the last ${history.length} finished run${history.length === 1 ? "" : "s"}.`,
        medianSeconds: seconds.length ? percentile(seconds, 50) : null,
      };
    }

    // No history: an upper bound from max output tokens and current prices.
    const roles = await this.roles(this.db, workspaceId);
    let upper = 0;
    let unpriced = 0;
    const briefChars = Object.values(brief).join(" ").length;
    for (const step of tt.workflow.steps) {
      if (step.disabled) continue;
      if (step.kind !== "role" && step.kind !== "tool" && step.kind !== "lookup" && step.kind !== "classify" && step.kind !== "workspace" && !isExternal(step)) continue;
      // A sub-task's cost depends on the workflow it runs; its own history fills in once it has run.
      if (step.kind === "workspace") {
        unpriced++;
        continue;
      }
      const role = roles.get(step.role);
      if (!role?.connection_id || !role.model) {
        if (!step.optional) unpriced++;
        continue;
      }
      if (step.kind === "tool" || step.kind === "lookup") {
        const conn = await this.connections.get(actor, role.connection_id).catch(() => null);
        upper += requestBound(step) * (step.pricePerCallUsd ?? Number(conn?.config.pricePerCallUsd ?? 0));
        continue;
      }
      if (isExternal(step)) {
        const conn = await this.connections.get(actor, role.connection_id).catch(() => null);
        const cap = step.maxCostUsd ?? (conn ? externalReserve(step, conn.config) : 0);
        if (cap > 0) upper += cap;
        else unpriced++;
        continue;
      }
      try {
        const pricing = pricingFor(await this.connections.models(actor, role.connection_id), role.model);
        if (!pricing) unpriced++;
        // Earlier steps' outputs feed later prompts, so count their max tokens as prompt text.
        const promptChars = step.kind === "classify" ? step.value.length + 200 * step.categories.length : step.prompt.length;
        upper += upperBound(pricing, promptChars + role.instructions.length + briefChars + 4 * 4_000, tt.planner_enabled && step.kind === "role" ? effectiveMaxTokens(step) : step.maxTokens);
      } catch {
        unpriced++;
      }
    }
    return {
      medianUsd: upper * 0.35,
      p90Usd: upper,
      confidence: "none",
      basis:
        unpriced > 0
          ? `No past runs yet. ${unpriced} step${unpriced === 1 ? " has" : "s have"} no known price, so this is a lower figure than the real cost may be.`
          : "No past runs yet: an upper bound from each step's maximum output and current prices.",
      medianSeconds: null,
    };
  }

  /**
   * A budget plan for one task (COST-008): the expected cost of each model step, the total at each
   * effort, and, with a budget below the total, the cheapest moves that bring it under. Nothing runs.
   */
  async budgetPlan(
    actor: Actor,
    workspaceId: string,
    taskTypeId: string,
    opts: { brief?: Record<string, string>; budgetUsd?: number | null; effort?: Effort | null; keep?: string[] } = {},
  ): Promise<PlanDto> {
    const tt = await this.taskType(this.db, actor, workspaceId, taskTypeId);
    if (!tt.planner_enabled) throw invalid(["Enable the cost-aware planner beta in workspace settings first."]);
    const roleRows = await this.roles(this.db, workspaceId);
    const roles = new Map<string, PlanRole>(
      [...roleRows.values()].map((r) => [r.key, { key: r.key, name: r.name, connectionId: r.connection_id, model: r.model, effort: (r.effort as Effort | null) ?? null, instructions: r.instructions }]),
    );
    const { fixedUsd, unpriced } = await this.fixedCosts(actor, tt.workflow.steps, roleRows);
    const [ws] = await this.db.query<{ budget_task_usd: string }>(`select budget_task_usd from workspaces where id = $1`, [workspaceId]);
    const [history, rules, models] = await Promise.all([
      this.stepHistory(tt.id),
      this.policies.sourcesFor(this.db, actor.orgId, workspaceId),
      this.plannableModels(actor),
    ]);
    const allowed = new Map<string, boolean>();
    for (const { connectionId, connectionName } of models) {
      if (!allowed.has(connectionId)) allowed.set(connectionId, decide([rules.org, rules.workspace], {
        connectionId, connectionName, tool: null, sensitive: false, approvedBefore: true,
      }).effect !== "deny");
    }
    return makePlan({
      steps: tt.workflow.steps,
      roles,
      models: models.filter(m => allowed.get(m.connectionId)),
      history,
      briefChars: Object.values(withDefaults(tt.input_fields, opts.brief ?? {})).join(" ").length,
      fixedUsd,
      unpriced,
      limitUsd: num(ws?.budget_task_usd),
      budgetUsd: opts.budgetUsd ?? null,
      effort: opts.effort ?? null,
      keep: opts.keep ?? [],
      pricesCheckedAt: this.connections.runtime.catalog?.checkedAt ?? null,
    });
  }

  /** Every model this person may run: connections with a model port that are on, shared or their own. */
  private async plannableModels(actor: Actor): Promise<PlanModel[]> {
    const conns = (await this.connections.list(actor)).filter(
      (c) => c.ports.some((p) => p.startsWith("model@")) && c.status !== "unreachable" && (!c.personal || c.personal.userId === actor.userId),
    );
    const lists = await Promise.all(
      conns.map(async (c) => (await this.connections.models(actor, c.id).catch(() => [] as ModelInfo[])).map((info) => ({ connectionId: c.id, connectionName: c.name, info }))),
    );
    return lists.flat();
  }

  /** Each model step's median tokens over its last 20 successes, and how each model has done on it. */
  private async stepHistory(taskTypeId: string): Promise<Map<string, StepHistory>> {
    const tokens = await this.tokenHistory(this.db, taskTypeId);
    const recent = "(select id from runs where task_type_id = $1 order by created_at desc, id desc limit 200)";
    const outcomes = await this.db.query<{ step_key: string; connection_id: string; model: string; tries: string; ok: string; reviews: Observation[] | null }>(
      `select s.step_key, s.connection_id, s.input->>'model' as model, count(*) as tries, count(*) filter (where s.status = 'succeeded') as ok,
              jsonb_agg(jsonb_build_object('machine', s.input->'review'->'scores', 'human', f.rating))
                filter (where f.rating is not null or s.input->'review'->'scores'->>'judge' is not null) as reviews
         from run_steps s join ${recent} r on r.id = s.run_id
         left join lateral (
           select case when count(*) > 0 then jsonb_build_object('requirements', round(avg(requirements)),
             'grounding', round(avg(grounding)), 'creativity', round(avg(creativity))) end as rating
           from output_ratings where step_id = s.id
         ) f on true
        where (s.status in ('succeeded', 'failed') or (s.status = 'superseded' and s.output is not null and exists (
          select 1 from run_steps revision where revision.run_id = s.run_id and revision.step_key = s.step_key
            and revision.attempt = s.attempt + 1 and revision.feedback is not null
        ))) and s.connection_id is not null and s.input->>'model' is not null
        group by 1, 2, 3`,
      [taskTypeId],
    );
    const out = new Map<string, StepHistory>();
    const get = (key: string) => {
      let h = out.get(key);
      if (!h) out.set(key, (h = { inputTokens: null, outputTokens: null, outcomes: new Map() }));
      return h;
    };
    for (const t of tokens) {
      const h = get(t.step_key);
      h.inputTokens = t.tin === null ? null : num(t.tin);
      h.outputTokens = t.tout === null ? null : num(t.tout);
    }
    const groups = new Map<string, typeof outcomes>();
    for (const o of outcomes) {
      const key = o.step_key + ":" + o.connection_id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(o);
    }
    for (const group of groups.values()) {
      const adjust = calibrator(group.flatMap(o => o.reviews ?? []));
      for (const o of group) get(o.step_key).outcomes.set(o.connection_id + ":" + o.model, {
        tries: num(o.tries), ok: num(o.ok), reviews: (o.reviews ?? []).map(adjust),
      });
    }
    return out;
  }

  /**
   * Check a plan before a task starts with it: each moved step is a model step of this workflow that
   * may move, and its connection is one this person may use, lists the model, and no rule forbids.
   */
  private async checkPlan(
    actor: Actor,
    workspaceId: string,
    steps: Step[],
    plan: TaskPlanInput,
    rules: Awaited<ReturnType<Policies["sourcesFor"]>>,
  ): Promise<TaskPlanInput> {
    const errors: string[] = [];
    const out: TaskPlanInput = {};
    if (plan.budgetUsd !== undefined) {
      if (!(plan.budgetUsd > 0)) errors.push("The budget must be more than $0.");
      else out.budgetUsd = plan.budgetUsd;
    }
    const moved: NonNullable<TaskPlanInput["steps"]> = {};
    for (const [key, choice] of Object.entries(plan.steps ?? {})) {
      const step = steps.find((s) => s.key === key);
      if (!step || (step.kind !== "role" && step.kind !== "classify")) {
        errors.push(`The plan moves "${key}", which is not a model step of this workflow.`);
        continue;
      }
      if (step.kind === "role" && (step.keepModel || step.output === "image" || step.output === "video" || step.output === "audio")) {
        errors.push(`"${key}" keeps its model: ${step.keepModel ? "the workflow says so" : "it makes a file"}.`);
        continue;
      }
      const conn = await this.connections.get(actor, choice.connectionId).catch(() => null);
      if (!conn || !conn.ports.some((p) => p.startsWith("model@")) || (conn.personal && conn.personal.userId !== actor.userId)) {
        errors.push(`The plan moves "${key}" to a connection that is not a model you can use.`);
        continue;
      }
      const listed = await this.connections.models(actor, conn.id).catch(() => [] as ModelInfo[]);
      if (!listed.some((m) => m.id === choice.model)) {
        errors.push(`${conn.name} does not list ${choice.model}, so "${key}" cannot move to it.`);
        continue;
      }
      const never = decide([rules.org, rules.workspace], { connectionId: conn.id, connectionName: conn.name, tool: null, sensitive: false, approvedBefore: true });
      if (never.effect === "deny") {
        errors.push(never.reason);
        continue;
      }
      if (choice.effort !== undefined && choice.effort !== null && !["low", "medium", "high", "xhigh", "max"].includes(choice.effort)) {
        errors.push(`"${choice.effort}" is not an effort.`);
        continue;
      }
      moved[key] = { connectionId: conn.id, model: choice.model, ...(choice.effort !== undefined ? { effort: choice.effort } : {}) };
    }
    if (errors.length) throw invalid(errors, "The budget plan cannot be used");
    void workspaceId;
    if (Object.keys(moved).length) out.steps = moved;
    return out;
  }

  /** What is left of a task's budget: its ceiling less what it spent and what its running steps hold. */
  private async budgetLeft(runId: string): Promise<number> {
    const [row] = await this.db.query<{ budget_usd: string; cost_usd: string; held: string }>(
      `select r.budget_usd, r.cost_usd, coalesce((select sum(reserved_usd) from budget_reservations b where b.run_id = r.id and b.status = 'held'), 0) as held
         from runs r where r.id = $1`,
      [runId],
    );
    return row ? num(row.budget_usd) - num(row.cost_usd) - num(row.held) : 0;
  }

  /** A step's role as the task's plan runs it: another connection, model or effort where the plan moved it. */
  private planned<R extends RoleRow | undefined>(run: RunRow, stepKey: string, role: R): R {
    const moved = run.plan?.steps?.[stepKey];
    if (!role || !moved) return role;
    return { ...role, connection_id: moved.connectionId, model: moved.model, ...(moved.effort !== undefined ? { effort: moved.effort } : {}) };
  }

  private async tokenHistory(q:Queryable, taskTypeId:string) {
    // Bound both aggregations independently of the lifetime task count.
    const recent = "(select id from runs where task_type_id = $1 order by created_at desc, id desc limit 200)";
    const tokens = await q.query<{ step_key: string; tin: string | null; tout: string | null }>(
      `select step_key, percentile_disc(0.5) within group (order by tokens_in) as tin, percentile_disc(0.5) within group (order by tokens_out) as tout
         from (select s.step_key, s.tokens_in, s.tokens_out, row_number() over (partition by s.step_key order by s.finished_at desc) as n
                 from run_steps s join ${recent} r on r.id = s.run_id
                where s.status = 'succeeded' and s.tokens_out > 0) t
        where n <= 20 group by step_key`,
      [taskTypeId],
    );
    return tokens;
  }

  // Forecast the selected models once, without calling providers or moving any steps.
  private async forecast(q:Queryable, orgId:string, taskTypeId:string, workflow:WorkflowDefinition,
    roles:Map<string,RoleRow>, brief:Record<string,string>, plan?:TaskPlanInput|null) {
    const selected = new Map<string,PlanRole>();
    const wanted = new Map<string,Set<string>>();
    for (const step of workflow.steps) {
      if (!("role" in step)) continue;
      const role = roles.get(step.role);
      if (!role) continue;
      const move = plan?.steps?.[step.key];
      const connectionId = move?.connectionId ?? role.connection_id;
      const model = move?.model ?? role.model;
      if (!connectionId || !model) continue;
      if (!wanted.has(connectionId)) wanted.set(connectionId,new Set());
      wanted.get(connectionId)!.add(model);
      selected.set(step.key,{key:step.key,name:role.name,instructions:role.instructions,connectionId,model,
        effort:move?.effort !== undefined ? move.effort : role.effort as Effort|null});
    }
    const models:PlanModel[]=[];
    const history=new Map<string,StepHistory>();
    const rates=new Map<string,number>();
    if (wanted.size) {
      const rows=await q.query<{id:string;module_id:string;config:Record<string,unknown>}>(
        "select id,module_id,config from connections where org_id=$1 and id=any($2)",[orgId,[...wanted.keys()]]);
      for (const c of rows) {
        const cached=new Map(this.connections.runtime.cachedModels(c.id).map(m=>[m.id,m]));
        const rate=c.config?.pricePerCallUsd;
        if (rate!=null && Number.isFinite(Number(rate))) rates.set(c.id,Number(rate));
        for (const id of wanted.get(c.id)!) {
          const info=cached.get(id) ?? this.connections.runtime.catalog?.enrich([{id}],{moduleId:c.module_id,config:c.config})[0];
          if (info) models.push({connectionId:c.id,connectionName:"",info});
        }
      }
      for (const t of await this.tokenHistory(q,taskTypeId)) history.set(t.step_key,{
        inputTokens:t.tin===null?null:num(t.tin),outputTokens:t.tout===null?null:num(t.tout),outcomes:new Map()});
    }
    const steps=workflow.steps.map(s=>s.kind==="role" || s.kind==="classify" ? {...s,role:s.key} : s);
    const result=makePlan({steps,roles:selected,models,history,briefChars:Object.values(brief).join(" ").length,
      fixedUsd:0,unpriced:0,limitUsd:Infinity,keep:steps.map(s=>s.key),pricesCheckedAt:null});
    const prices=new Map(result.steps.map(s=>[s.key,s.usual.usd]));
    const estimates=Object.fromEntries(steps.map(s=>{
      let value=prices.get(s.key) ?? null;
      if (s.disabled || workflow.pins?.[s.key]!==undefined) value=0;
      else if (s.kind==="tool" || s.kind==="lookup") {
        const rate=s.pricePerCallUsd ?? rates.get(selected.get(s.key)?.connectionId ?? "");
        if (rate!==undefined) value=requestBound(s)*rate;
      } else if ((s.kind==="approval" && !s.decider) || ["branch","merge","text","wait","stop","respond"].includes(s.kind)) value=0;
      return [s.key,value];
    }));
    return {...workflow,estimates};
  }

  /** What tools, external calls and sub-tasks are expected to cost: the plan counts them but never moves them. */
  private async fixedCosts(actor: Actor, steps: Step[], roles: Map<string, RoleRow>): Promise<{ fixedUsd: number; unpriced: number }> {
    let fixedUsd = 0;
    let unpriced = 0;
    for (const step of steps) {
      if (step.disabled) continue;
      if (step.kind === "workspace") {
        unpriced++;
        continue;
      }
      if (step.kind !== "tool" && step.kind !== "lookup" && !isExternal(step)) continue;
      const role = roles.get(step.role);
      if (!role?.connection_id) {
        if (!step.optional) unpriced++;
        continue;
      }
      const conn = await this.connections.get(actor, role.connection_id).catch(() => null);
      if (step.kind === "tool" || step.kind === "lookup") {
        fixedUsd += requestBound(step) * (step.pricePerCallUsd ?? Number(conn?.config.pricePerCallUsd ?? 0));
        continue;
      }
      const cap = step.maxCostUsd ?? (conn ? externalReserve(step, conn.config) : 0);
      if (cap > 0) fixedUsd += cap * 0.5;
      else unpriced++;
    }
    return { fixedUsd, unpriced };
  }

  // ----------------------------------------------------------------- commands

  /** Start a task (SRS 3.1): validate, check budget, write the run and its event in one transaction. */
  async start(
    actor: Actor,
    input: { workspaceId: string; taskTypeId: string; brief: Record<string, string>; /** A budget plan: a ceiling and steps moved to another model or effort (COST-008). */ plan?: TaskPlanInput; /** Settings chosen for this task's tool steps: step key, argument, value. */ settings?: StepSettingsInput; /** The schedule, webhook or event that started it, when a person did not. `subject` is what the event was about. */ trigger?: { id: string; kind: string; name: string; subject?: string; /** The triggers before it, when a task's own call set this one off: the first names that task as `from`. */ chain?: { from?: string; [key: string]: unknown }[] } },
    beforeEnqueue?: (q: Queryable, runId: string) => Promise<void>,
    /**
     * A test run from the editor (MVP items 20 and 21): it runs the draft when there is one, stops after `until`
     * when given, and uses the draft's pinned outputs instead of running those steps.
     */
    test?: { until?: string },
  ): Promise<RunDetailDto> {
    let tt = await this.taskType(this.db, actor, input.workspaceId, input.taskTypeId);
    if (test) {
      if (tt.draft?.problems.length) throw invalid(tt.draft.problems, "Fix the draft before testing it");
      let workflow = tt.draft?.template.workflow ?? tt.workflow;
      if (test.until) {
        if (!workflow.steps.some((s) => s.key === test.until)) throw invalid([`This workflow has no step "${test.until}".`]);
        workflow = truncateWorkflow(workflow, test.until);
      }
      tt = { ...tt, workflow, input_fields: tt.draft?.template.inputFields ?? tt.input_fields };
    } else if (tt.workflow.pins) {
      // Only test runs read pins.
      const { pins: _pins, ...workflow } = tt.workflow;
      tt = { ...tt, workflow };
    }
    if (input.plan && !tt.planner_enabled) throw invalid(["Enable the cost-aware planner beta in workspace settings first."]);
    if (input.settings && this.stepSettings) tt = { ...tt, workflow: await this.stepSettings.apply(actor, input.workspaceId, tt.workflow, input.settings) };
    // Fields the workflow sets once (an audience, a tone) fill in wherever the brief leaves them empty.
    input = { ...input, brief: withDefaults(tt.input_fields, input.brief ?? {}) };
    const errors = validateBrief(tt.input_fields, input.brief);
    if (errors.length > 0) throw invalid(errors, "The brief is not complete");

    const roles = await this.roles(this.db, input.workspaceId);
    let rules: Awaited<ReturnType<Policies["sourcesFor"]>> | undefined;
    for (const step of tt.workflow.steps) {
      if (step.disabled) continue;
      if (step.kind === "workspace") {
        const target = await this.callTarget(this.db, actor.orgId, input.workspaceId, step);
        if (typeof target === "string") throw invalid([target]);
        continue;
      }
      const port = portForStep(step);
      if (!port || !("role" in step)) continue;
      const role = roles.get(step.role);
      if (!role) throw invalid([`The workflow calls role "${step.role}", which this workspace does not have.`]);
      if ((!role.connection_id || !role.model) && !step.optional) {
        throw invalid([`${role.name} has no node yet. Choose a connection and ${PICK[port]} for it in Team.`]);
      }
      // A node this workspace or the organisation never uses is said now, not found out half-way through the task.
      // "Ask first" is judged when the step runs, because an approval earlier in the task can satisfy it.
      if (role.connection_id) {
        rules ??= await this.policies.sourcesFor(this.db, actor.orgId, input.workspaceId);
        const tool = step.kind === "tool" ? role.model : null;
        const never = decide([rules.org, rules.workspace], { connectionId: role.connection_id, connectionName: `the node of ${role.name}`, tool, sensitive: false, approvedBefore: true });
        if (never.effect === "deny") throw invalid([never.reason], "This task cannot start");
      }
    }

    const plan = input.plan ? await this.checkPlan(actor, input.workspaceId, tt.workflow.steps, input.plan, rules ?? (await this.policies.sourcesFor(this.db, actor.orgId, input.workspaceId))) : null;

    const runId = newId();
    await this.db.tx(async (q) => {
      const [ws] = await q.query<{ budget_task_usd: string; budget_month_usd: string; spent: string; held: string }>(
        `select w.budget_task_usd, w.budget_month_usd,
                coalesce((select sum(cost_usd) from usage_ledger u where u.workspace_id = w.id and u.at >= $2), 0) as spent,
                coalesce((select sum(reserved_usd) from budget_reservations b where b.workspace_id = w.id and b.status = 'held'), 0) as held
           from workspaces w where w.id = $1`,
        [input.workspaceId, monthStart()],
      );
      if (num(ws!.spent) + num(ws!.held) >= num(ws!.budget_month_usd)) {
        throw budgetBlocked(`This workspace has used its $${num(ws!.budget_month_usd).toFixed(2)} monthly budget. Raise it in Settings to run more tasks.`);
      }
      await beforeEnqueue?.(q, runId);
      if (test) await this.plans.admitTest(q, actor.orgId);
      else await this.plans.requireRoom(q, actor.orgId, "runs");
      // File fields name uploads of this workspace; the task claims them, so they go when it does.
      const briefFiles = tt.input_fields.filter((f) => f.type === "file" && input.brief[f.key]).map((f) => input.brief[f.key]!.split("/").at(-1)!.toLowerCase());
      const firstField = tt.input_fields.find((f) => f.type !== "file" && input.brief[f.key]);
      const title = (firstField ? input.brief[firstField.key]! : tt.name).replace(/\s+/g, " ").trim().slice(0, 120);
      await q.query(
        `insert into runs (id, org_id, workspace_id, task_type_id, root_run_id, title, brief, workflow, status, budget_usd, created_by, trigger_chain, plan, test)
         values ($1, $2, $3, $4, $1, $5, $6::jsonb, $7::jsonb, 'queued', $8, $9, $10::jsonb, $11::jsonb, $12)`,
        [
          runId,
          actor.orgId,
          input.workspaceId,
          tt.id,
          title,
          json(input.brief),
          json(await this.forecast(q,actor.orgId,tt.id,tt.workflow,roles,input.brief,plan)),
          // A plan's budget is a ceiling below the workspace's limit per task, never above it.
          plan?.budgetUsd !== undefined ? Math.min(plan.budgetUsd, num(ws!.budget_task_usd)) : num(ws!.budget_task_usd),
          actor.userId,
          json(
            input.trigger
              ? [
                  {
                    trigger: input.trigger.id,
                    kind: input.trigger.kind,
                    name: input.trigger.name,
                    ...(input.trigger.subject ? { subject: input.trigger.subject } : {}),
                    ...(input.trigger.chain?.[0]?.from ? { from: input.trigger.chain[0].from } : {}),
                  },
                  ...(input.trigger.chain ?? []).slice(1),
                ]
              : [],
          ),
          plan ? json(plan) : null,
          !!test,
        ],
      );
      if (this.opts.edition === "cloud") {
        await q.query(`insert into run_usage(run_id,org_id,workspace_id,started_at,test)
          select id,org_id,workspace_id,created_at,test from runs where id=$1 and parent_run_id is null
          on conflict(run_id) do nothing`, [runId]);
      }
      await claimBriefFiles(q, { orgId: actor.orgId, workspaceId: input.workspaceId, runId }, briefFiles);
      await this.engine.wake(q, runId);
      await this.emitRun(q, runId);
      await audit(q, actor, "task.started", runId, {
        taskType: tt.key,
        ...(test ? { test: test.until ?? true } : {}),
        ...(input.trigger ? { trigger: input.trigger.name } : {}),
        ...(plan ? { plan: { budgetUsd: plan.budgetUsd ?? null, moved: Object.keys(plan.steps ?? {}) } } : {}),
      });
    });
    return this.get(actor, runId);
  }

  /** Cancel a task; in-flight calls are aborted where the provider supports it (TASK-005). */
  async releaseWait(actor: Actor, runId: string, stepId: string, output: string) {
    return this.db.tx(async q => {
      const [run] = await q.query<RunRow>(`select * from runs where id=$1 and org_id=$2 for update`, [runId, actor.orgId]);
      if (!run) throw notFound("Task");
      const [row] = await q.query<StepRow>(`select * from run_steps where id=$1 and run_id=$2 and kind='wait' for update`, [stepId, runId]);
      if (!row) throw notFound("Wait");
      if (row.status === "succeeded") return { released: false };
      if (TERMINAL.has(run.status) || row.status !== "waiting") throw invalid(["This task is not waiting for a webhook."]);
      await this.updateStep(q, run, row.id, "status='succeeded', output=$2, finished_at=now()", [output]);
      await audit(q, actor, "task.released", runId, { stepId });
      await this.engine.wake(q, runId);
      return { released: true };
    });
  }

  async cancel(actor: Actor, runId: string): Promise<RunDetailDto> {
    const cancelled = await this.db.tx(async (q) => {
      const [run] = await q.query<RunRow>(`select * from runs where id = $1 and org_id = $2 for update`, [runId, actor.orgId]);
      if (!run) throw notFound("Task");
      if (TERMINAL.has(run.status)) return [];
      const ids = await this.cancelTree(q, run, "Cancelled by the user.");
      await audit(q, actor, "task.cancelled", runId, {});
      return ids;
    });
    this.abortCalls(cancelled);
    return this.get(actor, runId);
  }

  /**
   * Resume a failed or cancelled task where it stopped, in place (like a Step Functions redrive or an
   * Argo retry): every step that succeeded keeps its result and is not paid for again. What failed or was
   * cut short runs again, and so does everything after it. A failed sub-task is resumed too, so the
   * repeats that finished are kept. With `workflow: "saved"` (the default) the task picks up edits made
   * since it ran: steps whose settings changed run again, with what follows them.
   */
  async resume(actor: Actor, runId: string, opts: { workflow?: "saved" | "original" } = {}): Promise<RunDetailDto> {
    await this.db.tx(async (q) => {
      const [run] = await q.query<RunRow>(`select * from runs where id = $1 and org_id = $2 for update`, [runId, actor.orgId]);
      if (!run) throw notFound("Task");
      if (run.parent_run_id) throw invalid(["This is a sub-task. Resume the task that started it, and this one resumes with it."]);
      if (run.status !== "failed" && run.status !== "cancelled") throw invalid([`Only a failed or cancelled task can be resumed; this one is ${run.status}.`]);
      const again = await this.resumeTree(q, run, opts.workflow ?? "saved", null);
      await audit(q, actor, "task.resumed", runId, { steps: again, workflow: opts.workflow ?? "saved" });
    });
    return this.get(actor, runId);
  }

  /**
   * Reopen one run of a resumed tree in the caller's transaction. Returns the keys of the steps that run
   * again. `until` is the parent step's stopping point, for a sub-task. Throws when nothing would change.
   */
  private async resumeTree(q: Queryable, run: RunRow, mode: "saved" | "original", until: string | null): Promise<string[]> {
    const rows = await q.query<StepRow>(`select * from run_steps where run_id = $1 order by step_key, attempt`, [run.id]);
    let def = run.workflow;
    if (mode === "saved") {
      const [latest] = await q.query<{ workflow: WorkflowDefinition }>(
        `select t2.workflow from task_types t1 join task_types t2 on t2.workspace_id = t1.workspace_id and t2.key = t1.key and t2.archived_at is null
          where t1.id = $1 limit 1`,
        [run.task_type_id],
      );
      if (latest) def = await this.forecast(q,run.org_id,run.task_type_id,until ? truncateWorkflow(latest.workflow, until) : latest.workflow,await this.roles(q,run.workspace_id),run.brief,run.plan);
    }
    const state: LoadedRun = { run, def, rows, vars: {}, waits: new Map() };
    const g = this.graph(state);
    const before = new Map(run.workflow.steps.map((s) => [s.key, sameStep(s)]));
    // What has to run again: what failed (and nothing caught it), what was cut short, and what was edited.
    const seeds = new Set<string>();
    for (const step of def.steps) {
      const row = g.current.get(step.key);
      if (!row) continue;
      const cut = row.status === "cancelled" || row.status === "pending" || row.status === "running" || row.status === "waiting";
      if (cut || (row.status === "failed" && !g.catches(step.key)) || before.get(step.key) !== sameStep(step)) seeds.add(step.key);
    }
    if (!seeds.size) {
      throw invalid([
        run.status === "cancelled"
          ? "Nothing in this task was cut short, so there is nothing to resume. Run it again instead."
          : "No step failed: this task ended at a Stop step that fails the task. Change the workflow, or run it again.",
      ]);
    }

    // A workspace step whose sub-tasks failed carries on with them: the repeats that finished stay finished.
    const inPlace = new Set<string>();
    for (const key of seeds) {
      const step = def.steps.find((s) => s.key === key);
      const row = g.current.get(key)!;
      if (step?.kind !== "workspace" || (row.status !== "failed" && row.status !== "cancelled") || before.get(key) !== sameStep(step)) continue;
      const children = await q.query<RunRow>(`select * from runs where parent_step_id = $1 for update`, [row.id]);
      const bad = children.filter((c) => c.status === "failed" || c.status === "cancelled");
      if (!children.length) continue;
      try {
        await q.query("savepoint resume_child");
        for (const child of bad) await this.resumeTree(q, child, mode, step.until ?? null);
        await q.query("release savepoint resume_child");
      } catch (err) {
        // A sub-task that cannot be resumed (it ended at a Stop step): the step starts its sub-tasks afresh.
        await q.query("rollback to savepoint resume_child");
        if (!(err instanceof UbyssError)) throw err;
        continue;
      }
      await this.updateStep(q, run, row.id, `status = 'waiting', error = null, error_code = null, finished_at = null, started_at = now()`, []);
      inPlace.add(key);
    }

    // Everything after a step that runs again runs again too, since its inputs may change.
    const edges = edgesOf(def);
    const again = new Set([...seeds].filter((k) => !inPlace.has(k)));
    const queue = [...seeds];
    while (queue.length) {
      const at = queue.shift()!;
      for (const e of edges) if (e.from === at && !again.has(e.to) && !inPlace.has(e.to)) {
        again.add(e.to);
        queue.push(e.to);
      }
    }
    if (again.size) {
      await q.query(`update run_steps set status = 'superseded' where run_id = $1 and step_key = any($2::text[]) and status <> 'superseded'`, [run.id, [...again]]);
    }
    const loops = Object.fromEntries(Object.entries(run.loops ?? {}).filter(([k]) => !again.has(k)));
    const [ws] = await q.query<{ budget_task_usd: string }>(`select budget_task_usd from workspaces where id = $1`, [run.workspace_id]);
    await q.query(
      `update runs set status = 'queued', error = null, output = null, files = null, finished_at = null, workflow = $2::jsonb, loops = $3::jsonb,
              resumed_at = now(), resumes = resumes + 1,
              -- A task started under a budget plan keeps the ceiling the person chose; others get at least today's limit.
              budget_usd = case when parent_run_id is null and plan->'budgetUsd' is null then greatest(budget_usd, $4) else budget_usd end,
              resume_calls = case when parent_run_id is null then (select coalesce(sum(call_count), 0) from runs where root_run_id = $1) else resume_calls end
        where id = $1`,
      [run.id, json(def), json(loops), num(ws?.budget_task_usd)],
    );
    // The "it failed" notice is answered by resuming.
    const items = await q.query<{ id: string; user_id: string }>(
      `update inbox_items set resolved = true where run_id = $1 and resolved = false and kind in ('problem', 'budget') returning id, user_id`,
      [run.id],
    );
    for (const item of items) await this.emitInbox(q, item.user_id, item.id);
    await this.engine.wake(q, run.id);
    await this.emitRun(q, run.id);
    return [...again, ...inPlace];
  }

  /** Cancel a run and every sub-task under it, in the caller's transaction. Returns the ids cancelled. */
  private async cancelTree(q: Queryable, run: RunRow, reason: string): Promise<string[]> {
    const runId = run.id;
    await q.query(`update runs set status = 'cancelled', finished_at = now(), error = $2 where id = $1`, [runId, reason]);
    const steps = await q.query<StepRow>(
      `update run_steps set status = 'cancelled', finished_at = now() where run_id = $1 and status in ('pending', 'running', 'waiting') returning *`,
      [runId],
    );
    for (const s of steps) await emit(q, this.runTopics(run), { type: "step.updated", runId, step: toStepDto(s) });
    await q.query(`update budget_reservations set status = 'released', settled_usd = 0, settled_at = now() where run_id = $1 and status = 'held'`, [runId]);
    await q.query(`update approvals set decision = 'cancelled', decided_at = now() where run_id = $1 and decision is null`, [runId]);
    await this.resolveRunInbox(q, runId);
    await this.engine.forget(q, runId);
    await this.emitRun(q, runId);
    const ids = [runId];
    const children = await q.query<RunRow>(`select * from runs where parent_run_id = $1 and status not in ${TERMINAL_SQL} for update`, [runId]);
    for (const child of children) ids.push(...(await this.cancelTree(q, child, "Cancelled because the task that started it stopped.")));
    await this.childFinished(q, run);
    return ids;
  }

  private abortCalls(runIds: string[]): void {
    for (const id of runIds) for (const controller of this.inflight.get(id) ?? []) controller.abort();
    if (runIds.length) void this.cancelExternal(runIds).catch((err) => console.warn("[orchestrator] could not cancel an outside run", err));
  }

  /** Answer an approval gate (TASK-004): approve, reject, or ask for changes in plain words. */
  async decide(actor: Actor, approvalId: string, input: { decision: Decision; note?: string }): Promise<RunDetailDto> {
    if (!["approve", "reject", "changes"].includes(input.decision)) throw invalid([`Unknown decision "${input.decision}".`]);
    if (input.decision === "changes" && !input.note?.trim()) throw invalid(["Say what should change."]);
    let runId = "";
    await this.db.tx(async (q) => {
      const [approval] = await q.query<{ id: string; run_id: string; decision: string | null }>(
        `select id, run_id, decision from approvals where id = $1 and org_id = $2 for update`,
        [approvalId, actor.orgId],
      );
      if (!approval) throw notFound("Approval");
      if (approval.decision) throw new UbyssError(409, "Already decided", `This approval was already answered (${approval.decision}).`);
      const [kind] = await q.query<{ kind: string; rule: boolean }>(
        `select s.kind, a.kind = 'rule' as rule from approvals a join run_steps s on s.id = a.step_id where a.id = $1`,
        [approvalId],
      );
      if (kind?.kind === "agent" && !kind.rule) {
        if (input.decision === "changes") throw invalid(["Answer the question, or stop the agent."]);
        if (input.decision === "approve" && !input.note?.trim()) throw invalid(["Write an answer for the agent."]);
      }
      runId = approval.run_id;
      // With an access token, the token is named too: an agent decided for this person.
      await this.recordDecision(q, approvalId, runId, input.decision, input.note?.trim() || null, {
        userId: actor.userId,
        tokenId: (actor as Actor & { tokenId?: string }).tokenId ?? null,
        role: null,
      });
      await audit(q, actor, `approval.${input.decision}`, approvalId, {});
    });
    return this.get(actor, runId);
  }

  /** Write a decision, by a person or by a model role, close its inbox items and move the task on. */
  private async recordDecision(
    q: Queryable,
    approvalId: string,
    runId: string,
    decision: Decision,
    note: string | null,
    by: { userId: string | null; tokenId: string | null; role: string | null },
  ): Promise<void> {
    await q.query(
      `update approvals set decision = $2, note = $3, decided_by = $4, decided_token_id = $5, decided_by_role = $6, decided_at = now(),
              auto_status = case when auto_status = 'deciding' then null else auto_status end
        where id = $1`,
      [approvalId, decision, note, by.userId, by.tokenId, by.role],
    );
    const items = await q.query<{ id: string; user_id: string }>(
      `update inbox_items set resolved = true, read_at = coalesce(read_at, now()) where approval_id = $1 returning id, user_id`,
      [approvalId],
    );
    for (const item of items) await this.emitInbox(q, item.user_id, item.id);
    await this.engine.signal(q, runId, "approval", { approvalId, decision, note: note ?? "" });
  }

  // ------------------------------------------------------------ the engine side

  /** Engine handler: move a run forward as far as it can go right now. */
  advance = (runId: string, signals: Signal[], heartbeat: () => Promise<void>): Promise<AdvanceOutcome> =>
    // Calls made while this run moves carry it, so one that comes back as an event can be traced to it.
    withCause(runId, () => this.advanceRun(runId, signals, heartbeat));

  private advanceRun = async (runId: string, signals: Signal[], heartbeat: () => Promise<void>): Promise<AdvanceOutcome> => {
    if (signals.length > 0) await this.applySignals(runId, signals);
    // A task that has not started waits its turn under the organisation's and its task type's limits.
    const held = await this.admit(runId);
    if (held) return { kind: "reschedule", at: held };

    for (let round = 0; round < 100; round++) {
      const state = await this.load(runId);
      if (!state || TERMINAL.has(state.run.status)) return { kind: "idle" };

      if(this.plans.edition==="cloud" && state.run.test && Date.now()-state.run.created_at.getTime()>=30*60_000){
        await this.finishRun(state,"failed","The editor test reached its 30-minute limit.");
        await this.cancelExternal([runId]);
        return {kind:"idle"};
      }
      await this.recoverInterrupted(state);
      // Sub-tasks that finished may complete a workspace step or let the next repeat start.
      if (await this.progressCalls(state)) continue;
      // A finished loop end either sends the run round again or lets it carry on.
      if (await this.progressLoops(state)) {
        void this.cancelExternal([runId]).catch(() => {});
        continue;
      }
      // Agents and outside workflows at work: timeouts, polls, and watches to pick up again.
      if (await this.progressExternal(state)) continue;
      // Approvals a model decides: ask it now (or again, after a restart). Its answer arrives as a signal.
      await this.progressDeciders(state, heartbeat);
      const plan = this.plan(state);

      if (plan.failed) {
        await this.finishRun(state, "failed", plan.failed);
        return { kind: "idle" };
      }
      // Steps no taken connector leads to are marked "not taken", which may decide more steps.
      if (plan.skips.length) {
        await this.markNotTaken(state, plan.skips);
        continue;
      }
      if (plan.done) {
        await this.finishRun(state, "succeeded", null);
        return { kind: "idle" };
      }
      if (plan.runnable.length === 0) {
        if (plan.waiting || plan.callDeadline || plan.retryAt || state.rows.some(s => s.kind === "wait" && s.status === "waiting")) {
          // A task waits on people when it, or a sub-task under it, has an open approval.
          const [child] = plan.callDeadline
            ? await this.db.query<{ id: string }>(`select id from runs where parent_run_id = $1 and status = 'waiting' limit 1`, [runId])
            : [];
          await this.setRunStatus(state.run, plan.waiting || child ? "waiting" : "running");
        }
        const testEnd=this.plans.edition==="cloud" && state.run.test ? new Date(state.run.created_at.getTime()+30*60_000) : undefined;
        const at = [plan.retryAt, plan.callDeadline,testEnd].filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
        return at ? { kind: "reschedule", at } : { kind: "idle" };
      }
      // Webhooks and child completions can wake a waiting root without an approval signal.
      if (this.plans.edition === "cloud" && state.run.status === "waiting" && !state.run.parent_run_id && !state.run.test) {
        await this.setRunStatus(state.run, "queued");
        const wait = await this.admit(runId);
        if (wait) return { kind: "reschedule", at: wait };
        continue;
      }
      // Independent steps run in parallel; the DAG decides (SRS 11.2). A Stop step ends the task, so it goes alone.
      const stop = plan.runnable.find((r) => r.step.kind === "stop" && !r.step.disabled);
      if (stop) await this.executeStep(state, stop.step, stop.pending, heartbeat);
      else await Promise.all((this.plans.edition==="cloud" && state.run.test ? plan.runnable.slice(0,4) : plan.runnable).map(({ step, pending }) => this.executeStep(state, step, pending, heartbeat)));
    }
    return { kind: "reschedule", at: new Date() };
  };

  private async load(runId: string): Promise<LoadedRun | null> {
    const [run] = await this.db.query<RunRow>(`select * from runs where id = $1`, [runId]);
    if (!run) return null;
    const rows = await this.db.query<StepRow>(`select * from run_steps where run_id = $1 order by step_key, attempt`, [runId]);
    const state: LoadedRun = { run, def: run.workflow, rows, vars: await varsFor(this.db, run.org_id, run.workspace_id), waits: await this.personWaits(rows) };
    // Public links only for the steps a template asks for, made once per file and task.
    const linked = linkedSteps(run.workflow.steps.flatMap(readsText));
    if (linked.size) {
      const files = [...this.current(rows)].filter(([key, row]) => linked.has(key) && READABLE.has(row.status)).flatMap(([, row]) => row.files ?? []);
      state.links = await this.db.tx(q => taskLinks(q, run, files, this.plans)).catch(() => new Map<string, string>());
    }
    return state;
  }

  /**
   * How long each waiting step has waited on people: its own approvals and questions, and those of
   * every sub-task under it. Parallel waits overlap, so the time is the union of the intervals.
   */
  private async personWaits(rows: StepRow[]): Promise<Map<string, PersonWait>> {
    const ids = rows.filter((r) => r.status === "waiting" && (r.kind === "workspace" || r.kind === "agent" || r.kind === "automation")).map((r) => r.id);
    const out = new Map<string, PersonWait>();
    if (!ids.length) return out;
    const spans = await this.db.query<{ owner: string; title: string; requested_at: Date; decided_at: Date | null }>(
      `with recursive tree(owner, run_id) as (
         select s.id, r.id from run_steps s join runs r on r.parent_step_id = s.id where s.id = any($1::uuid[])
         union all
         select t.owner, r.id from tree t join runs r on r.parent_run_id = t.run_id
       )
       select t.owner, a.title, a.requested_at, a.decided_at from tree t join approvals a on a.run_id = t.run_id where ${PERSON_WAIT}
       union all
       select a.step_id, a.title, a.requested_at, a.decided_at from approvals a where a.step_id = any($1::uuid[]) and ${PERSON_WAIT}`,
      [ids],
    );
    const now = Date.now();
    const byOwner = new Map<string, typeof spans>();
    for (const sp of spans) byOwner.set(sp.owner, [...(byOwner.get(sp.owner) ?? []), sp]);
    for (const [owner, list] of byOwner) {
      const intervals = list
        .map((sp) => [new Date(sp.requested_at).getTime(), sp.decided_at ? new Date(sp.decided_at).getTime() : now] as const)
        .sort((a, b) => a[0] - b[0]);
      let ms = 0;
      let [from, to] = [-1, -1];
      for (const [a, b] of intervals) {
        if (a > to) {
          if (to > from) ms += to - from;
          [from, to] = [a, b];
        } else to = Math.max(to, b);
      }
      if (to > from) ms += to - from;
      const open = list.filter((sp) => !sp.decided_at);
      out.set(owner, { ms, open: open.length, titles: [...new Set(open.map((sp) => sp.title))] });
    }
    return out;
  }

  /** When a waiting step runs out of time: its start plus its limit, plus the time it waited on people. Null while a person is still asked. */
  private dueOf(state: LoadedRun, row: StepRow, timeoutMs: number): number | null {
    const wait = state.waits.get(row.id);
    if (wait?.open) return null;
    return new Date(row.started_at ?? row.created_at).getTime() + timeoutMs + (wait?.ms ?? 0);
  }

  /** "Vet took longer than 30 min of work (it also waited 12 min on people)." */
  private overdueMessage(state: LoadedRun, row: StepRow, step: Step, timeoutMs: number): string {
    const wait = state.waits.get(row.id);
    const waited = wait?.ms ? ` It also waited ${durationText(wait.ms)} on people, which does not count.` : "";
    return `${labelOf(step)} took longer than ${durationText(timeoutMs)} of work.${waited}`;
  }

  /** The latest live (not superseded) row of each step. */
  private current(rows: StepRow[]): Map<string, StepRow> {
    const map = new Map<string, StepRow>();
    for (const row of rows) {
      if (row.status === "superseded") continue;
      const prev = map.get(row.step_key);
      if (!prev || row.attempt > prev.attempt) map.set(row.step_key, row);
    }
    return map;
  }

  /**
   * How a run's graph stands (WF-009): which connectors are taken, and for
   * each step whether it can run, must wait, or will never run.
   */
  private graph(state: LoadedRun) {
    const edges = edgesOf(state.def);
    const current = this.current(state.rows);
    const steps = new Map(state.def.steps.map((st) => [st.key, st]));
    const from = new Map<string, Edge[]>();
    for (const e of edges) from.set(e.from, [...(from.get(e.from) ?? []), e]);
    const catches = (key: string) => (from.get(key) ?? []).some((e) => e.type === "error");
    const source = (key: string) => {
      const row = current.get(key);
      if (!row) return null;
      if (row.status === "succeeded" || row.status === "skipped" || row.status === "not_taken") {
        const chosen = (row.input as { chosen?: string[] } | null)?.chosen;
        return { status: row.status, output: row.output ?? "", ...(chosen ? { chosen } : {}) };
      }
      // A failed row is final here: a retry would be a newer pending row.
      if (row.status === "failed") return { status: "failed" as const, output: row.error ?? "" };
      return null;
    };
    /** true taken, false not taken, null not decided yet. */
    const taken = (e: Edge): boolean | null => {
      const src = source(e.from);
      return src ? connectorTaken(e, src, from.get(e.from) ?? []) : null;
    };
    const decide = (step: Step): "run" | "skip" | "wait" => {
      const incoming = edges.filter((e) => e.to === step.key);
      if (incoming.length === 0) return "run";
      const states = incoming.map(taken);
      switch (step.join ?? "any") {
        case "all":
          return states.includes(false) ? "skip" : states.includes(null) ? "wait" : "run";
        case "first":
          return states.includes(true) ? "run" : states.includes(null) ? "wait" : "skip";
        default:
          return states.includes(null) ? "wait" : states.includes(true) ? "run" : "skip";
      }
    };
    /** Outputs reaching a step through taken connectors, in connector order, with their notes. */
    const inputs = (step: Step) =>
      edges
        .filter((e) => e.to === step.key && taken(e) === true)
        .map((e) => ({ key: e.from, output: source(e.from)?.output ?? "", note: e.note, title: labelOf(steps.get(e.from)!) }));
    return { edges, current, catches, decide, inputs };
  }

  private plan(state: LoadedRun) {
    const g = this.graph(state);
    const now = Date.now();
    const runnable: { step: Step; pending: StepRow | undefined }[] = [];
    const skips: Step[] = [];
    let waiting = false;
    let retryAt: Date | null = null;
    let callDeadline: Date | null = null;
    let failed: string | null = null;
    let done = true;

    for (const step of state.def.steps) {
      const row = g.current.get(step.key);
      if (!row) {
        done = false;
        const d = g.decide(step);
        if (d === "run") runnable.push({ step, pending: undefined });
        else if (d === "skip") skips.push(step);
        continue;
      }
      switch (row.status) {
        case "waiting":
          done = false;
          if (step.kind === "ask") {
            // Waiting on a person, until the deadline wakes the run to fail the step.
            const due = row.retry_at ? new Date(row.retry_at).getTime() : null;
            if (due !== null && due <= now) runnable.push({ step, pending: row });
            else {
              waiting = true;
              if (due !== null && (!callDeadline || due < callDeadline.getTime())) callDeadline = new Date(due);
            }
          } else if ((row.input as { askingRule?: string } | null)?.askingRule) waiting = true;
          else if (step.kind === "workspace") {
            // While a person is asked, the clock stops: a finished sub-task or answer wakes the run instead.
            const dueMs = this.dueOf(state, row, step.timeoutMs);
            const due = dueMs === null ? null : new Date(Math.max(now + 250, dueMs));
            if (due && (!callDeadline || due < callDeadline)) callDeadline = due;
            if (dueMs === null) waiting = true;
          } else if (isExternal(step)) {
            // Wake at the timeout, the next poll, or the next watch check, whichever comes first.
            const info = (row.input ?? {}) as ExternalInput;
            const due = this.dueOf(state, row, step.timeoutMs) ?? Number.POSITIVE_INFINITY;
            const check = info.nextCheckAt ? new Date(info.nextCheckAt).getTime() : now + this.opts.externalCheckMs;
            const at = new Date(Math.max(now + 250, Math.min(due, check)));
            if (!callDeadline || at < callDeadline) callDeadline = at;
            if (info.asking) waiting = true;
          } else if (step.kind !== "wait") waiting = true;
          break;
        case "pending": {
          done = false;
          if (g.decide(step) !== "run") break;
          const due = row.retry_at ? new Date(row.retry_at).getTime() : 0;
          if (due <= now) runnable.push({ step, pending: row });
          else if (!retryAt || due < retryAt.getTime()) retryAt = new Date(due);
          break;
        }
        case "running":
          done = false;
          break;
        case "failed":
          // Handled when an "On failure" connector leads on from it.
          if (!g.catches(step.key)) failed ??= `${labelOf(step)} failed: ${row.error ?? "unknown error"}`;
          break;
        case "cancelled":
          failed ??= `${labelOf(step)} was cancelled.`;
          break;
        default:
          break;
      }
    }
    return { runnable, skips, waiting, retryAt, callDeadline, failed, done };
  }

  private async markNotTaken(state: LoadedRun, steps: Step[]): Promise<void> {
    await this.db.tx(async (q) => {
      for (const step of steps) {
        const attempt = await this.nextAttempt(q, state.run.id, step.key);
        await this.insertStep(q, state.run, step, attempt, { status: "not_taken" });
      }
    });
  }

  /** A step left "running" belongs to a worker that died; count it as a failed attempt (REL-002). */
  private async recoverInterrupted(state: LoadedRun): Promise<void> {
    const stale = [...this.current(state.rows).values()].filter((r) => r.status === "running");
    for (const row of stale) {
      const step = state.def.steps.find((s) => s.key === row.step_key);
      if (!step) continue;
      await this.db.tx(async (q) => {
        await q.query(
          `update run_steps set status = 'failed', error = 'The worker stopped during this step.', error_code = 'unavailable', finished_at = now() where id = $1`,
          [row.id],
        );
        await q.query(`update budget_reservations set status = 'released', settled_usd = 0, settled_at = now() where step_id = $1 and status = 'held'`, [row.id]);
        // A write that has left the queue may have reached the provider even if no response was saved.
        if (step.kind === "tool" && step.http && step.http.method !== "GET") {
          const sent = await q.query("select 1 from http_outbox where step_id=$1 and state <> 'queued' limit 1", [row.id]);
          if (sent.length) {
            await this.updateStep(q, state.run, row.id, "error='The worker stopped during an HTTP write. Check the destination before resuming.'", []);
            return;
          }
        }
        if (CAN_RETRY(step)) await this.scheduleRetry(q, state.run, step, row, true);
      });
    }
    if (stale.length > 0) state.rows = (await this.load(state.run.id))!.rows;
  }

  private async applySignals(runId: string, signals: Signal[]): Promise<void> {
    for (const signal of signals) {
      if (signal.name === "external") {
        await this.applyExternal(runId, signal.payload as unknown as ExternalSignal);
        continue;
      }
      if (signal.name !== "approval") continue;
      if (await this.answerRule(runId, signal.payload as { approvalId: string; decision: Decision; note: string })) continue;
      if (await this.answerAgent(runId, signal.payload as { approvalId: string; decision: Decision; note: string })) continue;
      const { approvalId, decision, note } = signal.payload as { approvalId: string; decision: Decision; note: string };
      await this.db.tx(async (q) => {
        const [run] = await q.query<RunRow>(`select * from runs where id = $1 for update`, [runId]);
        if (!run || TERMINAL.has(run.status)) return;
        const [approval] = await q.query<{ step_id: string }>(`select step_id from approvals where id = $1`, [approvalId]);
        if (!approval) return;
        const [stepRow] = await q.query<StepRow>(`select * from run_steps where id = $1`, [approval.step_id]);
        if (!stepRow || stepRow.status !== "waiting") return;
        const def = run.workflow;
        const step = def.steps.find((s) => s.key === stepRow.step_key) as ApprovalStep | undefined;
        if (!step) return;

        if (decision === "approve") {
          await this.updateStep(q, run, stepRow.id, `status = 'succeeded', output = $2, finished_at = now()`, [note || "Approved."]);
        } else if (decision === "reject") {
          await this.updateStep(q, run, stepRow.id, `status = 'failed', error = $2, error_code = 'refused', finished_at = now()`, [
            note ? `Rejected: ${note}` : "Rejected by the approver.",
          ]);
        } else {
          // Request changes: re-run only the revised steps and what depends on them (TASK-004).
          const affected = downstreamOf(def, step.revises.length ? step.revises : [stepRow.step_key]);
          const live = await q.query<StepRow>(
            `select * from run_steps where run_id = $1 and status <> 'superseded' and step_key = any($2::text[])`,
            [runId, [...affected]],
          );
          for (const row of live) await this.updateStep(q, run, row.id, `status = 'superseded'`, []);
          for (const key of step.revises) {
            const [max] = await q.query<{ attempt: number }>(`select coalesce(max(attempt), 0) as attempt from run_steps where run_id = $1 and step_key = $2`, [
              runId,
              key,
            ]);
            const revised = def.steps.find((s) => s.key === key)!;
            await this.insertStep(q, run, revised, num(max?.attempt) + 1, { status: "pending", feedback: note });
          }
        }
        await q.query(`update runs set status = ${this.resumeStatus} where id = $1 and status = 'waiting'`, [runId]);
        await this.emitRun(q, runId);
        await this.touchParent(q, run);
      });
    }
    // Changes requested may have superseded an agent at work: ask it to stop.
    if (signals.some((s) => s.name === "approval")) void this.cancelExternal([runId]).catch(() => {});
  }

  private async executeStep(state: LoadedRun, step: Step, pending: StepRow | undefined, heartbeat: () => Promise<void>): Promise<void> {
    const key = `${state.run.id}:${step.key}`;
    try {
      await this.runStep(state, step, pending, heartbeat);
    } finally {
      // The step's calls are counted on the run now (or never happened): its claim on the caps ends.
      await this.db.query(`delete from call_claims where run_id = $1 and step_key = $2`, [state.run.id, step.key]).catch(() => {});
      // Keep what the rules said with the attempt it was said about, for the trace.
      const decision = this.decisions.get(key);
      this.decisions.delete(key);
      if (decision) {
        await this.db
          .query(
            `update run_steps set policy = $3::jsonb
              where id = (select id from run_steps where run_id = $1 and step_key = $2 order by attempt desc, created_at desc limit 1)`,
            [state.run.id, step.key, json(decision)],
          )
          .catch(() => {});
      }
    }
  }

  /** Atomically take a start slot. A deferred attempt keeps its ID and consumes no retry or budget. */
  private async deferCall(run: RunRow, step: CallStep, pending: StepRow | undefined, connection: string, attempt: number, id: string) {
    const [slot] = await this.db.query<{ next_call_at: Date | null }>(
      "select next_call_at from connections where id=$1 and calls_per_minute is not null", [connection]);
    if (!slot) return false;
    return this.db.tx(async q => {
      const [limit] = await q.query<{ calls_per_minute: number; next_call_at: Date | null }>(
        "select calls_per_minute,next_call_at from connections where id=$1 and calls_per_minute is not null for update", [connection]);
      if (!limit) return false;
      const [taken] = await q.query(
        "update connections set next_call_at=clock_timestamp()+ceil(60000.0/calls_per_minute)*interval '1 millisecond' where id=$1 and (next_call_at is null or next_call_at<=clock_timestamp()) returning id", [connection]);
      if (taken) return false;
      if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id });
      await this.updateStep(q, run, id, "retry_at=$2, node_label='Queued for connection'", [limit.next_call_at]);
      return true;
    });
  }

  private async runStep(state: LoadedRun, step: Step, pending: StepRow | undefined, heartbeat: () => Promise<void>): Promise<void> {
    if (step.disabled) return this.passThrough(state, step, pending);
    // A test run uses a pinned output instead of running the step: no node, no cost (MVP item 20).
    const pin = state.run.test && PINNABLE_KINDS.has(step.kind) ? state.def.pins?.[step.key] : undefined;
    if (pin !== undefined) return this.writeInstant(state.run, step, pending, { status: "succeeded", output: pin, label: "Pinned output" });
    if (state.links === "off" && linkedSteps(readsText(step)).size)
      return this.failInstant(state.run, step, pending, `${labelOf(step)} reads public links, which are off in this workspace. Turn them on in its settings, or use files instead of links.`);
    switch (step.kind) {
      case "approval":
        return this.openApproval(state, step, pending);
      case "workspace":
        return this.startCall(state, step, pending);
      case "tool":
      case "lookup":
        return this.runToolStep(state, step, pending, heartbeat);
      case "agent":
      case "automation":
        return this.startExternal(state, step, pending);
      case "role":
      case "classify":
        return this.runRoleStep(state, step, pending, heartbeat);
      case "assistant":
        return this.runAgentLoop(state, step, pending, heartbeat);
      case "vectors":
        return this.runVectorStep(state, step, pending, heartbeat);
      case "code":
        return this.runCodeStep(state, step, pending);
      case "image":
        return this.runImageStep(state, step, pending);
      case "store": {
        const { run } = state;
        const ctx = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) };
        try {
          const key = render(step.record, ctx);
          const raw = render(step.value, ctx);
          let value: unknown = raw;
          try { value = JSON.parse(raw); } catch { /* plain text */ }
          await this.db.tx(async q => {
            const [live] = await q.query<{ status: string }>("select status from runs where id=$1 for update", [run.id]);
            if (!live || TERMINAL.has(live.status)) return;
            const output = JSON.stringify(await accessStore(q, run.workspace_id, step.table, step.operation, key, value));
            if (output.length > 64000) throw invalid(["Read a smaller table or one key."]);
            const id = pending?.id ?? await this.insertStep(q, run, step, await this.nextAttempt(q, run.id, step.key), { status: "pending" });
            await this.updateStep(q, run, id, "status='succeeded', started_at=now(), finished_at=now(), output=$2, node_label=$3", [output, step.operation + " " + step.table]);
          });
        } catch (e) {
          if (!(e instanceof UbyssError)) throw e;
          await this.failInstant(run, step, pending, e.detail ?? e.message);
        }
        return;
      }
      case "respond": {
        const body = render(step.body, { input: state.run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) });
        return this.writeInstant(state.run, step, pending, { status: "succeeded", output: body, label: "Webhook response " + step.status });
      }
      case "wait": {
        const { run } = state;
        if (pending?.started_at && pending.retry_at) return this.writeInstant(run, step, pending, { status: "succeeded", output: new Date(pending.retry_at!).toISOString(), label: "Wait complete" });
        const until = step.waitFor;
        let due: Date | null = null;
        if (until.mode === "duration") due = new Date(Date.now() + until.seconds * 1000);
        if (until.mode === "time") {
          const [result] = await this.db.query<{ due: Date }>("select timezone($1, $2::timestamp) as due", [until.timeZone, until.at]);
          due = new Date(result!.due);
        }
        await this.db.tx(async q => {
          const id = pending?.id ?? await this.insertStep(q, run, step, await this.nextAttempt(q, run.id, step.key), { status: "pending" });
          await this.updateStep(q, run, id, "status=$2, started_at=now(), retry_at=$3, node_label=$4", [
            due ? "pending" : "waiting", due, due ? "Until " + due.toISOString() : "Waiting for webhook",
          ]);
        });
        return;
      }
      case "media":
        return this.runMediaStep(state, step, pending, heartbeat);
      case "ask":
        return this.runAsk(state, step, pending);
      default:
        return this.runInstant(state, step, pending);
    }
  }

  /** A turned-off step: skipped, passing on what reached it. */
  private async passThrough(state: LoadedRun, step: Step, pending: StepRow | undefined): Promise<void> {
    const output = this.graph(state)
      .inputs(step)
      .map((i) => i.output)
      .filter(Boolean)
      .join("\n\n");
    await this.writeInstant(state.run, step, pending, { status: "skipped", output, error: "Turned off: passed its input on." });
  }

  /** If/Switch, Merge, Text and Stop: decided right here, with no node and no cost (WF-009). */
  private async runInstant(state: LoadedRun, step: InstantStep, pending: StepRow | undefined): Promise<void> {
    const { run } = state;
    const ctx = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) };
    const inputs = this.graph(state).inputs(step);
    const first = inputs[0]?.output ?? "";
    switch (step.kind) {
      case "branch": {
        const value = step.value.trim() ? render(step.value, ctx) : first;
        const matches = step.cases.filter((c) => testCondition(c.when, value));
        const chosen = (step.mode === "all" ? matches : matches.slice(0, 1)).map((c) => c.key);
        const keys = chosen.length ? chosen : ["else"];
        const labels = keys.map((k) => step.cases.find((c) => c.key === k)?.label ?? "Else");
        return this.writeInstant(run, step, pending, { status: "succeeded", output: value, chosen: keys, label: `Took ${labels.join(" + ")}` });
      }
      case "merge": {
        if (step.mode === "key" || step.mode === "position") {
          const merged = mergeLists(step.mode, inputs, step.field ?? "", step.keep);
          if (!merged.ok) return this.failInstant(run, step, pending, merged.message);
          return this.writeInstant(run, step, pending, {
            status: "succeeded",
            output: JSON.stringify(merged.value, null, 2),
            label: `Merged ${merged.value.length} ${merged.value.length === 1 ? "record" : "records"} from ${inputs.map((i) => i.title).join(", ") || "nothing"}`,
          });
        }
        const outputs = inputs.map((i) => i.output);
        const output =
          step.mode === "json"
            ? JSON.stringify(Object.fromEntries(inputs.map((i) => [i.key, i.output])))
            : step.mode === "concat"
              ? outputs.filter((o) => o.trim()).join(step.separator)
              : (outputs.find((o) => o.trim()) ?? "");
        return this.writeInstant(run, step, pending, { status: "succeeded", output, label: `Merged ${inputs.map((i) => i.title).join(", ") || "nothing"}` });
      }
      case "text":
        return this.writeInstant(run, step, pending, { status: "succeeded", output: render(step.template, ctx) });
      case "stop": {
        const message = render(step.message, ctx).trim();
        await this.writeInstant(run, step, pending, { status: "succeeded", output: message, label: step.outcome === "succeed" ? "Ended the task" : "Failed the task" });
        const fresh = (await this.load(run.id))!;
        if (step.outcome === "succeed") await this.finishRun(fresh, "succeeded", null, message || first);
        else await this.finishRun(fresh, "failed", message || `Stopped at ${labelOf(step)}.`);
      }
    }
  }

  /**
   * A code step: JavaScript in a sandbox on the code runner's threads, with no node and no cost. Its seed and what
   * it logged are kept on the step, so the trace shows exactly what ran and the same seed replays the same choice.
   */
  private async runCodeStep(state: LoadedRun, step: CodeStep, pending: StepRow | undefined): Promise<void> {
    const { run } = state;
    const started = new Date();
    const { attempt, id } = await this.db.tx(async (q) => {
      const attempt = pending?.attempt ?? (await this.nextAttempt(q, run.id, step.key));
      const id = pending?.id ?? (await this.insertStep(q, run, step, attempt, { status: "pending" }));
      await this.updateStep(q, run, id, `status = 'running', started_at = now(), node_label = 'Code'`, []);
      await q.query(`update runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1 and status in ('queued', 'waiting')`, [run.id]);
      return { attempt, id };
    });
    const seed = step.seed ?? seedFrom(`${run.id}:${step.key}:${attempt}`);
    const loop = this.loopVars(state, step.key).loop ?? null;
    const result = await runCode({
      code: step.code,
      data: {
        input: run.brief,
        steps: codeSteps(this.stepOutputs(state.rows, state.links)),
        loop,
        vars: state.vars,
        store: step.storeTable ? Object.fromEntries((await records(this.db, run.workspace_id, step.storeTable)).map(row => [row.key, row.value])) : {},
        now: started.toISOString(),
        today: started.toISOString().slice(0, 10),
        seed,
      },
      timeoutMs: step.timeoutMs,
      memoryMb: step.memoryMb,
    });
    const output = !result.ok
      ? ""
      : result.value === undefined || result.value === null
        ? ""
        : step.output === "text" && typeof result.value === "string"
          ? result.value
          : JSON.stringify(result.value, null, step.output === "json" ? 2 : 0);
    await this.db.tx(async (q) => {
      const [live] = await q.query<{ status: string }>(`select status from runs where id = $1 for update`, [run.id]);
      if (live?.status === "cancelled") return;
      const kept = json({ seed, logs: result.logs, ms: result.ms });
      if (result.ok) {
        await this.updateStep(q, run, id, `status = 'succeeded', output = $2, input = $3::jsonb, latency_ms = $4, finished_at = now()`, [output, kept, result.ms]);
      } else {
        await q.query(`update run_steps set input = $2::jsonb where id = $1`, [id, kept]);
        // The same code on the same data fails the same way: no retry unless the step asks for one.
        await this.failStep(q, run, step, id, attempt, result.message, "code_error", false, result.ms);
      }
      await this.emitRun(q, run.id);
    });
  }

  /**
   * An image step (MVP item 7): edits the images `from` gives, or a blank canvas, with sharp, and keeps what it makes
   * as the step's files. No model and no cost; the same input fails the same way, so it is not retried.
   */
  private async runImageStep(state: LoadedRun, step: ImageStep, pending: StepRow | undefined): Promise<void> {
    const { run } = state;
    const started = Date.now();
    const { attempt, id } = await this.db.tx(async (q) => {
      const attempt = pending?.attempt ?? (await this.nextAttempt(q, run.id, step.key));
      const id = pending?.id ?? (await this.insertStep(q, run, step, attempt, { status: "pending" }));
      await this.updateStep(q, run, id, `status = 'running', started_at = now(), node_label = 'Image'`, []);
      await q.query(`update runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1 and status in ('queued', 'waiting')`, [run.id]);
      return { attempt, id };
    });
    const vars = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) };
    const fail = (message: string) =>
      this.db.tx(async (q) => {
        const [live] = await q.query<{ status: string }>(`select status from runs where id = $1 for update`, [run.id]);
        if (live?.status === "cancelled") return;
        await this.failStep(q, run, step, id, attempt, message, "image_error", false, Date.now() - started);
        await this.emitRun(q, run.id);
      });
    const toImage = (f: FileInput): ImageIn => ({ name: f.name, mimeType: f.mimeType, data: Buffer.from(f.data, "base64") });
    let inputs: (ImageIn | null)[] = [null];
    if (step.from) {
      const got = await readFileInputs(this.db, run.org_id, [render(step.from, vars)]);
      if (typeof got === "string") return void (await fail(got));
      if (!got.length) {
        if (!step.canvas) return void (await fail(`${labelOf(step)} was given no image: ${step.from} gave no file links.`));
      } else {
        inputs = (step.each ? got : got.slice(0, 1)).map(toImage);
        if (inputs.length > MAX_IMAGES) return void (await fail(`${labelOf(step)} was given ${inputs.length} images; it does at most ${MAX_IMAGES}.`));
      }
    }
    const ctx = {
      render: (t: string) => render(t, vars),
      overlay: async (rendered: string) => {
        const got = await readFileInputs(this.db, run.org_id, [rendered]);
        if (typeof got === "string") return got;
        return got[0] ? toImage(got[0]) : `The image to put on top (${rendered.slice(0, 80) || "empty"}) is not a file link.`;
      },
    };
    const made: ImageOut[] = [];
    let format: Parameters<typeof imageMime>[0] = "png";
    for (const input of inputs) {
      const out = await editImage(input, step, ctx);
      if (typeof out === "string") return void (await fail(inputs.length > 1 && input ? `${input.name}: ${out}` : out));
      format = out.format;
      made.push({ name: "", mimeType: imageMime(out.format), data: new Uint8Array(out.data), width: out.width, height: out.height });
    }
    const names = imageNames(step.name ? render(step.name, vars) : step.key, made.length, format);
    made.forEach((m, i) => (m.name = names[i]!));
    const output =
      made.length === 1
        ? `Made ${made[0]!.name}, ${made[0]!.width} × ${made[0]!.height}.`
        : `Made ${made.length} images: ${made.map((m) => `${m.name} (${m.width} × ${m.height})`).join(", ")}.`;
    const staged=await stageOutputs(this.db,this.plans,run,made);
    await this.db.tx(async (q) => {
      const [live] = await q.query<{ status: string }>(`select status from runs where id = $1 for update`, [run.id]);
      if (live?.status === "cancelled") return;
      const files = await saveFiles(q, { plans: this.plans, orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId: id, stepKey: step.key }, made,staged);
      await this.updateStep(q, run, id, `status = 'succeeded', output = $2, files = $3::jsonb, input = $4::jsonb, latency_ms = $5, finished_at = now()`, [
        output,
        json(files),
        json({ from: inputs.filter(Boolean).map((i) => i!.name), ops: step.ops.map((o) => o.op) }),
        Date.now() - started,
      ]);
      await this.emitRun(q, run.id);
    });
  }

  /**
   * A media step (MVP item 8): one ffmpeg action on the files `from` gives. It runs inside the task's job, keeping
   * the job's lease with a heartbeat; its progress goes on the step for the task to show, and a cancelled task
   * stops ffmpeg. Free and exact, so a failure is not retried.
   */
  private async runMediaStep(state: LoadedRun, step: MediaStep, pending: StepRow | undefined, heartbeat: () => Promise<void>): Promise<void> {
    const { run } = state;
    const started = Date.now();
    const { attempt, id } = await this.db.tx(async (q) => {
      const attempt = pending?.attempt ?? (await this.nextAttempt(q, run.id, step.key));
      const id = pending?.id ?? (await this.insertStep(q, run, step, attempt, { status: "pending" }));
      await this.updateStep(q, run, id, `status = 'running', started_at = now(), node_label = 'Media', input = $2::jsonb`, [json({ progress: ["Starting"] })]);
      await q.query(`update runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1 and status in ('queued', 'waiting')`, [run.id]);
      await this.emitRun(q, run.id);
      return { attempt, id };
    });
    const vars = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) };
    const fail = (message: string) =>
      this.db.tx(async (q) => {
        const [live] = await q.query<{ status: string }>(`select status from runs where id = $1 for update`, [run.id]);
        if (live?.status === "cancelled") return;
        await this.failStep(q, run, step, id, attempt, message, "media_error", false, Date.now() - started);
        await this.emitRun(q, run.id);
      });
    const got = await readFileBytes(this.db, run.org_id, [render(step.from, vars)], MAX_MEDIA_IN_BYTES);
    if (typeof got === "string") return void (await fail(`${labelOf(step)}: ${got}`));
    if (!got.length) return void (await fail(`${labelOf(step)} was given no files: ${step.from} gave no file links.`));

    const stop = new AbortController();
    const beat = setInterval(() => void heartbeat().catch(() => {}), 60_000);
    let lastWrite = 0;
    const onProgress = (_done: number, line: string) => {
      if (Date.now() - lastWrite < 2_000) return;
      lastWrite = Date.now();
      void this.db
        .query<{ status: string }>(
          `with s as (update run_steps set input = jsonb_set(coalesce(input, '{}'::jsonb), '{progress}', $2::jsonb) where id = $1 and status = 'running')
           select status from runs where id = $3`,
          [id, json([line]), run.id],
        )
        .then(async ([r]) => {
          if (r?.status === "cancelled") stop.abort();
          else await this.db.tx((q) => this.emitRun(q, run.id));
        })
        .catch(() => {});
    };
    let made;
    try {
      made = await runMedia(step, got, { render: (t) => render(t, vars), onProgress, signal: stop.signal });
    } finally {
      clearInterval(beat);
    }
    if (typeof made === "string") return void (await fail(`${labelOf(step)}: ${made}`));
    const describe = (m: (typeof made)[number]) =>
      [m.width && m.height ? `${m.width} × ${m.height}` : "", m.seconds ? `${m.seconds} s` : ""].filter(Boolean).join(", ");
    const output =
      made.length === 1
        ? `Made ${made[0]!.name}${describe(made[0]!) ? `, ${describe(made[0]!)}` : ""}.`
        : `Made ${made.length} files: ${made.map((m) => m.name).join(", ")}.`;
    const staged=await stageOutputs(this.db,this.plans,run,made);
    await this.db.tx(async (q) => {
      const [live] = await q.query<{ status: string }>(`select status from runs where id = $1 for update`, [run.id]);
      if (live?.status === "cancelled") return;
      const files = await saveFiles(q, { plans: this.plans, orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId: id, stepKey: step.key }, made,staged);
      await this.updateStep(q, run, id, `status = 'succeeded', output = $2, files = $3::jsonb, input = $4::jsonb, latency_ms = $5, finished_at = now()`, [
        output,
        json(files),
        json({ from: got.map((g) => fileNote([{ name: g.name, mimeType: g.mimeType, data: "", bytes: g.data.byteLength }])), action: describeMedia(step.action) }),
        Date.now() - started,
      ]);
      await this.emitRun(q, run.id);
    });
  }

  /** An instant step (no model, no wait) that cannot do its work: it fails at once, and is not retried. */
  /** Sends questions for ask steps and takes their answers (MVP item 31); set once the server is wired. */
  asker?: Pick<Asks, "send">;

  /**
   * Ask (MVP item 31): send the question with its reply link, then wait. The run waits on a person until the
   * answer comes (answerAsk) or the deadline passes, when the step fails so its failure connector can act.
   */
  private async runAsk(state: LoadedRun, step: AskStep, pending: StepRow | undefined): Promise<void> {
    const { run } = state;
    if (pending?.status === "waiting") {
      if (pending.retry_at && new Date(pending.retry_at).getTime() <= Date.now())
        return this.failInstant(run, step, pending, `Nobody answered within ${step.timeoutHours} hours.`);
      return;
    }
    if (!this.asker) return this.failInstant(run, step, pending, "This server cannot send questions.");
    const ctx = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) };
    const to = render(step.to, ctx).trim();
    const question = render(step.question, ctx).trim();
    const deadline = new Date(Date.now() + step.timeoutHours * 3_600_000);
    // A brief written by someone outside (a form, chat, webhook, event or channel message) can't choose who gets
    // email, so the server can't be used as a mail relay: such a task asks only addresses written into the step or
    // people in the organisation. And at most ASK_EMAILS_PER_HOUR questions an hour per organisation.
    if (step.via !== "channel") {
      const [root] = await this.db.query<{ chain: { kind?: string }[] | null }>(`select trigger_chain as chain from runs where id = coalesce($1::uuid, $2::uuid)`, [run.root_run_id ?? null, run.id]);
      const outside = !!root?.chain?.length && root.chain[0]?.kind !== "schedule";
      if (outside) {
        const written = new Set(step.to.toLowerCase().split(/[\s,;]+/).filter(Boolean));
        const wanted = to.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
        const members = new Set(
          (await this.db.query<{ email: string }>(`select lower(u.email) as email from users u join memberships m on m.user_id = u.id where m.org_id = $1 and lower(u.email) = any($2::text[])`, [run.org_id, wanted])).map((r) => r.email),
        );
        const stranger = wanted.find((a) => !members.has(a) && !written.has(a));
        if (stranger) return this.failInstant(run, step, pending, `A task started from outside asks only addresses written in the step or people in this organisation, not ${stranger}.`);
      }
      const [recent] = await this.db.query<{ n: string }>(
        `select count(*) as n from run_steps s join runs r on r.id = s.run_id where r.org_id = $1 and s.kind = 'ask' and s.started_at > now() - interval '1 hour'`,
        [run.org_id],
      );
      if (Number(recent?.n ?? 0) >= ASK_EMAILS_PER_HOUR) return this.failInstant(run, step, pending, `This organisation already sent ${ASK_EMAILS_PER_HOUR} questions in the last hour. Try again later.`);
    }
    const id = await this.db.tx(async (q) => pending?.id ?? (await this.insertStep(q, run, step, await this.nextAttempt(q, run.id, step.key), { status: "pending" })));
    // Sent once: a worker that stopped between sending and recording it doesn't send the question again.
    const sentBefore = (pending?.input as { sendingAt?: string } | null)?.sendingAt;
    if (sentBefore) {
      await this.db.tx((q) =>
        this.updateStep(q, run, id, "status = 'waiting', started_at = now(), retry_at = $2, node_label = $3, input = $4::jsonb", [
          deadline,
          `Asked ${to}`.slice(0, 200),
          json({ to, question, reply: step.reply, choices: step.reply === "choice" ? step.choices : [], fields: step.reply === "form" ? (step.fields ?? []) : [] }),
        ]),
      );
      return;
    }
    await this.db.tx((q) => this.updateStep(q, run, id, "input = $2::jsonb", [json({ sendingAt: new Date().toISOString() })]));
    let sentTo: string;
    try {
      sentTo = await this.asker.send({ orgId: run.org_id, workspaceId: run.workspace_id, stepId: id, via: step.via, to, ...(step.channelId ? { channelId: step.channelId } : {}), question, deadline });
    } catch (err) {
      const row = (await this.db.query<StepRow>(`select * from run_steps where id = $1`, [id]))[0];
      return this.failInstant(run, step, row, err instanceof UbyssError ? (err.detail ?? err.title) : err instanceof Error ? err.message : String(err));
    }
    await this.db.tx(async (q) => {
      await this.updateStep(q, run, id, "status = 'waiting', started_at = now(), retry_at = $2, node_label = $3, input = $4::jsonb", [
        deadline,
        `Asked ${sentTo}`.slice(0, 200),
        json({ to: sentTo, question, reply: step.reply, choices: step.reply === "choice" ? step.choices : [], fields: step.reply === "form" ? (step.fields ?? []) : [] }),
      ]);
    });
  }

  /** An answer from the reply page: the step succeeds with it and the task goes on. */
  async answerAsk(stepId: string, output: string): Promise<void> {
    await this.db.tx(async (q) => {
      const [row] = await q.query<StepRow & { org_id: string }>(`select s.*, r.org_id from run_steps s join runs r on r.id = s.run_id where s.id = $1 and s.kind = 'ask' for update of s`, [stepId]);
      if (!row) throw notFound("Question");
      const [run] = await q.query<RunRow>(`select * from runs where id = $1 for update`, [row.run_id]);
      if (!run || TERMINAL.has(run.status) || row.status !== "waiting") throw new UbyssError(410, "Already answered", "This question no longer takes answers.");
      await this.updateStep(q, run, row.id, "status = 'succeeded', output = $2, finished_at = now()", [output]);
      await this.engine.wake(q, run.id);
    });
  }

  private async failInstant(run: RunRow, step: Step, pending: StepRow | undefined, message: string): Promise<void> {
    await this.db.tx(async (q) => {
      const attempt = pending?.attempt ?? (await this.nextAttempt(q, run.id, step.key));
      const id = pending?.id ?? (await this.insertStep(q, run, step, attempt, { status: "pending" }));
      await this.updateStep(q, run, id, `started_at = coalesce(started_at, now())`, []);
      await this.failStep(q, run, step, id, attempt, message, "invalid_input", false, 0);
      await this.emitRun(q, run.id);
    });
  }

  private async writeInstant(
    run: RunRow,
    step: Step,
    pending: StepRow | undefined,
    r: { status: "succeeded" | "skipped"; output: string; chosen?: string[]; label?: string; error?: string },
  ): Promise<void> {
    await this.db.tx(async (q) => {
      const attempt = pending?.attempt ?? (await this.nextAttempt(q, run.id, step.key));
      const id = pending?.id ?? (await this.insertStep(q, run, step, attempt, { status: "pending" }));
      await this.updateStep(q, run, id, `status = $2, output = $3, input = $4::jsonb, node_label = $5, error = $6, started_at = coalesce(started_at, now()), finished_at = now()`, [
        r.status,
        r.output,
        json(r.chosen ? { chosen: r.chosen } : {}),
        r.label ?? null,
        r.error ?? null,
      ]);
    });
  }

  private stepOutputs(rows: StepRow[], links?: LoadedRun["links"]): Record<string, { output: string; files?: string; links?: string }> {
    const outputs: Record<string, { output: string; files?: string; links?: string }> = {};
    for (const [key, row] of this.current(rows)) {
      if (!READABLE.has(row.status)) continue;
      outputs[key] = {
        output: (row.status === "failed" ? row.error : row.output) ?? "",
        ...(row.files?.length ? { files: row.files.map((f) => `${this.opts.publicUrl}${fileUrl(f.id)}`).join("\n") } : {}),
        ...(row.files?.length && links instanceof Map ? { links: row.files.map((f) => links.get(f.id)).filter(Boolean).join("\n") } : {}),
      };
    }
    return outputs;
  }

  private async openApproval(state: LoadedRun, step: ApprovalStep, pending: StepRow | undefined): Promise<void> {
    const { run } = state;
    const vars = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) };
    const body = render(step.show, vars);
    const decider = step.decider ? { ...step.decider, criteria: render(step.decider.criteria, vars), changes: step.revises.length > 0 } : null;
    await this.db.tx(async (q) => {
      const attempt = pending?.attempt ?? (await this.nextAttempt(q, run.id, step.key));
      const stepId = pending
        ? (await this.updateStep(q, run, pending.id, `status = 'waiting', started_at = now(), output = $2`, [body]), pending.id)
        : await this.insertStep(q, run, step, attempt, { status: "waiting", output: body, started: true });
      const approvalId = newId();
      const notice = {
        kind: "approval",
        title: `${step.title}: ${run.title}`,
        body: body.slice(0, 4_000),
        path: await this.path(q, run, step.title),
        action: "approve",
        approvalId,
        urgent: step.urgent,
      };
      // With a decider, people hear about it only if the model hands it to them.
      await q.query(`insert into approvals (id, org_id, run_id, step_id, title, body, decider, auto_status) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`, [
        approvalId,
        run.org_id,
        run.id,
        stepId,
        step.title,
        body,
        decider ? json({ ...decider, notice }) : null,
        decider ? "deciding" : null,
      ]);
      if (!decider) await this.notify(q, run, notice);
      await q.query(`update runs set status = $2, started_at = coalesce(started_at, now()) where id = $1`, [run.id, decider ? "running" : "waiting"]);
      await this.emitRun(q, run.id);
      await this.touchParent(q, run);
    });
  }

  private async runRoleStep(state: LoadedRun, step: RoleStep | ClassifyStep, pending: StepRow | undefined, heartbeat: () => Promise<void>): Promise<void> {
    const { run } = state;
    const actor: Actor = actorOf(run);
    const [own] = await this.db.query<RoleRow & { planner_enabled: boolean }>(`select r.key, r.name, r.instructions, r.connection_id, r.model, r.effort, w.planner_enabled from roles r join workspaces w on w.id = r.workspace_id where r.workspace_id = $1 and r.key = $2`, [
      run.workspace_id,
      step.role,
    ]);
    // A budget plan may run this step on another model or at another effort (COST-008).
    const role = this.planned(run, step.key, own);
    const movedByPlan = !!run.plan?.steps?.[step.key];
    let maxTokens = own?.planner_enabled && step.kind === "role" ? effectiveMaxTokens(step) : step.maxTokens;

    if (await this.skipIfOptional(run, step, role, pending)) return;
    // Resolve everything that can fail before any money is reserved.
    const gate = await this.gate(state, step, role);
    const attempt = pending?.attempt ?? (await this.nextAttempt(this.db, run.id, step.key));
    const stepId = pending?.id ?? newId();
    const failEarly = (message: string, code: string | null) =>
      this.db.tx(async (q) => {
        if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
        await this.failStep(q, run, step, stepId, attempt, message, code);
      });
    if (gate?.ask) return void (await this.askRule(state, step, pending, attempt, stepId, gate.message));
    if (gate) return void (await failEarly(gate.message, gate.code));
    if (await this.deferCall(run, step, pending, role!.connection_id!, attempt, stepId)) return;

    const { instance, row: conn } = await this.connections.instance(actor, role!.connection_id!);
    const model = instance.ports.model!;
    const listed = await this.connections.runtime.models(conn.id, instance).catch(() => []);
    const pricing = pricingFor(listed, role!.model!);
    // Image, video and sound steps need a model that makes them; say so before anything is spent.
    const media = step.kind === "role" && (step.output === "image" || step.output === "video" || step.output === "audio") ? step.output : null;
    if (media) {
      const info = listed.find((m) => m.id === role!.model);
      // A listed model that names nothing it makes writes text only; an unlisted one is given the benefit of the doubt.
      if (!model.generateMedia || (info && !(info.makes ?? ["text"]).includes(media))) {
        const noun = media === "audio" ? "sound" : media;
        return void (await failEarly(
          `${conn.name} · ${role!.model} can't make ${noun === "sound" ? "sounds" : `${noun}s`}. In the "${role!.name}" role, choose a model that can, such as an OpenAI key's gpt-image models.`,
          "invalid_request",
        ));
      }
    }
    const outputs = this.stepOutputs(state.rows, state.links);
    const arriving = this.graph(state).inputs(step);
    let prompt =
      step.kind === "classify"
        ? classifyPrompt(step, step.value.trim() ? render(step.value, { input: run.brief, vars: state.vars, steps: outputs, ...this.loopVars(state, step.key) }) : (arriving[0]?.output ?? ""))
        : render(step.prompt, { input: run.brief, vars: state.vars, steps: outputs, ...this.loopVars(state, step.key) });
    // A loop that starts here tells it how the last round ended (WF-010).
    const back = this.carryFor(state, step.key);
    if (back) prompt += `\n\n---\nThis is round ${back.round}. The last round ended with:\n${back.previous}\n\nImprove on it.`;
    // A target length is said once, after the step's own prompt.
    if (own?.planner_enabled && step.kind === "role" && step.targetWords && !media) prompt += lengthNote(step.targetWords, step.output);
    // Instructions written on the connectors that brought this step its inputs (WF-009).
    const notes = arriving.filter((i) => i.note?.trim());
    if (notes.length) prompt += `\n\n---\nNotes on your inputs:\n${notes.map((n) => `- From ${n.title}: ${n.note!.trim()}`).join("\n")}`;
    if (step.kind === "role" && step.output === "json" && step.schema) {
      prompt += shapeNote(step.schema);
      // Only when this step's latest attempt is the one that did not fit: an older round's misfit is settled.
      const last = [...state.rows].reverse().find((r) => r.step_key === step.key && r.id !== pending?.id);
      const misfit = last?.status !== "failed" ? undefined : (last?.input as { misfit?: { answer: string; errors: string[] } } | null)?.misfit;
      if (misfit) prompt += `\n\nYour last answer did not fit the shape:\n${misfit.errors.map((e) => `- ${e}`).join("\n")}\n\nYour last answer:\n${misfit.answer}\n\nAnswer again, fixing those.`;
    }
    const feedback = pending?.feedback;
    if (feedback) {
      const previous = [...state.rows].reverse().find((r) => r.step_key === step.key && r.status === "superseded" && r.output);
      prompt += `\n\n---\nA reviewer asked for changes to your previous version:\n${feedback}\n\nYour previous version:\n${previous?.output ?? "(not available)"}\n\nWrite the revised version in full.`;
    }
    // Files the step attaches (MVP item 6): read now, and refused in words if this model cannot read them.
    const attachTemplates = step.kind === "role" ? (step.attach ?? []) : [];
    const attached = attachTemplates.length
      ? await readAttached(this.db, run.org_id, attachTemplates.map((t) => render(t, { input: run.brief, vars: state.vars, steps: outputs, ...this.loopVars(state, step.key) })))
      : null;
    if (typeof attached === "string") return void (await failEarly(attached, "invalid_request"));
    if (attached?.text) prompt += attached.text;
    if (attached && !media) {
      const why = cannotRead(attached.needs, await readsOf(model.reads), listed.find((m) => m.id === role!.model), `${conn.name} · ${role!.model}`);
      if (why) return void (await failEarly(why, "invalid_request"));
    }
    const repeated = await this.repeated(run, conn.id, { prompt, model: role!.model });
    if (repeated) return void (await failEarly(repeated, "loop_detected"));
    const system = role!.instructions || undefined;
    const selected = listed.find((m) => m.id === role!.model);
    const flat = selected?.mediaPricing;
    if (!media && selected?.maxOutputTokens) maxTokens = Math.min(maxTokens, selected.maxOutputTokens);
    const mediaShape = step.kind === "role" ? step.media : undefined;
    const flatUsd = !media || !flat ? undefined : media === "video" ? (flat.perSecondUsd ?? 0) * (selected?.fixedVideoSeconds ?? mediaShape?.seconds ?? 8) : media === "image" ? flat.perImageUsd : flat.perMCharsUsd !== undefined ? (flat.perMCharsUsd * prompt.length) / 1e6 : undefined;
    // Under a budget plan, a step whose worst case no longer fits what is left writes less: its output
    // cap drops to what the money left can pay for, never below 256 tokens (COST-008).
    if (run.plan?.budgetUsd !== undefined && pricing && pricing.outputPerMTok > 0 && !media && step.pricePerCallUsd === undefined) {
      const left = await this.budgetLeft(run.id);
      const inUsd = (Math.ceil((prompt.length + (system?.length ?? 0)) / 4) * pricing.inputPerMTok) / 1_000_000;
      const affordable = Math.floor(((left - inUsd) * 1_000_000) / pricing.outputPerMTok);
      if (affordable < maxTokens) maxTokens = Math.min(maxTokens, Math.max(256, affordable));
    }
    // A step the plan moved has no history on its new model, so its worst case is what is held.
    const reserveUsd =
      (movedByPlan || run.plan?.budgetUsd !== undefined ? null : await historicalP90(this.db, run.task_type_id, step.key)) ??
      (step.pricePerCallUsd ?? flatUsd ?? upperBound(pricing, prompt.length + (system?.length ?? 0) + (attached?.files.length ?? 0) * ATTACH_TOKENS * 4, media ? 8_000 : maxTokens));
    // Cold provider lists can first supply pricing here, before any output or charge exists.
    const forecastUsd = step.pricePerCallUsd ?? (media ? (media==="video" && flat?.perSecondUsd==null ? undefined : flatUsd)
      : pricing ? costOf(pricing,{
        inputTokens: Math.ceil((prompt.length+(system?.length??0))/4)+(attached?.files.length??0)*ATTACH_TOKENS,
        outputTokens: step.kind==="classify" ? Math.min(16,maxTokens) : Math.max(1,Math.round(maxTokens*.35))
      }) : undefined);
    const nodeLabel = `${role!.name} · ${conn.name} · ${role!.model}`;
    const idempotencyKey = `${run.id}:${step.key}:${attempt}`;

    await this.db.tx(async (q) => {
      const fields = `status = 'running', started_at = now(), role_key = $2, connection_id = $3, node_label = $4, input = $5::jsonb, idempotency_key = $6`;
      const params = [role!.key, conn.id, nodeLabel, json({ prompt, system: system ?? null, model: role!.model, forecastUsd, ...(attached?.names.length ? { attached: attached.names } : {}) }), idempotencyKey];
      if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
      await this.updateStep(q, run, stepId, fields, params);
      await q.query(`update runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1 and status in ('queued', 'waiting')`, [run.id]);
      await this.emitRun(q, run.id);
    });

    // Reserve in its own transaction so a refusal can still mark the step failed.
    let reservationId: string;
    try {
      reservationId = await this.db.tx((q) =>
        reserve(q, { orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId, connectionId: conn.id, amountUsd: reserveUsd }),
      );
    } catch (err) {
      const nodeError = toNodeError(err);
      await this.db.tx((q) => this.failStep(q, run, step, stepId, attempt, nodeError.message, nodeError.code));
      return;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new NodeCallError("timeout", `No answer within ${Math.round(step.timeoutMs / 1000)} s.`, true)), step.timeoutMs);
    const beat = setInterval(() => void heartbeat().catch(() => {}), 60_000);
    let calls = this.inflight.get(run.id);
    if (!calls) this.inflight.set(run.id, (calls = new Set()));
    calls.add(controller);
    const started = Date.now();
    const topicsForRun = this.runTopics(run);

    try {
      const callCtx = {
        call: {
          callId: stepId,
          runId: run.id,
          parentCallId: run.parent_step_id,
          depth: run.depth,
          nodeId: conn.id,
          input: { text: prompt },
          budget: { usd: reserveUsd },
          permissions: [`call:node:${conn.id}`],
          trace: { traceparent: traceparent(run.root_run_id, stepId) },
          idempotencyKey,
        },
        signal: controller.signal,
        emit: () => {},
      };
      // Images arriving from the steps before are handed over to work from (an image to edit, a reference).
      const made: { files: FileRef[] } = { files: [] };
      const mediaResult = media
        ? await model.generateMedia!(
            {
              model: role!.model!,
              kind: media,
              prompt,
              ...(system ? { system } : {}),
              // Attached images when the step names them; else the images arriving from the steps before.
              inputs: attached?.files.some((f) => f.mimeType.startsWith("image/"))
                ? attached.files.filter((f) => f.mimeType.startsWith("image/"))
                : await loadFiles(
                    this.db,
                    arriving.flatMap((i) => (this.current(state.rows).get(i.key)?.files ?? []).filter((f) => f.kind === "image").map((f) => f.id)),
                  ),
              ...(mediaShape?.size ? { size: mediaShape.size } : {}),
              ...(mediaShape?.quality ? { quality: mediaShape.quality } : {}),
              ...(mediaShape?.seconds ? { seconds: mediaShape.seconds } : {}),
              ...(mediaShape?.voice ? { voice: mediaShape.voice } : {}),
            },
            callCtx,
          )
        : null;
      if (mediaResult && mediaResult.files.length === 0) throw new NodeCallError("internal", `The model answered without making ${media === "image" ? "an image" : media === "video" ? "a video" : "a sound"}.`, true);
      const result = mediaResult
        ? {
            text: mediaResult.text?.trim() || `Made ${mediaResult.files.length === 1 ? `one ${media === "audio" ? "sound" : media}` : `${mediaResult.files.length} ${media === "audio" ? "sounds" : `${media}s`}`}.`,
            model: mediaResult.model,
            usage: mediaResult.usage,
            usageSource: mediaResult.usageSource,
          }
        : await model.generate(
        {
          model: role!.model!,
          ...(system ? { system } : {}),
          messages: [{ role: "user", content: prompt, ...(attached?.files.length ? { attachments: attached.files } : {}) }],
          maxTokens,
          ...(role!.effort ? { effort: role!.effort as Effort } : {}),
          responseFormat: step.kind === "role" && step.output === "json" ? "json" : "text",
        },
        {
          call: {
            callId: stepId,
            runId: run.id,
            // The workspace step that started this task, so calls chain across the nest.
            parentCallId: run.parent_step_id,
            depth: run.depth,
            nodeId: conn.id,
            input: { text: prompt },
            budget: { usd: reserveUsd },
            permissions: [`call:node:${conn.id}`],
            trace: { traceparent: traceparent(run.root_run_id, stepId) },
            idempotencyKey,
          },
          signal: controller.signal,
          emit: (event) => {
            if (event.type === "text_delta" && typeof event.data === "string") {
              this.bus.publishTransient(topicsForRun, { type: "step.delta", runId: run.id, stepKey: step.key, text: event.data });
            }
          },
        },
      );
      let invalidJson = false;
      let misfit: { answer: string; errors: string[] } | null = null;
      if (step.kind === "role" && step.output === "json") {
        // Models wrap JSON in a fence or a sentence now and then: keep the JSON itself.
        const parsed = readJson(result.text);
        if (parsed === undefined) invalidJson = true;
        else {
          result.text = JSON.stringify(parsed, null, 2);
          const errors = step.schema ? shapeErrors(step.schema, parsed) : [];
          if (errors.length) misfit = { answer: result.text.slice(0, 6_000), errors };
        }
      }
      const category = step.kind === "classify" ? pickCategory(step, result.text) : null;
      const cost = step.pricePerCallUsd ?? mediaResult?.costUsd ?? costOf(pricing, result.usage);
      // Ubyss made this call itself, so the tokens are metered unless the module had to estimate them.
      // A flat media price comes from a price list, not from metered tokens.
      const costSource =
        step.pricePerCallUsd !== undefined || result.usageSource === "estimated" || mediaResult?.costUsd !== undefined ? "estimated" : "metered";
      const staged=await stageOutputs(this.db,this.plans,run,mediaResult?.files);
      await this.db.tx(async (q) => {
        const [live] = await q.query<{ status: string }>(`select status from runs where id = $1 for update`, [run.id]);
        if (live?.status === "cancelled") return;
        if (mediaResult) {
          made.files = await saveFiles(q, { plans: this.plans, orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId, stepKey: step.key }, mediaResult.files,staged);
          await q.query(`update run_steps set files = $2::jsonb where id = $1`, [stepId, json(made.files)]);
        }
        const invalidOutput = invalidJson || !!misfit || (step.kind === "classify" && !category);
        if (invalidOutput) {
          // Retain billing metadata without ever publishing a successful step.
          await q.query(`update run_steps set tokens_in = $2, tokens_out = $3, cost_usd = $4, cost_source = $5,
            input = coalesce(input, '{}'::jsonb) || $6::jsonb where id = $1`,
            [stepId, result.usage.inputTokens, result.usage.outputTokens, cost, costSource,
              json(step.kind === "classify" ? { chosen: [], answer: result.text.slice(0, 2_000) } : misfit ? { misfit } : {})]);
        } else await this.updateStep(
          q,
          run,
          stepId,
          `status = 'succeeded', output = $2, tokens_in = $3, tokens_out = $4, cost_usd = $5, cost_source = $6, latency_ms = $7, finished_at = now(),
           input = coalesce(input, '{}'::jsonb) || $8::jsonb`,
          [
            category ?? result.text,
            result.usage.inputTokens,
            result.usage.outputTokens,
            cost,
            costSource,
            Date.now() - started,
            json(step.kind === "classify" ? { chosen: category ? [category] : [], answer: result.text.slice(0, 2_000) } : {}),
          ],
        );
        await settle(q, reservationId, cost);
        await q.query(
          `insert into usage_ledger (id, org_id, workspace_id, run_id, step_id, connection_id, role_key, module_id, model, tokens_in, tokens_out, cost_usd, cost_source, reservation_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            newId(),
            run.org_id,
            run.workspace_id,
            run.id,
            stepId,
            conn.id,
            role!.key,
            conn.moduleId,
            result.model,
            result.usage.inputTokens,
            result.usage.outputTokens,
            cost,
            costSource,
            reservationId,
          ],
        );
        await q.query(`update runs set cost_usd = cost_usd + $2, call_count = call_count + 1 where id = $1`, [run.id, cost]);
        // The call is paid for either way; an answer that names no category is a failed, retryable attempt.
        if (invalidJson) {
          await this.failStep(q, run, step, stepId, attempt, "The model did not return valid JSON.", "invalid_request", true, Date.now() - started);
        } else if (misfit) {
          await this.failStep(q, run, step, stepId, attempt, `The answer did not fit its shape: ${misfit.errors.join("; ")}`, "invalid_request", true, Date.now() - started);
        } else if (step.kind === "classify" && !category) {
          await this.failStep(q, run, step, stepId, attempt, `The model's answer named none of the categories: "${result.text.slice(0, 120)}"`, "invalid_request", true);
        }
        await this.emitRun(q, run.id);
      });
      // A failed review must never retry or fail an already paid generation.
      if (!invalidJson && !misfit && own?.planner_enabled && step.kind === "role" && !media && step.qualityJudge) {
        const judge = step.qualityJudge;
        await (async () => {
          if (await this.checkSetup(run, step, role)) return;
          await reviewOutput({
            db: this.db, run, stepId, connectionId: conn.id, moduleId: conn.moduleId, role: step.role,
            port: model, models: listed, author: role!.model!, judge, task: prompt, instructions: system ?? "",
            answer: result.text, cost, signal: controller.signal,
          });
        })().catch(() => {});
      }
    } catch (err) {
      const reason = controller.signal.aborted && controller.signal.reason instanceof NodeCallError ? controller.signal.reason : err;
      const nodeError = err instanceof SyntaxError ? { code: "invalid_request" as const, message: "The model did not return valid JSON.", retryable: true } : toNodeError(reason);
      await this.db.tx(async (q) => {
        await release(q, reservationId);
        await q.query(`update runs set call_count = call_count + 1 where id = $1`, [run.id]);
        const [live] = await q.query<{ status: string }>(`select status from runs where id = $1`, [run.id]);
        if (live?.status === "cancelled") return;
        await this.failStep(q, run, step, stepId, attempt, nodeError.message, nodeError.code, nodeError.retryable, Date.now() - started);
      });
    } finally {
      clearTimeout(timeout);
      clearInterval(beat);
      calls.delete(controller);
      if (calls.size === 0) this.inflight.delete(run.id);
    }
  }

  /**
   * The built-in agent (MVP item 37): a model calls tools in a loop until it answers. Each model turn is held,
   * paid and written to the ledger like a model step. Each tool call goes through the workspace's rules: "Never"
   * tools are not offered, "Ask first" ones pause the step until a person allows them. A task type called as a
   * tool runs as a sub-task, and the step waits for it. The loop's state lives in the step's record, so a pause
   * picks up where it left off.
   */
  private async runAgentLoop(state: LoadedRun, step: AssistantStep, pending: StepRow | undefined, heartbeat: () => Promise<void>): Promise<void> {
    const { run } = state;
    const actor: Actor = actorOf(run);
    const [role] = await this.db.query<RoleRow>(`select key, name, instructions, connection_id, model, effort from roles where workspace_id = $1 and key = $2`, [
      run.workspace_id,
      step.role,
    ]);
    if (await this.skipIfOptional(run, step, role, pending)) return;
    const saved = (pending?.input as { agent?: AgentState } | null)?.agent;
    const gate = await this.gate(state, step, role);
    const attempt = pending?.attempt ?? (await this.nextAttempt(this.db, run.id, step.key));
    const stepId = pending?.id ?? newId();
    const failEarly = (message: string, code: string | null) =>
      this.db.tx(async (q) => {
        if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
        await this.failStep(q, run, step, stepId, attempt, message, code);
      });
    if (gate?.ask) return void (await this.askRule(state, step, pending, attempt, stepId, gate.message));
    if (gate) return void (await failEarly(gate.message, gate.code));
    if (await this.deferCall(run, step, pending, role!.connection_id!, attempt, stepId)) return;

    const { instance, row: conn } = await this.connections.instance(actor, role!.connection_id!);
    const model = instance.ports.model;
    if (!model) return void (await failEarly(`${conn.name} does not provide models.`, "invalid_request"));
    const listed = await this.connections.runtime.models(conn.id, instance).catch(() => []);
    const pricing = pricingFor(listed, role!.model!);
    const ctx = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) };
    const targets = await this.agentTargets(state, step);
    if (typeof targets === "string") return void (await failEarly(targets, "invalid_request"));
    const native = model.toolCalling === true;
    const tools = targets.map(asModelTool);
    const names = new Set(tools.map((t) => t.name));
    const memoryKey = step.memory ? render(step.memory.key, ctx).trim() : "";

    let st: AgentState;
    if (saved) st = saved;
    else {
      let prompt = render(step.prompt, ctx);
      if (step.output === "json") prompt += step.schema ? shapeNote(step.schema) : "\n\nAnswer with a single JSON object.";
      const history = memoryKey ? await loadMemory(this.db, run.workspace_id, memoryKey) : [];
      st = newAgentState([...history, { role: "user", content: prompt }]);
    }
    const system = [role!.instructions, native ? "" : protocolNote(tools)].filter(Boolean).join("\n") || undefined;
    const nodeLabel = `${role!.name} · ${conn.name} · ${role!.model}`;
    const prompt = [...st.messages].reverse().find((m) => m.role === "user" && !m.toolResults?.length)?.content ?? "";
    const keep = (q: Queryable = this.db) => q.query(`update run_steps set input = coalesce(input, '{}'::jsonb) || $2::jsonb where id = $1`, [stepId, json({ agent: st })]);

    await this.db.tx(async (q) => {
      if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
      await this.updateStep(
        q,
        run,
        stepId,
        `status = 'running', started_at = coalesce(started_at, now()), role_key = $2, connection_id = $3, node_label = $4, input = coalesce(input, '{}'::jsonb) || $5::jsonb`,
        [role!.key, conn.id, nodeLabel, json({ prompt, system: system ?? null, model: role!.model, tools: tools.map((t) => t.name), agent: st })],
      );
      await q.query(`update runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1 and status in ('queued', 'waiting')`, [run.id]);
      await this.emitRun(q, run.id);
    });

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new NodeCallError("timeout", `No answer within ${Math.round(step.timeoutMs / 1000)} s.`, true)), step.timeoutMs);
    };
    const beat = setInterval(() => void heartbeat().catch(() => {}), 60_000);
    let inflight = this.inflight.get(run.id);
    if (!inflight) this.inflight.set(run.id, (inflight = new Set()));
    inflight.add(controller);
    const started = Date.now();
    let held: string | null = null;
    const callBase = (input: CallContext["call"]["input"], usd: number, permissions: string[], key: string): CallContext => ({
      call: {
        callId: stepId,
        runId: run.id,
        parentCallId: run.parent_step_id,
        depth: run.depth,
        nodeId: conn.id,
        input,
        budget: { usd },
        permissions,
        trace: { traceparent: traceparent(run.root_run_id, stepId) },
        idempotencyKey: key,
      },
      signal: controller.signal,
      emit: () => {},
    });

    try {
      // Coming back from a pause: a person allowed a call, or a sub-task finished.
      if (st.waiting) {
        const w = st.waiting;
        st.waiting = undefined;
        const call = st.round?.calls.find((c) => c.id === w.callId);
        if (call && w.kind === "ask") st.allowed.push(call.name);
        if (call && w.kind === "task") {
          const [child] = await this.db.query<{ status: string; output: string | null; error: string | null }>(`select status, output, error from runs where id = $1`, [w.runId]);
          const ok = child?.status === "succeeded";
          st.round!.results.push({ id: call.id, content: ok ? resultText(child!.output ?? "") : `The task ${child?.status ?? "was lost"}${child?.error ? `: ${child.error}` : ""}`, ...(ok ? {} : { isError: true }) });
          st.calls.push({ name: call.name, ok });
        }
      }
      for (;;) {
        if (st.round) {
          for (const call of st.round.calls) {
            if (st.round.results.some((r) => r.id === call.id)) continue;
            const target = targets.find((t) => t.name === call.name);
            if (!target) {
              st.round.results.push({ id: call.id, content: `There is no tool called ${call.name}.`, isError: true });
              continue;
            }
            if (target.kind === "tool" && target.ask && !st.allowed.includes(target.name)) {
              st.waiting = { kind: "ask", callId: call.id };
              await keep();
              const sends = resultText(call.args, 1_500);
              await this.askRule(state, step, { id: stepId } as StepRow, attempt, stepId, `${labelOf(step)} wants to call ${target.connectionName} · ${target.tool} with ${sends}. ${target.askReason}`);
              return;
            }
            if (target.kind === "task") {
              try {
                const childId = await this.db.tx((q) => this.startAgentTask(q, run, step, stepId, target, call.args));
                st.waiting = { kind: "task", callId: call.id, runId: childId };
                await this.db.tx(async (q) => {
                  await keep(q);
                  await this.updateStep(q, run, stepId, `status = 'waiting'`, []);
                  await this.emitRun(q, run.id);
                });
                return;
              } catch (err) {
                if (!(err instanceof UbyssError)) throw err;
                st.round.results.push({ id: call.id, content: err.detail ?? err.message, isError: true });
                st.calls.push({ name: call.name, ok: false, note: (err.detail ?? err.message).slice(0, 200) });
                continue;
              }
            }
            arm();
            try {
              const text = await this.callAgentTool(actor, run, stepId, target, call, (input, perms, key) => callBase(input, 0, perms, key));
              st.round.results.push({ id: call.id, content: resultText(text) });
              st.calls.push({ name: call.name, ok: true });
            } catch (err) {
              if (controller.signal.aborted) throw err;
              const e = toNodeError(err);
              st.round.results.push({ id: call.id, content: e.message, isError: true });
              st.calls.push({ name: call.name, ok: false, note: e.message.slice(0, 200) });
            }
          }
          st.messages.push({ role: "user", content: "", toolResults: st.round.results });
          st.round = undefined;
          await keep();
        }
        if (st.turns >= step.maxTurns) {
          await this.db.tx(async (q) => {
            await keep(q);
            await this.failStep(q, run, step, stepId, attempt, `Stopped after ${step.maxTurns} turns without an answer. Raise its turns, or give it clearer instructions.`, "invalid_request", false, Date.now() - started);
          });
          return;
        }

        const chars = JSON.stringify(st.messages).length + (system?.length ?? 0) + JSON.stringify(tools).length;
        const reserveUsd = upperBound(pricing, chars, step.maxTokens);
        held = await this.db.tx((q) => reserve(q, { orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId, connectionId: conn.id, amountUsd: reserveUsd }));
        const key = `${run.id}:${step.key}:${attempt}:${st.turns}`;
        arm();
        const result = await model.generate(
          {
            model: role!.model!,
            ...(system ? { system } : {}),
            messages: native ? [...st.messages] : asPlainMessages(st.messages),
            maxTokens: step.maxTokens,
            ...(role!.effort ? { effort: role!.effort as Effort } : {}),
            ...(native && tools.length ? { tools } : {}),
            responseFormat: step.output === "json" && !tools.length ? "json" : "text",
          },
          callBase({ text: prompt }, reserveUsd, [`call:node:${conn.id}`], key),
        );
        const cost = costOf(pricing, result.usage);
        const costSource = result.usageSource === "estimated" ? "estimated" : "metered";
        const reservation = held;
        await this.db.tx(async (q) => {
          await settle(q, reservation, cost);
          await q.query(
            `insert into usage_ledger (id, org_id, workspace_id, run_id, step_id, connection_id, role_key, module_id, model, tokens_in, tokens_out, cost_usd, cost_source, reservation_id)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
            [newId(), run.org_id, run.workspace_id, run.id, stepId, conn.id, role!.key, conn.moduleId, result.model, result.usage.inputTokens, result.usage.outputTokens, cost, costSource, reservation],
          );
          await q.query(`update runs set cost_usd = cost_usd + $2, call_count = call_count + 1 where id = $1`, [run.id, cost]);
          await q.query(
            `update run_steps set cost_usd = coalesce(cost_usd, 0) + $2, tokens_in = coalesce(tokens_in, 0) + $3, tokens_out = coalesce(tokens_out, 0) + $4, cost_source = $5 where id = $1`,
            [stepId, cost, result.usage.inputTokens, result.usage.outputTokens, costSource],
          );
        });
        held = null;
        st.turns++;
        st.costUsd += cost;
        st.tokensIn += result.usage.inputTokens;
        st.tokensOut += result.usage.outputTokens;

        const calls = (native ? (result.toolCalls ?? []) : readProtocolCalls(result.text, names, st.turns)).slice(0, 10);
        if (calls.length && tools.length) {
          st.messages.push({ role: "assistant", content: native ? result.text : "", toolCalls: calls });
          st.round = { calls, results: [] };
          await keep();
          continue;
        }

        let answer = result.text.trim();
        if (step.output === "json") {
          const parsed = readJson(answer);
          const errors = parsed === undefined ? ["It is not valid JSON."] : step.schema ? shapeErrors(step.schema, parsed) : [];
          if (errors.length) {
            // One answer that does not fit goes back once, with the reasons.
            if (!st.fixed && st.turns < step.maxTurns) {
              st.fixed = true;
              st.messages.push({ role: "assistant", content: answer }, { role: "user", content: `Your answer did not fit the shape:\n${errors.map((e) => `- ${e}`).join("\n")}\n\nAnswer again with only the JSON, fixing those.` });
              await keep();
              continue;
            }
            await this.db.tx(async (q) => {
              await keep(q);
              await this.failStep(q, run, step, stepId, attempt, `The answer did not fit its shape: ${errors.join("; ")}`, "invalid_request", true, Date.now() - started);
            });
            return;
          }
          answer = JSON.stringify(parsed, null, 2);
        }
        st.messages.push({ role: "assistant", content: answer });
        await this.db.tx(async (q) => {
          const [live] = await q.query<{ status: string }>(`select status from runs where id = $1 for update`, [run.id]);
          if (live?.status === "cancelled") return;
          if (memoryKey) await saveMemory(q, run.workspace_id, memoryKey, st.messages, step.memory!.window);
          // The trace keeps the calls made, not the whole conversation.
          const kept: Partial<AgentState> = { turns: st.turns, calls: st.calls, costUsd: st.costUsd };
          await this.updateStep(q, run, stepId, `status = 'succeeded', output = $2, latency_ms = $3, finished_at = now(), input = (coalesce(input, '{}'::jsonb) - 'agent') || $4::jsonb`, [
            answer,
            Date.now() - started,
            json({ agent: kept }),
          ]);
          await this.emitRun(q, run.id);
        });
        return;
      }
    } catch (err) {
      const reason = controller.signal.aborted && controller.signal.reason instanceof NodeCallError ? controller.signal.reason : err;
      const nodeError = toNodeError(reason);
      await this.db.tx(async (q) => {
        if (held) await release(q, held);
        await q.query(`update runs set call_count = call_count + 1 where id = $1`, [run.id]);
        await keep(q);
        const [live] = await q.query<{ status: string }>(`select status from runs where id = $1`, [run.id]);
        if (live?.status === "cancelled") return;
        await this.failStep(q, run, step, stepId, attempt, nodeError.message, nodeError.code, nodeError.retryable, Date.now() - started);
      });
    } finally {
      clearTimeout(timer);
      clearInterval(beat);
      inflight.delete(controller);
      if (inflight.size === 0) this.inflight.delete(run.id);
    }
  }

  /**
   * A vector store step (MVP item 38): add text, files or pages to a collection, search it, or delete from it. The
   * embedding call is held, paid and written to the ledger like any model call.
   */
  private async runVectorStep(state: LoadedRun, step: VectorStep, pending: StepRow | undefined, heartbeat: () => Promise<void>): Promise<void> {
    const { run } = state;
    const actor: Actor = actorOf(run);
    const [role] = await this.db.query<RoleRow>(`select key, name, instructions, connection_id, model, effort from roles where workspace_id = $1 and key = $2`, [
      run.workspace_id,
      step.role,
    ]);
    if (await this.skipIfOptional(run, step, role, pending)) return;
    const gate = await this.gate(state, step, role);
    const attempt = pending?.attempt ?? (await this.nextAttempt(this.db, run.id, step.key));
    const stepId = pending?.id ?? newId();
    const failEarly = (message: string, code: string | null) =>
      this.db.tx(async (q) => {
        if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
        await this.failStep(q, run, step, stepId, attempt, message, code);
      });
    if (gate?.ask) return void (await this.askRule(state, step, pending, attempt, stepId, gate.message));
    if (gate) return void (await failEarly(gate.message, gate.code));
    if (!(await hasVectors(this.db))) return void (await failEarly("This server's Postgres has no pgvector, so vector steps cannot run. Use the pgvector/pgvector image, or install the extension.", "invalid_request"));

    const ctx = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) };
    const at = { workspaceId: run.workspace_id, collection: step.collection, model: step.model };
    const doc = render(step.doc, ctx).trim().slice(0, 500);
    const finish = (output: string, extra: Record<string, unknown>) =>
      this.db.tx(async (q) => {
        if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
        await this.updateStep(q, run, stepId, `status = 'succeeded', output = $2, started_at = coalesce(started_at, now()), finished_at = now(), role_key = $3, input = coalesce(input, '{}'::jsonb) || $4::jsonb`, [
          output,
          role!.key,
          json({ collection: step.collection, operation: step.operation, ...extra }),
        ]);
        await this.emitRun(q, run.id);
      });
    if (step.operation === "delete") {
      const removed = await this.db.tx((q) => deleteChunks(q, { ...at, doc }));
      return void (await finish(JSON.stringify({ removed, doc: doc || null }), { doc }));
    }

    // What to turn into vectors: chunks of the sources (add), or the query (search).
    let chunks: { text: string; meta: Record<string, unknown> }[] = [];
    if (step.operation === "add") {
      const raw = render(step.source, ctx);
      const docs: { name: string; text: string }[] = [];
      if (step.from === "text") docs.push({ name: doc || "text", text: raw });
      else if (step.from === "files") {
        const files = await readFileInputs(this.db, run.org_id, [raw]);
        if (typeof files === "string") return void (await failEarly(files, "invalid_request"));
        for (const f of files) {
          const text = await fileText(f.name, f.mimeType, Buffer.from(f.data, "base64")).catch(() => null);
          if (text === null) return void (await failEarly(`${f.name} is not a file text can be read from. Use PDF, text, Markdown, CSV, JSON or HTML.`, "invalid_request"));
          docs.push({ name: f.name, text });
        }
      } else {
        const links = raw.split(/\s+/).filter((l) => /^https?:\/\//i.test(l)).slice(0, 20);
        for (const link of links) {
          try {
            const page = await fetchPublic(link, { maxBytes: 5_000_000, timeoutMs: 20_000 });
            docs.push({ name: page.url, text: page.type.includes("html") ? htmlText(page.text) : page.text });
          } catch (err) {
            return void (await failEarly(`Could not read ${link}: ${err instanceof UbyssError ? (err.detail ?? err.message) : String(err)}`, "unavailable"));
          }
        }
      }
      chunks = docs.flatMap((d) => splitText(d.text, step.chunkSize, Math.min(step.overlap, step.chunkSize - 1)).map((text, i) => ({ text, meta: { source: d.name, part: i + 1 } })));
      if (!chunks.length) return void (await finish(JSON.stringify({ added: 0, doc: doc || null }), { doc, added: 0 }));
      if (chunks.length > 2_000) return void (await failEarly(`That makes ${chunks.length} chunks, more than the 2,000 one step adds. Split the source, or raise the chunk size.`, "invalid_request"));
    }
    const query = step.operation === "search" ? render(step.query, ctx).trim() : "";
    if (step.operation === "search" && !query) return void (await finish(step.format === "json" ? "[]" : "", { query }));

    if (await this.deferCall(run, step, pending, role!.connection_id!, attempt, stepId)) return;
    const { instance, row: conn } = await this.connections.instance(actor, role!.connection_id!);
    const embed = instance.ports.model?.embed;
    if (!embed) return void (await failEarly(`${conn.name} makes no vectors. Fill ${role!.name} with a connection that has embedding models, such as an OpenAI key or Ollama.`, "invalid_request"));
    const listed = await this.connections.runtime.models(conn.id, instance).catch(() => []);
    const pricing = pricingFor(listed, step.model);
    const texts = step.operation === "add" ? chunks.map((c) => c.text) : [query];
    const chars = texts.reduce((n, t) => n + t.length, 0);
    const reserveUsd = upperBound(pricing, chars, 0);
    await this.db.tx(async (q) => {
      if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
      await this.updateStep(q, run, stepId, `status = 'running', started_at = now(), role_key = $2, connection_id = $3, node_label = $4`, [role!.key, conn.id, `${role!.name} · ${conn.name} · ${step.model}`]);
      await q.query(`update runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1 and status in ('queued', 'waiting')`, [run.id]);
      await this.emitRun(q, run.id);
    });
    let reservationId: string;
    try {
      reservationId = await this.db.tx((q) => reserve(q, { orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId, connectionId: conn.id, amountUsd: reserveUsd }));
    } catch (err) {
      const e = toNodeError(err);
      return void (await this.db.tx((q) => this.failStep(q, run, step, stepId, attempt, e.message, e.code)));
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new NodeCallError("timeout", `No answer within ${Math.round(step.timeoutMs / 1000)} s.`, true)), step.timeoutMs);
    const beat = setInterval(() => void heartbeat().catch(() => {}), 60_000);
    let inflight = this.inflight.get(run.id);
    if (!inflight) this.inflight.set(run.id, (inflight = new Set()));
    inflight.add(controller);
    const started = Date.now();
    try {
      // In batches of 64, the size most providers take in one request.
      const vectors: number[][] = [];
      let tokens = 0;
      let model = step.model;
      for (let i = 0; i < texts.length; i += 64) {
        const batch = texts.slice(i, i + 64);
        const got = await embed(
          { model: step.model, input: batch },
          {
            call: {
              callId: stepId,
              runId: run.id,
              parentCallId: run.parent_step_id,
              depth: run.depth,
              nodeId: conn.id,
              input: { text: batch[0] ?? "" },
              budget: { usd: reserveUsd },
              permissions: [`call:node:${conn.id}`],
              trace: { traceparent: traceparent(run.root_run_id, stepId) },
              idempotencyKey: `${run.id}:${step.key}:${attempt}:${i}`,
            },
            signal: controller.signal,
            emit: () => {},
          },
        );
        if (got.vectors.length !== batch.length) throw new NodeCallError("internal", `${conn.name} returned ${got.vectors.length} vectors for ${batch.length} texts.`, false);
        vectors.push(...got.vectors);
        tokens += got.usage.inputTokens;
        model = got.model || model;
      }
      const dims = new Set(vectors.map((v) => v.length));
      if (dims.size !== 1 || !vectors[0]?.length || vectors[0].length > 16_000) throw new NodeCallError("internal", `${conn.name} returned vectors of different or impossible sizes.`, false);
      const cost = costOf(pricing, { inputTokens: tokens, outputTokens: 0 });
      let output = "";
      let extra: Record<string, unknown> = {};
      await this.db.tx(async (q) => {
        const [live] = await q.query<{ status: string }>(`select status from runs where id = $1 for update`, [run.id]);
        if (live?.status === "cancelled") return;
        if (step.operation === "add") {
          const name = doc || chunks.map((c) => String(c.meta.source)).find(Boolean) || "text";
          await addChunks(q, { ...at, doc: name }, chunks.map((c, i) => ({ text: c.text, meta: c.meta, vector: vectors[i]! })), newId);
          output = JSON.stringify({ added: chunks.length, doc: name, collection: step.collection });
          extra = { doc: name, added: chunks.length, dims: vectors[0]!.length };
        } else {
          const found = (await searchChunks(q, at, vectors[0]!, step.limit)).filter((p) => step.minScore === undefined || p.score >= step.minScore);
          output =
            step.format === "json"
              ? JSON.stringify(found.map((p) => ({ text: p.text, doc: p.doc, score: Math.round(p.score * 1000) / 1000 })))
              : found.map((p, i) => `[${i + 1}] ${p.doc}\n${p.text.trim()}`).join("\n\n");
          extra = { query, found: found.length };
        }
        await settle(q, reservationId, cost);
        await q.query(
          `insert into usage_ledger (id, org_id, workspace_id, run_id, step_id, connection_id, role_key, module_id, model, tokens_in, tokens_out, cost_usd, cost_source, reservation_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $11, 'metered', $12)`,
          [newId(), run.org_id, run.workspace_id, run.id, stepId, conn.id, role!.key, conn.moduleId, model, tokens, cost, reservationId],
        );
        await q.query(`update runs set cost_usd = cost_usd + $2, call_count = call_count + 1 where id = $1`, [run.id, cost]);
        await this.updateStep(
          q,
          run,
          stepId,
          `status = 'succeeded', output = $2, tokens_in = $3, tokens_out = 0, cost_usd = $4, cost_source = 'metered', latency_ms = $5, finished_at = now(), input = coalesce(input, '{}'::jsonb) || $6::jsonb`,
          [output, tokens, cost, Date.now() - started, json({ collection: step.collection, operation: step.operation, model, ...extra })],
        );
        await this.emitRun(q, run.id);
      });
    } catch (err) {
      const reason = controller.signal.aborted && controller.signal.reason instanceof NodeCallError ? controller.signal.reason : err;
      const nodeError = toNodeError(reason);
      await this.db.tx(async (q) => {
        await release(q, reservationId);
        await q.query(`update runs set call_count = call_count + 1 where id = $1`, [run.id]);
        const [live] = await q.query<{ status: string }>(`select status from runs where id = $1`, [run.id]);
        if (live?.status === "cancelled") return;
        await this.failStep(q, run, step, stepId, attempt, nodeError.message, nodeError.code, nodeError.retryable, Date.now() - started);
      });
    } finally {
      clearTimeout(timeout);
      clearInterval(beat);
      inflight.delete(controller);
      if (inflight.size === 0) this.inflight.delete(run.id);
    }
  }

  /** The tools a built-in agent is offered, with what the rules say about each. A string says what is wrong. */
  private async agentTargets(state: LoadedRun, step: AssistantStep): Promise<AgentTarget[] | string> {
    const { run } = state;
    const actor = actorOf(run);
    const { org, workspace } = await this.policies.sourcesFor(this.db, run.org_id, run.workspace_id);
    const inherited = new Map<string, PolicyRule[]>();
    for (const rule of run.inherited?.rules ?? []) inherited.set(rule.source, [...(inherited.get(rule.source) ?? []), rule]);
    const sources = [org, ...inherited.values(), workspace];
    const taken = new Set<string>();
    const out: AgentTarget[] = [];
    for (const ref of step.tools) {
      if ("taskType" in ref) {
        const [tt] = await this.db.query<{ key: string; name: string; description: string | null; input_fields: InputField[] }>(
          `select key, name, description, input_fields from task_types where workspace_id = $1 and key = $2 and archived_at is null`,
          [run.workspace_id, ref.taskType],
        );
        if (!tt) return `${labelOf(step)} offers task type "${ref.taskType}", which this workspace does not have.`;
        const fields = tt.input_fields.filter((f) => f.type !== "file");
        out.push({
          kind: "task",
          name: toolName(`task_${tt.key}`, taken),
          taskType: tt.key,
          taskTypeName: tt.name,
          description: ref.description || tt.description || `Runs the task type ${tt.name} and returns its result.`,
          schema: {
            type: "object",
            properties: Object.fromEntries(fields.map((f) => [f.key, { type: "string", description: f.label }])),
            required: fields.filter((f) => f.required).map((f) => f.key),
          },
        });
        continue;
      }
      const [r] = await this.db.query<{ name: string; connection_id: string | null }>(`select name, connection_id from roles where workspace_id = $1 and key = $2`, [run.workspace_id, ref.role]);
      if (!r) return `${labelOf(step)} offers the tools of role "${ref.role}", which this workspace does not have.`;
      if (!r.connection_id) return `${r.name} has no node, so ${labelOf(step)} has no tools from it. Choose a connection in Team.`;
      const { instance, row: tc } = await this.connections.instance(actor, r.connection_id);
      if (!instance.ports.tool) return `${tc.name} gives no tools, so ${labelOf(step)} cannot use it.`;
      const listed = await this.connections.runtime.tools(tc.id, instance);
      const picked = ref.tool === "*" ? listed : listed.filter((t) => t.name === ref.tool);
      if (!picked.length) return `${tc.name} has no tool "${ref.tool}".`;
      for (const t of picked.slice(0, 40)) {
        const decision = decide(sources, { connectionId: tc.id, connectionName: tc.name, tool: t.name, sensitive: t.sensitive === true, approvedBefore: false });
        if (!decision.allowed && decision.effect !== "ask") continue;
        out.push({
          kind: "tool",
          name: toolName(ref.tool === "*" && picked.length > 1 ? `${tc.name}_${t.name}` : t.name, taken),
          connectionId: tc.id,
          connectionName: tc.name,
          tool: t.name,
          ask: !decision.allowed,
          askReason: decision.reason,
          schema: (t.inputSchema as Record<string, unknown> | undefined) ?? { type: "object", properties: {} },
          description: t.description ?? "",
        });
      }
    }
    return out.slice(0, 64);
  }

  /** One tool call from a built-in agent, its result as text. */
  private async callAgentTool(
    actor: Actor,
    run: RunRow,
    stepId: string,
    target: Extract<AgentTarget, { kind: "tool" }>,
    call: ModelToolCall,
    ctxFor: (input: CallContext["call"]["input"], permissions: string[], key: string) => CallContext,
  ): Promise<string> {
    const { instance } = await this.connections.instance(actor, target.connectionId);
    const fitted = fitToolArgs(call.args, target.schema);
    if (fitted.missing.length) throw new NodeCallError("invalid_request", missingInputsText(`${target.connectionName}'s ${target.tool}`, fitted.missing), false);
    const ctx = ctxFor({ data: fitted.args }, [`call:node:${target.connectionId}`, `call:tool:${target.connectionId}:${target.tool}`], `${run.id}:${stepId}:${call.id}`);
    const result = await instance.ports.tool!.call(target.tool, fitted.args, ctx);
    const data = result.data as { text?: string } | string | null;
    return typeof data === "string" ? data : typeof data?.text === "string" && data.text ? data.text : JSON.stringify(data ?? null);
  }

  /** A task type a built-in agent called, started as a sub-task of its step. Returns the sub-task's id. */
  private async startAgentTask(q: Queryable, run: RunRow, step: AssistantStep, stepId: string, target: Extract<AgentTarget, { kind: "task" }>, args: Record<string, unknown>): Promise<string> {
    // The model's values are data: braces are broken up so they are never read as templates.
    const inputs = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, (typeof v === "string" ? v : JSON.stringify(v)).replace(/\{\{/g, "{ {")]));
    const call: WorkspaceStep = { key: step.key, kind: "workspace", workspace: "self", taskType: target.taskType, inputs, optional: false, timeoutMs: 24 * 3_600_000 };
    const resolved = await this.callTarget(q, run.org_id, run.workspace_id, call);
    if (typeof resolved === "string") throw invalid([resolved]);
    const [n] = await q.query<{ n: string }>(`select count(*) as n from runs where parent_step_id = $1`, [stepId]);
    await this.startChild(q, run, call, stepId, resolved, { input: {}, steps: {} }, num(n?.n) + 1, undefined, undefined, 1);
    const [child] = await q.query<{ id: string }>(`select id from runs where parent_step_id = $1 order by created_at desc limit 1`, [stepId]);
    return child!.id;
  }

  /** An optional step whose role has no node is skipped; later steps see an empty output. */
  private async skipIfOptional(run: RunRow, step: CallStep, role: RoleRow | undefined, pending: StepRow | undefined): Promise<boolean> {
    if (!step.optional || (role?.connection_id && role.model)) return false;
    await this.db.tx(async (q) => {
      const attempt = pending?.attempt ?? (await this.nextAttempt(q, run.id, step.key));
      const id = pending?.id ?? (await this.insertStep(q, run, step, attempt, { status: "pending" }));
      await this.updateStep(q, run, id, `status = 'skipped', output = '', error = $2, finished_at = now()`, [`Skipped: ${role?.name ?? step.role} has no node.`]);
    });
    return true;
  }

  /** A tool step calls one tool of the Tool-port node filling the role (WF-001, MOD-004). */
  /**
   * A tool call or a knowledge lookup: one request to a node that answers at
   * once. Both are priced per call unless the node reports what it cost.
   */
  private async runToolStep(state: LoadedRun, step: ToolStep | LookupStep, pending: StepRow | undefined, heartbeat: () => Promise<void>): Promise<void> {
    const { run } = state;
    const actor: Actor = actorOf(run);
    const [role] = await this.db.query<RoleRow>(`select key, name, instructions, connection_id, model, effort from roles where workspace_id = $1 and key = $2`, [
      run.workspace_id,
      step.role,
    ]);
    if (await this.skipIfOptional(run, step, role, pending)) return;
    const gate = await this.gate(state, step, role);
    const attempt = pending?.attempt ?? (await this.nextAttempt(this.db, run.id, step.key));
    const stepId = pending?.id ?? newId();
    const failEarly = (message: string, code: string | null) =>
      this.db.tx(async (q) => {
        if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
        await this.failStep(q, run, step, stepId, attempt, message, code);
      });
    if (gate?.ask) return void (await this.askRule(state, step, pending, attempt, stepId, gate.message));
    if (gate) return void (await failEarly(gate.message, gate.code));
    if (await this.deferCall(run, step, pending, role!.connection_id!, attempt, stepId)) return;

    const { instance, row: conn } = await this.connections.instance(actor, role!.connection_id!);
    const lookup = step.kind === "lookup";
    const tools = instance.ports.tool;
    const knowledge = instance.ports.knowledge;
    if (lookup ? !knowledge : !tools) return void (await failEarly(`${conn.name} does not provide ${lookup ? "knowledge" : "tools"}.`, "invalid_request"));
    const toolName = role!.model!;
    const outputs = this.stepOutputs(state.rows, state.links);
    // A lookup's node is one source, or "*" for every source of the connection.
    let args: Record<string, unknown> = step.kind === "lookup"
      ? { query: render(step.query, { input: run.brief, vars: state.vars, steps: outputs, ...this.loopVars(state, step.key) }).trim(), limit: step.limit, ...(toolName === "*" ? {} : { sources: [toolName] }) }
      : Object.fromEntries(Object.entries(step.args).map(([k, v]) => [k, render(v, { input: run.brief, vars: state.vars, steps: outputs, ...this.loopVars(state, step.key) })]));
    // Arguments written for one tool often name the same field differently: map a single value onto
    // the tool's only required text parameter.
    const info = lookup ? undefined : (await this.connections.runtime.tools(conn.id, instance).catch(() => [])).find((t) => t.name === toolName);
    // Nothing to look for (an empty brief field, say): pass on nothing, without a call.
    if (lookup && !args.query) {
      return void (await this.db.tx(async (q) => {
        if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
        await this.updateStep(q, run, stepId, `status = 'succeeded', output = '', started_at = now(), finished_at = now(), role_key = $2, connection_id = $3`, [role!.key, conn.id]);
        await this.emitRun(q, run.id);
      }));
    }
    // Arguments that take files (MVP item 6): filled here, in the form the tool's schema asks for, so no model
    // copies base64. The step's record keeps only the file names.
    const fileNotes: Record<string, string> = {};
    if (step.kind === "tool" && step.files) {
      const props = ((info?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {}) as Record<string, unknown>;
      for (const [name, template] of Object.entries(step.files)) {
        const got = await readFileInputs(this.db, run.org_id, [render(template, { input: run.brief, vars: state.vars, steps: outputs, ...this.loopVars(state, step.key) })]);
        if (typeof got === "string") return void (await failEarly(got, "invalid_request"));
        if (!got.length) continue;
        args[name] = shapeFiles(got, props[name]);
        fileNotes[name] = fileNote(got);
      }
    }
    // Fit the arguments to the tool's own inputs (query → question, say). A required input that is still
    // missing fails the step now, saying what to add, instead of a call the tool would refuse.
    if (info && !lookup) {
      const fitted = fitToolArgs(args, info.inputSchema);
      if (fitted.missing.length) {
        return void (await failEarly(
          `${missingInputsText(`${conn.name}'s ${toolName}`, fitted.missing)} Open the workflow, select ${labelOf(step)} and fill ${fitted.missing.length === 1 ? "it" : "them"} in, or give ${role!.name} a tool that fits.`,
          "invalid_request",
        ));
      }
      args = fitted.args;
    }

    const http = step.kind === "tool" ? step.http : undefined;
    const prior: unknown[] = http && pending?.output ? JSON.parse(pending.output) : [];
    let parts = 1;
    const write = !!http && http.method !== "GET";
    if (http) {
      if (conn.moduleId !== "ubyss/http-api" || toolName !== "request")
        return void await failEarly("Choose the HTTP API request tool.", "invalid_request");
      args.method = http.method;
      args.response = http.response;
      args.encoding = http.encoding;
      try {
        if (args.query && typeof args.query === "string") args.query = JSON.parse(args.query);
        if (args.query && (typeof args.query !== "object" || Array.isArray(args.query))) throw Error();
        if (write && typeof args.body === "string" && args.body) args.body = JSON.parse(args.body);
        if (write && http.encoding === "form" && (!args.body || typeof args.body !== "object" || Array.isArray(args.body))) throw Error();
        if (!write) {
          parts = http.pages;
          if (parts > 1) args.query = { ...args.query as object, [http.pageKey]: prior.length + 1 };
        } else if (http.batchSize) {
          if (http.encoding !== "json" || !Array.isArray(args.body) || !args.body.length) throw Error();
          parts = Math.ceil(args.body.length / http.batchSize);
          if (parts > 50) throw Error();
          args.body = args.body.slice(prior.length * http.batchSize, (prior.length + 1) * http.batchSize);
        }
        if (parts > 1 && http.response === "file") throw Error();
      } catch {
        return void await failEarly("Check the HTTP JSON arguments. Use up to 50 batches and a single request for file responses.", "invalid_request");
      }
    }
    const keptArgs = Object.keys(fileNotes).length ? { ...args, ...fileNotes } : args;
    const stepInput = lookup ? { lookup: toolName, args } : { tool: toolName, args: keptArgs };
    const repeated = await this.repeated(run, conn.id, stepInput);
    if (repeated) return void (await failEarly(repeated, "loop_detected"));
    const price = step.pricePerCallUsd ?? (Number(conn.config.pricePerCallUsd ?? 0) || 0);
    const nodeLabel = `${role!.name} · ${conn.name} · ${toolName === "*" ? "all sources" : toolName}`;
    const idempotencyKey = http ? stepId + "-" + prior.length : `${run.id}:${step.key}:${attempt}`;
    await this.db.tx(async (q) => {
      if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
      await this.updateStep(
        q,
        run,
        stepId,
        `status = 'running', started_at = now(), role_key = $2, connection_id = $3, node_label = $4, input = $5::jsonb, idempotency_key = $6`,
        [role!.key, conn.id, nodeLabel, json(stepInput), idempotencyKey],
      );
      await q.query(`update runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1 and status in ('queued', 'waiting')`, [run.id]);
      if (write) await q.query("insert into http_outbox(step_id,part,state) values($1,$2,'queued') on conflict do nothing", [stepId, prior.length]);
      await this.emitRun(q, run.id);
    });

    let reservationId: string;
    try {
      reservationId = await this.db.tx((q) =>
        reserve(q, { orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId, connectionId: conn.id, amountUsd: price }),
      );
    } catch (err) {
      const e = toNodeError(err);
      return void (await this.db.tx((q) => this.failStep(q, run, step, stepId, attempt, e.message, e.code)));
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new NodeCallError("timeout", `No answer within ${Math.round(step.timeoutMs / 1000)} s.`, true)), step.timeoutMs);
    const beat = setInterval(() => void heartbeat().catch(() => {}), 60_000);
    let calls = this.inflight.get(run.id);
    if (!calls) this.inflight.set(run.id, (calls = new Set()));
    calls.add(controller);
    const started = Date.now();
    try {
      const callCtx: CallContext = {
        call: {
          callId: stepId,
          runId: run.id,
          // The workspace step that started this task, so calls chain across the nest.
            parentCallId: run.parent_step_id,
          depth: run.depth,
          nodeId: conn.id,
          input: { data: args },
          budget: { usd: price },
          permissions: lookup ? [`call:node:${conn.id}`] : [`call:node:${conn.id}`, `call:tool:${conn.id}:${toolName}`],
          trace: { traceparent: traceparent(run.root_run_id, stepId) },
          idempotencyKey,
        },
        signal: controller.signal,
        emit: () => {},
      };
      let text: string;
      let downloads: import("@ubyss/contract").MediaFile[] | undefined;
      let reported: ReportedUsage | undefined;
      if (lookup) {
        const found = await knowledge!.search(args as unknown as KnowledgeSearchRequest, callCtx);
        text = formatPassages((found.passages ?? []).slice(0, step.limit));
        reported = found.usage;
      } else {
        // A write is noted first: its echo can come back before the call returns.
        if (info?.sensitive) await noteWrite(this.db, { orgId: run.org_id, runId: run.id, stepId, target: `${conn.name} · ${toolName}`, payload: args }).catch(() => {});
        if (write) {
          const [claim] = await this.db.query("update http_outbox set state='sending' where step_id=$1 and part=$2 and state='queued' returning step_id", [stepId, prior.length]);
          if (!claim) throw new NodeCallError("invalid_request", "This request may already have been sent. Check the destination.", false);
        }
        const result = await tools!.call(toolName, args, callCtx);
        const data = result.data as { text?: string } | string | null;
        if (http) {
          downloads = result.files;
          text = parts > 1 ? JSON.stringify([...prior, data]) : http.response === "text" ? String(data) : JSON.stringify(data);
          if (text.length > 1048576) throw new NodeCallError("invalid_request", "Combined HTTP output is too large.", false);
        } else text = typeof data === "string" ? data : typeof data?.text === "string" && data.text ? data.text : JSON.stringify(data ?? null);
      }
      // A node that says what the call cost is believed; otherwise the per-call price the user set applies (COST-004, COST-006).
      const knownCost = typeof reported?.costUsd === "number";
      const cost = knownCost ? Math.max(0, reported!.costUsd!) : price;
      const costSource = knownCost ? "reported" : "estimated";
      const staged=await stageOutputs(this.db,this.plans,run,downloads);
      await this.db.tx(async (q) => {
        const [live] = await q.query<{ status: string }>(`select status from runs where id = $1 for update`, [run.id]);
        if (live?.status === "cancelled") return;
        await this.updateStep(
          q,
          run,
          stepId,
          `status = 'succeeded', output = $2, cost_usd = coalesce(cost_usd,0) + $3, cost_source = $5, latency_ms = $4, tokens_in = $6, tokens_out = $7, finished_at = now()`,
          [text, cost, Date.now() - started, costSource, Math.round(reported?.inputTokens ?? 0), Math.round(reported?.outputTokens ?? 0)],
        );
        if (write) await q.query("update http_outbox set state='sent' where step_id=$1 and part=$2", [stepId, prior.length]);
        if (downloads?.length) {
          const refs = await saveFiles(q, { plans: this.plans, orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId, stepKey: step.key }, downloads,staged);
          await q.query("update run_steps set files=$2::jsonb where id=$1", [stepId, json(refs)]);
        }
        if (http && prior.length + 1 < parts) {
          await this.updateStep(q, run, stepId, "status='pending', finished_at=null, retry_at=$2", [new Date(Date.now() + http.pauseMs)]);
        }
        await settle(q, reservationId, cost);
        await q.query(
          `insert into usage_ledger (id, org_id, workspace_id, run_id, step_id, connection_id, role_key, module_id, model, cost_usd, cost_source, reservation_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $12, $11)`,
          [newId(), run.org_id, run.workspace_id, run.id, stepId, conn.id, role!.key, conn.moduleId, toolName, cost, reservationId, costSource],
        );
        await q.query(`update runs set cost_usd = cost_usd + $2, call_count = call_count + 1 where id = $1`, [run.id, cost]);
        await this.emitRun(q, run.id);
      });
    } catch (err) {
      const reason = controller.signal.aborted && controller.signal.reason instanceof NodeCallError ? controller.signal.reason : err;
      const e = toNodeError(reason);
      await this.db.tx(async (q) => {
        await release(q, reservationId);
        await q.query(`update runs set call_count = call_count + 1 where id = $1`, [run.id]);
        const [live] = await q.query<{ status: string }>(`select status from runs where id = $1`, [run.id]);
        if (live?.status === "cancelled") return;
        await this.failStep(q, run, step, stepId, attempt, e.message, e.code, write ? false : e.retryable, Date.now() - started);
      });
    } finally {
      clearTimeout(timeout);
      clearInterval(beat);
      calls.delete(controller);
      if (calls.size === 0) this.inflight.delete(run.id);
    }
  }

// ------------------------------------------------------------------ gateway

  /** The live agent step a gateway key belongs to, or a 401 that says why not. */
  private async gatewayStep(token: string): Promise<{ state: LoadedRun; row: StepRow; step: Step }> {
    const denied = (detail: string) => new UbyssError(401, "Gateway key not accepted", detail);
    if (!token.startsWith("cgw_")) throw denied("Send the key this step was given, as Authorization: Bearer cgw_….");
    const [key] = await this.db.query<{ run_id: string; step_id: string; expired: boolean }>(
      `select run_id, step_id, expires_at <= now() as expired from gateway_keys where token_hash = $1`,
      [hashToken(token)],
    );
    if (!key) throw denied("This key is not known.");
    if (key.expired) throw denied("This key has expired with its step's time limit.");
    const state = await this.load(key.run_id);
    const row = state?.rows.find((r) => r.id === key.step_id);
    if (!state || !row || TERMINAL.has(state.run.status) || (row.status !== "running" && row.status !== "waiting")) {
      throw denied("The step this key was given to has finished, so the key no longer works.");
    }
    const step = state.def.steps.find((s) => s.key === row.step_key);
    if (!step) throw denied("The step this key was given to is no longer in the task.");
    return { state, row, step };
  }

  /** What the agent may see of its task: the brief, finished outputs, money left, and the roles it may call. */
  async gatewayContext(token: string): Promise<GatewayContextDto> {
    const { state, row } = await this.gatewayStep(token);
    const { run } = state;
    const [money] = await this.db.query<{ cost: string; held: string }>(
      `select r.cost_usd as cost, coalesce((select sum(reserved_usd) from budget_reservations b where b.run_id = r.id and b.status = 'held'), 0) as held from runs r where r.id = $1`,
      [run.id],
    );
    const roles = await this.db.query<{ key: string; name: string; port: string; model: string | null; connection_id: string | null; description: string }>(
      `select key, name, port, model, connection_id, description from roles where workspace_id = $1 and port in ('tool@1', 'knowledge@1') order by name`,
      [run.workspace_id],
    );
    const outputs: Record<string, string> = {};
    for (const [key, r] of this.current(state.rows)) if (r.status === "succeeded" && !key.includes("~") && r.output) outputs[key] = r.output;
    const limit = num(run.budget_usd);
    return {
      task: { id: run.id, title: run.title, brief: run.brief },
      step: row.step_key,
      outputs,
      budget: { limitUsd: limit, spentUsd: num(money?.cost), leftUsd: Math.max(0, limit - num(money?.cost) - num(money?.held)) },
      roles: roles
        .filter((r) => r.connection_id && r.model)
        .map((r) => ({ key: r.key, name: r.name, port: r.port as "tool@1" | "knowledge@1", node: r.model!, description: r.description })),
    };
  }

  /**
   * An agent uses one of its task's tool or knowledge roles. The call is a
   * child of the agent's step: the same rules decide it (with what the
   * workspaces above handed down), the same task pays for it, the loop guards
   * apply, and it is recorded as its own step under the agent's in the trace.
   */
  async gatewayCall(token: string, input: { role: string; query?: string; limit?: number; args?: Record<string, unknown> }): Promise<GatewayCallDto> {
    const { state, row: agentRow, step: agentStep } = await this.gatewayStep(token);
    const { run } = state;
    const [role] = await this.db.query<RoleRow & { port: string }>(`select key, name, instructions, connection_id, model, effort, port from roles where workspace_id = $1 and key = $2`, [
      run.workspace_id,
      input.role,
    ]);
    if (!role) throw invalid([`This workspace has no role "${input.role}".`]);
    if (role.port !== "tool@1" && role.port !== "knowledge@1") throw invalid([`${role.name} is not a tool or a knowledge source, so an agent cannot call it.`]);
    const lookup = role.port === "knowledge@1";
    if (!role.connection_id || !role.model) throw invalid([`${role.name} has no node yet.`]);
    const node = role.model;
    const args: Record<string, unknown> = lookup
      ? { query: String(input.query ?? "").trim(), limit: Math.max(1, Math.min(20, Math.floor(Number(input.limit) || 5))), ...(node === "*" ? {} : { sources: [node] }) }
      : (input.args ?? {});
    if (lookup && !args.query) throw invalid(["Say what to look for (query)."]);

    const [{ n } = { n: "0" }] = await this.db.query<{ n: string }>(`select count(*) as n from run_steps where run_id = $1 and step_key like $2`, [run.id, `${agentRow.step_key}~%`]);
    const stepKey = `${agentRow.step_key}~${num(n) + 1}`;
    const stepId = newId();
    const kind = lookup ? "lookup" : "tool";
    const [asker] = await this.db.query<{ name: string }>(`select name from roles where workspace_id = $1 and key = $2`, [run.workspace_id, "role" in agentStep ? agentStep.role : ""]);
    const [conn] = await this.db.query<{ name: string; module_id: string; disabled_at: Date | null; config: Record<string, unknown>; personal_user_id: string | null }>(
      `select name, module_id, disabled_at, config, personal_user_id from connections where id = $1`,
      [role.connection_id],
    );
    const nodeLabel = `${role.name} · ${conn?.name ?? "connection"} · ${node === "*" ? "all sources" : node} (asked by ${asker?.name ?? agentRow.step_key})`;
    const stepInput = { via: agentRow.id, ...(lookup ? { lookup: node } : { tool: node }), args };

    /** Keep the call on the task's record, whatever happened. */
    const record = (q: Queryable, fields: { status: string; output?: string; error?: string; code?: string; cost?: number; costSource?: string; latency?: number; policy?: PolicyDecisionDto }) =>
      q.query(
        `insert into run_steps (id, run_id, step_key, kind, attempt, status, role_key, connection_id, node_label, input, output, error, error_code, cost_usd, cost_source, latency_ms, policy, idempotency_key, started_at, finished_at)
         values ($1, $2, $3, $4, 1, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, $15, $16::jsonb, $17, now(), now())`,
        [
          stepId,
          run.id,
          stepKey,
          kind,
          fields.status,
          role.key,
          role.connection_id,
          nodeLabel,
          json(stepInput),
          fields.output ?? null,
          fields.error ?? null,
          fields.code ?? null,
          fields.cost ?? 0,
          fields.costSource ?? null,
          fields.latency ?? null,
          json(fields.policy ?? null),
          `${run.id}:${stepKey}:1`,
        ],
      );
    const refuse = async (status: number, title: string, message: string, code: string, policy?: PolicyDecisionDto) => {
      await this.db.tx(async (q) => {
        await record(q, { status: "failed", error: message, code, ...(policy ? { policy } : {}) });
        await this.emitRun(q, run.id);
      });
      return new UbyssError(status, title, message);
    };

    if (!conn || conn.disabled_at) throw await refuse(409, "Not available", `${conn?.name ?? "The connection"} is turned off.`, "unavailable");
    if (conn.personal_user_id && conn.personal_user_id !== run.created_by) {
      throw await refuse(403, "Not allowed", `${conn.name} runs on its owner's own plan, so it only does tasks they start.`, "forbidden");
    }
    const [counts] = await this.db.query<{ total: string }>(`select coalesce(sum(call_count), 0) as total from runs where root_run_id = $1`, [run.root_run_id]);
    if (num(counts?.total) >= this.opts.maxCallsPerRun) {
      throw await refuse(429, "Call cap reached", `Stopped: this task reached its cap of ${this.opts.maxCallsPerRun} node calls.`, "loop_detected");
    }
    const repeated = await this.repeated(run, role.connection_id, lookup ? { lookup: node, args } : { tool: node, args });
    if (repeated) throw await refuse(429, "Asked in circles", repeated, "loop_detected");

    const { instance } = await this.connections.instance(actorOf(run), role.connection_id);
    let sensitive = false;
    if (!lookup) sensitive = (await this.connections.runtime.tools(role.connection_id, instance).catch(() => [])).find((t) => t.name === node)?.sensitive === true;
    const { org, workspace } = await this.policies.sourcesFor(this.db, run.org_id, run.workspace_id);
    const inherited = new Map<string, PolicyRule[]>();
    for (const rule of run.inherited?.rules ?? []) inherited.set(rule.source, [...(inherited.get(rule.source) ?? []), rule]);
    const policy = decide([org, ...inherited.values(), workspace], {
      connectionId: role.connection_id,
      connectionName: conn.name,
      tool: lookup ? null : node,
      sensitive,
      approvedBefore: this.approvedBefore(state, agentRow.step_key),
    });
    if (!policy.allowed) throw await refuse(403, "Not allowed", policy.reason, "forbidden", policy);

    const price = Number(conn.config.pricePerCallUsd ?? 0) || 0;
    try {
      await this.db.tx((q) => reserve(q, { orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId, connectionId: role.connection_id!, amountUsd: price }));
    } catch (err) {
      const e = toNodeError(err);
      throw await refuse(402, "Budget reached", e.message, e.code, policy);
    }

    const started = Date.now();
    const ctx: CallContext = {
      call: {
        callId: stepId,
        runId: run.id,
        parentCallId: agentRow.id,
        depth: run.depth,
        nodeId: role.connection_id,
        input: lookup ? { text: String(args.query) } : { data: args },
        budget: { usd: price },
        permissions: lookup ? [`call:node:${role.connection_id}`] : [`call:node:${role.connection_id}`, `call:tool:${role.connection_id}:${node}`],
        trace: { traceparent: traceparent(run.root_run_id, stepId) },
        idempotencyKey: `${run.id}:${stepKey}:1`,
      },
      signal: AbortSignal.timeout(60_000),
      emit: () => {},
    };
    let text: string;
    let reported: ReportedUsage | undefined;
    try {
      if (lookup) {
        if (!instance.ports.knowledge) throw new NodeCallError("invalid_request", `${conn.name} does not provide knowledge.`, false);
        const found = await instance.ports.knowledge.search(args as unknown as KnowledgeSearchRequest, ctx);
        text = formatPassages((found.passages ?? []).slice(0, Number(args.limit)));
        reported = found.usage;
      } else {
        if (!instance.ports.tool) throw new NodeCallError("invalid_request", `${conn.name} does not provide tools.`, false);
        if (sensitive) await noteWrite(this.db, { orgId: run.org_id, runId: run.id, stepId, target: `${conn.name} · ${node}`, payload: args }).catch(() => {});
        const result = await instance.ports.tool.call(node, args, ctx);
        const data = result.data as { text?: string } | string | null;
        text = typeof data === "string" ? data : typeof data?.text === "string" && data.text ? data.text : JSON.stringify(data ?? null);
      }
    } catch (err) {
      const e = toNodeError(err);
      await this.db.tx(async (q) => {
        await release(q, (await q.query<{ id: string }>(`select id from budget_reservations where step_id = $1`, [stepId]))[0]?.id ?? "");
        await record(q, { status: "failed", error: e.message, code: e.code, latency: Date.now() - started, policy });
        await q.query(`update runs set call_count = call_count + 1 where id = $1`, [run.id]);
        await this.emitRun(q, run.id);
      });
      throw new UbyssError(502, "The call failed", e.message);
    }
    const knownCost = typeof reported?.costUsd === "number";
    const cost = knownCost ? Math.max(0, reported!.costUsd!) : price;
    const costSource = knownCost ? "reported" : "estimated";
    await this.db.tx(async (q) => {
      const [reservation] = await q.query<{ id: string }>(`select id from budget_reservations where step_id = $1`, [stepId]);
      await record(q, { status: "succeeded", output: text, cost, costSource, latency: Date.now() - started, policy });
      if (reservation) await settle(q, reservation.id, cost);
      await q.query(
        `insert into usage_ledger (id, org_id, workspace_id, run_id, step_id, connection_id, role_key, module_id, model, cost_usd, cost_source, reservation_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [newId(), run.org_id, run.workspace_id, run.id, stepId, role.connection_id, role.key, conn.module_id, node, cost, costSource, reservation?.id ?? null],
      );
      await q.query(`update runs set cost_usd = cost_usd + $2, call_count = call_count + 1 where id = $1`, [run.id, cost]);
      await this.emitRun(q, run.id);
    });
    return { output: text, costUsd: cost, stepKey };
  }

  /** Problems that make a role step impossible, checked before money is reserved. */
  /**
   * Everything that can stop a call before money is held: the setup, the
   * caps, and the rules about what this task may use (SRS 4.12).
   */
  private async gate(state: LoadedRun, step: CallStep, role: RoleRow | undefined): Promise<{ message: string; code: string | null; ask?: boolean } | null> {
    const setup = await this.checkSetup(state.run, step, role);
    if (setup) return { message: setup, code: null };
    const decision = await this.policyFor(state, step, role!);
    this.decisions.set(`${state.run.id}:${step.key}`, decision);
    if (decision.allowed) return null;
    return { message: decision.reason, code: "forbidden", ask: decision.effect === "ask" };
  }

  /**
   * An "Ask first" rule: the step waits, and whoever can approve in this
   * workspace is asked in the inbox. Allowing it runs the step; rejecting it
   * fails the step, which an On failure connector can catch. Nothing is held
   * or spent while it waits.
   */
  /**
   * What a step asked about by "Ask first" is about to do, in plain facts, for a model answering in a
   * person's place: the node and tool, and what it will send. A warning on its own is not enough to judge.
   */
  private async callFacts(state: LoadedRun, step: CallStep): Promise<string> {
    const [role] = await this.db.query<{ name: string; model: string | null; conn: string | null }>(
      `select r.name, r.model, c.name as conn from roles r left join connections c on c.id = r.connection_id where r.workspace_id = $1 and r.key = $2`,
      [state.run.workspace_id, step.role],
    );
    const vars = { input: state.run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) };
    const cut = (t: string) => (t.length > 3_000 ? `${t.slice(0, 3_000)}…` : t);
    const sends =
      step.kind === "tool"
        ? `Arguments: ${cut(JSON.stringify(Object.fromEntries(Object.entries(step.args).map(([k, v]) => [k, render(v, vars)]))))}`
        : step.kind === "lookup"
          ? `Query: ${cut(render(step.query, vars))}`
          : "prompt" in step && typeof step.prompt === "string"
            ? `Instructions it is given: ${cut(render(step.prompt, vars))}`
            : "";
    return [
      `Step: ${labelOf(step)} (a ${step.kind} step), role ${role?.name ?? step.role}.`,
      `It calls: ${role?.conn ?? "a connection"}${step.kind === "tool" && role?.model ? `, tool "${role.model}"` : role?.model ? `, ${role.model}` : ""}.`,
      sends,
      `Why it asks: the rules say "Ask first" for it. When the message says it "can change things outside Ubyss", that is how its server labels the tool, not a finding about this call: judge from what it calls and sends.`,
    ]
      .filter(Boolean)
      .join("\n");
  }

  /** Approvals in this run that a model is to decide and nobody has answered yet. */
  private async progressDeciders(state: LoadedRun, heartbeat: () => Promise<void>): Promise<void> {
    const open = await this.db.query<DeciderApproval>(
      `select id, step_id, title, body, kind, decider from approvals where run_id = $1 and decision is null and auto_status = 'deciding' order by requested_at`,
      [state.run.id],
    );
    await Promise.all(open.map((a) => this.autoDecide(state.run, a, heartbeat)));
  }

  /**
   * A model role answers an approval in place of a person: it reads what the approval shows and the
   * criteria, and approves, rejects or asks for changes with its reason. When it is unsure, or cannot be
   * reached, the approval goes to people (or is rejected, if the decider says so). Its cost counts as the
   * step's, like any model call, and the trace names the role that decided.
   */
  private async autoDecide(run: RunRow, a: DeciderApproval, heartbeat: () => Promise<void>): Promise<void> {
    if (this.deciding.has(a.id)) return;
    this.deciding.add(a.id);
    const d = a.decider;
    const beat = setInterval(() => void heartbeat().catch(() => {}), 60_000);
    let roleName = d.role;
    // Only if nobody (a person, or an earlier attempt) answered in the meantime.
    const stillOpen = async (q: Queryable) =>
      !!(await q.query(`select 1 from approvals where id = $1 and decision is null and auto_status = 'deciding' for update`, [a.id]))[0];
    const handOver = (why: string) =>
      this.db.tx(async (q) => {
        if (!(await stillOpen(q))) return;
        const reason = `${roleName} was unsure: ${why}`;
        if (d.whenUnsure === "reject") {
          await q.query(`update approvals set auto_reason = $2 where id = $1`, [a.id, reason]);
          await this.recordDecision(q, a.id, run.id, "reject", `${reason} Rejected, as set for when it is unsure.`, { userId: null, tokenId: null, role: roleName });
          await this.auditDecider(q, run, a.id, "reject", roleName);
          return;
        }
        await q.query(`update approvals set auto_status = 'unsure', auto_reason = $2 where id = $1`, [a.id, reason]);
        await q.query(`update runs set status = 'waiting' where id = $1 and status = 'running'`, [run.id]);
        await this.touchParent(q, run);
        await this.notify(q, run, { ...d.notice, body: `${reason}\n\n${d.notice.body}`.slice(0, 4_000) });
        await this.emitRun(q, run.id);
      });
    try {
      const [role] = await this.db.query<RoleRow & { port: string }>(
        `select key, name, instructions, connection_id, model, effort, port from roles where workspace_id = $1 and key = $2`,
        [run.workspace_id, d.role],
      );
      if (role) roleName = role.name;
      if (!role || role.port !== "model@1" || !role.connection_id || !role.model) return void (await handOver(`the role "${d.role}" has no model to decide with.`));
      const rules = await this.policies.sourcesFor(this.db, run.org_id, run.workspace_id);
      const never = decide([rules.org, rules.workspace], { connectionId: role.connection_id, connectionName: `the node of ${role.name}`, tool: null, sensitive: false, approvedBefore: true });
      if (never.effect === "deny") return void (await handOver(never.reason));

      const actor: Actor = actorOf(run);
      const { instance, row: conn } = await this.connections.instance(actor, role.connection_id);
      const pricing = pricingFor(await this.connections.runtime.models(conn.id, instance).catch(() => []), role.model);
      const prompt = deciderPrompt(a, d);
      const system = role.instructions || undefined;
      const reservationId = await this.db.tx((q) =>
        reserve(q, { orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId: a.step_id, connectionId: conn.id, amountUsd: upperBound(pricing, prompt.length + (system?.length ?? 0), 800) }),
      );
      let result: Awaited<ReturnType<NonNullable<typeof instance.ports.model>["generate"]>>;
      try {
        result = await instance.ports.model!.generate(
          { model: role.model, ...(system ? { system } : {}), messages: [{ role: "user", content: prompt }], maxTokens: 800, responseFormat: "json", temperature: 0, ...(role.effort ? { effort: role.effort as Effort } : {}) },
          {
            call: {
              callId: a.id,
              runId: run.id,
              parentCallId: run.parent_step_id,
              depth: run.depth,
              nodeId: conn.id,
              input: { text: prompt },
              budget: { usd: 1 },
              permissions: [`call:node:${conn.id}`],
              trace: { traceparent: traceparent(run.root_run_id, a.step_id) },
              idempotencyKey: `${a.id}:decide`,
            },
            signal: AbortSignal.timeout(300_000),
            emit: () => {},
          },
        );
      } catch (err) {
        await this.db.tx((q) => release(q, reservationId));
        throw err;
      }
      const cost = costOf(pricing, result.usage);
      const answer = readDecision(result.text, d.changes);
      await this.db.tx(async (q) => {
        await settle(q, reservationId, cost);
        await q.query(
          `insert into usage_ledger (id, org_id, workspace_id, run_id, step_id, connection_id, role_key, module_id, model, tokens_in, tokens_out, cost_usd, cost_source, reservation_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [newId(), run.org_id, run.workspace_id, run.id, a.step_id, conn.id, role.key, conn.moduleId, result.model, result.usage.inputTokens, result.usage.outputTokens, cost, result.usageSource === "estimated" ? "estimated" : "metered", reservationId],
        );
        await q.query(`update runs set cost_usd = cost_usd + $2, call_count = call_count + 1 where id = $1`, [run.id, cost]);
        await q.query(`update run_steps set cost_usd = coalesce(cost_usd, 0) + $2 where id = $1`, [a.step_id, cost]);
      });
      const decision = answer.decision;
      if (decision === "unsure") return void (await handOver(answer.reason));
      // A model that keeps asking for changes is stuck: after one round, a person decides.
      if (decision === "changes") {
        const [prior] = await this.db.query<{ n: string }>(
          `select count(*) as n from approvals where run_id = $1 and decided_by_role is not null and decision = 'changes'
              and step_id in (select id from run_steps where run_id = $1 and step_key = (select step_key from run_steps where id = $2))`,
          [run.id, a.step_id],
        );
        if (Number(prior?.n ?? 0) >= MAX_MODEL_CHANGES)
          return void (await handOver(`it already asked for changes ${MAX_MODEL_CHANGES === 1 ? "once" : `${MAX_MODEL_CHANGES} times`} and would again: ${answer.reason}`));
      }
      await this.db.tx(async (q) => {
        if (!(await stillOpen(q))) return;
        const note = decision === "changes" ? `${answer.changes}\n\n(${role.name}: ${answer.reason})` : `${role.name}: ${answer.reason}`;
        await q.query(`update approvals set auto_reason = $2 where id = $1`, [a.id, answer.reason]);
        await this.recordDecision(q, a.id, run.id, decision, note, { userId: null, tokenId: null, role: role.name });
        await this.auditDecider(q, run, a.id, decision, role.name);
      });
    } catch (err) {
      await handOver(`it could not answer (${toNodeError(err).message})`).catch(() => {});
    } finally {
      clearInterval(beat);
      this.deciding.delete(a.id);
    }
  }

  private auditDecider(q: Queryable, run: RunRow, approvalId: string, decision: Decision, role: string) {
    return q.query(`insert into audit_log (id, org_id, actor, action, target, detail) values ($1, $2, null, $3, $4, $5::jsonb)`, [
      newId(),
      run.org_id,
      `approval.${decision}`,
      approvalId,
      json({ decidedByRole: role }),
    ]);
  }

  private async askRule(state: LoadedRun, step: CallStep, pending: StepRow | undefined, attempt: number, stepId: string, reason: string): Promise<void> {
    const { run } = state;
    const body = `${reason} Allow it to carry on with this task, or reject it to stop this step.`;
    const [ws] = await this.db.query<{ permission_decider: Decider | null }>(`select permission_decider from workspaces where id = $1`, [run.workspace_id]);
    const decider = ws?.permission_decider ? { ...ws.permission_decider, facts: await this.callFacts(state, step) } : null;
    await this.db.tx(async (q) => {
      const approvalId = newId();
      // Both helpers publish the returned row immediately. Include the human
      // decision in that first snapshot, but keep model decisions private.
      const askingRule = decider ? undefined : approvalId;
      if (pending) {
        await this.updateStep(q, run, pending.id,
          `status = 'waiting', started_at = now(), output = $2,
           input = coalesce(input, '{}'::jsonb) || $3::jsonb`, [body, json({ askingRule })]);
      } else {
        await this.insertStep(q, run, step, attempt, { status: "waiting", id: stepId, output: body, started: true, askingRule });
      }
      if (decider) await q.query(`update run_steps set input = coalesce(input, '{}'::jsonb) || $2::jsonb where id = $1`, [stepId, json({ askingRule: approvalId })]);
      const notice = {
        kind: "approval",
        title: `Allow ${labelOf(step)}: ${run.title}`,
        body,
        path: await this.path(q, run, labelOf(step)),
        action: "approve",
        approvalId,
        urgent: false,
      };
      await q.query(`insert into approvals (id, org_id, run_id, step_id, title, body, kind, decider, auto_status) values ($1, $2, $3, $4, $5, $6, 'rule', $7::jsonb, $8)`, [
        approvalId,
        run.org_id,
        run.id,
        stepId,
        `Allow ${labelOf(step)}?`,
        body,
        decider ? json({ ...decider, changes: false, notice }) : null,
        decider ? "deciding" : null,
      ]);
      if (!decider) await this.notify(q, run, notice);
      await q.query(`update runs set status = $2, started_at = coalesce(started_at, now()) where id = $1`, [run.id, decider ? "running" : "waiting"]);
      await this.emitRun(q, run.id);
      await this.touchParent(q, run);
    });
  }

  /**
   * Ask the rules about one call. The organisation's rules, the limits of
   * every workspace above this task, and this workspace's own all apply; the
   * strictest wins, so work that is handed down can only lose permissions.
   */
  private async policyFor(state: LoadedRun, step: CallStep, role: RoleRow): Promise<PolicyDecisionDto> {
    const { run } = state;
    const connectionId = role.connection_id!;
    const [conn] = await this.db.query<{ name: string }>(`select name from connections where id = $1`, [connectionId]);
    const tool = step.kind === "tool" ? role.model : null;
    let sensitive = false;
    if (tool) {
      try {
        const { instance } = await this.connections.instance(actorOf(run), connectionId);
        sensitive = (await this.connections.runtime.tools(connectionId, instance)).find((t) => t.name === tool)?.sensitive === true;
      } catch {
        // A connection that cannot list its tools fails at the call, with its own reason.
      }
    }
    const { org, workspace } = await this.policies.sourcesFor(this.db, run.org_id, run.workspace_id);
    const inherited = new Map<string, PolicyRule[]>();
    for (const rule of run.inherited?.rules ?? []) inherited.set(rule.source, [...(inherited.get(rule.source) ?? []), rule]);
    return decide([org, ...inherited.values(), workspace], {
      connectionId,
      connectionName: conn?.name ?? "this connection",
      tool,
      sensitive,
      approvedBefore: this.approvedBefore(state, step.key),
      allowedHere: await this.allowedHere(run.id, step.key),
    });
  }

  /** True when a person allowed this step when an "Ask first" rule paused it, in this task. */
  private async allowedHere(runId: string, key: string): Promise<boolean> {
    const rows = await this.db.query(
      `select 1 from approvals a join run_steps s on s.id = a.step_id
        where a.run_id = $1 and s.step_key = $2 and a.kind = 'rule' and a.decision = 'approve' limit 1`,
      [runId, key],
    );
    return rows.length > 0;
  }

  /** True when a person approved a step that leads to this one, in this task. */
  private approvedBefore(state: LoadedRun, key: string): boolean {
    const edges = edgesOf(state.def);
    const kinds = new Map(state.def.steps.map((s) => [s.key, s.kind]));
    const current = this.current(state.rows);
    const seen = new Set<string>([key]);
    const queue = [key];
    while (queue.length) {
      const at = queue.shift()!;
      for (const edge of edges) {
        if (edge.to !== at || seen.has(edge.from)) continue;
        seen.add(edge.from);
        if (kinds.get(edge.from) === "approval" && current.get(edge.from)?.status === "succeeded") return true;
        queue.push(edge.from);
      }
    }
    return false;
  }

  /**
   * Loop guard (MESH-012): a node that has already answered exactly this
   * input several times in this task tree is being asked in circles. Failed
   * attempts do not count, so retries are not mistaken for a loop.
   */
  private async repeated(run: RunRow, connectionId: string, input: unknown): Promise<string | null> {
    const [seen] = await this.db.query<{ n: string; name: string | null }>(
      `select count(*) as n, (select name from connections where id = $2) as name
         from run_steps s join runs r on r.id = s.run_id
        where r.root_run_id = $1 and s.connection_id = $2 and s.status = 'succeeded' and s.input @> $3::jsonb`,
      [run.root_run_id, connectionId, json(input)],
    );
    if (num(seen?.n) < this.opts.maxIdenticalCalls) return null;
    return `Stopped: ${seen?.name ?? "this node"} already answered exactly this input ${num(seen?.n)} times in this task. Asking again would give the same answer, so this looks like a loop.`;
  }

  private async checkSetup(run: RunRow, step: CallStep, role: RoleRow | undefined): Promise<string | null> {
    if (!role) return `The workflow calls role "${step.role}", which this workspace does not have.`;
    if (!role.connection_id || !role.model) return `${role.name} has no node. Choose a connection and ${PICK[portForStep(step) ?? "model@1"]} in Team.`;
    const [conn] = await this.db.query<{ disabled_at: Date | null; module_id: string; name: string; personal_user_id: string | null; owner: string | null }>(
      `select c.disabled_at, c.module_id, c.name, c.personal_user_id, (select u.name from users u where u.id = c.personal_user_id) as owner
         from connections c where c.id = $1`,
      [role.connection_id],
    );
    if (!conn) return `${role.name}'s connection was deleted.`;
    if (conn.disabled_at) return `${conn.name} is turned off by its kill switch.`;
    // A plan is one person's: never used for work someone else started, so it is never shared across a team.
    if (conn.personal_user_id && conn.personal_user_id !== run.created_by) {
      return `${conn.name} runs on ${conn.owner ?? "its owner"}'s own plan, so it only does tasks they start. Start this task as them, or give ${role.name} another connection.`;
    }
    // Loop guard layer 3 (MESH-012): caps per root run.
    // A resumed task counts from when it was resumed: a person chose to carry on.
    // Steps running side by side check at the same moment, before any of them is counted, so the check and a
    // claim on one call are made together under the root task's lock; the claim counts until the step ends.
    return this.db.tx(async (q) => {
      await q.query(`select id from runs where id = $1 for update`, [run.root_run_id]);
      const [counts] = await q.query<{ total: string; node: string }>(
        `with live as (
           select run_id, step_key, connection_id from call_claims
            where root_run_id = $1 and at > now() - interval '${CLAIM_HOURS} hours' and not (run_id = $3 and step_key = $4)
         )
         select (select coalesce(sum(call_count), 0) from runs where root_run_id = $1) - (select resume_calls from runs where id = $1)
                  + (select count(*) from live) as total,
                (select coalesce(sum(case when s.input->>'reviewCalled' = 'true' then 2 else 1 end), 0) from run_steps s join runs r on r.id = s.run_id
                  where r.root_run_id = $1 and s.connection_id = $2 and s.started_at is not null
                    and s.started_at >= coalesce((select resumed_at from runs where id = $1), '-infinity')
                    and not (s.status = 'running' and exists (select 1 from live l where l.run_id = s.run_id and l.step_key = s.step_key)))
                  + (select count(*) from live where connection_id = $2) as node`,
        [run.root_run_id, role.connection_id, run.id, step.key],
      );
      if (num(counts?.total) >= this.opts.maxCallsPerRun) return `Stopped: this task reached its cap of ${this.opts.maxCallsPerRun} node calls.`;
      if (num(counts?.node) >= this.opts.maxCallsPerNode) return `Stopped: ${conn.name} was called ${this.opts.maxCallsPerNode} times in this task, its per-node cap.`;
      await q.query(
        `insert into call_claims (run_id, step_key, root_run_id, connection_id) values ($1, $2, $3, $4)
         on conflict (run_id, step_key) do update set connection_id = excluded.connection_id, at = now()`,
        [run.id, step.key, run.root_run_id, role.connection_id],
      );
      return null;
    });
  }

  private async failStep(
    q: Queryable,
    run: RunRow,
    step: Step,
    stepId: string,
    attempt: number,
    message: string,
    code: string | null,
    retryable = false,
    latencyMs?: number,
  ): Promise<void> {
    const [row] = await q.query<StepRow>(
      `update run_steps set status = 'failed', error = $2, error_code = $3, latency_ms = $4, finished_at = now() where id = $1 returning *`,
      [stepId, message, code, latencyMs ?? null],
    );
    if (row) await emit(q, this.runTopics(run), { type: "step.updated", runId: run.id, step: toStepDto(row) });
    if (row && retryable && CAN_RETRY(step)) await this.scheduleRetry(q, run, step, row, false);
    if (code === "budget_exceeded") {
      await this.notify(q, run, { kind: "budget", title: `Budget reached: ${run.title}`, body: message, path: await this.path(q, run, labelOf(step)), action: "open" });
    }
  }

  /** Retries with exponential backoff (WF-003). Returns false when attempts are used up. */
  private async scheduleRetry(q: Queryable, run: RunRow, step: CallStep, row: StepRow, interrupted: boolean): Promise<boolean> {
    // An outside run is not idempotent: it is tried again only when the step asks for it.
    const policy = step.retry ?? (isExternal(step) ? { maxAttempts: 1, backoffMs: 0, factor: 1 } : this.opts.defaultRetry);
    // A resumed task starts its retries afresh: count only the attempts since then.
    const [since] = await q.query<{ n: string }>(
      `select count(*) as n from run_steps where run_id = $1 and step_key = $2 and created_at >= coalesce($3::timestamptz, '-infinity')`,
      [run.id, row.step_key, run.resumed_at ?? null],
    );
    const tries = Math.min(row.attempt, Math.max(1, num(since?.n)));
    if (tries >= policy.maxAttempts) return false;
    const delay = interrupted ? 0 : policy.backoffMs * Math.pow(policy.factor, tries - 1);
    await this.insertStep(q, run, step, row.attempt + 1, {
      status: "pending",
      retryAt: new Date(Date.now() + delay),
      ...(row.feedback ? { feedback: row.feedback } : {}),
    });
    await this.engine.wake(q, run.id, new Date(Date.now() + delay));
    return true;
  }

  private async finishRun(state: LoadedRun, status: "succeeded" | "failed", error: string | null, outputOverride?: string): Promise<void> {
    const { run, def } = state;
    const current = this.current(state.rows);
    // The chosen result step, or else the last writing step that ran: with branches, the one that was taken.
    const writers = [...def.steps].reverse().filter((s) => (s.kind === "tool" && s.http) || ["respond", "store", "role", "workspace", "merge", "text", "agent", "automation"].includes(s.kind));
    const outputKey = def.output ?? (writers.find((s) => current.get(s.key)?.status === "succeeded") ?? writers[0])?.key;
    const output = outputOverride ?? (outputKey ? (current.get(outputKey)?.output ?? null) : null);
    let stopped: string[] = [];
    await this.db.tx(async (q) => {
      const [live] = await q.query<{ status: string }>(`select status from runs where id = $1 for update`, [run.id]);
      if (!live || TERMINAL.has(live.status)) return;
      const files = outputOverride === undefined && outputKey ? (current.get(outputKey)?.files ?? null) : null;
      await q.query(`update runs set status = $2, output = $3, error = $4, files = $5::jsonb, finished_at = now() where id = $1`, [run.id, status, output, error, files?.length ? json(files) : null]);
      // A Stop step can end a task while other branches are still going: stop them too.
      const open = await q.query<StepRow>(
        `update run_steps set status = 'cancelled', finished_at = now() where run_id = $1 and status in ('pending', 'running', 'waiting') returning *`,
        [run.id],
      );
      for (const o of open) await emit(q, this.runTopics(run), { type: "step.updated", runId: run.id, step: toStepDto(o) });
      if (open.length) {
        await q.query(`update budget_reservations set status = 'released', settled_usd = 0, settled_at = now() where run_id = $1 and status = 'held'`, [run.id]);
        await q.query(`update approvals set decision = 'cancelled', decided_at = now() where run_id = $1 and decision is null`, [run.id]);
        stopped = [run.id];
        const children = await q.query<RunRow>(`select * from runs where parent_run_id = $1 and status not in ${TERMINAL_SQL} for update`, [run.id]);
        for (const child of children) stopped.push(...(await this.cancelTree(q, child, "Cancelled because the task that started it ended.")));
      }
      await this.resolveRunInbox(q, run.id);
      // A sub-task reports to the task that started it, which tells the person once, at the end.
      if (run.parent_run_id) {
        await this.emitRun(q, run.id);
        await this.childFinished(q, run);
        return;
      }
      await this.notify(q, run, {
        kind: status === "succeeded" ? "result" : "problem",
        title: status === "succeeded" ? `Done: ${run.title}` : `Failed: ${run.title}`,
        body: status === "succeeded" ? (output ?? "").slice(0, 4_000) : (error ?? ""),
        path: await this.path(q, run, status === "succeeded" ? "finished" : "failed"),
        action: "open",
      });
      await this.emitRun(q, run.id);
    });
    this.abortCalls(stopped);
  }

  /**
   * Limits on tasks running at once (MVP item 43). A task that has not started yet starts only while its
   * organisation and its task type are under their limits; otherwise it stays queued, marked held, and
   * releaseHeld() wakes it when there is room. Only top-level tasks count and wait: a sub-task is part of
   * the task that started it, and holding it back could leave that task waiting on itself. Test runs from
   * the editor do not count. A task waiting on a person does not take a place. Returns when to look
   * again, or null when it may go on.
   */
  private get resumeStatus() {
    return this.plans.edition === "cloud"
      ? "case when parent_run_id is null and not test then 'queued' else 'running' end"
      : "'running'";
  }

  private async admit(runId: string): Promise<Date | null> {
    const [r] = await this.db.query<{ org_id: string; task_type_id: string; status: string; parent_run_id: string | null; test: boolean; held_since: Date | null; org_max: number | null; type_max: number | null }>(
      `select r.org_id, r.task_type_id, r.status, r.parent_run_id, r.test, r.held_since, o.max_running as org_max, t.max_running as type_max
         from runs r join orgs o on o.id = r.org_id join task_types t on t.id = r.task_type_id where r.id = $1`,
      [runId],
    );
    if (!r || r.status !== "queued" || r.parent_run_id || r.test) return null;
    if (this.plans.edition === "cloud") {
      const {limits} = await this.plans.resolve(r.org_id);
      r.org_max = Math.min(r.org_max ?? Infinity, limits.concurrency!);
    }
    if (r.org_max === null && r.type_max === null) {
      if (r.held_since) await this.db.query(`update runs set held_since = null, held_by = null where id = $1`, [runId]);
      return null;
    }
    return this.db.tx(async (q) => {
      // One decision at a time per organisation, so two workers never both take the last place.
      await q.query(`select pg_advisory_xact_lock(hashtext($1))`, [`run-limit:${r.org_id}`]);
      const [c] = await q.query<{ org: string; type: string }>(
        `select count(*) as org, count(*) filter (where task_type_id = $2) as type from runs
          where org_id = $1 and status = 'running' and parent_run_id is null and not test and id <> $3`,
        [r.org_id, r.task_type_id, runId],
      );
      let by: "organisation" | "task type" | null = r.org_max !== null && Number(c!.org) >= r.org_max ? "organisation" : r.type_max !== null && Number(c!.type) >= r.type_max ? "task type" : null;
      // First come, first served: a free place goes to the oldest held task, so a newer one waits behind it.
      if (!by) {
        const [older] = await q.query<{ org: string; type: string }>(
          `select count(*) filter (where o.held_by = 'organisation') as org, count(*) filter (where o.task_type_id = $2) as type
             from runs o, runs me
            where me.id = $3 and o.org_id = $1 and o.status = 'queued' and o.held_since is not null and o.id <> me.id
              and o.parent_run_id is null and not o.test and (o.created_at, o.id) < (me.created_at, me.id)`,
          [r.org_id, r.task_type_id, runId],
        );
        if (r.org_max !== null && Number(older?.org ?? 0) > 0 && Number(c!.org) + Number(older!.org) >= r.org_max) by = "organisation";
        else if (r.type_max !== null && Number(older?.type ?? 0) > 0 && Number(c!.type) + Number(older!.type) >= r.type_max) by = "task type";
      }
      if (by) {
        const changed = await q.query(
          `update runs set held_since = coalesce(held_since, now()), held_by = $2 where id = $1 and status = 'queued' and held_by is distinct from $2 returning id`,
          [runId, by],
        );
        if (changed.length) await this.emitRun(q, runId);
        // releaseHeld() wakes it sooner when a place frees; this is the fallback.
        return new Date(Date.now() + 30_000);
      }
      // Taken now, so the next decision counts it even before its first step starts.
      await q.query(`update runs set status = 'running', started_at = coalesce(started_at, now()), held_since = null, held_by = null where id = $1 and status = 'queued'`, [runId]);
      await this.emitRun(q, runId);
      return null;
    });
  }

  /** Wake held tasks there may be room for now (MVP item 43). Each still checks for itself when it wakes. */
  async releaseHeld(): Promise<number> {
    const rows = await this.db.query<{ id: string }>(
      `with held as (
         select r.id, r.org_id, r.task_type_id,
                row_number() over (partition by r.org_id order by r.created_at, r.id) as n_org,
                row_number() over (partition by r.task_type_id order by r.created_at, r.id) as n_type
           from runs r where r.held_since is not null and r.status = 'queued'
       ),
       running as (
         select org_id, task_type_id, count(*) as n from runs
          where status = 'running' and parent_run_id is null and not test group by org_id, task_type_id
       )
       select h.id from held h join orgs o on o.id = h.org_id join task_types t on t.id = h.task_type_id
        ${this.plans.edition === "cloud" ? `join org_entitlements e on e.org_id=h.org_id
         left join billing_accounts b on b.org_id=e.org_id
         join plan_versions p on p.code=case when b.valid_until<=now() then 'free' else e.code end
          and p.version=case when b.valid_until<=now() then 1 else e.version end
         left join plan_overrides v on v.org_id=h.org_id and v.metric='concurrency' and v.expires_at>now()` : ""}
        where h.n_org <= ${this.plans.edition === "cloud" ? "least(o.max_running,coalesce(v.allowance,p.concurrency))" : "coalesce(o.max_running, 1000000)"} - coalesce((select sum(n) from running x where x.org_id = h.org_id), 0)
          and h.n_type <= coalesce(t.max_running, 1000000) - coalesce((select sum(n) from running x where x.task_type_id = h.task_type_id), 0)
        limit 500`,
    );
    if (rows.length) await this.db.tx(async (q) => {
      for (const { id } of rows) await this.engine.wake(q, id);
    });
    return rows.length;
  }

  private async setRunStatus(run: RunRow, status: string): Promise<void> {
    await this.db.tx(async (q) => {
      const updated = await q.query(`update runs set status = $2 where id = $1 and status <> $2 and status not in ('succeeded', 'failed', 'cancelled') returning id`, [
        run.id,
        status,
      ]);
      if (updated.length > 0) await this.emitRun(q, run.id);
    });
  }

  // ------------------------------------- agent and automation steps (SRS 4.11)

  /**
   * Start an agent run or an outside workflow. The step then waits, with what
   * it needs to find the run again in its checkpoint, so a restarted worker
   * carries on watching (REL-002).
   */
  private async startExternal(state: LoadedRun, step: ExternalStep, pending: StepRow | undefined): Promise<void> {
    const { run } = state;
    const actor = actorOf(run);
    const [role] = await this.db.query<RoleRow>(`select key, name, instructions, connection_id, model, effort from roles where workspace_id = $1 and key = $2`, [
      run.workspace_id,
      step.role,
    ]);
    if (await this.skipIfOptional(run, step, role, pending)) return;
    const gate = await this.gate(state, step, role);
    const attempt = pending?.attempt ?? (await this.nextAttempt(this.db, run.id, step.key));
    const stepId = pending?.id ?? newId();
    const failEarly = (message: string, code: string | null) =>
      this.db.tx(async (q) => {
        if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
        await this.failStep(q, run, step, stepId, attempt, message, code);
      });
    if (gate?.ask) return void (await this.askRule(state, step, pending, attempt, stepId, gate.message));
    if (gate) return void (await failEarly(gate.message, gate.code));
    if (await this.deferCall(run, step, pending, role!.connection_id!, attempt, stepId)) return;

    let docked: Awaited<ReturnType<Connections["instance"]>>;
    try {
      docked = await this.connections.instance(actor, role!.connection_id!);
    } catch (err) {
      const e = toNodeError(err);
      return void (await failEarly(e.message, e.code));
    }
    const { instance, row: conn } = docked;
    const agent = step.kind === "agent" ? instance.ports.agent : undefined;
    const flow = step.kind === "automation" ? instance.ports.workflow : undefined;
    if (!agent && !flow) return void (await failEarly(`${conn.name} does not provide ${step.kind === "agent" ? "agents" : "workflows"}.`, "invalid_request"));

    const vars = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links), ...this.loopVars(state, step.key) };
    const pick = role!.model!;
    let info: ExternalInput;
    if (step.kind === "agent") {
      const notes = this.graph(state)
        .inputs(step)
        .filter((i) => i.note)
        .map((i) => `Note on the input from ${i.title}: ${i.note}`);
      const parts = [role!.instructions.trim(), render(step.prompt, vars), ...notes, pending?.feedback ? `Changes asked for: ${pending.feedback}` : ""];
      info = { skill: pick, text: parts.filter(Boolean).join("\n\n"), data: renderAll(step.data, vars) };
    } else {
      info = { workflow: pick, data: renderAll(step.inputs, vars) };
    }
    // Files (MVP item 6): an agent gets them with the task, if it takes files; a workflow gets them as JSON objects
    // in its inputs. The step's record keeps only the names.
    let agentFiles: FileInput[] = [];
    const sendData: Record<string, unknown> = { ...(info.data ?? {}) };
    if (step.kind === "agent" && step.attach?.length) {
      const got = await readFileInputs(this.db, run.org_id, step.attach.map((t) => render(t, vars)));
      if (typeof got === "string") return void (await failEarly(got, "invalid_request"));
      if (got.length && !(await takesFilesOf(agent!.takesFiles))) {
        return void (await failEarly(`${conn.name} doesn't take files with a task, so ${got.map((f) => f.name).join(", ")} can't reach it. Use an A2A or CLI agent, or pass the links in the prompt.`, "invalid_request"));
      }
      agentFiles = got;
      if (got.length) info = { ...info, files: got.map((f) => f.name) };
    }
    if (step.kind === "automation" && step.files) {
      const notes: Record<string, string> = {};
      for (const [name, template] of Object.entries(step.files)) {
        const got = await readFileInputs(this.db, run.org_id, [render(template, vars)]);
        if (typeof got === "string") return void (await failEarly(got, "invalid_request"));
        if (!got.length) continue;
        sendData[name] = got.length === 1 ? got[0] : got;
        notes[name] = fileNote(got);
      }
      if (Object.keys(notes).length) info = { ...info, data: { ...(info.data ?? {}), ...notes } };
    }
    const repeated = await this.repeated(run, conn.id, info);
    if (repeated) return void (await failEarly(repeated, "loop_detected"));
    const reserveUsd = step.maxCostUsd ?? externalReserve(step, conn.config);
    const idempotencyKey = `${run.id}:${step.key}:${attempt}`;
    await this.db.tx(async (q) => {
      if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
      await this.updateStep(
        q,
        run,
        stepId,
        `status = 'running', started_at = now(), role_key = $2, connection_id = $3, node_label = $4, input = $5::jsonb, idempotency_key = $6`,
        [role!.key, conn.id, `${role!.name} · ${conn.name} · ${pick}`, json(info), idempotencyKey],
      );
      await q.query(`update runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1 and status in ('queued', 'waiting')`, [run.id]);
      await this.emitRun(q, run.id);
    });
    try {
      await this.db.tx((q) => reserve(q, { orgId: run.org_id, workspaceId: run.workspace_id, runId: run.id, stepId, connectionId: conn.id, amountUsd: reserveUsd }));
    } catch (err) {
      const e = toNodeError(err);
      return void (await this.db.tx((q) => this.failStep(q, run, step, stepId, attempt, e.message, e.code)));
    }

    // Starting must be quick; the run itself may take hours.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new NodeCallError("timeout", "The outside system did not accept the task within 60 s.", true)), 60_000);
    const deadline = new Date(Date.now() + step.timeoutMs);
    const ctx = this.externalContext(run, stepId, conn.id, info, reserveUsd, deadline, idempotencyKey, controller.signal);
    // An agent gets a key to this task's own tools and knowledge, good while this step runs (SRS 4.12).
    if (agent) {
      const token = `cgw_${randomBytes(32).toString("base64url")}`;
      await this.db.query(`insert into gateway_keys (token_hash, org_id, run_id, step_id, expires_at) values ($1, $2, $3, $4, $5)`, [hashToken(token), run.org_id, run.id, stepId, deadline]);
      ctx.call.gateway = { url: `${this.opts.publicUrl}/v1/gateway`, token };
    }
    /** Move the step to waiting, unless the task stopped while the outside system answered. */
    const toWaiting = (patch: Partial<ExternalInput>) =>
      this.db.tx(async (q) => {
        const [live] = await q.query<{ status: string }>(`select status from run_steps where id = $1 for update`, [stepId]);
        if (live?.status !== "running") return false;
        await this.updateStep(q, run, stepId, `status = 'waiting', input = input || $2::jsonb`, [json(patch)]);
        await this.emitRun(q, run.id);
        return true;
      });
    try {
      if (agent) {
        const handle = await agent.startRun(
          { ...(pick !== "default" ? { skill: pick } : {}), text: info.text ?? "", ...(Object.keys(info.data ?? {}).length ? { data: info.data } : {}), ...(agentFiles.length ? { files: agentFiles } : {}) },
          ctx,
        );
        if (await toWaiting({ handle })) this.watch(run, stepId, conn.id, handle, deadline);
        else await agent.cancel(handle).catch(() => {});
        return;
      }
      let callbackUrl: string | undefined;
      if (flow!.callback) {
        // The token is in the URL; only its hash is kept, and it stops working when the step ends.
        const token = randomBytes(32).toString("base64url");
        await this.db.query(`insert into external_callbacks (token_hash, org_id, run_id, step_id) values ($1, $2, $3, $4)`, [hashToken(token), run.org_id, run.id, stepId]);
        callbackUrl = `${this.opts.publicUrl}/v1/hooks/runs/${token}`;
      }
      await noteWrite(this.db, { orgId: run.org_id, runId: run.id, stepId, target: `${conn.name} · ${pick}`, payload: info.data ?? {} }).catch(() => {});
      const { execution, status } = await flow!.trigger(pick, { data: sendData }, { ...ctx, ...(callbackUrl ? { callbackUrl } : {}) });
      const waiting = await toWaiting({
        execution,
        polls: 0,
        ...(flow!.poll ? { nextCheckAt: new Date(Date.now() + pollDelay(0)).toISOString() } : {}),
        ...(status.state === "running" && status.progress ? { progress: [status.progress] } : {}),
      });
      if (!waiting) await flow!.cancel?.(execution).catch(() => {});
      else if (status.state !== "running") await this.applyExternal(run.id, { stepId, status });
    } catch (err) {
      const reason = controller.signal.aborted && controller.signal.reason instanceof NodeCallError ? controller.signal.reason : err;
      const e = toNodeError(reason);
      await this.db.tx(async (q) => {
        await releaseFor(q, stepId);
        await q.query(`update runs set call_count = call_count + 1 where id = $1`, [run.id]);
        const [live] = await q.query<{ status: string }>(`select status from run_steps where id = $1`, [stepId]);
        if (live?.status !== "running") return;
        await this.failStep(q, run, step, stepId, attempt, e.message, e.code, e.retryable);
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private externalContext(
    run: RunRow,
    stepId: string,
    nodeId: string,
    info: ExternalInput,
    budgetUsd: number,
    deadline: Date,
    idempotencyKey: string,
    signal: AbortSignal,
  ): CallContext {
    return {
      call: {
        callId: stepId,
        runId: run.id,
        // The workspace step that started this task, so calls chain across the nest.
            parentCallId: run.parent_step_id,
        depth: run.depth,
        nodeId,
        input: { ...(info.text ? { text: info.text } : {}), ...(info.data ? { data: info.data } : {}) },
        budget: { usd: budgetUsd, deadline: deadline.toISOString() },
        permissions: [`call:node:${nodeId}`],
        trace: { traceparent: traceparent(run.root_run_id, stepId) },
        idempotencyKey,
      },
      signal,
      emit: () => {},
    };
  }

  /**
   * Follow an agent run's events in this process. Progress is written to the
   * step as it comes; questions and the result go through a signal, so the
   * run's own worker applies them under its lease.
   */
  private watch(run: RunRow, stepId: string, connectionId: string, handle: AgentRunHandle, deadline: Date): void {
    if (this.watchers.has(stepId)) return;
    const controller = new AbortController();
    this.watchers.set(stepId, controller);
    void (async () => {
      let lines: string[] = [];
      let flushedAt = 0;
      const flush = async () => {
        if (!lines.length) return;
        const add = lines;
        lines = [];
        flushedAt = Date.now();
        await this.db.tx(async (q) => {
          const [row] = await q.query<StepRow>(`select * from run_steps where id = $1 for update`, [stepId]);
          if (row?.status !== "waiting") return;
          const progress = [...(((row.input ?? {}) as ExternalInput).progress ?? []), ...add].slice(-20);
          await this.updateStep(q, run, stepId, `input = input || $2::jsonb`, [json({ progress })]);
        });
      };
      try {
        const { instance } = await this.connections.instance(actorOf(run), connectionId);
        const agent = instance.ports.agent;
        if (!agent) return;
        const ctx = this.externalContext(run, stepId, connectionId, {}, 0, deadline, `${run.id}:${stepId}:watch`, controller.signal);
        for await (const event of agent.streamEvents(handle, ctx)) {
          if (controller.signal.aborted) break;
          if (event.type === "progress") {
            lines.push(event.text.slice(0, 500));
            if (Date.now() - flushedAt > 1_000) await flush();
            continue;
          }
          await flush();
          await this.db.tx((q) => this.engine.signal(q, run.id, "external", { stepId, event } as unknown as Record<string, unknown>));
          if (event.type !== "needs_input") return;
        }
        await flush();
      } catch (err) {
        // A dropped stream is picked up again at the next check (externalCheckMs).
        if (!controller.signal.aborted) console.warn(`[orchestrator] lost the watch on an agent run (step ${stepId}); it resumes shortly:`, err instanceof Error ? err.message : err);
      } finally {
        if (this.watchers.get(stepId) === controller) this.watchers.delete(stepId);
      }
    })();
  }

  /** Waiting agent and automation steps: time out, poll, or watch again after a restart. Returns true when something changed. */
  private async progressExternal(state: LoadedRun): Promise<boolean> {
    const { run } = state;
    let changed = false;
    for (const row of this.current(state.rows).values()) {
      if (row.status !== "waiting" || (row.kind !== "agent" && row.kind !== "automation") || !row.connection_id) continue;
      const step = state.def.steps.find((s) => s.key === row.step_key);
      if (!step || !isExternal(step)) continue;
      const info = (row.input ?? {}) as ExternalInput;
      const started = new Date(row.started_at ?? row.created_at).getTime();
      const due = this.dueOf(state, row, step.timeoutMs);
      if (due !== null && Date.now() >= due) {
        await this.stopExternal(row, info);
        await this.failExternal(run, step, row, { message: this.overdueMessage(state, row, step, step.timeoutMs), code: "timeout" });
        changed = true;
        continue;
      }
      if (step.kind === "agent") {
        if (info.handle) this.watch(run, row.id, row.connection_id, info.handle, new Date(due ?? started + step.timeoutMs));
        continue;
      }
      if (!info.execution || (info.nextCheckAt && new Date(info.nextCheckAt).getTime() > Date.now())) continue;
      let status: WorkflowStatus | null = null;
      try {
        const { instance } = await this.connections.instance(actorOf(run), row.connection_id);
        const flow = instance.ports.workflow;
        if (!flow?.poll) continue;
        status = await flow.poll(info.execution, this.externalContext(run, row.id, row.connection_id, info, 0, new Date(due ?? started + step.timeoutMs), row.idempotency_key ?? row.id, AbortSignal.timeout(30_000)));
      } catch (err) {
        const e = toNodeError(err);
        // A passing outage only delays the next poll; anything else ends the step.
        if (!e.retryable && e.code !== "cancelled") status = { state: "failed", message: e.message, code: e.code };
      }
      if (status && status.state !== "running") {
        await this.applyExternal(run.id, { stepId: row.id, status });
        changed = true;
        continue;
      }
      const polls = (info.polls ?? 0) + 1;
      const progress = status?.state === "running" && status.progress ? { progress: [...(info.progress ?? []), status.progress].slice(-20) } : {};
      await this.db.tx((q) => this.updateStep(q, run, row.id, `input = input || $2::jsonb`, [json({ polls, nextCheckAt: new Date(Date.now() + pollDelay(polls)).toISOString(), ...progress })]));
      changed = true;
    }
    return changed;
  }

  /** Apply what a watcher, a poll or a callback learned about an outside run. */
  private async applyExternal(runId: string, sig: ExternalSignal): Promise<void> {
    const [row] = await this.db.query<StepRow>(`select * from run_steps where id = $1 and run_id = $2`, [sig.stepId, runId]);
    if (!row || row.status !== "waiting") return;
    const [run] = await this.db.query<RunRow>(`select * from runs where id = $1`, [runId]);
    if (!run || TERMINAL.has(run.status)) return;
    const step = run.workflow.steps.find((s) => s.key === row.step_key);
    if (!step || !isExternal(step)) return;
    const info = (row.input ?? {}) as ExternalInput;
    let status = sig.status ?? null;
    if (sig.callback) {
      try {
        const { instance } = await this.connections.instance(actorOf(run), row.connection_id!);
        const flow = instance.ports.workflow;
        if (!flow?.callback || !info.execution) return;
        status = await flow.callback(info.execution, sig.callback.body, sig.callback.headers);
      } catch (err) {
        status = { state: "failed", message: `The callback could not be read: ${toNodeError(err).message}`, code: "invalid_request" };
      }
    }
    let event: AgentEvent | null = sig.event ?? null;
    if (status) {
      if (status.state === "running") {
        if (status.progress) event = { type: "progress", text: status.progress };
      } else if (status.state === "succeeded") {
        event = { type: "completed", text: textOf(status.output), ...(status.output.data !== undefined ? { data: status.output.data } : {}), ...(status.usage ? { usage: status.usage } : {}) };
      } else if (status.state === "failed") {
        event = { type: "failed", message: status.message, ...(status.code ? { code: status.code } : {}), ...(status.retryable !== undefined ? { retryable: status.retryable } : {}) };
      } else {
        event = { type: "failed", message: "The outside workflow was cancelled.", code: "cancelled" };
      }
    }
    if (!event) return;
    switch (event.type) {
      case "progress":
        await this.db.tx((q) => this.updateStep(q, run, row.id, `input = input || $2::jsonb`, [json({ progress: [...(info.progress ?? []), event.text.slice(0, 500)].slice(-20) })]));
        return;
      case "needs_input":
        if (step.kind === "agent") await this.openQuestion(run, step, row, info, event.prompt);
        return;
      case "completed":
        return this.completeExternal(run, step, row, event);
      case "failed":
        return this.failExternal(run, step, row, event);
    }
  }

  private async completeExternal(run: RunRow, step: ExternalStep, row: StepRow, done: { text: string; data?: unknown; usage?: ReportedUsage }): Promise<void> {
    const [conn] = await this.db.query<{ config: Record<string, unknown>; module_id: string }>(`select config, module_id from connections where id = $1`, [row.connection_id]);
    const ms = Date.now() - new Date(row.started_at ?? row.created_at).getTime();
    const reported = typeof done.usage?.costUsd === "number" && Number.isFinite(done.usage.costUsd);
    // Reported cost when the agent gives one; otherwise the prices set on the connection (COST-004, COST-006).
    const cost = reported ? Math.max(0, done.usage!.costUsd!) : priceOf(conn?.config ?? {}, ms / 60_000);
    const output = done.text || (done.data !== undefined ? JSON.stringify(done.data) : "");
    const tokensIn = Math.max(0, Math.round(done.usage?.inputTokens ?? 0));
    const tokensOut = Math.max(0, Math.round(done.usage?.outputTokens ?? 0));
    await this.db.tx(async (q) => {
      const [live] = await q.query<{ status: string }>(`select status from run_steps where id = $1 for update`, [row.id]);
      if (live?.status !== "waiting") return;
      await this.updateStep(
        q,
        run,
        row.id,
        `status = 'succeeded', output = $2, tokens_in = $3, tokens_out = $4, cost_usd = $5, cost_source = $6, latency_ms = $7, finished_at = now(), input = input - 'asking' - 'question'`,
        [output, tokensIn, tokensOut, cost, reported ? "reported" : "estimated", ms],
      );
      const reservationId = await settleFor(q, row.id, cost);
      await q.query(
        `insert into usage_ledger (id, org_id, workspace_id, run_id, step_id, connection_id, role_key, module_id, model, tokens_in, tokens_out, cost_usd, cost_source, reservation_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [newId(), run.org_id, run.workspace_id, run.id, row.id, row.connection_id, row.role_key, conn?.module_id ?? null, (row.input as ExternalInput | null)?.skill ?? (row.input as ExternalInput | null)?.workflow ?? null, tokensIn, tokensOut, cost, reported ? "reported" : "estimated", reservationId],
      );
      await q.query(`update runs set cost_usd = cost_usd + $2, call_count = call_count + 1 where id = $1`, [run.id, cost]);
      await this.closeQuestion(q, row.id);
      await q.query(`update external_callbacks set used_at = now() where step_id = $1 and used_at is null`, [row.id]);
      await this.emitRun(q, run.id);
    });
    this.watchers.get(row.id)?.abort();
  }

  private async failExternal(run: RunRow, step: ExternalStep, row: StepRow, failed: { message: string; code?: string; retryable?: boolean }): Promise<void> {
    const ms = Date.now() - new Date(row.started_at ?? row.created_at).getTime();
    await this.db.tx(async (q) => {
      const [live] = await q.query<{ status: string }>(`select status from run_steps where id = $1 for update`, [row.id]);
      if (live?.status !== "waiting") return;
      await releaseFor(q, row.id);
      await q.query(`update runs set call_count = call_count + 1 where id = $1`, [run.id]);
      await this.closeQuestion(q, row.id);
      await q.query(`update external_callbacks set used_at = now() where step_id = $1 and used_at is null`, [row.id]);
      await this.failStep(q, run, step, row.id, row.attempt, failed.message || "The outside system reported a failure.", failed.code ?? "unavailable", failed.retryable ?? false, ms);
      await q.query(`update runs set status = ${this.resumeStatus} where id = $1 and status = 'waiting'`, [run.id]);
    });
    this.watchers.get(row.id)?.abort();
  }

  /** An agent asks a person (MESH-006): one inbox item on the task, with the full path; the answer goes back to the agent. */
  private async openQuestion(run: RunRow, step: AgentStep, row: StepRow, info: ExternalInput, prompt: string): Promise<void> {
    // The same question seen again after a watch was picked up is not asked twice.
    if (info.asking && info.question === prompt) return;
    if (step.onQuestion === "fail") {
      await this.stopExternal(row, info);
      return this.failExternal(run, step, row, { message: `The agent asked a question, and this step fails on questions: ${prompt}`, code: "refused" });
    }
    const [role] = await this.db.query<{ name: string }>(`select name from roles where workspace_id = $1 and key = $2`, [run.workspace_id, step.role]);
    const who = role?.name ?? labelOf(step);
    await this.db.tx(async (q) => {
      const [live] = await q.query<{ status: string }>(`select status from run_steps where id = $1 for update`, [row.id]);
      if (live?.status !== "waiting") return;
      // A new question replaces one that was never answered.
      await this.closeQuestion(q, row.id);
      const approvalId = newId();
      await q.query(`insert into approvals (id, org_id, run_id, step_id, title, body) values ($1, $2, $3, $4, $5, $6)`, [
        approvalId,
        run.org_id,
        run.id,
        row.id,
        `${who} asks`,
        prompt,
      ]);
      await this.updateStep(q, run, row.id, `input = input || $2::jsonb`, [json({ asking: approvalId, question: prompt })]);
      await this.notify(q, run, {
        kind: "question",
        title: `${who} asks: ${run.title}`,
        body: prompt.slice(0, 4_000),
        path: await this.path(q, run, `${labelOf(step)} asks`),
        action: "answer",
        approvalId,
      });
      await q.query(`update runs set status = 'waiting' where id = $1 and status not in ${TERMINAL_SQL}`, [run.id]);
      await this.emitRun(q, run.id);
      await this.touchParent(q, run);
    });
  }

  /** Cancel an open question and resolve its inbox items. */
  private async closeQuestion(q: Queryable, stepId: string): Promise<void> {
    await q.query(`update approvals set decision = 'cancelled', decided_at = now() where step_id = $1 and decision is null`, [stepId]);
    const items = await q.query<{ id: string; user_id: string }>(
      `update inbox_items set resolved = true where resolved = false and approval_id in (select id from approvals where step_id = $1) returning id, user_id`,
      [stepId],
    );
    for (const item of items) await this.emitInbox(q, item.user_id, item.id);
  }

  /** A person answered an agent's question, or stopped the agent. Returns false when the approval is not an agent's question. */
  /** A person answered an "Ask first" rule: allowed, the step runs again from the start; otherwise it fails. */
  private async answerRule(runId: string, answer: { approvalId: string; decision: Decision; note: string }): Promise<boolean> {
    const [approval] = await this.db.query<{ kind: string; step_id: string }>(`select kind, step_id from approvals where id = $1 and run_id = $2`, [answer.approvalId, runId]);
    if (approval?.kind !== "rule") return false;
    await this.db.tx(async (q) => {
      const [run] = await q.query<RunRow>(`select * from runs where id = $1 for update`, [runId]);
      if (!run || TERMINAL.has(run.status)) return;
      const [row] = await q.query<StepRow>(`select * from run_steps where id = $1`, [approval.step_id]);
      if (!row || row.status !== "waiting") return;
      const step = run.workflow.steps.find((s) => s.key === row.step_key);
      if (answer.decision === "approve") {
        await this.updateStep(q, run, row.id, `status = 'pending', output = null, input = input - 'askingRule'`, []);
      } else if (step) {
        const why = answer.note ? `Not allowed by a person: ${answer.note}` : "Not allowed: a person rejected it when the task asked.";
        await this.failStep(q, run, step, row.id, row.attempt, why, "refused");
      }
      await q.query(`update runs set status = ${this.resumeStatus} where id = $1 and status = 'waiting'`, [runId]);
      await this.emitRun(q, runId);
      await this.touchParent(q, run);
    });
    return true;
  }

  private async answerAgent(runId: string, answer: { approvalId: string; decision: Decision; note: string }): Promise<boolean> {
    const [row] = await this.db.query<StepRow>(`select s.* from approvals a join run_steps s on s.id = a.step_id where a.id = $1 and s.run_id = $2`, [answer.approvalId, runId]);
    if (!row || row.kind !== "agent") return false;
    const info = (row.input ?? {}) as ExternalInput;
    if (row.status !== "waiting" || info.asking !== answer.approvalId || !info.handle) return true;
    const [run] = await this.db.query<RunRow>(`select * from runs where id = $1`, [runId]);
    const step = run?.workflow.steps.find((s) => s.key === row.step_key);
    if (!run || TERMINAL.has(run.status) || !step || step.kind !== "agent") return true;
    if (answer.decision === "reject") {
      await this.stopExternal(row, info);
      await this.failExternal(run, step, row, { message: answer.note ? `Stopped by a person: ${answer.note}` : "Stopped by a person instead of answering.", code: "refused" });
      return true;
    }
    try {
      const { instance } = await this.connections.instance(actorOf(run), row.connection_id!);
      const started = new Date(row.started_at ?? row.created_at).getTime();
      await instance.ports.agent!.provideInput(
        info.handle,
        answer.note,
        this.externalContext(run, row.id, row.connection_id!, info, 0, new Date(started + step.timeoutMs), row.idempotency_key ?? row.id, AbortSignal.timeout(30_000)),
      );
    } catch (err) {
      const e = toNodeError(err);
      await this.stopExternal(row, info);
      await this.failExternal(run, step, row, { message: `The answer could not be sent to the agent: ${e.message}`, code: e.code });
      return true;
    }
    await this.db.tx(async (q) => {
      const progress = [...(info.progress ?? []), `Answered: ${answer.note.slice(0, 200)}`].slice(-20);
      await this.updateStep(q, run, row.id, `input = (input - 'asking' - 'question') || $2::jsonb`, [json({ progress })]);
      await q.query(`update runs set status = ${this.resumeStatus} where id = $1 and status = 'waiting'`, [runId]);
      await this.emitRun(q, runId);
      await this.touchParent(q, run);
    });
    return true;
  }

  /** Ask the outside system to stop a run. Where it cannot, the result is discarded (SRS 5.2). */
  private async stopExternal(row: StepRow, info: ExternalInput): Promise<void> {
    this.watchers.get(row.id)?.abort();
    if (!row.connection_id || info.cancelSent || (!info.handle && !info.execution)) return;
    await this.db.query(`update run_steps set input = coalesce(input, '{}'::jsonb) || '{"cancelSent": true}'::jsonb where id = $1`, [row.id]);
    const [run] = await this.db.query<RunRow>(`select * from runs where id = $1`, [row.run_id]);
    if (!run) return;
    try {
      const { instance } = await this.connections.instance(actorOf(run), row.connection_id);
      if (row.kind === "agent" && info.handle) await instance.ports.agent?.cancel(info.handle);
      if (row.kind === "automation" && info.execution) await instance.ports.workflow?.cancel?.(info.execution);
    } catch (err) {
      console.warn(`[orchestrator] could not stop an outside run (step ${row.id}); its result will be ignored:`, err instanceof Error ? err.message : err);
    }
  }

  /** Outside runs of steps that were cancelled or superseded: ask their systems to stop. */
  private async cancelExternal(runIds: string[]): Promise<void> {
    const rows = await this.db.query<StepRow>(
      `select * from run_steps where run_id = any($1::uuid[]) and kind in ('agent', 'automation') and status in ('cancelled', 'superseded')
         and coalesce(input->>'cancelSent', 'false') <> 'true' and (input ? 'handle' or input ? 'execution')`,
      [runIds],
    );
    for (const row of rows) await this.stopExternal(row, (row.input ?? {}) as ExternalInput);
  }

  /**
   * A POST to a one-time callback URL (Workflow port). Checked here and
   * applied by the run's own worker. False when the token is unknown or spent.
   */
  async deliverCallback(token: string, body: unknown, headers: Record<string, string>): Promise<boolean> {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return false;
    return this.db.tx(async (q) => {
      const [cb] = await q.query<{ run_id: string; step_id: string }>(
        `select c.run_id, c.step_id from external_callbacks c join run_steps s on s.id = c.step_id
          where c.token_hash = $1 and c.used_at is null and s.status in ('running', 'waiting')`,
        [hashToken(token)],
      );
      if (!cb) return false;
      await this.engine.signal(q, cb.run_id, "external", { stepId: cb.step_id, callback: { body, headers } });
      return true;
    });
  }

  // ------------------------------------------------- workspace steps (WF-008)

  /**
   * What a workspace step calls, or why it cannot: the workspace (this one for
   * "self"), the task type there, and the step to stop at.
   */
  private async callTarget(q: Queryable, orgId: string, workspaceId: string, step: WorkspaceStep): Promise<CallTarget | string> {
    const targetId = step.workspace === "self" ? workspaceId : step.workspace;
    const [row] = await q.query<{ id: string; name: string; budget_task_usd: string; budget_month_usd: string }>(
      `select id, name, budget_task_usd, budget_month_usd from workspaces where id = $1 and org_id = $2 and archived_at is null`,
      [targetId, orgId],
    );
    const label = labelOf(step);
    if (!row) return `${label} calls a workspace that no longer exists.`;
    const [tt] = await q.query<{ id: string; name: string; input_fields: InputField[]; workflow: WorkflowDefinition }>(
      `select id, name, input_fields, workflow from task_types where workspace_id = $1 and key = $2 and archived_at is null`,
      [row.id, step.taskType],
    );
    if (!tt) return `${label} calls task type "${step.taskType}", which ${row.name} does not have.`;
    if (step.until && !tt.workflow.steps.some((s) => s.key === step.until)) return `${label} runs ${tt.name} up to "${step.until}", but it has no such step.`;
    return {
      workspaceId: row.id,
      workspaceName: row.name,
      taskTypeId: tt.id,
      taskTypeName: tt.name,
      inputFields: tt.input_fields,
      workflow: tt.workflow,
      budgetTaskUsd: num(row.budget_task_usd),
      budgetMonthUsd: num(row.budget_month_usd),
    };
  }

  /** The person who started the task, as a principal, so sub-tasks get exactly their access. */
  private async creator(q: Queryable, run: RunRow): Promise<Principal | null> {
    if (!run.created_by) return null;
    const [m] = await q.query<{ role: string }>(`select role from memberships where org_id = $1 and user_id = $2`, [run.org_id, run.created_by]);
    return m && isRole(m.role) ? { orgId: run.org_id, userId: run.created_by, role: m.role, scopes: null, via: "session" } : null;
  }

  /** Start a workspace step: check the call, plan the runs, and start the first ones, in one transaction. */
  private async startCall(state: LoadedRun, step: WorkspaceStep, pending: StepRow | undefined): Promise<void> {
    const { run } = state;
    const attempt = pending?.attempt ?? (await this.nextAttempt(this.db, run.id, step.key));
    const stepId = pending?.id ?? newId();
    const fail = (message: string, code: string | null = null) =>
      this.db.tx(async (q) => {
        if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
        await this.failStep(q, run, step, stepId, attempt, message, code);
      });

    const target = await this.callTarget(this.db, run.org_id, run.workspace_id, step);
    if (typeof target === "string") return void (await fail(target));
    // Loop guards: recursion ends at a depth, and a task tree has a size.
    if (run.depth + 1 > this.opts.maxDepth) {
      return void (await fail(`Stopped: sub-tasks may nest ${this.opts.maxDepth} deep, and this one would be deeper. Check that the workflow does not call itself without a way to stop.`));
    }
    const [tree] = await this.db.query<{ n: string }>(`select count(*) as n from runs where root_run_id = $1 and id <> $1`, [run.root_run_id]);
    if (num(tree?.n) >= this.opts.maxSubtasks) return void (await fail(`Stopped: this task reached its cap of ${this.opts.maxSubtasks} sub-tasks.`));
    const who = await this.creator(this.db, run);
    if (!who || !(await this.access.can(this.db, who, "task:run", target.workspaceId))) {
      return void (await fail(`The person who started this task cannot run tasks in ${target.workspaceName}.`, "refused"));
    }

    const ctx = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links) };
    let total = 1;
    let items: unknown[] | null = null;
    if (step.repeat?.mode === "times") total = step.repeat.count;
    if (step.repeat?.mode === "until") total = step.repeat.max;
    if (step.repeat?.mode === "each") {
      items = listItems(render(step.repeat.items, ctx));
      if (items.length > step.repeat.max) {
        return void (await fail(`${labelOf(step)} would run ${items.length} times, more than its limit of ${step.repeat.max}.`));
      }
      total = items.length;
    }
    const callInput: CallInput = { workspaceId: target.workspaceId, workspaceName: target.workspaceName, taskTypeId: target.taskTypeId, taskTypeName: target.taskTypeName, total, items };

    try {
      await this.db.tx(async (q) => {
        if (!pending) await this.insertStep(q, run, step, attempt, { status: "pending", id: stepId });
        await this.updateStep(q, run, stepId, `status = 'waiting', started_at = now(), node_label = $2, input = $3::jsonb`, [
          `${target.workspaceName} › ${target.taskTypeName}${step.until ? ` (up to ${step.until})` : ""}`,
          json(callInput),
        ]);
        await q.query(`update runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1 and status in ('queued', 'waiting')`, [run.id]);
        if (total === 0) {
          // Nothing to repeat over: the step is done with an empty list.
          await this.updateStep(q, run, stepId, `status = 'succeeded', output = '[]', finished_at = now()`, []);
        } else {
          const first = step.detached ? total : step.repeat?.mode === "until" ? 1 : Math.min(total, step.repeat && "parallel" in step.repeat ? step.repeat.parallel : 1);
          const ids: string[] = [];
          for (let i = 1; i <= first; i++) ids.push(await this.startChild(q, run, step, stepId, target, ctx, i, items?.[i - 1], undefined, first - i + (step.detached ? 2 : 1)));
          if (step.detached) await this.updateStep(q, run, stepId, "status='succeeded', output=$2, finished_at=now()", [JSON.stringify(ids)]);
        }
        await this.emitRun(q, run.id);
      });
    } catch (err) {
      if (!(err instanceof UbyssError)) throw err;
      await fail(err.detail ?? err.message, err.status === 402 ? "budget_exceeded" : err.status === 409 ? "loop_detected" : "invalid_request");
    }
  }

  /**
   * Insert one sub-task. Its budget is a share of what the parent has left,
   * held back from the parent until the sub-task finishes and its cost rolls up.
   */
  private async startChild(
    q: Queryable,
    run: RunRow,
    step: WorkspaceStep,
    stepId: string,
    target: CallTarget,
    ctx: { input: Record<string, string>; steps: Record<string, { output: string }> },
    iteration: number,
    item: unknown,
    previous: string | undefined,
    slots: number,
  ): Promise<string> {
    const brief: Record<string, string> = {};
    for (const field of target.inputFields) {
      const template = step.inputs[field.key];
      if (template !== undefined) brief[field.key] = render(template, { ...ctx, loop: { index: iteration, item, ...(previous !== undefined ? { previous } : {}) } });
    }
    Object.assign(brief, withDefaults(target.inputFields, brief));
    const errors = validateBrief(target.inputFields, brief);
    if (errors.length) throw invalid(errors.map((e) => `${labelOf(step)}: ${e}`));

    const [parent] = await q.query<{ budget_usd: string; cost_usd: string; held: string; committed: string }>(
      `select r.budget_usd, r.cost_usd,
              coalesce((select sum(reserved_usd) from budget_reservations b where b.run_id = r.id and b.status = 'held'), 0) as held,
              coalesce((select sum(c.budget_usd) from runs c where c.parent_run_id = r.id and c.status not in ${TERMINAL_SQL}), 0) as committed
         from runs r where r.id = $1 for update`,
      [run.id],
    );
    const left = num(parent?.budget_usd) - num(parent?.cost_usd) - num(parent?.held) - num(parent?.committed);
    const budget = Math.min(target.budgetTaskUsd, left / Math.max(1, slots));
    if (!(budget > 1e-6)) throw budgetBlocked(`No task budget is left for ${labelOf(step)} (${iteration > 1 ? `run ${iteration}` : "its sub-task"}).`);
    const [month] = await q.query<{ spent: string; held: string }>(
      `select coalesce((select sum(cost_usd) from usage_ledger u where u.workspace_id = $1 and u.at >= $2), 0) as spent,
              coalesce((select sum(reserved_usd) from budget_reservations b where b.workspace_id = $1 and b.status = 'held'), 0) as held`,
      [target.workspaceId, monthStart()],
    );
    if (num(month?.spent) + num(month?.held) >= target.budgetMonthUsd) {
      throw budgetBlocked(`${target.workspaceName} has used its $${target.budgetMonthUsd.toFixed(2)} monthly budget.`);
    }

    // Loop guard (MESH-012): a task that starts the task it came from, with the same brief, can only go round.
    const [same] = await q.query<{ title: string }>(
      `with recursive up as (
         select id, parent_run_id, task_type_id, brief, title from runs where id = $1
         union all
         select p.id, p.parent_run_id, p.task_type_id, p.brief, p.title from runs p join up on up.parent_run_id = p.id
       )
       select title from up where task_type_id = $2 and brief = $3::jsonb limit 1`,
      [run.id, target.taskTypeId, json(brief)],
    );
    if (same) {
      throw new UbyssError(409, "Loop", `Stopped: ${labelOf(step)} would start "${target.taskTypeName}" again with the same brief as a task above it. That can only go round in circles.`);
    }
    // What the sub-task may use: everything above it still applies, plus this workspace's own limits.
    const inherited = { rules: await this.policies.inheritedFor(q, run) };

    const id = newId();
    const firstField = target.inputFields.find((f) => brief[f.key]);
    const base = (firstField ? brief[firstField.key]! : target.taskTypeName).replace(/\s+/g, " ").trim();
    const title = (step.repeat ? `#${iteration} · ${base}` : base).slice(0, 120);
    await q.query(
      `insert into runs (id, org_id, workspace_id, task_type_id, parent_run_id, parent_step_id, iteration, root_run_id, depth, title, brief, workflow, status, budget_usd, created_by, inherited)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, 'queued', $13, $14, $15::jsonb)`,
      [
        id,
        run.org_id,
        target.workspaceId,
        target.taskTypeId,
        run.id,
        stepId,
        iteration,
        run.root_run_id,
        run.depth + 1,
        title,
        json(brief),
        json(await this.forecast(q,run.org_id,target.taskTypeId,step.until ? truncateWorkflow(target.workflow, step.until) : target.workflow,await this.roles(q,target.workspaceId),brief)),
        budget,
        run.created_by,
        json(inherited),
      ],
    );
    await this.engine.wake(q, id);
    await this.emitRun(q, id);
    return id;
  }

  /**
   * Move waiting workspace steps forward from their sub-tasks: fail on a
   * failed sub-task or the timeout, start the next repeats, or finish with the
   * output. Returns true when anything changed.
   */
  private async progressCalls(state: LoadedRun): Promise<boolean> {
    const { run } = state;
    let changed = false;
    for (const row of this.current(state.rows).values()) {
      // A built-in agent waiting on a task it called carries on once that task ends (MVP item 37).
      const waitingOn = row.kind === "assistant" && row.status === "waiting" ? (row.input as { agent?: AgentState } | null)?.agent?.waiting : undefined;
      if (waitingOn?.kind === "task") {
        const [child] = await this.db.query<{ status: string }>(`select status from runs where id = $1`, [waitingOn.runId]);
        if (!child || TERMINAL.has(child.status)) {
          await this.db.tx(async (q) => {
            await this.updateStep(q, run, row.id, `status = 'pending'`, []);
            await this.emitRun(q, run.id);
          });
          changed = true;
        }
        continue;
      }
      if (row.kind !== "workspace" || row.status !== "waiting") continue;
      const step = state.def.steps.find((s) => s.key === row.step_key);
      if (!step || step.kind !== "workspace") continue;
      const info = row.input as unknown as CallInput;
      const children = await this.db.query<ChildRow>(
        `select id, status, output, error, iteration, cost_usd from runs where parent_step_id = $1 order by iteration, created_at`,
        [row.id],
      );
      const active = children.filter((c) => !TERMINAL.has(c.status));
      const of = info.total > 1 && step.repeat?.mode !== "until" ? ` of ${info.total}` : "";
      const stopAll = async (q: Queryable, message: string) => {
        const ids: string[] = [];
        for (const c of active) {
          const [live] = await q.query<RunRow>(`select * from runs where id = $1 and status not in ${TERMINAL_SQL} for update`, [c.id]);
          if (live) ids.push(...(await this.cancelTree(q, live, "Cancelled because a sibling sub-task failed or the call timed out.")));
        }
        await this.failStep(q, run, step, row.id, row.attempt, message, null);
        return ids;
      };

      const bad = children.find((c) => c.status === "failed" || c.status === "cancelled");
      const due = this.dueOf(state, row, step.timeoutMs);
      const overdue = due !== null && Date.now() > due;
      if (bad || overdue) {
        const message = bad
          ? `Sub-task ${bad.iteration}${of} ${bad.status === "cancelled" ? "was cancelled" : "failed"}${bad.error ? `: ${bad.error}` : "."}`
          : this.overdueMessage(state, row, step, step.timeoutMs);
        this.abortCalls(await this.db.tx((q) => stopAll(q, message)));
        changed = true;
        continue;
      }

      const done = children.filter((c) => c.status === "succeeded");
      const ctx = { input: run.brief, vars: state.vars, steps: this.stepOutputs(state.rows, state.links) };
      const succeed = (output: string) =>
        this.db.tx(async (q) => {
          const cost = children.reduce((n, c) => n + num(c.cost_usd), 0);
          await this.updateStep(q, run, row.id, `status = 'succeeded', output = $2, cost_usd = $3, finished_at = now()`, [output, cost]);
          await this.emitRun(q, run.id);
        });
      const startMore = (from: number, count: number, previous?: string) =>
        this.db.tx(async (q) => {
          const target = await this.callTarget(q, run.org_id, run.workspace_id, step);
          if (typeof target === "string") throw invalid([target]);
          for (let i = 0; i < count; i++) await this.startChild(q, run, step, row.id, target, ctx, from + i, info.items?.[from + i - 1], previous, count - i);
        });
      const tryStart = async (from: number, count: number, previous?: string) => {
        try {
          await startMore(from, count, previous);
        } catch (err) {
          if (!(err instanceof UbyssError)) throw err;
          this.abortCalls(await this.db.tx((q) => stopAll(q, err.detail ?? err.message)));
        }
        changed = true;
      };

      const repeat = step.repeat;
      if (repeat?.mode === "until") {
        if (active.length > 0) continue;
        const last = children.at(-1);
        if (last && (last.output ?? "").toLowerCase().includes(repeat.stopWhen.toLowerCase())) {
          await succeed(last.output ?? "");
          changed = true;
        } else if (children.length < repeat.max) {
          await tryStart(children.length + 1, 1, last?.output ?? "");
        } else {
          await this.db.tx((q) => this.failStep(q, run, step, row.id, row.attempt, `Ran ${repeat.max} times and no output contained "${repeat.stopWhen}".`, null));
          changed = true;
        }
        continue;
      }

      if (done.length === info.total) {
        await succeed(step.repeat ? JSON.stringify(done.map((c) => c.output ?? "")) : (done[0]?.output ?? ""));
        changed = true;
        continue;
      }
      const parallel = step.repeat && "parallel" in step.repeat ? step.repeat.parallel : 1;
      const room = Math.min(parallel - active.length, info.total - children.length);
      if (room > 0) await tryStart(children.length + 1, room);
    }
    return changed;
  }

  /** A sub-task finished: add its cost to the step and task that started it, and wake that task. */
  private async childFinished(q: Queryable, run: RunRow): Promise<void> {
    if (!run.parent_run_id) return;
    const [live] = await q.query<{ cost_usd: string }>(`select cost_usd from runs where id = $1`, [run.id]);
    const cost = num(live?.cost_usd);
    if (cost > 0) {
      await q.query(`update runs set cost_usd = cost_usd + $2 where id = $1`, [run.parent_run_id, cost]);
      if (run.parent_step_id) await q.query(`update run_steps set cost_usd = cost_usd + $2 where id = $1`, [run.parent_step_id, cost]);
    }
    await this.engine.wake(q, run.parent_run_id);
  }

  /** Let the task that started this sub-task look again (an approval opened or was answered). */
  private async touchParent(q: Queryable, run: Pick<RunRow, "parent_run_id">): Promise<void> {
    if (run.parent_run_id) await this.engine.wake(q, run.parent_run_id);
  }

  // --------------------------------------------------------- loops (WF-010)

  /**
   * The innermost loop a step is part of, as template variables:
   * {{loop.index}} is the round, {{loop.previous}} what the last round ended with.
   */
  private loopVars(state: Pick<LoadedRun, "run" | "def">, key: string): { loop?: { index: number; previous: string } } {
    let best: { size: number; end: string } | null = null;
    for (const step of state.def.steps) {
      if (!step.loop) continue;
      const round = loopRound(state.def, step);
      if (round.has(key) && (!best || round.size < best.size)) best = { size: round.size, end: step.key };
    }
    if (!best) return {};
    const st = state.run.loops?.[best.end];
    return { loop: { index: st?.round ?? 1, previous: st?.previous ?? "" } };
  }

  /** A loop starting at this step, past its first round, that should hear how the last one ended. */
  private carryFor(state: LoadedRun, key: string): { round: number; previous: string } | null {
    for (const step of state.def.steps) {
      const st = state.run.loops?.[step.key];
      if (step.loop?.to === key && step.loop.carry && st && st.round > 1 && st.previous) return st;
    }
    return null;
  }

  /**
   * Decide finished loop ends: when the rules do not hold yet and rounds are
   * left, supersede the loop's steps so they run again. Returns true when the
   * run changed.
   */
  private async progressLoops(state: LoadedRun): Promise<boolean> {
    const { run, def } = state;
    const current = this.current(state.rows);
    for (const step of def.steps) {
      if (!step.loop) continue;
      const row = current.get(step.key);
      if (!row || (row.status !== "succeeded" && row.status !== "skipped")) continue;
      const output = row.output ?? "";
      if (step.loop.until && testCondition(step.loop.until, output)) continue;
      const round = run.loops?.[step.key]?.round ?? 1;
      // No progress: a round that ended exactly where the last one did will not do better next time.
      // Only an exact repeat counts: a checker's "6/10, improve the intro" can read alike while the work improves.
      const previous = run.loops?.[step.key]?.previous;
      const flat = (t: string) => t.replace(/\s+/g, " ").trim();
      const stalled = round > 1 && typeof previous === "string" && flat(previous).length > 0 && flat(previous) === flat(output);
      if (stalled && step.loop.onMax === "fail") {
        await this.finishRun(state, "failed", `${labelOf(step)} gave the same result in round ${round} as in round ${round - 1}, and its rules never held. Stopped instead of looping on without progress.`);
        return true;
      }
      if (stalled) continue;
      if (round >= step.loop.max) {
        if (step.loop.onMax === "fail") {
          await this.finishRun(state, "failed", `${labelOf(step)} looped ${step.loop.max} time${step.loop.max === 1 ? "" : "s"} and its rules never held.`);
          return true;
        }
        continue;
      }
      const body = loopBody(def, step);
      await this.db.tx(async (q) => {
        const live = await q.query<StepRow>(`select * from run_steps where run_id = $1 and status <> 'superseded' and step_key = any($2::text[])`, [run.id, [...body]]);
        for (const r of live) {
          if (r.status === "waiting") {
            const gone = await q.query<{ id: string }>(`update approvals set decision = 'cancelled', decided_at = now() where step_id = $1 and decision is null returning id`, [r.id]);
            for (const a of gone) {
              const items = await q.query<{ id: string; user_id: string }>(`update inbox_items set resolved = true where approval_id = $1 returning id, user_id`, [a.id]);
              for (const item of items) await this.emitInbox(q, item.user_id, item.id);
            }
          }
          await this.updateStep(q, run, r.id, `status = 'superseded'`, []);
        }
        // Loops inside this one start over at round 1 next time round.
        const loops = { ...(run.loops ?? {}) };
        for (const inner of def.steps) if (inner.loop && inner.key !== step.key && body.has(inner.key)) delete loops[inner.key];
        loops[step.key] = { round: round + 1, previous: output };
        if (step.loop?.delay) {
          const first = def.steps.find(s => s.key === step.loop!.to)!;
          await this.insertStep(q, { ...run, loops }, first, await this.nextAttempt(q, run.id, first.key), {
            status: "pending", retryAt: new Date(Date.now() + step.loop.delay * 1000),
          });
        }
        await q.query(`update runs set loops = $2::jsonb where id = $1`, [run.id, json(loops)]);
        await this.emitRun(q, run.id);
      });
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ helpers

  private async taskType(q: Queryable, actor: Actor, workspaceId: string, taskTypeId: string) {
    const [tt] = await q.query<{ planner_enabled: boolean; id: string; key: string; name: string; input_fields: InputField[]; workflow: WorkflowDefinition; draft: { template: { inputFields: InputField[]; workflow: WorkflowDefinition }; problems: string[] } | null }>(
      `select w.planner_enabled, t.id, t.key, t.name, t.input_fields, t.workflow, t.draft from task_types t join workspaces w on w.id = t.workspace_id
        where t.id = $1 and t.workspace_id = $2 and w.org_id = $3 and w.archived_at is null and t.archived_at is null`,
      [taskTypeId, workspaceId, actor.orgId],
    );
    if (!tt) throw notFound("Task type");
    return tt;
  }

  private async roles(q: Queryable, workspaceId: string): Promise<Map<string, RoleRow>> {
    const rows = await q.query<RoleRow>(`select key, name, instructions, connection_id, model, effort from roles where workspace_id = $1`, [workspaceId]);
    return new Map(rows.map((r) => [r.key, r]));
  }

  private async nextAttempt(q: Queryable, runId: string, key: string): Promise<number> {
    const [row] = await q.query<{ attempt: number }>(`select coalesce(max(attempt), 0) as attempt from run_steps where run_id = $1 and step_key = $2`, [runId, key]);
    return num(row?.attempt) + 1;
  }

  private async insertStep(
    q: Queryable,
    run: RunRow,
    step: Step,
    attempt: number,
    opts: { status: string; id?: string; output?: string; feedback?: string; retryAt?: Date; started?: boolean; askingRule?: string },
  ): Promise<string> {
    const id = opts.id ?? newId();
    const [row] = await q.query<StepRow>(
      `insert into run_steps (id, run_id, step_key, kind, attempt, status, output, feedback, retry_at, started_at, role_key, round, input)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${opts.started ? "now()" : "null"}, $10, $11, $12::jsonb) returning *`,
      [
        id,
        run.id,
        step.key,
        step.kind,
        attempt,
        opts.status,
        opts.output ?? null,
        opts.feedback ?? null,
        opts.retryAt?.toISOString() ?? null,
        "role" in step ? step.role : null,
        this.loopVars({ run, def: run.workflow }, step.key).loop?.index ?? 1,
        opts.askingRule ? json({ askingRule: opts.askingRule }) : null,
      ],
    );
    await emit(q, this.runTopics(run), { type: "step.updated", runId: run.id, step: toStepDto(row!) });
    return id;
  }

  private async updateStep(q: Queryable, run: RunRow, stepId: string, set: string, params: unknown[]): Promise<void> {
    const [row] = await q.query<StepRow>(`update run_steps set ${set} where id = $1 returning *`, [stepId, ...params]);
    if (row) await emit(q, this.runTopics(run), { type: "step.updated", runId: run.id, step: toStepDto(row) });
  }

  private runTopics(run: Pick<RunRow, "id" | "workspace_id">): string[] {
    return [topics.workspaceRuns(run.workspace_id), topics.run(run.id)];
  }

  private async emitRun(q: Queryable, runId: string): Promise<void> {
    const summary = await loadRunSummary(q, runId);
    if (summary) await emit(q, [topics.workspaceRuns(summary.workspaceId), topics.run(runId)], { type: "run.updated", run: summary });
  }

  private async emitInbox(q: Queryable, userId: string, itemId: string): Promise<void> {
    const item = await loadInboxItem(q, itemId);
    if (item) await emit(q, [topics.inbox(userId)], { type: "inbox.updated", item });
  }

  private async notify(
    q: Queryable,
    run: RunRow,
    item: { kind: string; title: string; body: string; path: string; action: string | null; approvalId?: string; urgent?: boolean },
  ): Promise<void> {
    if (!run.created_by) return;
    const id = newId();
    // Delivery beyond the inbox (desktop, push, digest) is the Notifier's job, after commit.
    await q.query(
      `insert into inbox_items (id, org_id, user_id, workspace_id, run_id, approval_id, kind, title, body, path, action, urgent)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [id, run.org_id, run.created_by, run.workspace_id, run.id, item.approvalId ?? null, item.kind, item.title, item.body, item.path, item.action, item.urgent ?? false],
    );
    await this.emitInbox(q, run.created_by, id);
  }

  private async resolveRunInbox(q: Queryable, runId: string): Promise<void> {
    const items = await q.query<{ id: string; user_id: string }>(
      `update inbox_items set resolved = true where run_id = $1 and resolved = false and kind in ('approval', 'budget', 'question') returning id, user_id`,
      [runId],
    );
    for (const item of items) await this.emitInbox(q, item.user_id, item.id);
  }

  /** "Workspace > Task > step", so a gate deep in a nest shows where it came from (SRS 5.3). */
  private async path(q: Queryable, run: RunRow, leaf: string): Promise<string> {
    const titles = [run.title];
    let top: Pick<RunRow, "workspace_id" | "parent_run_id"> = run;
    for (let i = 0; i < 20 && top.parent_run_id; i++) {
      const [parent] = await q.query<Pick<RunRow, "workspace_id" | "parent_run_id" | "title">>(`select workspace_id, parent_run_id, title from runs where id = $1`, [top.parent_run_id]);
      if (!parent) break;
      titles.unshift(parent.title);
      top = parent;
    }
    const [ws] = await q.query<{ name: string }>(`select name from workspaces where id = $1`, [top.workspace_id]);
    return [ws?.name, ...titles, leaf].filter(Boolean).join(" > ");
  }
}

/**
 * The AI router's prompt. The text to sort comes first, so the answer can be
 * checked against it; the model answers with one category key.
 */
/** Passages as the text a later step reads: numbered, each with where it came from, so they can be cited. */
export function formatPassages(passages: Passage[]): string {
  return passages
    .map((p, i) => {
      const title = p.source.title?.trim() || p.source.id;
      const where = p.source.uri && p.source.uri !== title ? ` (${p.source.uri})` : "";
      return `[${i + 1}] ${title}${where}\n${p.text.trim()}`;
    })
    .join("\n\n");
}

function classifyPrompt(step: ClassifyStep, value: string): string {
  const options = step.categories.map((c) => `- ${c.key}: ${c.label}${c.description ? ` (${c.description})` : ""}`);
  if (step.other) options.push("- other: fits none of the above");
  return `${value}\n\n---\nSort the text above into exactly one of these categories:\n${options.join("\n")}\n\nAnswer with the category key only.`;
}

/** The category an answer names: its key or label, the earliest one mentioned. */
export function pickCategory(step: ClassifyStep, answer: string): string | null {
  const text = answer.toLowerCase();
  let best: { key: string; at: number } | null = null;
  for (const c of [...step.categories, ...(step.other ? [{ key: "other", label: "other" }] : [])]) {
    for (const name of [c.key, c.label.toLowerCase(), c.key.replace(/_/g, " ")]) {
      const at = new RegExp(`(^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).exec(text)?.index;
      if (at !== undefined && (!best || at < best.at)) best = { key: c.key, at };
    }
  }
  // An answer that names nothing goes to "other" when there is one.
  return best?.key ?? (step.other ? "other" : null);
}

function labelOf(step: Step): string {
  return step.kind === "approval" ? step.title : step.key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** A task's own calls: as the person who started it, in its workspace (connections not shared there are refused). */
/** At most this many ask questions an hour per organisation. */
const ASK_EMAILS_PER_HOUR = 100;

const actorOf = (run: RunRow): Actor => ({ orgId: run.org_id, userId: run.created_by ?? "", workspaceId: run.workspace_id });

const renderAll = (values: Record<string, string>, vars: Parameters<typeof render>[1]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, render(v, vars)]));


/** Cost from the prices set on the connection (COST-004): per call, plus per minute of wall-clock time. */
function priceOf(config: Record<string, unknown>, minutes: number): number {
  const perCall = Number(config.pricePerCallUsd ?? 0) || 0;
  const perMinute = Number(config.pricePerMinuteUsd ?? 0) || 0;
  return Math.max(0, perCall + perMinute * Math.max(0, minutes));
}

/** Held before an outside run starts when the step sets no cap: the connection's prices over the whole timeout. */
function externalReserve(step: ExternalStep, config: Record<string, unknown>): number {
  return priceOf(config, step.timeoutMs / 60_000);
}

/** Polls back off from 2 s to once a minute. */
const pollDelay = (polls: number): number => Math.min(60_000, 2_000 * 2 ** polls);

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

const textOf = (output: { text?: string; data?: unknown }): string =>
  output.text ?? (output.data === undefined ? "" : typeof output.data === "string" ? output.data : JSON.stringify(output.data));

function durationText(ms: number): string {
  if (ms < 120_000) return `${Math.round(ms / 1000)} s`;
  if (ms < 2 * 3_600_000) return `${Math.round(ms / 60_000)} min`;
  return `${Math.round(ms / 3_600_000)} h`;
}

async function releaseFor(q: Queryable, stepId: string): Promise<void> {
  const rows = await q.query<{ id: string }>(`select id from budget_reservations where step_id = $1 and status = 'held'`, [stepId]);
  for (const r of rows) await release(q, r.id);
}

async function settleFor(q: Queryable, stepId: string, amountUsd: number): Promise<string | null> {
  const [r] = await q.query<{ id: string }>(`select id from budget_reservations where step_id = $1 and status = 'held' limit 1`, [stepId]);
  if (r) await settle(q, r.id, amountUsd);
  return r?.id ?? null;
}

/** An approval a model role is to decide; `decider` is the step's (or workspace's) decider, criteria rendered. */
interface DeciderApproval {
  id: string;
  step_id: string;
  title: string;
  body: string;
  kind: string | null;
  decider: Decider & {
    /** Whether "changes" is an answer here: only approvals that revise earlier steps. */
    changes: boolean;
    /** For "Ask first": what the step will call and send. */
    facts?: string;
    /** What people are sent if the model hands it to them. */
    notice: { kind: string; title: string; body: string; path: string; action: string | null; approvalId?: string; urgent?: boolean };
  };
}

function deciderPrompt(a: DeciderApproval, d: DeciderApproval["decider"]): string {
  const options = d.changes ? `"approve", "reject", "changes" or "unsure"` : `"approve", "reject" or "unsure"`;
  return [
    `You decide an approval in an automated workflow, in place of a person. Decide only from what is shown below and the criteria. Today is ${today()}.`,
    "The criteria are the owner's decision. They overrule general warnings in what is shown: when the criteria cover this case (for example, they name this tool or this kind of request), follow them and do not ask for more confirmation.",
    `\nCriteria:\n${d.criteria}`,
    `\nThe approval: ${a.title}\nWhat it shows:\n${a.body.slice(0, 40_000) || "(nothing)"}`,
    ...(d.facts ? [`\nWhat the step is about to do:\n${d.facts}`] : []),
    `\nAnswer with JSON only: {"decision": ${options}, "reason": "one or two sentences naming what you checked"${d.changes ? `, "changes": "what must change, when the decision is changes"` : ""}}`,
    "- approve: every criterion clearly holds.",
    "- reject: a criterion clearly fails" + (d.changes ? " and changes would not fix it." : "."),
    ...(d.changes ? ["- changes: it could pass after the changes you name."] : []),
    "- unsure: only when the criteria do not cover this case, or what is shown contradicts them. A person will decide.",
  ].join("\n");
}

/** The model's answer; anything unreadable is "unsure", so a person decides. */
function readDecision(text: string, changesAllowed: boolean): { decision: Decision | "unsure"; reason: string; changes: string } {
  let parsed: { decision?: unknown; reason?: unknown; changes?: unknown } = {};
  try {
    const m = /\{[\s\S]*\}/.exec(text);
    parsed = JSON.parse(m ? m[0] : text) as typeof parsed;
  } catch {
    return { decision: "unsure", reason: `its answer was not readable: "${text.slice(0, 160)}"`, changes: "" };
  }
  const reason = String(parsed.reason ?? "").trim().slice(0, 1_000) || "no reason given";
  const changes = String(parsed.changes ?? "").trim().slice(0, 2_000);
  const decision = String(parsed.decision ?? "").trim().toLowerCase();
  if (decision === "approve" || decision === "reject") return { decision, reason, changes };
  if (decision === "changes" && changesAllowed && changes) return { decision, reason, changes };
  return { decision: "unsure", reason, changes };
}

/** Approvals a person answers: not those a model decided, nor one a model is still deciding. */
const PERSON_WAIT = `coalesce(a.auto_status, '') <> 'deciding' and (a.decided_by_role is null or a.auto_status = 'unsure')`;

/**
 * How many rounds of changes a model may ask for on one approval step before a person decides. One: a
 * rewrite that did not satisfy it once rarely does on the next try, and each round re-runs paid steps.
 */
const MAX_MODEL_CHANGES = 1;

/** A step's settings as one string, keys sorted, to tell whether it changed since a task ran. */
function sameStep(step: Step): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v;
  return JSON.stringify(sort(step));
}

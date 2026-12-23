import type { ChildRunDto, CostSource, InboxItemDto, InboxKind, RunDetailDto, RunStatus, RunSummaryDto, StepDto, StepStatus, TaskPlanInput, TaskTotalsDto, WorkflowDefinition } from "@ubyss/contract";
import { connectorTaken, edgesOf, type Edge } from "@ubyss/contract";
import { iso, num, type Queryable } from "@ubyss/db";
import { toFileDtos, type FileRef } from "./files";

/** One entry per result file, plus any real accompanying text. Never load file bytes or step traces here. */
export async function listLibrary(db: Queryable, orgId: string, userId: string, workspace: string, filter: import("@ubyss/contract").LibraryQuery): Promise<import("@ubyss/contract").LibraryItem[]> {
  const order = filter.oldest ? "asc" : "desc";
  const rows = await db.query<{bookmarked:boolean; folder:string|null; id:string; task_id:string; title:string; finished_at:Date; cost_usd:string; file:FileRef|null; excerpt:string}>(
    `select coalesce(m.bookmarked,false) as bookmarked, m.folder_id as folder, item.id, r.id as task_id, r.title, r.finished_at, r.cost_usd, item.file,
            case when item.file is null then left(r.output, 300) else '' end as excerpt
       from runs r
       cross join lateral (
         select f->>'id' as id, f as file from jsonb_array_elements(r.files) f
         union all
         select r.id::text, null::jsonb where btrim(r.output, E' \\n\\r\\t') <> ''
           and (r.files is null or r.output !~ '^Made (one (image|video|sound)|[0-9]+ (images|videos|sounds))[.]$')
       ) item
       left join library_items m on m.workspace_id=r.workspace_id and m.user_id=$5 and m.item_id=item.id::uuid and m.run_id=r.id
      where r.org_id = $1 and r.workspace_id = $2 and r.status = 'succeeded'
        and r.parent_run_id is null and r.pruned_at is null and r.test is not true
        and ($3 = 'all' or coalesce(item.file->>'kind','text') = $3)
        and ($4 = '' or strpos(lower(r.title),lower($4)) > 0
          or strpos(lower(case when item.file is null then r.output else item.file->>'name' end),lower($4)) > 0)
        and (not $7::boolean or m.bookmarked)
        and ($8::uuid is null or m.folder_id=$8)
      order by r.finished_at ${order}, r.id ${order}, item.id limit 48 offset $6`,
    [orgId, workspace, filter.kind, filter.search, userId, filter.offset, filter.bookmarked ?? false, filter.folder ?? null]);
  return rows.map(r => ({
    bookmarked:r.bookmarked, folder:r.folder, id:r.id, taskId:r.task_id, title:r.title, finishedAt:iso(r.finished_at)!, costUsd:num(r.cost_usd),
    file:r.file ? toFileDtos([r.file])![0]! : null, excerpt:r.excerpt,
  }));
}

export interface RunRow {
  id: string;
  org_id: string;
  workspace_id: string;
  task_type_id: string;
  root_run_id: string;
  parent_run_id: string | null;
  parent_step_id: string | null;
  iteration: number;
  depth: number;
  /** Loop state by the step that ends each loop (WF-010). */
  loops?: Record<string, { round: number; previous: string }>;
  /** Limits inherited from the workspaces above this task (SRS 4.12). */
  inherited?: { rules?: { effect: "allow" | "ask" | "deny"; connectionId: string; tool: string | null; source: string }[] } | null;
  trigger_chain?: { trigger?: string; kind?: string; name?: string }[] | null;
  title: string;
  brief: Record<string, string>;
  workflow: WorkflowDefinition;
  status: RunStatus;
  output: string | null;
  files?: FileRef[] | null;
  error: string | null;
  budget_usd: string | number;
  cost_usd: string | number;
  call_count: number;
  /** Set when the task was resumed: retries and call caps count from here. */
  resumed_at?: Date | null;
  resume_calls?: number;
  resumes?: number;
  /** The budget plan the task was started with (COST-008). */
  plan?: TaskPlanInput | null;
  /** A test run from the editor (MVP item 21): started from the draft, and pins stand in for steps. */
  test?: boolean;
  /** Held back by a limit on tasks running at once (MVP item 43): since when, and whose limit. */
  held_since?: Date | null;
  held_by?: "organisation" | "task type" | null;
  /** When retention removed its contents (MVP item 44); the row, its cost and timings stay. */
  pruned_at?: Date | null;
  created_by: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface StepRow {
  id: string;
  run_id: string;
  step_key: string;
  kind: StepDto["kind"];
  attempt: number;
  status: StepStatus;
  role_key: string | null;
  connection_id: string | null;
  node_label: string | null;
  input: Record<string, unknown> | null;
  output: string | null;
  error: string | null;
  error_code: string | null;
  idempotency_key?: string | null;
  feedback: string | null;
  tokens_in: number;
  tokens_out: number;
  cost_usd: string | number;
  cost_source: CostSource | null;
  latency_ms: number | null;
  retry_at: Date | null;
  files?: FileRef[] | null;
  round?: number;
  policy?: { effect: "allow" | "ask" | "deny"; allowed: boolean; source: string | null; reason: string } | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

export interface InboxRow {
  id: string;
  kind: InboxKind;
  workspace_id: string | null;
  workspace_name?: string | null;
  run_id: string | null;
  approval_id: string | null;
  title: string;
  body: string;
  path: string;
  action: InboxItemDto["action"];
  resolved: boolean;
  urgent?: boolean;
  read_at: Date | null;
  created_at: Date;
}

export function toStepDto(row: StepRow): StepDto {
  return {
    id: row.id,
    key: row.step_key,
    kind: row.kind,
    attempt: row.attempt,
    status: row.status,
    nodeLabel: row.node_label,
    output: row.output,
    ...(row.kind === "role" && row.input?.review ? { review: row.input.review as NonNullable<StepDto["review"]> } : {}),
    ...(row.kind === "code" && typeof row.input?.seed === "number" ? { code: row.input as unknown as NonNullable<StepDto["code"]> } : {}),
    error: row.error,
    inputTokens: row.tokens_in,
    outputTokens: row.tokens_out,
    costUsd: num(row.cost_usd),
    costSource: row.cost_source,
    latencyMs: row.latency_ms,
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
    round: row.round ?? 1,
    ...externalFields(row),
    ...(row.files?.length ? { files: toFileDtos(row.files) } : {}),
  };
}

/** What agent and automation steps show while they wait (SRS 4.11). */
function externalFields(row: StepRow): Pick<StepDto, "progress" | "question" | "externalId" | "permission"> {
  // A rule can ask before any step that calls something (a model, a tool, an agent), so any of them may wait to be allowed.
  const rule = (row.input as { askingRule?: string } | null)?.askingRule;
  const permission = rule && row.status === "waiting" ? { permission: { approvalId: rule } } : {};
  if ((row.kind !== "agent" && row.kind !== "automation" && row.kind !== "media") || !row.input) return permission;
  const input = row.input as {
    progress?: string[];
    asking?: string;
    question?: string;
    askingRule?: string;
    handle?: { externalRunId?: string };
    execution?: { executionId?: string };
  };
  const externalId = input.handle?.externalRunId ?? input.execution?.executionId;
  return {
    ...(input.progress?.length ? { progress: input.progress } : {}),
    ...(input.asking && input.question && row.status === "waiting" ? { question: { approvalId: input.asking, prompt: input.question } } : {}),
    ...(externalId ? { externalId: String(externalId) } : {}),
    ...permission,
  };
}

type RunListRow = RunRow & { task_type_name: string; workspace_name: string; steps_done: string | number; current_step: string | null; created_by_name: string | null };

export function toRunSummary(row: RunListRow): RunSummaryDto {
  return {
    workspaceName: row.workspace_name,
    stepsTotal: row.workflow.steps.length,
    stepsDone: num(row.steps_done),
    currentStep: row.current_step,
    id: row.id,
    workspaceId: row.workspace_id,
    taskTypeId: row.task_type_id,
    taskTypeName: row.task_type_name,
    title: row.title,
    status: row.status,
    costUsd: num(row.cost_usd),
    budgetUsd: num(row.budget_usd),
    createdAt: iso(row.created_at)!,
    finishedAt: iso(row.finished_at),
    error: row.error,
    ...(num(row.resumes) ? { resumes: num(row.resumes) } : {}),
    ...(row.test ? { test: true as const } : {}),
    ...(row.held_since && row.held_by && row.status === "queued" ? { held: { by: row.held_by, since: iso(row.held_since)! } } : {}),
    ...(row.pruned_at ? { prunedAt: iso(row.pruned_at)! } : {}),
    ...(row.created_by && row.created_by_name ? { createdBy: { id: row.created_by, name: row.created_by_name } } : {}),
  };
}

export function toInboxDto(row: InboxRow): InboxItemDto {
  return {
    id: row.id,
    kind: row.kind,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name ?? null,
    runId: row.run_id,
    approvalId: row.approval_id,
    title: row.title,
    body: row.body,
    path: row.path,
    action: row.action,
    resolved: row.resolved,
    urgent: row.urgent ?? false,
    readAt: iso(row.read_at),
    createdAt: iso(row.created_at)!,
  };
}

const RUN_SELECT = `select r.*, t.name as task_type_name, w.name as workspace_name, cu.name as created_by_name,
  (select count(distinct s.step_key) from run_steps s where s.run_id = r.id and s.status in ('succeeded', 'skipped', 'not_taken') and position('~' in s.step_key) = 0
     and not exists (select 1 from run_steps n where n.run_id = r.id and n.step_key = s.step_key and n.attempt > s.attempt and n.status <> 'superseded')) as steps_done,
  (select s.step_key from run_steps s where s.run_id = r.id and (s.status in ('running', 'waiting') or (s.status='pending' and s.retry_at is not null)) order by (s.status='waiting' and s.kind <> 'wait') desc, s.created_at desc limit 1) as current_step
  from runs r join task_types t on t.id = r.task_type_id join workspaces w on w.id = r.workspace_id left join users cu on cu.id = r.created_by`;

export async function loadRunSummary(q: Queryable, runId: string): Promise<RunSummaryDto | null> {
  const [row] = await q.query<RunListRow>(`${RUN_SELECT} where r.id = $1`, [runId]);
  return row ? toRunSummary(row) : null;
}

/** Runs that are queued, running or waiting, across the org (Home "Running now" and "Needs you"). */
export async function listActiveRuns(q: Queryable, orgId: string, userId: string): Promise<RunSummaryDto[]> {
  const rows = await q.query<RunListRow>(
    `${RUN_SELECT} where r.org_id = $1 and r.status in ('queued', 'running', 'waiting') and r.parent_run_id is null
       and (not w.private or w.created_by = $2) order by r.created_at desc limit 50`,
    [orgId, userId],
  );
  return rows.map(toRunSummary);
}

export function executionGraph(def: WorkflowDefinition & { estimates?: Record<string, number | null> }, rows: (Pick<StepRow, "step_key" | "attempt" | "status" | "input" | "output"> & {kind?:StepRow["kind"]})[], pruned = false): NonNullable<RunDetailDto["graph"]> {
  const latest = new Map<string, typeof rows[number]>();
  const forecasts = new Map<string,{attempt:number;usd:number}>();
  for (const row of rows) {
    const price=row.input?.forecastUsd;
    if ((row.kind==="role" || row.kind==="classify") && typeof price==="number" && price>=0 &&
        row.attempt < (forecasts.get(row.step_key)?.attempt ?? Infinity)) {
      forecasts.set(row.step_key,{attempt:row.attempt,usd:price});
    }
    if (row.status !== "superseded" && row.attempt > (latest.get(row.step_key)?.attempt ?? -1)) latest.set(row.step_key, row);
  }
  const edges = edgesOf(def);
  const outgoing = new Map<string, Edge[]>();
  for (const edge of edges) {
    const group = outgoing.get(edge.from) ?? [];
    group.push(edge);
    outgoing.set(edge.from, group);
  }
  return {
    nodes: def.steps.map(({key, kind}) => ({key, kind, estimateUsd: def.estimates?.[key] ?? forecasts.get(key)?.usd ?? null})),
    edges: edges.map(edge => {
      const {from, to, type} = edge;
      const row = latest.get(from);
      const status = row?.status;
      const taken = !pruned && row && (status === "succeeded" || status === "failed" || status === "skipped" || status === "not_taken")
        ? connectorTaken(edge, {status, output: row.output ?? "", chosen: row.input?.chosen as string[] | undefined}, outgoing.get(from)!)
        : null;
      return {from, to, type, taken};
    }),
  };
}

export async function loadRunDetail(q: Queryable, orgId: string, runId: string, userId: string): Promise<RunDetailDto | null> {
  const [row] = await q.query<RunListRow>(`${RUN_SELECT} where r.id = $1 and r.org_id = $2`, [runId, orgId]);
  if (!row) return null;
  const steps = await q.query<StepRow & { rating: StepDto["myRating"] }>(
    `select s.*, case when f.step_id is not null then jsonb_build_object('requirements', f.requirements,
       'grounding', f.grounding, 'creativity', f.creativity) end as rating
     from run_steps s left join output_ratings f on f.step_id = s.id and f.user_id = $2
     where s.run_id = $1 order by s.created_at, s.attempt`, [runId, userId]);
  const children = await q.query<{ id: string; workspace_id: string; workspace_name: string; title: string; status: RunStatus; iteration: number; cost_usd: string; parent_step_id: string }>(
    `select c.id, c.workspace_id, w.name as workspace_name, c.title, c.status, c.iteration, c.cost_usd, c.parent_step_id
       from runs c join workspaces w on w.id = c.workspace_id where c.parent_run_id = $1 order by c.iteration, c.created_at`,
    [runId],
  );
  const byStep = new Map<string, ChildRunDto[]>();
  for (const c of children) {
    const list = byStep.get(c.parent_step_id) ?? [];
    list.push({ id: c.id, workspaceId: c.workspace_id, workspaceName: c.workspace_name, title: c.title, status: c.status, iteration: num(c.iteration), costUsd: num(c.cost_usd) });
    byStep.set(c.parent_step_id, list);
  }
  // Approval steps waiting on a person carry their open approval, so the task can show Approve without the inbox.
  const open = await q.query<{ id: string; step_id: string }>(
    `select a.id, a.step_id from approvals a join run_steps s on s.id = a.step_id
      where a.run_id = $1 and a.decided_at is null and coalesce(a.auto_status, '') <> 'deciding' and s.kind = 'approval' and s.status = 'waiting' order by a.requested_at`,
    [runId],
  );
  const approvalOf = new Map(open.map((a) => [a.step_id, a.id]));
  // The latest approval a model answered, or is answering, on each step.
  const auto = await q.query<{ step_id: string; role: string; auto_status: string | null; auto_reason: string | null; decision: string | null; decided_by_role: string | null }>(
    `select a.step_id, coalesce(a.decided_by_role, (select ro.name from roles ro join runs ru on ru.workspace_id = ro.workspace_id where ru.id = a.run_id and ro.key = a.decider->>'role'), a.decider->>'role') as role, a.auto_status, a.auto_reason, a.decision, a.decided_by_role
       from approvals a where a.run_id = $1 and a.decider is not null order by a.requested_at`,
    [runId],
  );
  const deciderOf = new Map(
    auto.map((a) => [
      a.step_id,
      {
        role: a.role,
        state: a.auto_status === "deciding" ? ("deciding" as const) : a.auto_status === "unsure" ? ("unsure" as const) : ("decided" as const),
        reason: a.auto_reason,
        decision: (a.decided_by_role ? a.decision : null) as "approve" | "reject" | "changes" | null,
      },
    ]),
  );
  let parent: RunDetailDto["parent"] = null;
  if (row.parent_run_id) {
    const [p] = await q.query<{ id: string; workspace_id: string; title: string; step_key: string | null }>(
      `select r.id, r.workspace_id, r.title, (select s.step_key from run_steps s where s.id = $2) as step_key from runs r where r.id = $1`,
      [row.parent_run_id, row.parent_step_id],
    );
    if (p) parent = { id: p.id, workspaceId: p.workspace_id, title: p.title, stepKey: p.step_key ?? "" };
  }
  return {
    ...toRunSummary(row),
    graph: executionGraph(row.workflow, steps, !!row.pruned_at),
    brief: row.brief,
    ...(row.plan ? { plan: row.plan } : {}),
    output: row.output,
    ...(row.files?.length ? { files: toFileDtos(row.files) } : {}),
    steps: steps.map((s) => ({
      ...toStepDto(s),
      ...(s.rating ? { myRating: s.rating } : {}),
      ...(byStep.has(s.id) ? { children: byStep.get(s.id)! } : {}),
      ...(approvalOf.has(s.id) ? { approval: { approvalId: approvalOf.get(s.id)! } } : {}),
      // While a model decides, nobody is asked yet: the step shows who is deciding instead.
      ...(deciderOf.has(s.id) ? { decider: deciderOf.get(s.id)!, ...(deciderOf.get(s.id)!.state === "deciding" ? { permission: undefined } : {}) } : {}),
    })),
    parent,
    depth: num(row.depth),
    ...(row.trigger_chain?.[0]?.name ? { startedBy: { kind: row.trigger_chain[0].kind === "webhook" ? ("webhook" as const) : row.trigger_chain[0].kind === "channel" ? ("channel" as const) : row.trigger_chain[0].kind === "event" ? ("event" as const) : ("schedule" as const), name: row.trigger_chain[0].name } } : {}),
  };
}

/** A place in a newest-first list: the created time and id of the last item already shown. */
export type ListCursor = { at: string; id: string };
export const listCursor = (item: { createdAt: string; id: string }) => `${item.createdAt}|${item.id}`;
export function parseListCursor(raw: string | undefined): ListCursor | undefined {
  if (!raw) return undefined;
  const at = raw.lastIndexOf("|");
  const time = raw.slice(0, at);
  const id = raw.slice(at + 1);
  if (at < 1 || Number.isNaN(Date.parse(time)) || !/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  return { at: time, id };
}

const SETTLED = `r.status in ('succeeded', 'failed', 'cancelled')`;
// Ordered and compared at the millisecond, the precision a cursor carries through JSON.
const RUN_MS = `date_trunc('milliseconds', r.created_at)`;

/**
 * A workspace's tasks. The first read holds every task still in progress (so none waiting on someone
 * ever drops off) and the newest `limit` finished ones; with `before`, only finished tasks older than it.
 */
export async function listRuns(
  q: Queryable, orgId: string, workspaceId: string,
  opts: { limit?: number; before?: ListCursor } = {},
): Promise<RunSummaryDto[]> {
  const limit = opts.limit ?? 50;
  const base = `${RUN_SELECT} where r.org_id = $1 and r.workspace_id = $2 and r.parent_run_id is null`;
  if (opts.before) {
    const rows = await q.query<RunListRow>(
      `${base} and ${SETTLED} and (${RUN_MS}, r.id) < ($3::timestamptz, $4::uuid) order by ${RUN_MS} desc, r.id desc limit $5`,
      [orgId, workspaceId, opts.before.at, opts.before.id, limit],
    );
    return rows.map(toRunSummary);
  }
  const [active, settled] = await Promise.all([
    q.query<RunListRow>(`${base} and not ${SETTLED} order by r.created_at desc limit 500`, [orgId, workspaceId]),
    q.query<RunListRow>(`${base} and ${SETTLED} order by ${RUN_MS} desc, r.id desc limit $3`, [orgId, workspaceId, limit]),
  ]);
  return [...active, ...settled].map(toRunSummary).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** A workspace's tasks started in the last `days` days, counted by where they stand, and what they cost. */
export async function taskTotals(q: Queryable, orgId: string, workspaceId: string, days: number): Promise<TaskTotalsDto> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const [row] = await q.query<{ done: string; waiting: string; running: string; stopped: string; spent: string | null }>(
    `select count(*) filter (where status = 'succeeded') as done,
            count(*) filter (where status = 'waiting') as waiting,
            count(*) filter (where status in ('queued', 'running')) as running,
            count(*) filter (where status in ('failed', 'cancelled')) as stopped,
            coalesce(sum(cost_usd), 0) as spent
       from runs where org_id = $1 and workspace_id = $2 and parent_run_id is null and created_at >= $3::timestamptz`,
    [orgId, workspaceId, since],
  );
  const done = Number(row?.done ?? 0), waiting = Number(row?.waiting ?? 0), running = Number(row?.running ?? 0), stopped = Number(row?.stopped ?? 0);
  return { days, since, tasks: done + waiting + running + stopped, done, waiting, running, stopped, spentUsd: num(row?.spent ?? 0) };
}

export async function loadInboxItem(q: Queryable, id: string): Promise<InboxItemDto | null> {
  const [row] = await q.query<InboxRow>(
    `select i.*, w.name as workspace_name from inbox_items i left join workspaces w on w.id = i.workspace_id where i.id = $1`,
    [id],
  );
  return row ? toInboxDto(row) : null;
}

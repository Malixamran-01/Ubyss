import * as Icons from "../../../ui/icons";
import { ScrollRow } from "../../../ui";
import { QualityReview } from "./QualityReview";
import { LiveTask } from "./LiveTask";
import { topics, type FileDto, type RunDetailDto, type StepDto, type TraceSpanDto } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useKept } from "../../../lib/kept";
import { api } from "../../../lib/api";
import { clock, money, stepLabel } from "../../../lib/format";
import { useConnected, useDelta, useTopics } from "../../../lib/realtime";
import { useMe, useWorkspaceCan } from "../../../lib/auth";
import { waiterOf, waitingLabel } from "../../../lib/waiting";
import { useWorkspace } from "../WorkspaceLayout";
import {
  Loader,
  Button,
  Info,
  CloseButton,
  cx,
  ErrorNote,
  Meter,
  PlainErrorText,
  railOf,
  StatusPill,
  StepRail,
} from "../../../ui";
import { ChevronIcon } from "../../../ui/icons";
import { ApprovalPanel } from "../../inbox/ApprovalActions";
import { Prose } from "../../../ui/Prose";
import { FileActions, Files } from "../../../ui/Files";
import { ShareFile } from "../files/PublicLinks";
import { QuestionPanel } from "../../inbox/QuestionPanel";

export function StepMarker({ step, run }: { step: StepDto; run: Pick<RunDetailDto, "createdBy"> }) {
  const waiter = waiterOf(run, useMe().user.id);
  const label =
    step.status === "waiting"
      ? step.kind === "approval"
        ? `Waiting on ${waiter}`
        : "Waiting"
      : undefined;
  return <StatusPill status={step.status} iconOnly label={label} />;
}

const DECIDED: Record<string, string> = { approve: "Approved", reject: "Rejected", changes: "Asked for changes" };

/** A model answering this step's approval or permission: deciding now, unsure (a person decides), or its decision and reason. */
export function DeciderLine({ decider }: { decider: NonNullable<StepDto["decider"]> }) {
  return (
    <p className="m-0 mb-2 ml-7 flex items-start gap-2 text-xs text-muted">
      {decider.state === "deciding" ? (
        <>
          <Loader size={12} />
          {decider.role} is deciding
        </>
      ) : decider.state === "unsure" ? (
        <span>{(decider.reason ?? `${decider.role} was unsure`).replace(/\.$/, "")}. A person decides</span>
      ) : (
        <span>
          {DECIDED[decider.decision ?? ""] ?? "Decided"} by {decider.role}
          {decider.reason ? `: ${decider.reason}` : ""}
        </span>
      )}
    </p>
  );
}

/**
 * A failed or cancelled task carries on where it stopped: what finished keeps its result and its cost,
 * and only the step that stopped, with what follows it, runs again. Starting over stays one click away.
 */
export function ResumeBar({
  run,
  again,
  resume,
}: {
  run: RunDetailDto;
  again: { isPending: boolean; mutate: (r: RunDetailDto) => void };
  resume: { isPending: boolean; mutate: () => void };
}) {
  // Each step's latest attempt: earlier tries that a retry made good do not count.
  const latest = new Map<string, StepDto>();
  for (const s of run.steps) {
    if (s.status === "superseded") continue;
    const prev = latest.get(s.key);
    if (!prev || s.attempt > prev.attempt) latest.set(s.key, s);
  }
  const stopped = [...latest.values()].filter((s) => s.status === "failed" || s.status === "cancelled");
  const kept = [...latest.values()].filter((s) => s.status === "succeeded").length;
  // Agents and outside workflows act outside Ubyss, so running them again may repeat what they did.
  const outside = stopped.filter((s) => s.kind === "agent" || s.kind === "automation");
  const from = stopped[0] ? stepLabel(stopped[0].key) : null;
  if (run.parent) {
    return <p className="m-0 text-[13px] text-ink-2">This is a sub-task. Resume the task that started it, and this one carries on with it</p>;
  }
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-raised p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-[200px] flex-1 text-[13px] text-ink-2">
          {from ? `Resume from ${from}: ` : "Resume: "}
          {kept ? `${kept} finished step${kept === 1 ? " keeps its" : "s keep their"} result${kept === 1 ? "" : "s"} and cost nothing again. ` : ""}
          Edits saved to the workflow since it ran are used
        </span>
        <Button variant="ghost" size="sm" disabled={again.isPending} onClick={() => again.mutate(run)}>
          {again.isPending ? "Starting…" : "Start over"}
        </Button>
        <Button variant="primary" size="sm" disabled={resume.isPending} onClick={() => resume.mutate()}>
          {resume.isPending ? "Resuming…" : "Resume"}
        </Button>
      </div>
      {outside.length ? (
        <p className="m-0 text-xs text-warn-ink">
          {outside.map((s) => stepLabel(s.key)).join(", ")} {outside.length === 1 ? "works" : "work"} outside Ubyss and will run again. Check what it already did first
        </p>
      ) : null}
      {run.resumes ? <p className="m-0 text-xs text-muted">Resumed {run.resumes === 1 ? "once" : `${run.resumes} times`} before</p> : null}
    </div>
  );
}

function StepRow({ run, step, canRun }: { canRun: boolean; run: RunDetailDto; step: StepDto }) {
  const live = useDelta(run.id, step.key);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(step.status === "running");
  const text = step.status === "running" ? live : step.output;
  // Agents and outside workflows report progress while they wait (SRS 4.11).
  const outside = step.kind === "agent" || step.kind === "automation";
  const working = outside && step.status === "waiting";
  const role = step.nodeLabel?.split(" · ")[0];
  const node = step.nodeLabel?.split(" · ").slice(1).join(" · ");
  const highlight = step.status === "waiting" || step.status === "running";
  const waiter = waiterOf(run, useMe().user.id);

  return (
    <li
      className={cx(
        "-mx-2 rounded-lg px-2 transition-colors",
        highlight && "bg-raised",
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        disabled={!text && !step.error && !working}
        className="flex min-h-9 w-full items-center gap-3 py-2 text-left disabled:cursor-default"
      >
        <StepMarker step={step} run={run} />
        <span className="min-w-0 flex-1 text-[13px]">
          <span className="text-ink">
            {step.kind === "approval" ? "Review" : stepLabel(step.key)}
          </span>
          <span className="text-muted">
            {step.kind === "approval"
              ? step.decider && step.decider.state !== "unsure"
                ? ` · ${step.decider.role}`
                : ` · ${waiter}`
              : role
                ? ` · ${role}${node ? ` (${node})` : ""}`
                : ""}
            {working
              ? step.question
                ? " · asking you"
                : " · working outside"
              : ""}
            {step.round > 1 ? ` · round ${step.round}` : ""}
            {step.attempt > 1 && step.round <= 1
              ? ` · attempt ${step.attempt}`
              : ""}
          </span>
        </span>
        <span className="font-mono text-xs text-muted">
          {step.status === "not_taken"
            ? "not taken"
            : step.status === "skipped"
              ? "skipped"
              : step.kind !== "approval" && step.status === "succeeded"
                ? money(step.costUsd)
                : step.kind === "approval"
                  ? ""
                  : "—"}
        </span>
        {text || step.error || working ? (
          <ChevronIcon open={open} />
        ) : (
          <span className="w-3.5" />
        )}
      </button>
      {step.kind === "wait" && step.status === "waiting" && canRun && (
        <div className="ml-7 flex flex-wrap items-center gap-2 pb-2">
          <Button size="sm" variant="secondary" onClick={async () => {
            await navigator.clipboard.writeText(location.origin + "/v1/tasks/" + run.id + "/waits/" + step.id);
            setCopied(true);
          }}>{copied ? "Copied" : "Copy callback URL"}</Button>
          <Info label="About this callback">Send an authenticated POST with the result as JSON. The access token needs permission to run tasks in this workspace.</Info>
        </div>
      )}
      {step.children?.length ? (
        // Sub-tasks a workspace step started (WF-008); each opens in its own workspace.
        <ul
          className="m-0 mb-2 ml-7 flex list-none flex-col gap-1 p-0"
          aria-label={`Sub-tasks of ${stepLabel(step.key)}`}
        >
          {step.children.map((c) => (
            <li key={c.id} className="flex items-center gap-2 text-[13px]">
              <Link
                to={`/workspaces/${c.workspaceId}/tasks/${c.id}`}
                className="min-w-0 flex-1 truncate"
              >
                {c.title}
              </Link>
              <span className="text-xs text-muted">{c.workspaceName}</span>
              <StatusPill status={c.status} iconOnly />
            </li>
          ))}
        </ul>
      ) : null}
      {step.decider ? <DeciderLine decider={step.decider} /> : null}
      {step.kind === "media" && step.status === "running" && step.progress?.length ? (
        <p className="m-0 mb-2 ml-7 flex items-center gap-2 font-mono text-xs text-ink-2 tabular-nums" aria-live="polite">
          <Loader size={14} />
          {step.progress.at(-1)}
        </p>
      ) : null}
      {outside && step.progress?.length && (open || working) ? (
        <ol
          className="m-0 mb-2 ml-7 flex list-none flex-col gap-0.5 border-l-2 border-line-soft p-0 pl-3 text-[13px] text-ink-2"
          aria-label={`Progress of ${stepLabel(step.key)}`}
        >
          {(open ? step.progress : step.progress.slice(-3)).map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      ) : null}
      {open && outside && step.externalId ? (
        <p className="m-0 mb-2 ml-7 text-xs text-muted">
          Outside id: <code>{step.externalId}</code>
        </p>
      ) : null}
      {open && step.error ? (
        <div className="mb-2 ml-7">
          <PlainErrorText raw={step.error} compact />
        </div>
      ) : null}
      {open && text ? (
        <div className="mb-2 ml-7 rounded-lg border border-line-soft bg-surface p-3">
          <Files files={step.files} compact className="mb-3" />
          <Prose text={text} />
          <QualityReview key={step.id} runId={run.id} step={step} canRun={canRun} />
          {(step.kind === "role" ||
            (outside && step.inputTokens + step.outputTokens > 0)) &&
          step.status === "succeeded" ? (
            <p className="m-0 mt-2 border-t border-line-soft pt-2 text-xs text-muted">
              {step.inputTokens.toLocaleString()} in ·{" "}
              {step.outputTokens.toLocaleString()} out · {money(step.costUsd)}{" "}
              {step.costSource}
              {step.latencyMs
                ? ` · ${(step.latencyMs / 1000).toFixed(1)} s`
                : ""}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}


type PaneTab = "steps" | "files" | "actions" | "context";
// Work outside Ubyss: what a task did in other apps, and the decisions people made on it.
const OUTSIDE = new Set(["tool", "agent", "workflow", "knowledge", "workspace", "person"]);
const SYSTEM_WORD: Record<string, string> = {
  tool: "tool",
  agent: "agent",
  workflow: "outside workflow",
  knowledge: "knowledge",
  workspace: "sub-task",
  person: "review",
};
const fullDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";

/**
 * An open task, docked beside the list on wide screens and in a drawer on narrow ones:
 * a header with the step rail, four tabs (steps, files, actions, context), and the cost
 * of the task with its limit at the foot.
 */
export function TaskPanel({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const { ws } = useWorkspace();
  const canDecide = useWorkspaceCan(ws.data, "approval:decide");
  const canRun = useWorkspaceCan(ws.data, "task:run");
  const canEdit = useWorkspaceCan(ws.data, "workspace:edit");
  const [tab, setTab] = useKept<PaneTab>("task:pane:tab", "steps");
  const { step: stepKey } = useSearch({ strict: false }) as { step?: string };
  const [mapId, setMapId] = useState<string>();
  const connected = useConnected();
  const task = useQuery({ queryKey: ["task", taskId], queryFn: () => api.task(taskId),
    refetchInterval: q => {
      if (mapId !== taskId || !["queued","running","waiting"].includes(q.state.data?.status ?? "")) return false;
      return connected ? 30000 : 5000;
    } });
  const inbox = useQuery({ queryKey: ["inbox"], queryFn: api.inbox });
  const live = !!task.data && ["queued", "running", "waiting"].includes(task.data.status);
  const trace = useQuery({
    queryKey: ["trace", taskId],
    queryFn: () => api.trace(taskId),
    enabled: !!task.data,
    refetchInterval: live ? 4000 : false,
  });
  useTopics([topics.run(taskId)]);
  // A task that waits on you opens where you answer it, whichever tab was last open.
  const waitsOnYou = !!task.data?.steps.some((s) => s.status === "waiting" && ((s.kind === "approval" && s.decider?.state !== "deciding") || s.question || s.permission));
  useEffect(() => {
    if (waitsOnYou) setTab("steps");
    // Only when the task opens or starts waiting, so switching tabs afterwards stays free.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitsOnYou]);
  const navigate = useNavigate();
  const cancel = useMutation({
    mutationFn: () => api.cancelTask(taskId),
    onSuccess: (run) => qc.setQueryData(["task", run.id], run),
  });
  const resume = useMutation({
    mutationFn: () => api.resumeTask(taskId),
    onSuccess: (r) => {
      qc.setQueryData(["task", r.id], r);
      void qc.invalidateQueries({ queryKey: ["tasks", r.workspaceId] });
    },
  });
  const again = useMutation({
    mutationFn: (r: RunDetailDto) => api.startTask(r.workspaceId, r.taskTypeId, r.brief),
    onSuccess: (r) => {
      qc.setQueryData(["task", r.id], r);
      void qc.invalidateQueries({ queryKey: ["tasks", r.workspaceId] });
      void navigate({ to: `/workspaces/${r.workspaceId}/tasks/${r.id}` });
    },
  });

  const close = (
    <CloseButton onClick={onClose} label="Close task" />
  );
  const me = useMe();
  if (task.isLoading)
    return (
      <div className="flex h-full flex-col gap-4 p-5">
        <div className="flex justify-end">{close}</div>
        <p className="m-0 flex flex-1 items-center">
          <Loader motion="curious" size={56} label="Loading task" className="mx-auto text-ink" />
        </p>
      </div>
    );
  if (task.error || !task.data)
    return (
      <div className="flex flex-col gap-4 p-5">
        <div className="flex justify-end">{close}</div>
        <ErrorNote error={task.error ?? new Error("Task not found.")} />
      </div>
    );
  const run = task.data;
  // The workflow this task ran, to open in the editor with this task's data (MVP item 22).
  const typeKey = run ? ws.data?.taskTypes.find((t) => t.id === run.taskTypeId)?.key : undefined;
  // Show the live attempt of each step; revised ones collapse behind it.
  const latest = new Map<string, StepDto>();
  for (const s of run.steps) if (s.status !== "superseded") latest.set(s.key, s);
  const steps = [...latest.values()];
  const files = filesOf(run, steps);
  const actions = (trace.data?.spans ?? []).filter((s) => s.type === "step" && OUTSIDE.has(s.system) && !s.hidden);
  const tabs: { id: PaneTab; label: string; count?: number; dot?: boolean }[] = [
    { id: "steps", label: "Steps", count: steps.length, dot: waitsOnYou },
    { id: "files", label: "Files", count: files.length },
    { id: "actions", label: "Actions", count: trace.data ? actions.length : undefined },
    { id: "context", label: "Context" },
  ];
  const focused = stepKey ? steps.find((s) => s.key === stepKey) : undefined;
  const allSteps = () => void navigate({ to: `/workspaces/${run.workspaceId}/tasks/${run.id}` });
  const onTabKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const i = tabs.findIndex((t) => t.id === tab);
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
    setTab(next.id);
    document.getElementById(`pane-tab-${next.id}`)?.focus();
  };

  return (
    <FileActions.Provider value={ws.data ? (f) => <ShareFile file={f} ws={ws.data!} /> : null}>
    {mapId === run.id && <LiveTask viewerId={me.user.id} key={run.id} run={run} onClose={() => setMapId(undefined)}
      detail={step => <StepDetail key={step.id} run={run} step={step} canRun={canRun} canDecide={canDecide} />}
      recovery={canRun && (run.status === "failed" || run.status === "cancelled") && <>
        <ResumeBar run={run} again={again} resume={resume} />
        <ErrorNote error={again.error ?? resume.error} />
      </>} />}
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-col gap-3 px-5 pt-4 pb-3">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-xs text-muted">
            {run.taskTypeName} · started {clock(run.createdAt)}
          </span>
          <Link
            to={`/workspaces/${run.workspaceId}/tasks/${run.id}/trace`}
            className="flex h-8 items-center rounded-lg px-2 text-[13px] text-accent-ink no-underline transition-colors hover:bg-raised hover:text-ink"
          >
            Open trace
          </Link>
          {canEdit && typeKey && !run.parent ? (
            <Link
              to={`/workspaces/${run.workspaceId}/workflows/${typeKey}`}
              search={{ run: run.id }}
              className="flex h-8 items-center rounded-lg px-2 text-[13px] text-ink-2 no-underline transition-colors hover:bg-raised hover:text-ink"
            >
              Debug in editor
            </Link>
          ) : null}
          {close}
        </div>
        <div className="flex items-start gap-2.5">
          <h2 className="m-0 line-clamp-3 min-w-0 flex-1 text-lg leading-7 font-medium" title={run.title}>{run.title}</h2>
          <StatusPill status={run.status} label={run.status === "waiting" ? waitingLabel(run, me.user.id) : run.held ? "Waiting for a place" : undefined} />
        </div>
        {run.held ? (
          <span className="flex items-center gap-1.5 text-[13px] text-ink-2">
            Queued behind the {run.held.by === "organisation" ? "organisation's" : "task type's"} limit on tasks running at once
            <span className="font-mono text-xs text-muted" title={new Date(run.held.since).toLocaleString()}>since {new Date(run.held.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
          </span>
        ) : run.prunedAt ? (
          <span className="flex items-center gap-1.5 text-[13px] text-muted">
            Contents removed by retention
            <Info label="About removed contents">
              This task type keeps the contents of finished tasks for a limited time. The brief, the result, files and
              each step's input and output are gone; its cost, timings and steps stay. Change it in the task type's run settings
            </Info>
          </span>
        ) : null}
        <Button className="self-start" size="sm" onClick={() => setMapId(run.id)}>
          <Icons.WorkflowIcon size={16} />{live ? "View live task" : "View task map"}
        </Button>
        <StepRail
          segs={railOf({
            status: run.status,
            stepsDone: steps.filter((x) => x.status === "succeeded" || x.status === "skipped" || x.status === "not_taken").length,
            stepsTotal: Math.max(1, steps.length),
          })}
          max={24}
        />
      </div>

      {focused ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line px-5 py-4">
          <StepDetail canRun={canRun} run={run} step={focused} onBack={allSteps} canDecide={canDecide} />
        </div>
      ) : (<>
      <ScrollRow role="tablist" aria-label="Task details" onKeyDown={onTabKey} active={tab} wrapClassName="shrink-0" className="gap-5 border-b border-line px-5">
        {tabs.map((t) => {
          const on = t.id === tab;
          return (
            <button
              key={t.id}
              id={`pane-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls="pane-body"
              tabIndex={on ? 0 : -1}
              onClick={() => setTab(t.id)}
              className={cx(
                "relative -mb-px flex items-center gap-1.5 border-b-2 pt-1 pb-2.5 text-[13px] whitespace-nowrap transition-colors hover:text-ink",
                on ? "border-transparent text-ink" : "border-transparent text-ink-2",
              )}
            >
              {on && <span aria-hidden data-glide className="pointer-events-none absolute inset-x-0 -bottom-0.5 h-0.5 origin-left bg-chart" />}
              {t.label}
              {t.count !== undefined && t.count > 0 ? <span className="font-mono text-xs text-muted">{t.count}</span> : null}
              {t.dot ? <span className="h-1.5 w-1.5 rounded-full bg-warn-strong" aria-label="needs you" /> : null}
            </button>
          );
        })}
      </ScrollRow>

      <div id="pane-body" role="tabpanel" aria-labelledby={`pane-tab-${tab}`} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
        {tab === "steps" ? (
          <StepsTab run={run} steps={steps} inboxApproval={run.steps.find((s) => s.approval)?.approval?.approvalId ?? inbox.data?.find((i) => i.runId === run.id && i.kind === "approval" && !i.resolved)?.approvalId ?? null} canDecide={canDecide} canRun={canRun} again={again} resume={resume} />
        ) : tab === "files" ? (
          <FilesTab files={files} />
        ) : tab === "actions" ? (
          <ActionsTab loading={trace.isLoading} error={trace.error} spans={actions} />
        ) : (
          <ContextTab run={run} steps={steps} spans={trace.data?.spans ?? []} traceId={trace.data?.traceId ?? null} />
        )}
      </div>
      </>)}

      <div className="flex shrink-0 flex-col gap-2 border-t border-line px-5 py-3 text-[13px] text-ink-2">
        <div className="flex items-center gap-3">
          <span className="flex-1">Cost of this task</span>
          <span className="font-mono text-xs">
            <span className="text-ink">{money(run.costUsd)}</span> of {money(run.budgetUsd)} limit
          </span>
          {live && canRun ? (
            <Button variant="danger" size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
              Cancel task
            </Button>
          ) : null}
        </div>
        <Meter used={run.costUsd} of={run.budgetUsd} />
      </div>
    </div>
    </FileActions.Provider>
  );
}

/** Who does a step: the role, then the model or tool in brackets. */
export function whoOf(step: StepDto, waiter = "you"): string {
  if (step.kind === "approval") return step.decider && step.decider.state !== "unsure" ? step.decider.role : waiter;
  const [role, ...rest] = (step.nodeLabel ?? "").split(" · ");
  return role ? `${role}${rest.length ? ` (${rest.join(" · ")})` : ""}` : "";
}

/** One step in full, opened from the task list: what it made, what it cost, and what it waits on. */
function StepDetail({ run, step, onBack, canDecide, canRun }: { canRun: boolean; run: RunDetailDto; step: StepDto; onBack?: () => void; canDecide: boolean }) {
  const live = useDelta(run.id, step.key);
  const text = step.status === "running" ? live || step.output : step.output;
  const who = whoOf(step, waiterOf(run, useMe().user.id));
  return (
    <div className="flex flex-col gap-4">
      {onBack && <button
        type="button"
        onClick={onBack}
        className="flex h-8 w-fit items-center gap-1.5 rounded-lg px-2 -ml-2 text-[13px] text-ink-2 transition-colors hover:bg-raised hover:text-ink"
      >
        <Icons.BackIcon size={16} />
        All steps
      </button>}
      <div className="flex items-start gap-3">
        <StepMarker step={step} run={run} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="m-0 text-base font-medium">{step.kind === "approval" ? "Review" : stepLabel(step.key)}</h3>
          <span className="text-[13px] text-muted">
            {who ? who : ""}
            {step.round > 1 ? ` · round ${step.round}` : ""}
            {step.attempt > 1 && step.round <= 1 ? ` · attempt ${step.attempt}` : ""}
          </span>
        </div>
        {onBack && step.status === "succeeded" && step.kind !== "approval" ? (
          <span className="font-mono text-xs text-ink-2">{money(step.costUsd)}</span>
        ) : null}
      </div>
      {step.decider ? <DeciderLine decider={step.decider} /> : null}
      {step.error ? <PlainErrorText raw={step.error} compact /> : null}
      {step.permission ? (
        <ApprovalPanel approvalId={step.permission.approvalId} runId={run.id} canDecide={canDecide} mode="permission" />
      ) : null}
      {step.question ? (
        <div className="flex flex-col gap-3">
          <div className="output-text rounded-lg border border-line-soft bg-surface p-3">{step.question.prompt}</div>
          <QuestionPanel approvalId={step.question.approvalId} runId={run.id} canAnswer={canDecide} />
        </div>
      ) : null}
      {step.progress?.length ? (
        <ol className="m-0 flex list-none flex-col gap-0.5 border-l-2 border-line-soft p-0 pl-3 text-[13px] text-ink-2" aria-label="Progress">
          {step.progress.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      ) : null}
      <Files files={step.files} compact />
      {step.status === "running" && live && <span className="text-xs text-muted">Live output</span>}
      {text ? (
        <Prose text={text} />
      ) : step.status === "running" ? (
        <p className="m-0 flex items-center gap-2 text-[13px] text-muted">
          <Loader size={36} motion="thinking" className="text-ink" />
          {who ? `${who.split(" (")[0]} is working` : "Working"}
        </p>
      ) : !step.error && !step.files?.length ? (
        <p className="m-0 text-[13px] text-muted">Nothing written by this step</p>
      ) : null}
      {step.approval && step.status === "waiting" ? (
        <ApprovalPanel approvalId={step.approval.approvalId} runId={run.id} canDecide={canDecide} />
      ) : null}
      {step.code ? (
        <div className="flex flex-col gap-2 border-t border-line-soft pt-3">
          {step.code.logs.length ? (
            <pre className="m-0 max-h-48 overflow-auto rounded-lg border border-line-soft bg-surface p-3 font-mono text-[12px] leading-relaxed text-ink-2" aria-label="What the code logged">
              {step.code.logs.join("\n")}
            </pre>
          ) : null}
          <p className="m-0 text-xs text-muted">
            Ran in <span className="font-mono">{step.code.ms} ms</span> · seed <span className="font-mono">{step.code.seed}</span> · no model, no cost
          </p>
        </div>
      ) : null}
      <QualityReview key={step.id} runId={run.id} step={step} canRun={canRun} />
      {step.status === "succeeded" && step.inputTokens + step.outputTokens > 0 ? (
        <p className="m-0 border-t border-line-soft pt-2 text-xs text-muted">
          <span className="font-mono">{step.inputTokens.toLocaleString()}</span> in ·{" "}
          <span className="font-mono">{step.outputTokens.toLocaleString()}</span> out · {step.costSource}
          {step.latencyMs ? ` · ${(step.latencyMs / 1000).toFixed(1)} s` : ""}
        </p>
      ) : null}
    </div>
  );
}

type Labelled = FileDto & { from: string };
/** Every file the task made: the result's first, then each step's, newest step first, each once. */
function filesOf(run: RunDetailDto, steps: StepDto[]): Labelled[] {
  const seen = new Set<string>();
  const out: Labelled[] = [];
  const add = (fs: FileDto[] | undefined, from: string) => {
    for (const f of fs ?? []) if (!seen.has(f.id)) (seen.add(f.id), out.push({ ...f, from }));
  };
  add(run.files, "Result");
  for (const s of [...steps].reverse()) add(s.files, stepLabel(s.key));
  return out;
}

function StepsTab({
  run,
  steps,
  inboxApproval,
  canDecide,
  canRun,
  again,
  resume,
}: {
  run: RunDetailDto;
  steps: StepDto[];
  inboxApproval: string | null;
  canDecide: boolean;
  canRun: boolean;
  again: { isPending: boolean; error: Error | null; mutate: (r: RunDetailDto) => void };
  resume: { isPending: boolean; error: Error | null; mutate: () => void };
}) {
  const waitingStep = run.steps.find((s) => s.status === "waiting" && s.kind === "approval");
  const asking = run.steps.filter((s) => s.status === "waiting" && s.question);
  const revised = run.steps.filter((s) => s.status === "superseded").length;
  return (
    <div className="flex flex-col gap-4">
      {run.error && run.status === "failed" ? <ErrorNote error={new Error(run.error)} /> : null}
      {(run.status === "failed" || run.status === "cancelled") && canRun ? (
        <ResumeBar run={run} again={again} resume={resume} />
      ) : null}
      <ErrorNote error={again.error ?? resume.error} />

      {waitingStep && inboxApproval ? (
        <div className="flex flex-col gap-3 rounded-xl border border-line bg-raised p-4">
          <span className="flex items-center gap-2 text-[13px] text-warn-ink">Ready for your review</span>
          {/* What there is to review: the files the steps made so far, newest first. */}
          <Files files={[...steps].reverse().flatMap((s) => s.files ?? [])} compact />
          {waitingStep.output ? <Prose text={waitingStep.output} className="rounded-lg border border-line-soft bg-surface p-3" /> : null}
          <ApprovalPanel approvalId={inboxApproval} runId={run.id} canDecide={canDecide} />
        </div>
      ) : null}

      {run.steps
        .filter((s) => s.permission)
        .map((s) => (
          <div key={s.id} className="flex flex-col gap-3 rounded-xl border border-line bg-raised p-4">
            <span className="flex items-center gap-2 text-[13px] text-warn-ink">{stepLabel(s.key)} needs your permission</span>
            {s.output ? <Prose text={s.output} className="rounded-lg border border-line-soft bg-surface p-3" /> : null}
            <ApprovalPanel approvalId={s.permission!.approvalId} runId={run.id} canDecide={canDecide} mode="permission" />
          </div>
        ))}

      {asking.map((s) => (
        <div key={s.id} className="flex flex-col gap-3 rounded-xl border border-line bg-raised p-4">
          <span className="flex items-center gap-2 text-[13px] text-warn-ink">{s.nodeLabel?.split(" · ")[0] ?? stepLabel(s.key)} asks</span>
          <div className="output-text rounded-lg border border-line-soft bg-surface p-3">{s.question!.prompt}</div>
          <QuestionPanel approvalId={s.question!.approvalId} runId={run.id} canAnswer={canDecide} />
        </div>
      ))}

      {run.status === "succeeded" && run.output ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h3 className="m-0 text-sm font-medium">Result</h3>
            <button
              type="button"
              className="text-[13px] text-accent-ink transition-colors hover:text-ink"
              onClick={() => void navigator.clipboard.writeText(run.output ?? "")}
            >
              Copy
            </button>
          </div>
          <Prose text={run.output} className="rounded-lg border border-line bg-surface p-3" />
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-sm font-medium">Steps</h3>
        <ol className="m-0 flex list-none flex-col gap-0.5 p-0">
          {steps.map((s) => (
            <StepRow canRun={canRun} key={s.id} run={run} step={s} />
          ))}
          {run.steps.length === 0 ? <li className="py-2 text-[13px] text-muted">Starting…</li> : null}
        </ol>
        {revised > 0 ? (
          <p className="m-0 text-xs text-muted">
            {revised} earlier version{revised === 1 ? "" : "s"} replaced, by a loop round, feedback or a resume
          </p>
        ) : null}
      </div>
    </div>
  );
}

function FilesTab({ files }: { files: Labelled[] }) {
  if (!files.length)
    return (
      <p className="m-0 text-[13px] text-muted">
        No files yet
      </p>
    );
  const groups = new Map<string, Labelled[]>();
  for (const f of files) groups.set(f.from, [...(groups.get(f.from) ?? []), f]);
  return (
    <div className="flex flex-col gap-5">
      {[...groups].map(([from, fs]) => (
        <section key={from} className="flex flex-col gap-2">
          <h3 className="m-0 flex items-baseline gap-2 text-[13px] font-medium text-ink">
            {from}
            <span className="font-mono text-xs font-normal text-muted">{fs.length}</span>
          </h3>
          <Files files={fs} compact />
        </section>
      ))}
    </div>
  );
}

function ActionsTab({ loading, error, spans }: { loading: boolean; error: Error | null; spans: TraceSpanDto[] }) {
  if (loading)
    return (
      <p className="m-0 flex items-center gap-2 text-[13px] text-muted">
        <Loader size={14} />
        Loading…
      </p>
    );
  if (error) return <ErrorNote error={error} />;
  if (!spans.length)
    return (
      <p className="m-0 text-[13px] text-muted">
        Nothing outside Ubyss yet
      </p>
    );
  return (
    <ol className="m-0 flex list-none flex-col p-0">
      {spans.map((s, i) => (
        <li key={s.id} className={cx("flex flex-col gap-1 py-2.5", i > 0 && "border-t border-line-soft")}>
          <div className="flex items-center gap-3">
            <StatusPill status={s.status} iconOnly />
            <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{s.name}</span>
            <span className="font-mono text-xs text-muted" title={fullDate(s.startedAt)}>
              {clock(s.startedAt)}
            </span>
          </div>
          <div className="ml-7 flex flex-wrap gap-x-2 text-xs text-muted">
            <span>{SYSTEM_WORD[s.system] ?? s.system}</span>
            {s.node?.connectionName ? <span>· {s.node.connectionName}</span> : null}
            {s.depth > 0 ? <span>· in {s.workspaceName}</span> : null}
            {s.decision?.decision ? (
              <span>
                · {s.decision.decision}
                {s.decision.by ? ` by ${s.decision.by}` : ""}
              </span>
            ) : null}
            {s.selfCostUsd > 0 ? <span className="font-mono">· {money(s.selfCostUsd)}</span> : null}
          </div>
          {s.externalId ? (
            <span className="ml-7 truncate font-mono text-xs text-muted" title={s.externalId}>
              {s.externalId}
            </span>
          ) : null}
          {s.decision?.note ? <p className="m-0 ml-7 text-xs text-ink-2">{s.decision.note}</p> : null}
          {s.error ? (
            <div className="ml-7">
              <PlainErrorText raw={s.error} compact />
            </div>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-muted">{label}</dt>
      <dd className="m-0 min-w-0 text-ink-2">{children}</dd>
    </div>
  );
}

function ContextTab({ run, steps, spans, traceId }: { run: RunDetailDto; steps: StepDto[]; spans: TraceSpanDto[]; traceId: string | null }) {
  // The models the task used, added up per connection.
  const models = new Map<string, { name: string; calls: number; tin: number; tout: number; cost: number }>();
  for (const s of spans) {
    if (s.type !== "step" || s.system !== "model" || s.hidden) continue;
    const name = s.node?.connectionName ?? s.node?.label ?? "Model";
    const m = models.get(name) ?? { name, calls: 0, tin: 0, tout: 0, cost: 0 };
    m.calls += 1;
    m.tin += s.inputTokens;
    m.tout += s.outputTokens;
    m.cost += s.selfCostUsd;
    models.set(name, m);
  }
  const children = steps.flatMap((s) => s.children ?? []);
  const tin = steps.reduce((a, s) => a + s.inputTokens, 0);
  const tout = steps.reduce((a, s) => a + s.outputTokens, 0);
  const brief = Object.entries(run.brief);
  const startedBy = run.startedBy
    ? run.startedBy.kind === "channel"
      ? `The channel “${run.startedBy.name}”`
      : `The ${run.startedBy.kind === "webhook" ? "webhook" : run.startedBy.kind === "event" ? "trigger" : "schedule"} “${run.startedBy.name}”`
    : run.parent
      ? null
      : "A person";
  return (
    <div className="flex flex-col gap-6 text-[13px]">
      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-sm font-medium">About</h3>
        <dl className="m-0 grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          <Row label="Workflow">
            <Link to={`/workspaces/${run.workspaceId}/workflows/${run.taskTypeId}`} className="text-accent-ink">
              {run.taskTypeName}
            </Link>
          </Row>
          {startedBy ? <Row label="Started by">{startedBy}</Row> : null}
          {run.parent ? (
            <Row label="Part of">
              <Link to={`/workspaces/${run.parent.workspaceId}/tasks/${run.parent.id}`} className="text-accent-ink">
                {run.parent.title}
              </Link>
              <span className="text-muted"> · {stepLabel(run.parent.stepKey)}</span>
            </Row>
          ) : null}
          <Row label="Started">{fullDate(run.createdAt)}</Row>
          <Row label="Finished">{run.finishedAt ? fullDate(run.finishedAt) : "Not yet"}</Row>
          {traceId ? (
            <Row label="Trace id">
              <span className="block truncate font-mono text-xs" title={traceId}>
                {traceId}
              </span>
            </Row>
          ) : null}
        </dl>
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="m-0 flex items-baseline gap-2 text-sm font-medium">
          Brief
          <span className="font-mono text-xs font-normal text-muted">{brief.length}</span>
        </h3>
        {brief.length ? (
          <dl className="m-0 grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-1.5">
            {brief.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-muted capitalize">{k}</dt>
                <dd className="m-0 whitespace-pre-wrap text-ink-2">{v}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="m-0 text-muted">This task started without a brief</p>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-sm font-medium">Models</h3>
        {models.size ? (
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="text-xs text-muted">
                <th className="pb-1.5 font-normal">Connection</th>
                <th className="pb-1.5 text-right font-normal">Calls</th>
                <th className="pb-1.5 text-right font-normal">Tokens in / out</th>
                <th className="pb-1.5 text-right font-normal">Cost</th>
              </tr>
            </thead>
            <tbody className="font-mono text-xs text-ink-2 tabular-nums">
              {[...models.values()].map((m) => (
                <tr key={m.name} className="border-t border-line-soft">
                  <td className="truncate py-1.5 pr-2 font-sans text-[13px] text-ink">{m.name}</td>
                  <td className="py-1.5 text-right">{m.calls}</td>
                  <td className="py-1.5 text-right">
                    {m.tin.toLocaleString()} / {m.tout.toLocaleString()}
                  </td>
                  <td className="py-1.5 text-right">{money(m.cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="m-0 text-muted">No model calls yet</p>
        )}
        <p className="m-0 text-xs text-muted">
          <span className="font-mono">{tin.toLocaleString()}</span> tokens in and <span className="font-mono">{tout.toLocaleString()}</span> out across
          all steps of this task
        </p>
      </section>

      {children.length ? (
        <section className="flex flex-col gap-2">
          <h3 className="m-0 flex items-baseline gap-2 text-sm font-medium">
            Sub-tasks
            <span className="font-mono text-xs font-normal text-muted">{children.length}</span>
          </h3>
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {children.map((c) => (
              <li key={c.id} className="flex items-center gap-2">
                <StatusPill status={c.status} iconOnly />
                <Link to={`/workspaces/${c.workspaceId}/tasks/${c.id}`} className="min-w-0 flex-1 truncate">
                  {c.title}
                </Link>
                <span className="text-xs text-muted">{c.workspaceName}</span>
                <span className="font-mono text-xs text-muted">{money(c.costUsd)}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

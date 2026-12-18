import { QualityReview } from "./QualityReview";
import { topics, type RunDetailDto, type StepDto } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { api } from "../../../lib/api";
import { useMe } from "../../../lib/auth";
import { waiterOf } from "../../../lib/waiting";
import { money, stepLabel } from "../../../lib/format";
import { useDelta, useTopics } from "../../../lib/realtime";
import { cx, ErrorLine, ErrorNote, Loader } from "../../../ui";
import { ChevronIcon } from "../../../ui/icons";
import { ApprovalPanel } from "../../inbox/ApprovalActions";
import { QuestionPanel } from "../../inbox/QuestionPanel";
import { Prose } from "../../../ui/Prose";
import { DeciderLine, ResumeBar, StepMarker, whoOf } from "./TaskPanel";

const QUIET = new Set(["not_taken", "skipped"]);

/**
 * A task opened in place in the list: its steps, one line each, with what needs you right under the step
 * that asks. A step opens its full result in the side panel.
 */
export function TaskInline({ taskId, canDecide, canRun }: { taskId: string; canDecide: boolean; canRun: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const task = useQuery({ queryKey: ["task", taskId], queryFn: () => api.task(taskId) });
  useTopics([topics.run(taskId)]);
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
      void qc.invalidateQueries({ queryKey: ["tasks", r.workspaceId] });
      void navigate({ to: `/workspaces/${r.workspaceId}/tasks/${r.id}` });
    },
  });

  if (task.isLoading)
    return (
      <p className="m-0 flex items-center gap-2 px-4 pb-4 pl-12 text-[13px] text-muted">
        <Loader size={12} />
        Loading steps
      </p>
    );
  if (task.error || !task.data)
    return (
      <div className="px-4 pb-4 pl-12">
        <ErrorNote error={task.error ?? new Error("Task not found.")} />
      </div>
    );
  const run = task.data;
  const latest = new Map<string, StepDto>();
  for (const s of run.steps) if (s.status !== "superseded") latest.set(s.key, s);
  const all = [...latest.values()];
  const steps = all.filter((s) => !QUIET.has(s.status));
  const quiet = all.length - steps.length;
  const stopped = run.status === "failed" || run.status === "cancelled";

  return (
    <div className="flex flex-col gap-3 border-t border-line-soft px-4 pt-3 pb-4">
      {run.status === "failed" && run.error ? (
        <div className="pl-8">
          <ErrorLine raw={run.error} label="Why it failed" />
        </div>
      ) : null}
      <ol className="m-0 flex list-none flex-col gap-0.5 p-0" aria-label={`Steps of ${run.title}`}>
        {steps.map((s) => (
          <InlineStep canRun={canRun} key={s.id} run={run} step={s} canDecide={canDecide} />
        ))}
        {steps.length === 0 ? <li className="py-2 pl-8 text-[13px] text-muted">Starting…</li> : null}
      </ol>
      {quiet ? (
        <p className="m-0 pl-8 text-xs text-muted">
          {quiet} branch{quiet === 1 ? "" : "es"} not taken
        </p>
      ) : null}
      {stopped && canRun ? (
        <div className="pl-8">
          <ResumeBar run={run} again={again} resume={resume} />
          <ErrorNote error={again.error ?? resume.error} />
        </div>
      ) : null}
      {run.status === "succeeded" && run.output ? (
        <div className="flex flex-col gap-2 pl-8">
          <span className="text-[13px] text-ink-2">Result</span>
          <Prose text={run.output} className="line-clamp-6 rounded-lg border border-line-soft bg-surface-2 p-3" />
        </div>
      ) : null}
      <div className="flex items-center gap-4 pl-8 text-[13px]">
        <Link to={`/workspaces/${run.workspaceId}/tasks/${run.id}`} className="text-accent-ink no-underline hover:text-ink">
          Open task
        </Link>
        <Link to={`/workspaces/${run.workspaceId}/tasks/${run.id}/trace`} className="text-ink-2 no-underline hover:text-ink">
          Open trace
        </Link>
        <span className="flex-1" />
        <span className="font-mono text-xs text-muted">
          {money(run.costUsd)} of {money(run.budgetUsd)}
        </span>
      </div>
    </div>
  );
}

function InlineStep({ run, step, canDecide, canRun }: { canRun: boolean; run: RunDetailDto; step: StepDto; canDecide: boolean }) {
  const live = useDelta(run.id, step.key);
  const { taskId } = useParams({ strict: false }) as { taskId?: string };
  const { step: openStep } = useSearch({ strict: false }) as { step?: string };
  const selected = taskId === run.id && openStep === step.key;
  const who = whoOf(step, waiterOf(run, useMe().user.id));
  const running = step.status === "running" || ((step.kind === "agent" || step.kind === "automation") && step.status === "waiting" && !step.question);
  // The last words a running model wrote, or the last thing an outside agent reported.
  const tail = running ? (live || step.progress?.at(-1) || "").replace(/\s+/g, " ").trim().slice(-160) : "";
  const needsYou = step.status === "waiting" && (!!step.approval || !!step.permission || !!step.question);

  return (
    <li className={cx("-mx-2 flex flex-col rounded-lg px-2", needsYou && "bg-raised pb-3")}>
      <Link
        to={`/workspaces/${run.workspaceId}/tasks/${run.id}`}
        search={{ step: step.key }}
        aria-current={selected ? "true" : undefined}
        className={cx(
          "-mx-2 flex min-h-9 items-center gap-3 rounded-lg px-2 py-1.5 text-[13px] no-underline transition-colors hover:bg-raised",
          selected && "!bg-selected",
        )}
      >
        <StepMarker step={step} run={run} />
        <span className="min-w-0 flex-1 truncate">
          <span className="text-ink">{step.kind === "approval" ? "Review" : stepLabel(step.key)}</span>
          {who ? <span className="text-muted"> · {who}</span> : null}
          {step.round > 1 ? <span className="text-muted"> · round {step.round}</span> : null}
        </span>
        <span className="flex shrink-0 items-center gap-2 font-mono text-xs text-muted">
          {running ? (
            <>
              <Loader size={12} />
              <span className="font-sans">working</span>
            </>
          ) : needsYou ? (
            <span className="font-sans text-warn-ink">{step.question ? "asks you" : "needs you"}</span>
          ) : step.status === "succeeded" && step.kind !== "approval" ? (
            money(step.costUsd)
          ) : step.status === "failed" ? (
            <span className="font-sans text-bad">failed</span>
          ) : null}
        </span>
        <span className="text-muted">
          <ChevronIcon />
        </span>
      </Link>
      {tail ? <p className="m-0 truncate pl-7 text-xs text-muted">…{tail}</p> : null}
      <QualityReview runId={run.id} step={step} canRun={canRun} />
      {step.decider ? <DeciderLine decider={step.decider} /> : null}
      {step.status === "waiting" && step.approval ? (
        <div className="flex flex-col gap-3 pl-7">
          {step.output ? <Prose text={step.output} className="line-clamp-4 rounded-lg border border-line-soft bg-surface p-3" /> : null}
          <ApprovalPanel approvalId={step.approval.approvalId} runId={run.id} canDecide={canDecide} />
        </div>
      ) : null}
      {step.permission ? (
        <div className="flex flex-col gap-3 pl-7">
          <span className="text-[13px] text-ink-2">{stepLabel(step.key)} asks before it goes ahead</span>
          <ApprovalPanel approvalId={step.permission.approvalId} runId={run.id} canDecide={canDecide} mode="permission" />
        </div>
      ) : null}
      {step.question ? (
        <div className="flex flex-col gap-3 pl-7">
          <div className="output-text rounded-lg border border-line-soft bg-surface p-3 text-[13px]">{step.question.prompt}</div>
          <QuestionPanel approvalId={step.question.approvalId} runId={run.id} canAnswer={canDecide} />
        </div>
      ) : null}
    </li>
  );
}

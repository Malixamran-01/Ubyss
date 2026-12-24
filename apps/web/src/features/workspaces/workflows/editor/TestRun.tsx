import { BriefInput } from "../../tasks/BriefInput";
import { PINNABLE_KINDS, type InputField, type RunDetailDto, type StepDto } from "@ubyss/contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { api } from "../../../../lib/api";
import { money } from "../../../../lib/format";
import { Button, ErrorLine, ErrorNote, Info, Input, Modal, Select, StatusPill, Textarea } from "../../../../ui";
import { titleOf, type Draft } from "./graph";
import { ExplainFailure } from "./Assistant";
import type { Step } from "@ubyss/contract";

const DONE = new Set(["succeeded", "failed", "cancelled"]);

/**
 * Testing the draft (MVP items 20 and 21): a brief, how far to run, and each step's result as it comes in, with a
 * way to pin any output so the next test skips that step. Test runs are real tasks: they cost what their steps cost.
 */
export function TestWindow({
  open,
  onClose,
  workspaceId,
  taskTypeKey,
  draft,
  brief: startBrief,
  until: startUntil,
  beforeStart,
  onPin,
  onFix,
}: {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  taskTypeKey: string;
  draft: Draft;
  /** A brief to start from: the debugged task's, or the latest task's. */
  brief: Record<string, string>;
  until: string | null;
  /** Saves the draft when the editor holds changes, so the test runs what is on screen. */
  beforeStart: () => Promise<void>;
  onPin: (stepKey: string, output: string | null) => void;
  /** Apply the assistant's fix for a failed step to the draft. */
  onFix: (step: Step) => void;
}) {
  const [brief, setBrief] = useState(startBrief);
  const [until, setUntil] = useState(startUntil ?? "");
  const [runId, setRunId] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setBrief(startBrief);
    setUntil(startUntil ?? "");
    // Open again on another step: start afresh, keep the brief someone typed.
  }, [open, startUntil]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = useMutation({
    mutationFn: async () => {
      await beforeStart();
      return api.testTaskType(workspaceId, taskTypeKey, { brief, ...(until ? { until } : {}) });
    },
    onSuccess: (run) => setRunId(run.id),
  });
  const run = useQuery({
    queryKey: ["task", runId],
    queryFn: () => api.task(runId!),
    enabled: !!runId && open,
    refetchInterval: (q) => (q.state.data && DONE.has(q.state.data.status) ? false : 1500),
  });
  const pins = draft.workflow.pins ?? {};
  const pinned = Object.keys(pins).filter((k) => draft.workflow.steps.some((s) => s.key === k));

  return (
    <Modal open={open} onClose={onClose} label="Test the draft" width={620}>
      <div className="flex items-center gap-2 border-b border-line px-5 py-4">
        <h2 className="m-0 mr-auto flex items-center gap-1.5 text-[15px] font-medium">
          Test the draft
          <Info label="About test runs">
            A test is a real task from the draft, so its model calls cost what they cost. Pinned steps use their pinned
            output instead and cost nothing. Publishing drops the pins.
          </Info>
        </h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      <form
        className="flex flex-col gap-4 border-b border-line px-5 py-4"
        onSubmit={(e) => {
          e.preventDefault();
          start.mutate();
        }}
      >
        {draft.inputFields.length ? (
          <div className="flex flex-col gap-3">
            {draft.inputFields.map((f) => (
              <BriefField key={f.key} workspaceId={workspaceId} field={f} value={brief[f.key] ?? ""} onChange={(v) => setBrief((b) => ({ ...b, [f.key]: v }))} />
            ))}
          </div>
        ) : null}
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex min-w-[220px] flex-1 flex-col gap-1.5 text-[13px] text-ink-2">
            Run
            <Select value={until} onChange={(e) => setUntil(e.target.value)}>
              <option value="">Every step</option>
              {draft.workflow.steps.map((s) => (
                <option key={s.key} value={s.key}>
                  Up to {titleOf(s)}
                </option>
              ))}
            </Select>
          </label>
          <Button type="submit" variant="primary" size="sm" disabled={start.isPending}>
            {start.isPending ? "Starting…" : runId ? "Test again" : "Start test"}
          </Button>
        </div>
        {pinned.length ? (
          <div className="flex items-center gap-2 text-[13px] text-ink-2">
            <span className="font-mono text-xs tabular-nums text-muted">{pinned.length}</span>
            {pinned.length === 1 ? "step pinned" : "steps pinned"}
            <button type="button" className="text-muted underline-offset-2 hover:text-ink-2 hover:underline" onClick={() => pinned.forEach((k) => onPin(k, null))}>
              Clear pins
            </button>
          </div>
        ) : null}
        <ErrorNote error={start.error} />
      </form>
      {run.data ? <TestResult run={run.data} draft={draft} pins={pins} onPin={onPin} onFix={onFix} /> : null}
    </Modal>
  );
}

function BriefField({ field, value, onChange, workspaceId }: { field: InputField; value: string; onChange: (v: string) => void; workspaceId?: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] text-ink-2">
        {field.label}
        {field.required ? null : <span className="text-muted"> · optional</span>}
      </label>
      <BriefInput id={id} field={field} value={value} onChange={onChange} workspaceId={workspaceId} />
    </div>
  );
}

function TestResult({ run, draft, pins, onPin, onFix }: { run: RunDetailDto; draft: Draft; pins: Record<string, string>; onPin: (k: string, o: string | null) => void; onFix: (s: Step) => void }) {
  const order = new Map(draft.workflow.steps.map((s, i) => [s.key, i]));
  const latest = new Map<string, StepDto>();
  for (const s of run.steps) latest.set(s.key, s);
  const steps = [...latest.values()].sort((a, b) => (order.get(a.key) ?? 999) - (order.get(b.key) ?? 999));
  return (
    <div className="flex flex-col gap-1 px-3 py-3">
      <div className="flex flex-wrap items-center gap-3 px-2 pb-2">
        <StatusPill status={run.status} />
        <span className="font-mono text-xs tabular-nums text-muted">{money(run.costUsd)}</span>
        <Link to={`/workspaces/${run.workspaceId}/tasks/${run.id}`} className="ml-auto text-[13px] text-accent-ink no-underline hover:underline">
          Open task
        </Link>
      </div>
      {run.error ? (
        <div className="px-2 pb-2">
          <ErrorLine raw={run.error} />
        </div>
      ) : null}
      {steps.map((s) => (
        <ResultRow key={s.key} s={s} runId={run.id} workspaceId={run.workspaceId} title={titleOf(draft.workflow.steps.find((d) => d.key === s.key) ?? draft.workflow.steps[0]!)} pin={pins[s.key]} onPin={onPin} onFix={onFix} />
      ))}
    </div>
  );
}

function ResultRow({ s, runId, workspaceId, title, pin, onPin, onFix }: { s: StepDto; runId: string; workspaceId: string; title: string; pin: string | undefined; onPin: (k: string, o: string | null) => void; onFix: (s: Step) => void }) {
  const [open, setOpen] = useState(false);
  const canPin = s.status === "succeeded" && s.output !== null && PINNABLE_KINDS.has(s.kind);
  const isPinned = pin !== undefined && pin === s.output;
  return (
    <div className="flex flex-col gap-2 rounded-lg px-2 py-2 hover:bg-raised">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusPill status={s.status} iconOnly />
        <button type="button" className="min-w-0 flex-1 truncate text-left text-[13px] text-ink" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {title}
          {s.nodeLabel === "Pinned output" ? <span className="text-muted"> · pinned</span> : null}
        </button>
        <span className="font-mono text-xs tabular-nums text-muted">{money(s.costUsd)}</span>
        {canPin ? (
          <Button size="sm" variant="ghost" aria-pressed={isPinned} onClick={() => onPin(s.key, isPinned ? null : s.output)}>
            {isPinned ? "Unpin" : "Pin"}
          </Button>
        ) : null}
      </div>
      {s.status === "failed" && s.error ? <ErrorLine raw={s.error} /> : null}
      {s.status === "failed" ? <ExplainFailure workspaceId={workspaceId} runId={runId} stepKey={s.key} onApply={onFix} /> : null}
      {open && s.output ? (
        <pre className="m-0 max-h-60 overflow-auto rounded-lg border border-line bg-surface p-3 font-mono text-xs whitespace-pre-wrap text-ink-2">{s.output}</pre>
      ) : null}
    </div>
  );
}

/** The test controls under a step's settings: test up to it, and its pin (MVP item 20). */
export function StepTesting({
  stepKey,
  pinnable,
  pin,
  sample,
  sampleFrom,
  onPin,
  onTest,
  canTest,
  failed,
  onFix,
}: {
  /** The sample task failed at this step: offer the assistant's explanation. */
  failed?: { workspaceId: string; runId: string; error: string } | undefined;
  onFix: (step: Step) => void;
  stepKey: string;
  pinnable: boolean;
  pin: string | undefined;
  /** This step's output in the sample task, when it has one. */
  sample: string | undefined;
  sampleFrom: string | null;
  onPin: (stepKey: string, output: string | null) => void;
  onTest: () => void;
  canTest: boolean;
}) {
  const id = useId();
  const [typing, setTyping] = useState(false);
  const editing = pin !== undefined || typing;
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      <h3 className="m-0 flex items-center gap-1.5 text-[13px] font-medium text-ink">
        Testing
        <Info label="About pins">
          A pinned output stands in for this step in test runs, so steps after it can be tried without running it
          again. Tasks never use pins, and publishing drops them.
        </Info>
      </h3>
      <div className="flex flex-wrap gap-1">
        <Button size="sm" onClick={onTest} disabled={!canTest}>
          Test up to here
        </Button>
        {pinnable && !editing && sample !== undefined ? (
          <Button size="sm" variant="ghost" onClick={() => onPin(stepKey, sample)} title={sampleFrom ?? undefined}>
            Pin the sample output
          </Button>
        ) : null}
        {pinnable && !editing ? (
          <Button size="sm" variant="ghost" onClick={() => setTyping(true)}>
            Pin an output…
          </Button>
        ) : null}
      </div>
      {pinnable && editing ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-[13px] text-ink-2">
            Pinned output
          </label>
          <Textarea id={id} rows={5} className="font-mono text-xs" value={pin ?? ""} onChange={(e) => onPin(stepKey, e.target.value)} />
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            onClick={() => {
              setTyping(false);
              onPin(stepKey, null);
            }}
          >
            Unpin
          </Button>
        </div>
      ) : null}
      {!pinnable ? <p className="m-0 text-xs text-muted">This kind of step always runs</p> : null}
      {failed ? (
        <div className="flex flex-col gap-2">
          <ErrorLine raw={failed.error} label="Failed in that task" />
          <ExplainFailure workspaceId={failed.workspaceId} runId={failed.runId} stepKey={stepKey} onApply={onFix} />
        </div>
      ) : null}
    </div>
  );
}

/** A pin set or cleared on the draft; a cleared last pin removes the map. */
export function withPin(d: Draft, stepKey: string, output: string | null): Draft {
  const pins = { ...(d.workflow.pins ?? {}) };
  if (output === null) delete pins[stepKey];
  else pins[stepKey] = output;
  const { pins: _old, ...rest } = d.workflow;
  return { ...d, workflow: Object.keys(pins).length ? { ...rest, pins } : rest };
}

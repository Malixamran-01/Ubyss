import type { Step, TaskTypeFile } from "@ubyss/contract";
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../../../../lib/api";
import { money } from "../../../../lib/format";
import { Button, ErrorNote, Info, Modal, Textarea } from "../../../../ui";
import { Loader } from "../../../../ui/Loader";

/**
 * Draft a task type from a description (MVP item 26), with one of this workspace's models. The draft opens in the
 * editor unsaved; problems the server found are listed so they can be fixed there.
 */
export function DraftWithAssistant({ open, onClose, workspaceId, onUse }: { open: boolean; onClose: () => void; workspaceId: string; onUse: (file: TaskTypeFile) => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const run = useMutation({ mutationFn: () => api.assistantDraft(workspaceId, text.trim()) });
  const out = run.data;
  return (
    <Modal open={open} onClose={onClose} label="Draft from a description" width={560}>
      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim().length >= 3) run.mutate();
        }}
      >
        <h2 className="m-0 flex items-center gap-1.5 text-[15px] font-medium">
          Draft from a description
          <Info label="About the assistant">
            One of this workspace's model roles writes the draft, so it counts against this month's budget. Nothing is saved until you
            create the task type.
          </Info>
        </h2>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-[13px] text-ink-2">
            What should it do
          </label>
          <Textarea id={id} rows={5} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} placeholder="Read a support email, draft a reply in our tone, and wait for approval before sending" />
        </div>
        {run.isPending ? (
          <span className="flex items-center gap-2 text-[13px] text-ink-2">
            <Loader size={14} label="Drafting" />
            Drafting
          </span>
        ) : null}
        <ErrorNote error={run.error} />
        {out ? (
          <div className="flex flex-col gap-2 rounded-lg border border-line p-3">
            <div className="flex items-center gap-3">
              <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{out.file.taskType.name}</span>
              <span className="font-mono text-xs tabular-nums text-muted">
                {out.file.taskType.workflow.steps.length} steps · {money(out.costUsd)}
              </span>
            </div>
            {out.file.roles.length ? <span className="text-xs text-muted">Adds roles: {out.file.roles.map((r) => r.name).join(", ")}</span> : null}
            {out.problems.length ? (
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] text-ink">
                {out.problems.slice(0, 5).map((p) => (
                  <li key={p} className="flex gap-2">
                    <span className="text-warn-ink">·</span>
                    {p}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          {out ? (
            <Button type="button" size="sm" onClick={() => run.mutate()} disabled={run.isPending}>
              Draft again
            </Button>
          ) : null}
          {out ? (
            <Button
              type="button"
              size="sm"
              variant="primary"
              onClick={() => {
                onUse(out.file);
                onClose();
              }}
            >
              Open in the editor
            </Button>
          ) : (
            <Button type="submit" size="sm" variant="primary" disabled={text.trim().length < 3 || run.isPending}>
              Draft
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
}

/** Why a step failed, in plain words from the assistant, and its fix to apply to the draft. */
export function ExplainFailure({ workspaceId, runId, stepKey, onApply }: { workspaceId: string; runId: string; stepKey: string; onApply: (step: Step) => void }) {
  const run = useMutation({ mutationFn: () => api.assistantExplain(workspaceId, runId, stepKey) });
  const [applied, setApplied] = useState(false);
  if (!run.data && !run.isPending)
    return (
      <div className="flex flex-col gap-1.5">
        <Button size="sm" variant="ghost" className="self-start" onClick={() => run.mutate()}>
          Explain the failure
        </Button>
        <ErrorNote error={run.error} />
      </div>
    );
  if (run.isPending)
    return (
      <span className="flex items-center gap-2 text-[13px] text-ink-2">
        <Loader size={14} label="Explaining" />
        Explaining
      </span>
    );
  const out = run.data!;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line p-3">
      <p className="m-0 text-[13px] leading-relaxed text-ink">{out.explanation}</p>
      <div className="flex items-center gap-2">
        {out.fix ? (
          <Button
            size="sm"
            disabled={applied}
            onClick={() => {
              onApply(out.fix!);
              setApplied(true);
            }}
          >
            {applied ? "Fix applied" : "Apply fix"}
          </Button>
        ) : null}
        <span className="ml-auto font-mono text-xs tabular-nums text-muted">{money(out.costUsd)}</span>
      </div>
    </div>
  );
}

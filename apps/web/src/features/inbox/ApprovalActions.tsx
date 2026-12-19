import type { RunDetailDto } from "@ubyss/contract";
import { confirmAction } from "../../ui/confirm";
import { MessageBar } from "../../ui/message-bar";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../lib/api";
import { Button, cx, ErrorNote } from "../../ui";
import { useKept } from "../../lib/kept";

export function useDecide(approvalId: string, runId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      decision,
      note,
    }: {
      decision: "approve" | "reject" | "changes";
      note?: string;
    }) => api.decide(approvalId, decision, note),
    onSuccess: (run: RunDetailDto) => {
      qc.setQueryData(["task", run.id], run);
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      if (runId) void qc.invalidateQueries({ queryKey: ["task", runId] });
    },
  });
}

/**
 * Approve, or ask for changes in plain words (TASK-004). Only the steps the
 * change affects re-run. Works without opening the task (NOTE-002).
 */
export function ApprovalPanel({
  approvalId,
  runId,
  layout = "stack",
  canDecide = true,
  mode = "result",
}: {
  approvalId: string;
  runId: string | null;
  layout?: "stack" | "row";
  canDecide?: boolean;
  /** "permission": a rule asks before a step uses something; it is allowed or not, with nothing to change. */
  mode?: "result" | "permission";
}) {
  const decide = useDecide(approvalId, runId);
  const [note, setNote, clearNote] = useKept(`approval-note:${approvalId}`, "");
  if (!canDecide)
    return (
      <p className="m-0 text-[13px] text-muted">
        Waiting for someone who can approve in this workspace.
      </p>
    );
  if (mode === "permission") {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          disabled={decide.isPending}
          onClick={() => decide.mutate({ decision: "approve" })}
        >
          Allow and continue
        </Button>
        <button
          type="button"
          disabled={decide.isPending}
          onClick={() => {
            void confirmAction({
              title: "Don't allow it?",
              body: "This step fails, and the task stops unless a step catches the failure.",
              confirm: "Don't allow",
              danger: true,
            }).then((ok) => ok && decide.mutate({ decision: "reject" }));
          }}
          className="text-[13px] font-medium text-bad hover:underline"
        >
          Don't allow
        </button>
        <ErrorNote error={decide.error} />
      </div>
    );
  }
  const send = () => {
    if (note.trim())
      decide.mutate(
        { decision: "changes", note: note.trim() },
        { onSuccess: () => clearNote() },
      );
  };

  return (
    <div
      className={cx(
        "flex gap-2",
        layout === "stack" ? "flex-col" : "flex-wrap items-center",
      )}
    >
      <Button
        variant="success"
        size={layout === "stack" ? "lg" : "md"}
        disabled={decide.isPending}
        onClick={() => decide.mutate({ decision: "approve" })}
        className={layout === "stack" ? "w-full" : ""}
      >
        Approve
      </Button>
      <MessageBar
        id={`changes-${approvalId}`}
        label="Ask for changes"
        value={note}
        onChange={setNote}
        onSend={send}
        canSend={!!note.trim()}
        sending={decide.isPending}
        sendLabel="Send changes"
        placeholder="Ask for changes"
        className={layout === "row" ? "min-w-[240px] flex-1" : undefined}
      />
      <button
        type="button"
        disabled={decide.isPending}
        onClick={() => {
          void confirmAction({
            title: "Reject this result?",
            body: "The task stops here. To get a better result instead, ask for changes.",
            confirm: "Reject",
            danger: true,
          }).then((ok) => ok && decide.mutate({ decision: "reject" }));
        }}
        className={cx(
          "self-start text-[13px] font-semibold text-bad hover:underline",
          layout === "row" && "self-center",
        )}
      >
        Reject…
      </button>
      <ErrorNote error={decide.error} />
    </div>
  );
}

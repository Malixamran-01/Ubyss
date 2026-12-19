import { useId, useState } from "react";
import { confirmAction } from "../../ui/confirm";
import { ErrorNote } from "../../ui";
import { MessageBar } from "../../ui/message-bar";
import { useDecide } from "./ApprovalActions";
import { useKept } from "../../lib/kept";

/**
 * Answer an agent's question, or stop the agent (MESH-006). The answer goes
 * back to the agent, which carries on.
 */
export function QuestionPanel({
  approvalId,
  runId,
  canAnswer = true,
  layout = "stack",
}: {
  approvalId: string;
  runId: string | null;
  canAnswer?: boolean;
  layout?: "stack" | "row";
}) {
  const decide = useDecide(approvalId, runId);
  const [answer, setAnswer, clearAnswer] = useKept(`answer:${approvalId}`, "");
  const id = useId();
  if (!canAnswer)
    return (
      <p className="m-0 text-[13px] text-muted">
        Waiting for someone who can answer in this workspace.
      </p>
    );
  return (
    <div className="flex flex-col gap-2">
      <MessageBar
        id={id}
        label="Your answer"
        value={answer}
        onChange={setAnswer}
        onSend={() => decide.mutate({ decision: "approve", note: answer.trim() }, { onSuccess: () => clearAnswer() })}
        canSend={!!answer.trim()}
        sending={decide.isPending}
        sendLabel="Send answer"
        placeholder="Your answer"
        className={layout === "row" ? "min-w-[240px]" : undefined}
      />
      <div className="flex items-center gap-3 px-1">
        <button
          type="button"
          disabled={decide.isPending}
          onClick={() => {
            void confirmAction({
              title: "Stop the agent instead of answering?",
              body: "The step fails, and the task stops unless a step catches the failure.",
              confirm: "Stop the agent",
              danger: true,
            }).then((ok) => ok && decide.mutate({ decision: "reject" }));
          }}
          className="text-[13px] font-medium text-bad hover:underline"
        >
          Stop the agent…
        </button>
      </div>
      <ErrorNote error={decide.error} />
    </div>
  );
}

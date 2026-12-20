import { useWorkspace } from "../WorkspaceLayout";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import { Button, ErrorNote, Fold, Input, Info } from "../../../ui";
import type { StepDto } from "@ubyss/contract";
import { money } from "../../../lib/format";

function ReviewSummary({ review }: { review: StepDto["review"] }) {
  if (!review) return null;
  const { judge, costUsd, scores, reason } = review;
  return (
    <div className="my-3 space-y-2 text-xs text-ink-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 break-words">Review · {judge}</span>
        <span className="shrink-0 font-mono tabular-nums">{money(costUsd)}</span>
      </div>
      {scores ? <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
        {([["Requirements", scores.requirements], ["Source grounding", scores.grounding], ["Creativity", scores.creativity]] as const)
          .map(([label, score]) => <div key={label} className="contents">
            <dt>{label}</dt><dd className="m-0 text-right font-mono tabular-nums">{score === null ? "—" : score + "/100"}</dd>
          </div>)}
      </dl> : <p className="m-0 text-muted">{reason}</p>}
    </div>
  );
}

export function QualityReview({ runId, step, canRun }: { runId: string; step: StepDto; canRun: boolean }) {
  const { ws } = useWorkspace();
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (data: FormData) => api.rateOutput(runId, step.id, {
      requirements: Number(data.get("requirements")),
      grounding: data.get("grounding") ? Number(data.get("grounding")) : null,
      creativity: data.get("creativity") ? Number(data.get("creativity")) : null,
    }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["task", runId] }),
        qc.invalidateQueries({ queryKey: ["plan"] }),
      ]);
    },
  });
  if (!ws.data?.plannerEnabled || step.kind !== "role" || step.status !== "succeeded" || !step.output || step.files?.length) return null;
  return <>
    <ReviewSummary review={step.review} />
    {canRun && <Fold title={step.myRating ? "Edit your rating" : "Rate this output"}>
      <form className="space-y-3" onChange={() => save.reset()} onSubmit={e => {
        e.preventDefault();
        save.mutate(new FormData(e.currentTarget));
      }}>
        <p className="m-0 flex items-center gap-1.5 text-xs text-muted">
          Scores from 0 to 100
          <Info label="About scores">They guide future model choices. Skip optional scores you can’t judge.</Info>
        </p>
        <fieldset disabled={save.isPending} className="min-w-0 space-y-2">
          {(["requirements", "grounding", "creativity"] as const).map(axis => (
            <label key={axis} className="flex items-center justify-between gap-2">
              {{ requirements: "Follows requirements", grounding: "Factual grounding (optional)", creativity: "Creativity (optional)" }[axis]}
              <Input type="number" inputMode="numeric" className="max-w-20 shrink-0 text-right font-mono tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none" name={axis} min={0} max={100}
                required={axis === "requirements"} defaultValue={step.myRating?.[axis] ?? ""} />
            </label>
          ))}
          <div className="flex items-center justify-end gap-3 pt-1">
            {save.isSuccess && <span role="status" className="text-xs text-ink-2">Rating saved</span>}
            <Button type="submit" size="sm">Save rating</Button>
          </div>
        </fieldset>
        <ErrorNote error={save.error} />
      </form>
    </Fold>}
  </>;
}

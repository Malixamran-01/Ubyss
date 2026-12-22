import type { InputField } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { api, type EvalRun, type EvalScorer, type EvalSet } from "../../../../lib/api";
import { money } from "../../../../lib/format";
import { Button, confirmAction, cx, ErrorNote, Field, Fold, Input, LoadingScreen, Modal, Select, Textarea } from "../../../../ui";
import { Loader } from "../../../../ui/Loader";
import { ProblemIcon, ResultIcon } from "../../../../ui/icons";

/**
 * Evaluations (MVP item 39): datasets of briefs and expected answers for this task type, run as tasks and scored by
 * a rule or a model judge. The latest runs sit side by side, one column each.
 */
export function EvalsDialog({ open, onClose, workspaceId, taskTypeId, fields, hasDraft }: { open: boolean; onClose: () => void; workspaceId: string; taskTypeId: string; fields: InputField[]; hasDraft: boolean }) {
  const sets = useQuery({ queryKey: ["evals", workspaceId, taskTypeId], queryFn: () => api.evals(workspaceId, taskTypeId), enabled: open });
  const [chosen, setChosen] = useState<string | "new" | null>(null);
  const list = sets.data ?? [];
  const current = chosen === "new" ? null : (list.find((s) => s.id === chosen) ?? list[0] ?? null);
  const editing = chosen === "new" || (!current && sets.isSuccess);
  return (
    <Modal open={open} onClose={onClose} label="Evaluations" width={880} height={720}>
      <div className="flex items-center gap-2 border-b border-line px-5 py-4">
        <h2 className="m-0 mr-auto text-[15px] font-medium">Evaluations</h2>
        {list.length ? (
          <Select aria-label="Dataset" value={editing ? "new" : (current?.id ?? "")} onChange={(e) => setChosen(e.target.value)} className="w-56">
            {list.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            <option value="new">New dataset</option>
          </Select>
        ) : null}
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-5 py-5">
        {sets.isPending ? <LoadingScreen motion="thinking" label="Loading evaluations" /> : null}
        <ErrorNote error={sets.error} />
        {sets.isSuccess ? (
          <DatasetEditor
            key={editing ? "new" : current!.id}
            workspaceId={workspaceId}
            taskTypeId={taskTypeId}
            fields={fields}
            set={editing ? null : current}
            hasDraft={hasDraft}
            onSaved={(s) => setChosen(s.id)}
            onDeleted={() => setChosen(null)}
          />
        ) : null}
      </div>
    </Modal>
  );
}

type Row = { brief: Record<string, string>; expected: string };

function DatasetEditor({ workspaceId, taskTypeId, fields, set, hasDraft, onSaved, onDeleted }: { workspaceId: string; taskTypeId: string; fields: InputField[]; set: EvalSet | null; hasDraft: boolean; onSaved: (s: EvalSet) => void; onDeleted: () => void }) {
  const id = useId();
  const qc = useQueryClient();
  const textFields = fields.filter((f) => f.type !== "file");
  const [name, setName] = useState(set?.name ?? "Checks");
  const [scorer, setScorer] = useState<EvalScorer>(set?.scorer ?? { kind: "contains" });
  const [rows, setRows] = useState<Row[]>(set?.rows.map((r) => ({ brief: r.brief, expected: r.expected })) ?? [{ brief: {}, expected: "" }]);
  const changed = !set || JSON.stringify({ name, scorer, rows }) !== JSON.stringify({ name: set.name, scorer: set.scorer, rows: set.rows.map((r) => ({ brief: r.brief, expected: r.expected })) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["evals", workspaceId, taskTypeId] });
  const save = useMutation({
    mutationFn: () => api.saveEval(workspaceId, set?.id ?? null, { taskTypeId, name: name.trim() || "Checks", scorer, rows: rows.map((r) => ({ brief: Object.fromEntries(Object.entries(r.brief).filter(([, v]) => v !== "")), expected: r.expected })) }),
    onSuccess: (s) => {
      void refresh();
      onSaved(s);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteEval(workspaceId, set!.id),
    onSuccess: () => {
      void refresh();
      onDeleted();
    },
  });
  const runs = useQuery({
    queryKey: ["eval-runs", workspaceId, set?.id],
    queryFn: () => api.evalRuns(workspaceId, set!.id),
    enabled: !!set,
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === "running") ? 3_000 : false),
  });
  const start = useMutation({
    mutationFn: (target: "saved" | "draft") => api.startEval(workspaceId, set!.id, target),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["eval-runs", workspaceId, set?.id] }),
  });
  const setRow = (i: number, next: Row) => setRows(rows.map((r, j) => (j === i ? next : r)));
  return (
    <>
      <div className="grid grid-cols-[1fr_auto] items-end gap-3">
        <Field label="Name" htmlFor={`${id}-n`}>
          <Input id={`${id}-n`} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="flex gap-2">
          {set ? (
            <>
              <Button disabled={start.isPending || changed} onClick={() => start.mutate("saved")}>
                Run published
              </Button>
              {hasDraft ? (
                <Button disabled={start.isPending || changed} onClick={() => start.mutate("draft")}>
                  Run draft
                </Button>
              ) : null}
            </>
          ) : null}
          <Button variant="primary" disabled={!changed || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving" : set ? "Save" : "Create dataset"}
          </Button>
        </div>
      </div>
      <ErrorNote error={save.error ?? start.error ?? remove.error} />

      <ScorerFields scorer={scorer} onChange={setScorer} />

      <section className="flex flex-col gap-2">
        <h3 className="m-0 text-[13px] font-medium">
          Rows <span className="font-mono text-muted tabular-nums">{rows.length}</span>
        </h3>
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-start gap-2 rounded-lg border border-line p-2.5">
            <div className="flex flex-col gap-1.5">
              {textFields.map((f) => (
                <Input key={f.key} aria-label={`${f.label}, row ${i + 1}`} placeholder={f.label} value={r.brief[f.key] ?? ""} onChange={(e) => setRow(i, { ...r, brief: { ...r.brief, [f.key]: e.target.value } })} />
              ))}
            </div>
            <Textarea aria-label={`Expected answer, row ${i + 1}`} placeholder={scorer.kind === "pattern" ? "Pattern the output matches" : "Expected answer"} rows={Math.max(1, textFields.length)} value={r.expected} onChange={(e) => setRow(i, { ...r, expected: e.target.value })} />
            <Button size="sm" variant="ghost" aria-label={`Remove row ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              Remove
            </Button>
          </div>
        ))}
        <div>
          <Button size="sm" disabled={rows.length >= 100} onClick={() => setRows([...rows, { brief: {}, expected: "" }])}>
            Add row
          </Button>
        </div>
      </section>

      {set ? <RunsTable set={set} runs={runs.data ?? []} loading={runs.isPending} /> : null}

      {set ? (
        <div className="flex justify-end border-t border-line pt-4">
          <Button
            size="sm"
            variant="ghost"
            className="text-bad"
            onClick={() =>
              void confirmAction({ title: `Delete ${set.name}?`, body: "Its rows and every run's scores go too. Tasks it ran stay.", confirm: "Delete dataset", danger: true }).then((ok) => ok && remove.mutate())
            }
          >
            Delete dataset…
          </Button>
        </div>
      ) : null}
    </>
  );
}

function ScorerFields({ scorer, onChange }: { scorer: EvalScorer; onChange: (s: EvalScorer) => void }) {
  const id = useId();
  const connections = useQuery({ queryKey: ["connections"], queryFn: () => api.connections(), enabled: scorer.kind === "judge" });
  const models = connections.data?.filter((c) => c.ports.includes("model@1")) ?? [];
  const judge = scorer.kind === "judge" ? scorer : null;
  const listed = useQuery({ queryKey: ["model-list", judge?.connectionId], queryFn: () => api.models(judge!.connectionId), enabled: !!judge?.connectionId, staleTime: 5 * 60_000 });
  useEffect(() => {
    if (judge && !judge.connectionId && models[0]) onChange({ ...judge, connectionId: models[0].id });
  }, [judge, models, onChange]);
  return (
    <Fold title="Scoring" summary={SCORER_LABEL[scorer.kind]}>
      <Field label="Score by" htmlFor={`${id}-k`}>
        <Select
          id={`${id}-k`}
          value={scorer.kind}
          onChange={(e) => {
            const kind = e.target.value as EvalScorer["kind"];
            onChange(kind === "json" ? { kind, field: "answer" } : kind === "judge" ? { kind, connectionId: "", model: "", criteria: "" } : kind === "pattern" ? { kind } : { kind, caseSensitive: false });
          }}
        >
          {Object.entries(SCORER_LABEL).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      {scorer.kind === "json" ? (
        <Field label="Field" htmlFor={`${id}-f`} help="A dot path in the JSON output, such as result.status">
          <Input id={`${id}-f`} className="font-mono text-[13px]" value={scorer.field} onChange={(e) => onChange({ ...scorer, field: e.target.value })} />
        </Field>
      ) : null}
      {scorer.kind === "equals" || scorer.kind === "contains" ? (
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={!!scorer.caseSensitive} onChange={(e) => onChange({ ...scorer, caseSensitive: e.target.checked })} />
          Match capitals exactly
        </label>
      ) : null}
      {judge ? (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <Field label="Judge connection" htmlFor={`${id}-c`}>
              <Select id={`${id}-c`} value={judge.connectionId} onChange={(e) => onChange({ ...judge, connectionId: e.target.value, model: "" })}>
                {models.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Judge model" htmlFor={`${id}-m`}>
              <Select id={`${id}-m`} value={judge.model} onChange={(e) => onChange({ ...judge, model: e.target.value })}>
                <option value="">Choose a model</option>
                {(listed.data ?? []).filter((m) => !m.makes || m.makes.includes("text")).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName ?? m.id}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="What a good answer does" htmlFor={`${id}-cr`} help="The judge scores each output from 1 to 5 against this and the expected answer. Its calls are paid like any other">
            <Textarea id={`${id}-cr`} rows={3} value={judge.criteria ?? ""} onChange={(e) => onChange({ ...judge, criteria: e.target.value })} />
          </Field>
        </>
      ) : null}
    </Fold>
  );
}

const SCORER_LABEL: Record<EvalScorer["kind"], string> = {
  contains: "Output contains the expected answer",
  equals: "Output equals the expected answer",
  pattern: "Output matches a pattern",
  json: "A JSON field equals the expected answer",
  judge: "A model judges, 1 to 5",
};

const pct = (n: number | null) => (n === null ? "–" : `${Math.round(n * 100)}%`);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** The latest runs side by side: one column each, one line per row, the newest first. */
function RunsTable({ set, runs, loading }: { set: EvalSet; runs: EvalRun[]; loading: boolean }) {
  const shown = runs.slice(0, 4);
  const [open, setOpen] = useState<{ run: string; row: string } | null>(null);
  if (loading) return <LoadingScreen motion="thinking" label="Loading runs" />;
  if (!shown.length) return <p className="m-0 text-[13px] text-muted">No runs yet</p>;
  const detail = open ? shown.find((r) => r.id === open.run)?.results.find((x) => x.rowId === open.row) : undefined;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="m-0 text-[13px] font-medium">Runs</h3>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-line">
              <th className="px-3 py-2 text-left font-normal text-muted">Row</th>
              {shown.map((r, i) => (
                <th key={r.id} className="px-3 py-2 text-left font-normal">
                  <div className={cx("font-mono text-[15px] tabular-nums", i === 0 ? "text-accent-ink" : "text-ink")}>{pct(r.score)}</div>
                  <div className="text-xs text-muted">
                    {r.target === "draft" ? "Draft" : "Published"} · {when(r.createdAt)}
                  </div>
                  <div className="font-mono text-xs text-muted tabular-nums">
                    {r.scored}/{r.total} · {money(r.costUsd)}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {set.rows.map((row, i) => (
              <tr key={row.id} className="border-b border-line last:border-0">
                <td className="max-w-56 truncate px-3 py-2 text-ink-2">{Object.values(row.brief)[0] || `Row ${i + 1}`}</td>
                {shown.map((r) => {
                  const x = r.results.find((y) => y.rowId === row.id);
                  const active = open?.run === r.id && open.row === row.id;
                  return (
                    <td key={r.id} className="px-3 py-1.5">
                      {x ? (
                        <button
                          type="button"
                          aria-pressed={active}
                          onClick={() => setOpen(active ? null : { run: r.id, row: row.id })}
                          className={cx("flex items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors duration-150 hover:bg-raised", active && "bg-raised")}
                        >
                          <ScoreMark x={x} judged={r.scorer.kind === "judge"} />
                        </button>
                      ) : (
                        <span className="text-muted">–</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {detail ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-raised p-3 text-[13px]">
          {detail.reason ? <div className="text-ink-2">{detail.reason}</div> : null}
          <pre className="m-0 max-h-60 overflow-auto whitespace-pre-wrap font-mono text-[12px] text-ink">{detail.output ?? "No output"}</pre>
        </div>
      ) : null}
    </section>
  );
}

function ScoreMark({ x, judged }: { x: EvalRun["results"][number]; judged: boolean }) {
  if (x.status === "running") return <Loader size={14} label="Running" />;
  if (x.status === "failed") {
    return (
      <>
        <span className="text-bad">
          <ProblemIcon size={14} />
        </span>
        <span>Failed</span>
      </>
    );
  }
  if (judged) return <span className="font-mono tabular-nums">{Math.round((x.score ?? 0) * 4 + 1)}/5</span>;
  return x.score === 1 ? (
    <>
      <span className="text-good">
        <ResultIcon size={14} />
      </span>
      <span>Pass</span>
    </>
  ) : (
    <>
      <span className="text-bad">
        <ProblemIcon size={14} />
      </span>
      <span>Miss</span>
    </>
  );
}

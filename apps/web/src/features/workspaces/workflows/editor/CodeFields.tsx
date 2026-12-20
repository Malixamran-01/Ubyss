import { needKey, upstreamOf, type CodeStep, type CodeTryDto, type Step, type WorkspaceDetailDto } from "@ubyss/contract";
import { useMutation } from "@tanstack/react-query";
import { lazy, Suspense, useContext, useEffect, useId, useRef, useState } from "react";
import { api } from "../../../../lib/api";
import { Button, confirmAction, Field, Fold, Loader, MenuButton, PlainErrorText, Segmented, Textarea, type MenuItem } from "../../../../ui";
import type { CodeName } from "./CodeEditor";
import type { Draft } from "./graph";
import { EditorVars, NumberField } from "./Inspector";

const CodeEditor = lazy(() => import("./CodeEditor"));

/** Helpers the sandbox gives every code step, for completion and the help line. */
const HELPERS: CodeName[] = [
  { label: "pick", detail: "(weights)", info: "A key chosen at random by weight: pick({ reel: 40, carousel: 35, photo: 25 })", type: "function" },
  { label: "shuffle", detail: "(list)", info: "A copy of the list in random order", type: "function" },
  { label: "sortBy", detail: "(list, key, order)", info: 'A sorted copy: sortBy(list, "price", "desc"). Empty values go last', type: "function" },
  { label: "uniqueBy", detail: "(list, key)", info: "The list without repeats of the key", type: "function" },
  { label: "groupBy", detail: "(list, key)", info: "An object of lists, one per value of the key", type: "function" },
  { label: "countBy", detail: "(list, key)", info: "How many items have each value of the key", type: "function" },
  { label: "sum", detail: "(list, key)", info: "The total of a field", type: "function" },
  { label: "average", detail: "(list, key)", info: "The mean of a field", type: "function" },
  { label: "chunk", detail: "(list, size)", info: "The list in batches of a size", type: "function" },
  { label: "mergeByKey", detail: "(left, right, key, keep)", info: 'Records joined on a key; keep is "left", "inner" or "outer"', type: "function" },
  { label: "zip", detail: "(a, b, …)", info: "Lists joined item by item", type: "function" },
  { label: "compare", detail: "(before, after, key)", info: "{ added, removed, changed, same } between two lists", type: "function" },
  { label: "by", detail: "(key)", info: 'A function that reads a key: list.map(by("price.amount"))', type: "function" },
  { label: "now", detail: "ISO time", info: "When the step started" },
  { label: "today", detail: "yyyy-mm-dd", info: "The step's start date (UTC)" },
  { label: "loop", detail: "{ index, previous, item }", info: "Inside a loop or a repeated step" },
  { label: "console.log", detail: "(…)", info: "Kept in the task's step details", type: "function" },
];

type Starter = { label: string; description: string; code: (src: string, other: string) => string };

/** Starting code for common data work (MVP item 4), written against the step's nearest input. */
const STARTERS: Starter[] = [
  { label: "Filter", description: "Keep the records that pass a test", code: (s) => `const list = ${s};\nreturn list.filter((item) => item.price > 0);` },
  { label: "Sort", description: "Order by a field", code: (s) => `return sortBy(${s}, "price", "desc");` },
  { label: "Limit", description: "Keep the first few", code: (s) => `return ${s}.slice(0, 10);` },
  { label: "Remove duplicates", description: "One record per key", code: (s) => `return uniqueBy(${s}, "id");` },
  { label: "Split into batches", description: "Lists of a size, for a loop", code: (s) => `return chunk(${s}, 10);` },
  {
    label: "Group and total",
    description: "Count and add up by a field",
    code: (s) =>
      `const groups = groupBy(${s}, "category");\nreturn Object.entries(groups).map(([category, items]) => ({\n  category,\n  count: items.length,\n  total: sum(items, "price"),\n}));`,
  },
  { label: "Compare two lists", description: "What was added, removed or changed", code: (s, o) => `return compare(${o}, ${s}, "id");` },
  { label: "Merge by key", description: "Join records that share a field", code: (s, o) => `return mergeByKey(${s}, ${o}, "sku", "left");` },
  { label: "Merge by position", description: "Join records item by item", code: (s, o) => `return zip(${s}, ${o});` },
  {
    label: "Pick at random by weight",
    description: "A choice a model would not make fairly",
    code: () => `const format = pick({ reel: 40, carousel: 35, photo: 25 });\nconsole.log("picked", format);\nreturn { format };`,
  },
  {
    label: "Reshape",
    description: "Rename and build fields",
    code: (s) => `const x = ${s};\nreturn {\n  title: x.title,\n  tags: (x.tags ?? []).join(", "),\n};`,
  },
];

/** What the step can read, nearest inputs first. */
function readable(draft: Draft, step: CodeStep) {
  const direct = (step.needs ?? []).map(needKey);
  const all = [...upstreamOf(draft.workflow, step.key)].filter((k) => k !== step.key);
  return [...direct, ...all.filter((k) => !direct.includes(k))];
}

/**
 * A code step: JavaScript that computes the output, in an editor with colouring and completion. Starters write
 * common data work; "Try it" runs the code on the latest task's data in the task sandbox without starting one.
 */
export function CodeFields({ draft, step, ws, onChange }: { draft: Draft; step: CodeStep; ws: WorkspaceDetailDto; onChange: (s: Step) => void }) {
  const id = useId();
  const edit = useRef<{ insert: (text: string) => void; replace: (code: string) => void } | null>(null);
  const vars = useContext(EditorVars);
  const ups = readable(draft, step);
  const names: CodeName[] = [
    ...draft.inputFields.map((f) => ({ label: `input.${f.key}`, detail: "brief", info: f.label })),
    ...ups.flatMap((k) => [
      { label: `steps.${k}.output`, detail: "output", info: "Parsed JSON when the step wrote JSON, else its text" },
      { label: `steps.${k}.text`, detail: "text", info: "The output as text" },
      { label: `steps.${k}.files`, detail: "links", info: "Links to the step's files" },
      { label: `steps.${k}.links`, detail: "public", info: "Public links to the step's files, when the workspace allows them" },
    ]),
    ...vars.map((k) => ({ label: `vars.${k}`, detail: "variable" })),
    ...HELPERS,
  ];
  const chips = [...draft.inputFields.map((f) => `input.${f.key}`), ...ups.map((k) => `steps.${k}.output`), ...vars.map((k) => `vars.${k}`)];

  const src = ups[0] ? `steps.${ups[0]}.output` : "[]";
  const other = ups[1] ? `steps.${ups[1]}.output` : "[]";
  const starters: MenuItem[] = STARTERS.map((s) => ({
    label: s.label,
    description: s.description,
    onSelect: () => {
      const code = s.code(src, other);
      void (async () => {
        const changed = step.code.trim() && !step.code.trimStart().startsWith("//");
        if (changed && !(await confirmAction({ title: `Replace the code with ${s.label}?`, body: "The code's own Undo brings yours back.", confirm: "Replace code" }))) return;
        if (edit.current) edit.current.replace(code);
        else onChange({ ...step, code });
      })();
    },
  }));

  return (
    <>
      <Field label="Code" htmlFor={id} help={
          <>
            JavaScript; <span className="font-mono">return</span> gives the output. Type to see what it can read and the helpers
            (<span className="font-mono">pick</span>, <span className="font-mono">sortBy</span>, <span className="font-mono">groupBy</span>,{" "}
            <span className="font-mono">mergeByKey</span>, <span className="font-mono">compare</span> and more). Math.random is seeded per task, so a
            run can be replayed. <span className="font-mono">console.log</span> lines are kept in the task. No network, files or Node.
          </>
        }>
        <div className="flex flex-col gap-2">
          <Suspense
            fallback={
              <Textarea id={id} rows={12} className="font-mono text-[12px]" value={step.code} onChange={(e) => onChange({ ...step, code: e.target.value })} />
            }
          >
            <CodeEditor
              id={id}
              label="Code"
              value={step.code}
              names={names}
              onChange={(code) => onChange({ ...step, code })}
              onReady={(e) => (edit.current = e)}
              toolbar={
                <MenuButton
                  items={starters}
                  label="Start from"
                  width={280}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink"
                >
                  Start from…
                </MenuButton>
              }
            />
          </Suspense>
        </div>
      </Field>
      {chips.length ? (
        <div className="flex flex-wrap gap-1" role="group" aria-label="Insert into the code">
          {chips.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => edit.current?.insert(c)}
              className="rounded-md border border-line bg-sunken px-1.5 py-0.5 font-mono text-[11px] text-ink-2 hover:border-line-strong"
            >
              + {c}
            </button>
          ))}
        </div>
      ) : null}
      <TryIt draft={draft} step={step} ws={ws} ups={ups} onPinSeed={(seed) => onChange({ ...step, seed })} />
      <Segmented
        label="Output"
        value={step.output}
        options={[
          { value: "json", label: "JSON" },
          { value: "text", label: "Text" },
        ]}
        onChange={(output) => onChange({ ...step, output })}
      />
      <NumberField
        label="Time limit, in milliseconds"
        value={step.timeoutMs}
        min={100}
        max={10_000}
        onChange={(timeoutMs) => onChange({ ...step, timeoutMs })}
        help="Data work takes milliseconds. The limit stops a loop that never ends."
      />
      {step.seed !== undefined ? (
        <p className="m-0 flex items-center gap-2 text-[12px] text-muted">
          Random choices use seed <span className="font-mono text-ink-2">{step.seed}</span> on every task.
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              const { seed: _drop, ...rest } = step;
              onChange(rest);
            }}
          >
            Use a new seed each task
          </Button>
        </p>
      ) : null}
    </>
  );
}

/** A blank sample: the brief's fields and each earlier step, empty, to fill in. */
const blankSample = (draft: Draft, ups: string[]) =>
  JSON.stringify({ input: Object.fromEntries(draft.inputFields.map((f) => [f.key, ""])), steps: Object.fromEntries(ups.map((k) => [k, ""])) }, null, 2);

function TryIt({ draft, step, ws, ups, onPinSeed }: { draft: Draft; step: CodeStep; ws: WorkspaceDetailDto; ups: string[]; onPinSeed: (seed: number) => void }) {
  const id = useId();
  const [sample, setSample] = useState<string | null>(null);
  const [from, setFrom] = useState<string>("");
  const saved = ws.taskTypes.some((t) => t.key === draft.key);
  const load = useMutation({
    mutationFn: () => api.codeSample(ws.id, draft.key),
    onSuccess: (s) => {
      if (!s.from) {
        setSample(blankSample(draft, ups));
        setFrom("No task of this type yet: fill in the sample below");
        return;
      }
      setSample(JSON.stringify({ input: s.input, steps: s.steps }, null, 2));
      setFrom(`From the latest task, ${s.from.title}`);
    },
  });
  const run = useMutation({
    mutationFn: (): Promise<CodeTryDto> => {
      let data: { input?: Record<string, unknown>; steps?: Record<string, unknown> };
      try {
        data = JSON.parse(sample ?? "{}");
      } catch {
        throw new Error("The sample is not valid JSON. It needs { \"input\": {…}, \"steps\": {…} }.");
      }
      const text = (o: Record<string, unknown> | undefined) =>
        Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
      return api.tryCode(ws.id, {
        code: step.code,
        output: step.output,
        timeoutMs: step.timeoutMs,
        memoryMb: step.memoryMb,
        ...(step.seed !== undefined ? { seed: step.seed } : {}),
        input: text(data.input),
        steps: text(data.steps),
      });
    },
  });
  const result = run.data;
  // The sample loads once per step opened: the latest task of a saved task type, else a blank to fill in.
  useEffect(() => {
    if (saved) load.mutate();
    else {
      setSample(blankSample(draft, ups));
      setFrom("Save the task type to try it on its latest task; until then, fill in the sample");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.key]);

  return (
    <Fold
      title="Try it"
      summary={result ? (result.ok ? `Ran in ${result.ms} ms` : "Failed") : "Run on sample data"}
    >
      <div className="flex flex-col gap-3 pb-3">
        {load.isPending ? (
          <p className="m-0 flex items-center gap-2 text-[13px] text-muted">
            <Loader size={14} className="text-ink" /> Loading the latest task
          </p>
        ) : (
          <Field label="Sample data" htmlFor={id} help={from || "input is the brief; steps holds each earlier step's output as it was written"}>
            <Textarea id={id} rows={8} spellCheck={false} className="font-mono text-[12px]" value={sample ?? ""} onChange={(e) => setSample(e.target.value)} />
          </Field>
        )}
        {load.error ? <PlainErrorText raw={String((load.error as Error).message)} compact /> : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => run.mutate()} disabled={run.isPending || sample === null}>
            {run.isPending ? <Loader size={14} className="text-ink" /> : null}
            Run on this data
          </Button>
          <span className="text-xs text-muted">Nothing is saved and no task starts</span>
        </div>
        {run.error ? <PlainErrorText raw={(run.error as Error).message} compact /> : null}
        {result ? (
          <div className="flex flex-col gap-2">
            {result.ok ? (
              <pre className="m-0 max-h-64 overflow-auto rounded-lg border border-line-soft bg-sunken p-3 font-mono text-[12px] leading-relaxed text-ink" aria-label="Output">
                {result.output || "(nothing returned)"}
              </pre>
            ) : (
              <PlainErrorText raw={result.message} compact />
            )}
            {result.logs.length ? (
              <pre className="m-0 max-h-40 overflow-auto rounded-lg border border-line-soft bg-surface p-3 font-mono text-[12px] leading-relaxed text-ink-2" aria-label="What the code logged">
                {result.logs.join("\n")}
              </pre>
            ) : null}
            <p className="m-0 flex flex-wrap items-center gap-2 text-xs text-muted">
              <span>
                {result.ms} ms · seed <span className="font-mono">{result.seed}</span>
              </span>
              {step.seed !== result.seed ? (
                <Button variant="ghost" size="sm" onClick={() => onPinSeed(result.seed)}>
                  Use this seed on every task
                </Button>
              ) : null}
            </p>
          </div>
        ) : null}
      </div>
    </Fold>
  );
}

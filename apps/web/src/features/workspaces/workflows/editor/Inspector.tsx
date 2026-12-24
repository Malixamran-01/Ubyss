import { TypedToolFields } from "./TypedToolFields";
import { AssistantFields } from "./AssistantFields";
import { VectorFields } from "./VectorFields";
import { AskFields } from "./AskFields";
import { FIELD_TYPES } from "../../tasks/BriefInput";
import {
  edgesOf,
  fitToolArgs,
  missingInputsText,
  toolInputs,
  loopRound,
  needKey,
  upstreamOf,
  wouldCycle,
  type Need,
  type CallTargetDto,
  type InputField,
  type Repeat,
  type RoleDto,
  type RolePort,
  type Step,
  type WorkspaceDetailDto,
  type WorkspaceStep,
} from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, lazy, Suspense, useContext, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { render, templateProblems } from "@ubyss/contract/render";
import type { CodeSampleDto } from "@ubyss/contract";
import { asJson, pathsOf, peek, useEditorSample } from "./sample";
import type { TemplateName } from "./TemplateEditor";
import { api } from "../../../../lib/api";
import { useWorkspaceCan } from "../../../../lib/auth";
import { ClockIcon } from "../../../../ui/icons";
import { useWriteToolChecks } from "./writeTools";
import { Button, cx, ErrorNote, Field, Fold, Info, Input, PlainErrorText, Segmented, Select, StatusGlyph, Textarea, Tile } from "../../../../ui";
import { NodePicker, type NodeValue } from "../../../connections/NodePicker";
import { fileSources, NO_FILES_YET } from "./graph";
import { ImageFields } from "./ImageFields";
import { MediaFields } from "./MediaFields";
import { CONNECTOR_LOOK, KIND_LOOK, loopLabel, needFrom, newLoop, resultKey, titleOf, type Draft } from "./graph";
import { BranchFields, ClassifyFields, MergeFields, StopFields, TextFields } from "./Logic";
import { CodeFields } from "./CodeFields";

const KEY_RE = /^[a-z][a-z0-9_]{0,47}$/;
const toKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/^(\d)/, "s_$1")
    .slice(0, 48);

// --------------------------------------------------------------- templates

interface Ref {
  label: string;
  token: string;
}

/** A template box with buttons that insert {{...}} references where the cursor is. */
/** The variable names a workflow here can read (secrets left out), for the chips under templates and code. */
export const EditorVars = createContext<string[]>([]);

const TemplateEditor = lazy(() => import("./TemplateEditor"));

/** What a template box can complete: its references, plus the fields of earlier steps' JSON output in the sample. */
function namesFor(refs: Ref[], sample: CodeSampleDto | null): TemplateName[] {
  const out: TemplateName[] = [];
  for (const r of refs) {
    const label = r.token.replace(/^\{\{\s*|\s*\}\}$/g, "");
    out.push({ label, detail: r.label });
    const m = /^steps\.([a-z0-9_]+)\.output$/i.exec(label);
    const json = m ? asJson(sample?.steps[m[1]!]) : undefined;
    if (json !== undefined) for (const p of pathsOf(json, 40)) out.push({ label: label + p.path, detail: peek(p.value) });
    const b = /^input\.([a-z0-9_]+)$/i.exec(label);
    const brief = b ? asJson(sample?.input[b[1]!]) : undefined;
    if (brief !== undefined) for (const p of pathsOf(brief, 20)) out.push({ label: label + p.path, detail: peek(p.value) });
  }
  out.push({ label: "today", detail: "the date" }, { label: "now", detail: "the moment the step runs" });
  return out;
}

/**
 * A template box (MVP item 19): references marked and completed as you type, the server's template checks as you
 * type, buttons that insert references, and a preview rendered with a past task's data by the same renderer tasks use.
 */
export function TemplateField({
  label,
  value,
  onChange,
  refs,
  rows = 4,
  help,
  mono,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  refs: Ref[];
  rows?: number;
  help?: ReactNode;
  mono?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<{ insert: (text: string) => void } | null>(null);
  const vars = useContext(EditorVars);
  const sample = useEditorSample();
  const [previewing, setPreviewing] = useState(false);
  refs = [...refs, ...vars.map((k) => ({ label: `vars.${k}`, token: `{{vars.${k}}}` }))];
  const names = useMemo(() => namesFor(refs, sample), [JSON.stringify(refs), sample]); // eslint-disable-line react-hooks/exhaustive-deps
  const problems = useMemo(() => templateProblems(value), [value]);
  const insert = (token: string) => {
    if (editor.current) return editor.current.insert(token);
    const el = ref.current;
    const at = el?.selectionStart ?? value.length;
    const end = el?.selectionEnd ?? at;
    onChange(value.slice(0, at) + token + value.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };
  const fallback = (
    <textarea
      id={id}
      ref={ref}
      rows={rows}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cx("min-h-16 w-full resize-y rounded-[10px] border border-line-strong bg-surface px-3 py-2 text-[13px] leading-relaxed text-ink", mono && "font-mono")}
    />
  );
  return (
    <Field label={label} htmlFor={id} help={help}>
      <Suspense fallback={fallback}>
        <TemplateEditor
          id={id}
          value={value}
          onChange={onChange}
          names={names}
          label={label}
          rows={rows}
          {...(mono ? { mono } : {})}
          onReady={(e) => (editor.current = e)}
        />
      </Suspense>
      {problems.length ? (
        <div className="flex flex-col gap-1">
          {problems.slice(0, 2).map((p) => (
            <span key={p.ref + p.problem} className="flex items-start gap-2 text-[13px] text-ink">
              <span className="mt-0.5 shrink-0 text-bad">
                <StatusGlyph glyph="fail" size={14} />
              </span>
              <span>
                <span className="font-mono text-xs">{p.ref}</span> {p.problem}
              </span>
            </span>
          ))}
        </div>
      ) : null}
      {refs.length || sample?.from ? (
        <div className="flex flex-wrap gap-1" role="group" aria-label={`Insert into ${label}`}>
          {refs.map((r) => (
            <button
              key={r.token}
              type="button"
              onClick={() => insert(r.token)}
              className="rounded-md border border-line bg-sunken px-1.5 py-0.5 font-mono text-[11px] text-ink-2 hover:border-line-strong"
            >
              + {r.label}
            </button>
          ))}
          {sample?.from && value.includes("{{") ? (
            <button
              type="button"
              aria-expanded={previewing}
              onClick={() => setPreviewing((p) => !p)}
              className="ml-auto rounded-md px-1.5 py-0.5 text-[12px] text-accent-ink hover:bg-raised"
            >
              {previewing ? "Hide preview" : "Preview"}
            </button>
          ) : null}
        </div>
      ) : null}
      {previewing && sample?.from ? <TemplatePreview template={value} sample={sample} /> : null}
    </Field>
  );
}

/** The template filled in with the sample task's brief and outputs, by the renderer tasks use. */
function TemplatePreview({ template, sample }: { template: string; sample: CodeSampleDto }) {
  const text = useMemo(() => {
    try {
      return render(template, { input: sample.input, steps: Object.fromEntries(Object.entries(sample.steps).map(([k, output]) => [k, { output }])) });
    } catch {
      return template;
    }
  }, [template, sample]);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted">With the data of {sample.from?.title}</span>
      <pre className="m-0 max-h-60 overflow-auto rounded-lg border border-line bg-sunken p-3 font-sans text-[13px] leading-relaxed whitespace-pre-wrap text-ink-2">{text || " "}</pre>
    </div>
  );
}

export function refsFor(draft: Draft, key: string | null, loop = false): Ref[] {
  const out: Ref[] = draft.inputFields.map((f) => ({ label: `brief.${f.key}`, token: `{{input.${f.key}}}` }));
  if (key) {
    for (const k of upstreamOf(draft.workflow, key)) {
      if (k === key) continue;
      out.push({ label: `${k}.output`, token: `{{steps.${k}.output}}` });
      // Steps that make files also offer links to them.
      const up = draft.workflow.steps.find((s) => s.key === k);
      if ((up?.kind === "role" && MEDIA.has(up.output)) || up?.kind === "image" || up?.kind === "media")
        out.push({ label: `${k}.files`, token: `{{steps.${k}.files}}` }, { label: `${k}.links`, token: `{{steps.${k}.links}}` });
    }
  }
  // Inside a loop (WF-010), or a repeated workspace step.
  const inLoop = !!key && draft.workflow.steps.some((s) => s.loop && loopRound(draft.workflow, s).has(key));
  if (loop || inLoop) out.push({ label: "loop.index", token: "{{loop.index}}" }, { label: "loop.previous", token: "{{loop.previous}}" });
  if (loop) out.push({ label: "loop.item", token: "{{loop.item}}" });
  return out;
}

// ------------------------------------------------------------------- roles

function useSetWorkspace(ws: WorkspaceDetailDto) {
  const qc = useQueryClient();
  return (next: WorkspaceDetailDto) => qc.setQueryData(["workspace", ws.id], next);
}

/** Pick the role a step calls, or add a new one on the right port. */
const ROLE_HELP: Record<RolePort, string> = {
  "model@1": "Workflows call roles, never a model by name. Fill the role below or in Team.",
  "tool@1": "A role filled by a tool connection.",
  "agent@1": "A role filled by an agent connection: a remote, sidecar or Local Bridge module.",
  "workflow@1": "A role filled by a workflow engine connection, such as a webhook workflow.",
  "knowledge@1": "A role filled by a knowledge connection: a notes folder, or a search endpoint.",
};
const ROLE_PLACEHOLDER: Record<RolePort, string> = {
  "model@1": "Fact checker",
  "tool@1": "Web search",
  "agent@1": "Field researcher",
  "workflow@1": "CRM update",
  "knowledge@1": "Handbook",
};
const PICK_WORD: Record<string, string> = { "model@1": "model", "tool@1": "tool", "agent@1": "skill", "workflow@1": "workflow", "knowledge@1": "source" };

export function RolePicker({ ws, port, value, onChange }: { ws: WorkspaceDetailDto; port: RolePort; value: string; onChange: (key: string) => void }) {
  const id = useId();
  const setWs = useSetWorkspace(ws);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => api.createRole(ws.id, { name, port }),
    onSuccess: (next) => {
      const fresh = next.roles.find((r) => !ws.roles.some((o) => o.key === r.key));
      setWs(next);
      if (fresh) onChange(fresh.key);
      setAdding(false);
      setName("");
    },
  });
  const options = ws.roles.filter((r) => r.port === port);
  return (
    <div className="flex flex-col gap-1.5">
      <Field label="Role" htmlFor={id} help={ROLE_HELP[port]}>
        <Select id={id} value={options.some((r) => r.key === value) ? value : ""} onChange={(e) => (e.target.value === "+" ? setAdding(true) : onChange(e.target.value))}>
          <option value="" disabled>
            Choose a role
          </option>
          {options.map((r) => (
            <option key={r.key} value={r.key}>
              {r.name}
            </option>
          ))}
          <option value="+">New role…</option>
        </Select>
      </Field>
      {adding ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <Input aria-label="New role name" placeholder={ROLE_PLACEHOLDER[port]} value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          <Button type="submit" variant="primary" disabled={!name.trim() || create.isPending}>
            Add
          </Button>
          <Button variant="ghost" onClick={() => setAdding(false)}>
            Cancel
          </Button>
        </form>
      ) : null}
      <ErrorNote error={create.error} />
    </div>
  );
}

/** Fill a role with a node and edit its instructions, right from the step. */
export function RoleSetup({ ws, role }: { ws: WorkspaceDetailDto; role: RoleDto }) {
  const setWs = useSetWorkspace(ws);
  const [node, setNode] = useState<NodeValue>({ connectionId: role.connectionId, model: role.model });
  const [instructions, setInstructions] = useState(role.instructions);
  const id = useId();
  const assign = useMutation({ mutationFn: () => api.assignRole(ws.id, role.key, node), onSuccess: setWs });
  const save = useMutation({ mutationFn: () => api.updateRole(ws.id, role.key, { instructions }), onSuccess: setWs });
  const nodeDirty = node.connectionId !== role.connectionId || node.model !== role.model;
  // Instructions guide models and agents; tools and outside workflows take none.
  const takesInstructions = role.port === "model@1" || role.port === "agent@1";
  return (
    <div className="flex flex-col gap-3 rounded-[12px] border border-line bg-surface-2 p-3">
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-medium">{role.name} is filled by</span>
        <NodePicker idPrefix={`insp-${role.key}`} value={node} onChange={setNode} port={role.port} compact />
        {nodeDirty ? (
          <Button size="sm" variant="primary" className="self-start" disabled={assign.isPending || (!!node.connectionId && !node.model)} onClick={() => assign.mutate()}>
            Save {PICK_WORD[role.port] ?? "node"}
          </Button>
        ) : null}
        <ErrorNote error={assign.error} />
      </div>
      {!takesInstructions ? null : (
        <Field label={`${role.name}'s instructions`} htmlFor={id} help="Shared by every step that calls this role.">
          <Textarea id={id} rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} className="text-[13px]" />
          {instructions !== role.instructions ? (
            <Button size="sm" className="self-start" disabled={save.isPending} onClick={() => save.mutate()}>
              Save instructions
            </Button>
          ) : null}
          <ErrorNote error={save.error} />
        </Field>
      )}
    </div>
  );
}

// ---------------------------------------------------------- the task type

/** With nothing selected, or the brief: the task type's name, its brief and its result. */
export function TaskTypePanel({ draft, onChange, ws }: { draft: Draft; onChange: (d: Draft) => void; ws?: WorkspaceDetailDto }) {
  const nameId = useId();
  const keyId = useId();
  const descId = useId();
  const resId = useId();
  const setField = (i: number, f: Partial<InputField>) => onChange({ ...draft, inputFields: draft.inputFields.map((x, j) => (j === i ? { ...x, ...f } : x)) });
  return (
    <div className="flex flex-col gap-4">
      <Field label="Task type name" htmlFor={nameId}>
        <Input id={nameId} value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} />
      </Field>
      <Field label="Key" htmlFor={keyId} help="Other workflows call this task type by its key.">
        <Input
          id={keyId}
          value={draft.key}
          onChange={(e) => onChange({ ...draft, key: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "") })}
          className="font-mono text-[13px]"
        />
      </Field>
      <Field label="Description" htmlFor={descId}>
        <Textarea id={descId} rows={2} value={draft.description} onChange={(e) => onChange({ ...draft, description: e.target.value })} className="text-[13px]" />
      </Field>

      <section className="flex flex-col gap-2" aria-labelledby={`${keyId}-brief`}>
        <h3 id={`${keyId}-brief`} className="m-0 flex items-center gap-1.5 text-[13px] font-medium">
          Brief fields
          <Info label="About brief fields">
            What someone fills in to start a task. Steps read them as {"{{input.key}}"}. The first is what people type in the task box; give
            the others a default, like an audience, and nobody has to fill them in each time.
          </Info>
        </h3>
        {draft.inputFields.map((f, i) => (
          <div key={i} className="flex flex-col gap-1.5 rounded-[10px] border border-line p-2.5">
            <div className="flex gap-2">
              <Input aria-label={`Field ${i + 1} label`} value={f.label} onChange={(e) => setField(i, { label: e.target.value })} className="!h-8 text-[13px]" />
              <Input aria-label={`Field ${i + 1} key`} value={f.key} onChange={(e) => setField(i, { key: toKey(e.target.value) })} className="!h-8 w-32 font-mono text-[12px]" />
            </div>
            {f.type === "select" ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2 text-xs text-ink-2">
                  Choices
                  <select
                    aria-label={`Field ${i + 1} choices come from`}
                    value={f.optionsFrom ? "api" : "typed"}
                    onChange={(e) => {
                      if (e.target.value === "typed") setField(i, { optionsFrom: undefined, options: f.options?.length ? f.options : ["First", "Second"] });
                      else setField(i, { optionsFrom: { role: ws?.roles.find((r) => r.port === "tool@1")?.key ?? "", path: "/models" }, options: undefined });
                    }}
                    className="h-7 rounded-md border border-line bg-surface px-1.5 text-xs text-ink"
                  >
                    <option value="typed">Typed here</option>
                    <option value="api">From an API</option>
                  </select>
                  {f.optionsFrom ? (
                    <Info label="About choices from an API">
                      Each time the task form opens, Ubyss asks the API for the list through the role you choose, with its saved sign-in. Value is the
                      field of each item that becomes the choice, like id.
                    </Info>
                  ) : null}
                </div>
                {f.optionsFrom ? (
                  <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_72px] gap-2">
                    <select
                      aria-label={`Field ${i + 1} API role`}
                      value={f.optionsFrom.role}
                      onChange={(e) => setField(i, { optionsFrom: { ...f.optionsFrom!, role: e.target.value } })}
                      className="h-8 min-w-0 rounded-lg border border-line bg-surface px-2 text-[13px] text-ink"
                    >
                      {f.optionsFrom.role ? null : <option value="">Choose a role</option>}
                      {(ws?.roles ?? []).filter((r) => r.port === "tool@1").map((r) => (
                        <option key={r.key} value={r.key}>{r.name}</option>
                      ))}
                    </select>
                    <Input
                      aria-label={`Field ${i + 1} API path`}
                      value={f.optionsFrom.path}
                      onChange={(e) => setField(i, { optionsFrom: { ...f.optionsFrom!, path: e.target.value } })}
                      placeholder="/models"
                      className="!h-8 font-mono text-[12px]"
                    />
                    <Input
                      aria-label={`Field ${i + 1} API value field`}
                      value={f.optionsFrom.value ?? ""}
                      onChange={(e) => setField(i, { optionsFrom: { ...f.optionsFrom!, value: e.target.value || undefined } })}
                      placeholder="id"
                      className="!h-8 font-mono text-[12px]"
                    />
                  </div>
                ) : (
                  <Input
                    aria-label={`Field ${i + 1} choices`}
                    value={(f.options ?? []).join(", ")}
                    onChange={(e) => setField(i, { options: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })}
                    placeholder="Choices, separated by commas"
                    className="!h-8 text-[13px]"
                  />
                )}
              </div>
            ) : null}
            {f.type === "number" ? (
              <div className="flex gap-2">
                <Input aria-label={`Field ${i + 1} lowest`} type="number" placeholder="Lowest" value={f.min ?? ""} onChange={(e) => setField(i, { min: e.target.value === "" ? undefined : Number(e.target.value) })} className="!h-8 font-mono text-[12px]" />
                <Input aria-label={`Field ${i + 1} highest`} type="number" placeholder="Highest" value={f.max ?? ""} onChange={(e) => setField(i, { max: e.target.value === "" ? undefined : Number(e.target.value) })} className="!h-8 font-mono text-[12px]" />
              </div>
            ) : null}
            {i > 0 && f.type !== "file" ? (
              <Input
                aria-label={`Field ${i + 1} default`}
                value={f.default ?? ""}
                onChange={(e) => setField(i, { default: e.target.value || undefined })}
                placeholder="Default, used when a task leaves it empty"
                className="!h-8 text-[13px]"
              />
            ) : null}
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <select
                aria-label={`Field ${i + 1} type`}
                value={f.type}
                onChange={(e) => {
                  const type = e.target.value as InputField["type"];
                  setField(i, type === "file" ? { type, default: undefined } : type === "select" && !f.options?.length ? { type, options: ["First", "Second"] } : { type });
                }}
                className="h-8 rounded-lg border border-line bg-surface px-2 text-[13px] text-ink"
              >
                {FIELD_TYPES.filter((t) => i > 0 || t.first).map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
              <label className="flex items-center gap-1.5">
                Page
                <input
                  type="number"
                  min={1}
                  max={20}
                  aria-label={`Field ${i + 1} form page`}
                  value={f.page ?? 1}
                  onChange={(e) => setField(i, { page: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })}
                  className="h-7 w-12 rounded-md border border-line bg-surface px-1.5 font-mono text-xs text-ink"
                />
                <Info label="About form pages">Hosted forms show one page at a time, in this order. Tasks started any other way ignore it.</Info>
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} /> Required
              </label>
              <span className="flex-1" />
              <Button
                size="sm"
                variant="ghost"
                disabled={draft.inputFields.length === 1}
                onClick={() => onChange({ ...draft, inputFields: draft.inputFields.filter((_, j) => j !== i) })}
              >
                Remove
              </Button>
            </div>
          </div>
        ))}
        <Button
          size="sm"
          className="self-start"
          onClick={() => {
            let key = "field";
            for (let n = 2; draft.inputFields.some((f) => f.key === key); n++) key = `field_${n}`;
            onChange({ ...draft, inputFields: [...draft.inputFields, { key, label: "New field", type: "text", required: false }] });
          }}
        >
          Add a field
        </Button>
      </section>

      <Field label="Result" htmlFor={resId} help="Whose output becomes the task's result.">
        <Select
          id={resId}
          value={draft.workflow.output ?? ""}
          onChange={(e) => {
            const { output: _o, ...rest } = draft.workflow;
            onChange({ ...draft, workflow: e.target.value ? { ...rest, output: e.target.value } : rest });
          }}
        >
          <option value="">Automatic ({resultKey({ ...draft.workflow, output: undefined }) ?? "none"})</option>
          {draft.workflow.steps.map((s) => (
            <option key={s.key} value={s.key}>
              {titleOf(s)}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}

// ------------------------------------------------------------------- steps

export function StepPanel({
  draft,
  step,
  ws,
  targets,
  onChange,
  onRename,
  onNeeds,
  onDelete,
  onSelectEdge,
  onLoop,
  onSelectLoop,
}: {
  draft: Draft;
  step: Step;
  ws: WorkspaceDetailDto;
  targets: CallTargetDto[];
  onChange: (s: Step) => void;
  onRename: (to: string) => string | null;
  onNeeds: (needs: Need[]) => void;
  onDelete: () => void;
  onSelectEdge: (from: string, to: string) => void;
  onLoop: (loop: Step["loop"]) => void;
  onSelectLoop: () => void;
}) {
  const look = KIND_LOOK[step.kind];
  const [key, setKey] = useState(step.key);
  const [keyError, setKeyError] = useState<string | null>(null);
  const keyId = useId();
  const others = draft.workflow.steps.filter((s) => s.key !== step.key);
  const needs = step.needs ?? [];
  const needKeys = needs.map(needKey);
  const incoming = edgesOf(draft.workflow).filter((e) => e.to === step.key);
  const outgoing = edgesOf(draft.workflow).filter((e) => e.from === step.key);
  const before = [...upstreamOf(draft.workflow, step.key)].filter((k) => k !== step.key);
  const isResult = resultKey(draft.workflow) === step.key;

  const commitKey = () => {
    if (key === step.key) return setKeyError(null);
    if (!KEY_RE.test(key)) return setKeyError("Lowercase letters, digits and underscores, starting with a letter.");
    const problem = onRename(key);
    setKeyError(problem);
    if (problem) setKey(step.key);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-2.5">
        <Tile text={look.short} palette={look.palette} mark={look.mark} size={32} />
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="m-0 truncate text-[15px] font-medium">{titleOf(step)}</h2>
          <span className="flex items-center gap-1.5 text-xs text-muted">
            {look.label}
            <Info label={`About ${look.label.toLowerCase()} steps`}>{look.help}</Info>
          </span>
        </div>
      </div>

      {step.kind === "role" ? <RoleFields draft={draft} step={step} ws={ws} onChange={onChange} /> : null}
      {step.kind === "tool" ? <ToolFields draft={draft} step={step} ws={ws} onChange={onChange} /> : null}
      {step.kind === "lookup" ? <LookupFields draft={draft} step={step} ws={ws} onChange={onChange} /> : null}
      {step.kind === "approval" ? <ApprovalFields draft={draft} step={step} ws={ws} before={before} onChange={onChange} /> : null}
      {step.kind === "workspace" ? <WorkspaceFields draft={draft} step={step} ws={ws} targets={targets} onChange={onChange} /> : null}
      {step.kind === "assistant" ? <AssistantFields draft={draft} step={step} ws={ws} onChange={onChange} /> : null}
      {step.kind === "vectors" ? <VectorFields draft={draft} step={step} ws={ws} onChange={onChange} /> : null}
      {step.kind === "agent" ? <AgentFields draft={draft} step={step} ws={ws} onChange={onChange} /> : null}
      {step.kind === "automation" ? <AutomationFields draft={draft} step={step} ws={ws} onChange={onChange} /> : null}
      {step.kind === "branch" ? <BranchFields draft={draft} step={step} onChange={onChange} /> : null}
      {step.kind === "classify" ? <ClassifyFields draft={draft} step={step} ws={ws} onChange={onChange} /> : null}
      {step.kind === "merge" ? <MergeFields step={step} onChange={onChange} /> : null}
      {step.kind === "text" ? <TextFields draft={draft} step={step} onChange={onChange} /> : null}
      {step.kind === "code" ? <CodeFields draft={draft} step={step} ws={ws} onChange={onChange} /> : null}
      {step.kind === "image" ? <ImageFields draft={draft} step={step} onChange={onChange} /> : null}
      {step.kind === "code" && <Field label="Store table" htmlFor={keyId + "-read"} help="Read a snapshot by key with store[key] in JavaScript.">
        <Input id={keyId + "-read"} value={step.storeTable ?? ""} onChange={e => onChange({ ...step, storeTable: e.target.value || undefined })} />
      </Field>}
      {step.kind === "respond" && <>
        <NumberField label="Status code" value={step.status} min={200} max={599} onChange={status => onChange({ ...step, status })} />
        <Field label="Response body" htmlFor={keyId + "-body"}>
          <Input id={keyId + "-body"} value={step.body} onChange={e => onChange({ ...step, body: e.target.value })} />
        </Field>
        <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" checked={step.file} onChange={e => onChange({ ...step, file: e.target.checked })} />Send the file in the response body</label>
        {Object.entries(step.headers).map(([name,value], i) => (
          <div key={i} className="flex items-center gap-2">
            <Input aria-label="Header name" value={name} onChange={e => onChange({ ...step, headers: Object.fromEntries(Object.entries(step.headers).map(([k,v]) => [k === name ? e.target.value : k, v])) })} />
            <Input aria-label="Header value" value={value} onChange={e => onChange({ ...step, headers: { ...step.headers, [name]: e.target.value } })} />
            <Button size="sm" onClick={() => onChange({ ...step, headers: Object.fromEntries(Object.entries(step.headers).filter(([k]) => k !== name)) })}>Remove</Button>
          </div>
        ))}
        <Button size="sm" onClick={() => onChange({ ...step, headers: { ...step.headers, ["X-Result-" + (Object.keys(step.headers).length + 1)]: "" } })}>Add header</Button>
      </>}
      {step.kind === "store" && <>
        <Field label="Operation" htmlFor={keyId + "-op"}>
          <Select id={keyId + "-op"} value={step.operation} onChange={e => onChange({ ...step, operation: e.target.value as typeof step.operation })}>
            <option value="get">Read</option><option value="list">List records</option><option value="set">Write</option><option value="delete">Delete</option>
          </Select>
        </Field>
        <Field label="Table" htmlFor={keyId + "-table"}>
          <Input id={keyId + "-table"} value={step.table} onChange={e => onChange({ ...step, table: e.target.value })} />
        </Field>
        {step.operation !== "list" && <Field label="Record key" htmlFor={keyId + "-record"}>
          <Input id={keyId + "-record"} value={step.record} onChange={e => onChange({ ...step, record: e.target.value })} />
        </Field>}
        {step.operation === "set" && <Field label="Value" htmlFor={keyId + "-value"}>
          <Input id={keyId + "-value"} value={step.value} onChange={e => onChange({ ...step, value: e.target.value })} />
        </Field>}
      </>}
      {step.kind === "wait" ? (
        <>
          <Field label="Wait for" htmlFor={keyId + "-wait"} help="A webhook resumes this attempt with an authenticated POST to /v1/tasks/{taskId}/waits/{stepId}.">
            <Select id={keyId + "-wait"} value={step.waitFor.mode} onChange={e => onChange({ ...step, waitFor:
              e.target.value === "time" ? { mode: "time", at: "", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } :
              e.target.value === "duration" ? { mode: "duration", seconds: 60 } : { mode: "webhook" } })}>
              <option value="duration">Duration</option>
              <option value="time">Date and time</option>
              <option value="webhook">Webhook</option>
            </Select>
          </Field>
          {step.waitFor.mode === "duration" && <NumberField label="Seconds" value={step.waitFor.seconds} min={1} max={31536000} onChange={seconds => onChange({ ...step, waitFor: { mode: "duration", seconds } })} />}
          {step.waitFor.mode === "time" && <>
            <Field label="Resume at" htmlFor={keyId + "-date"}>
              <Input id={keyId + "-date"} type="datetime-local" value={step.waitFor.at} onChange={e => { if (step.waitFor.mode === "time") onChange({ ...step, waitFor: { ...step.waitFor, at: e.target.value } }); }} />
            </Field>
            <Field label="Time zone" htmlFor={keyId + "-zone"}>
              <Input id={keyId + "-zone"} value={step.waitFor.timeZone} onChange={e => { if (step.waitFor.mode === "time") onChange({ ...step, waitFor: { ...step.waitFor, timeZone: e.target.value } }); }} />
            </Field>
          </>}
        </>
      ) : null}
      {step.kind === "ask" ? <AskFields draft={draft} step={step} onChange={onChange} /> : null}
      {step.kind === "media" ? <MediaFields draft={draft} step={step} onChange={onChange} /> : null}
      {step.kind === "stop" ? <StopFields draft={draft} step={step} onChange={onChange} /> : null}

      <Fold
        title="Runs after and connectors"
        summary={needs.length ? needs.map((n) => titleOf(draft.workflow.steps.find((x) => x.key === needKey(n)) ?? step)).join(", ") : "Starts with the task"}
      >
        {/* The keyboard way to connect steps: the same as drawing arrows on the canvas. */}
        <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
          <legend className="mb-1 p-0 text-[13px] text-ink-2">Runs after</legend>
          {others.length === 0 ? <p className="m-0 text-xs text-muted">Nothing else yet. It starts from the brief.</p> : null}
          {others.map((o) => {
            const on = needKeys.includes(o.key);
            const blocked = !on && (wouldCycle(draft.workflow, o.key, step.key) || o.kind === "stop");
            return (
              <label key={o.key} className={cx("flex items-center gap-2 text-[13px]", blocked && "text-muted")}>
                <input
                  type="checkbox"
                  checked={on}
                  disabled={blocked}
                  onChange={(e) => onNeeds(e.target.checked ? [...needs, needFrom(draft.workflow, o.key)] : needs.filter((n) => needKey(n) !== o.key))}
                />
                {titleOf(o)}
                {blocked ? <span className="text-xs">{o.kind === "stop" ? "(ends the task)" : "(runs after this one)"}</span> : null}
              </label>
            );
          })}
          {needs.length === 0 && others.length ? <p className="m-0 text-xs text-muted">Nothing checked: it starts as soon as the task does.</p> : null}
        </fieldset>

        {incoming.length + outgoing.length ? (
          <section className="flex flex-col gap-1.5" aria-label="Connectors">
            <span className="flex items-center gap-1.5 text-[13px] text-ink-2">
              Connectors
              <Info label="About connectors">Open one to make it conditional, an otherwise or failure path, or to give the next step an instruction.</Info>
            </span>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {[...incoming, ...outgoing].map((e) => (
                <li key={`${e.from}-${e.to}`}>
                  <button
                    type="button"
                    onClick={() => onSelectEdge(e.from, e.to)}
                    className="flex w-full items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-left text-[13px] hover:border-line-strong"
                  >
                    <span className="h-0.5 w-4 shrink-0 rounded" style={{ background: CONNECTOR_LOOK[e.type].stroke }} aria-hidden />
                    <span className="min-w-0 flex-1 truncate">
                      {e.to === step.key
                        ? `From ${titleOf(draft.workflow.steps.find((x) => x.key === e.from)!)}`
                        : `To ${titleOf(draft.workflow.steps.find((x) => x.key === e.to)!)}`}
                    </span>
                    <span className="text-xs text-muted">
                      {CONNECTOR_LOOK[e.type].label}
                      {e.note ? " · note" : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {incoming.length > 1 ? (
          <Field label="When several connectors arrive" htmlFor={`${keyId}-join`}>
            <Select id={`${keyId}-join`} value={step.join ?? "any"} onChange={(e) => onChange({ ...step, join: e.target.value as "any" | "all" | "first" })}>
              <option value="any">Wait for each, run if any was taken</option>
              <option value="all">Run only if every one was taken</option>
              <option value="first">Run as soon as one is taken</option>
            </Select>
          </Field>
        ) : null}
      </Fold>

      {step.kind === "stop" ? null : (
        <Fold title="Loop" summary={step.loop ? loopLabel(step.loop) : "None"}>
          <section className="flex flex-col gap-1.5" aria-label="Loop">
            {step.loop ? (
              <button
                type="button"
                onClick={onSelectLoop}
                className="flex w-full items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-left text-[13px] hover:border-line-strong"
              >
                <span className="min-w-0 flex-1 truncate">
                  Back to {titleOf(draft.workflow.steps.find((x) => x.key === step.loop!.to) ?? step)} · {loopLabel(step.loop)}
                </span>
                <span className="text-xs text-muted">Edit</span>
              </button>
            ) : (
              <Button
                size="sm"
                className="self-start"
                onClick={() => {
                  onLoop(newLoop(step.key));
                  onSelectLoop();
                }}
              >
                Repeat until…
              </Button>
            )}
          </section>
        </Fold>
      )}

      <Fold title="Key and switches" summary={<span className="font-mono">{step.key}</span>}>
        <Field label="Step key" htmlFor={keyId} help="Other steps read this step's output as {{steps.key.output}}. Renaming updates them.">
          <Input
            id={keyId}
            value={key}
            aria-invalid={!!keyError}
            onChange={(e) => setKey(e.target.value.toLowerCase())}
            onBlur={commitKey}
            onKeyDown={(e) => e.key === "Enter" && commitKey()}
            className="font-mono text-[13px]"
          />
          {keyError ? <PlainErrorText raw={keyError} compact /> : null}
        </Field>

        <div className="flex flex-col gap-2 text-[13px]">
          {step.kind === "role" || step.kind === "tool" || step.kind === "lookup" || step.kind === "agent" || step.kind === "automation" ? (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={step.optional} onChange={(e) => onChange({ ...step, optional: e.target.checked })} />
              Skip this step when its role has no node
            </label>
          ) : null}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!step.disabled}
              onChange={(e) => {
                const { disabled: _d, ...rest } = step;
                onChange(e.target.checked ? ({ ...rest, disabled: true } as Step) : (rest as Step));
              }}
            />
            Turn off: skip this step and pass its input on
          </label>
          {isResult && draft.workflow.output !== step.key ? (
            <p className="m-0 text-xs text-muted">This is the task's result</p>
          ) : null}
        </div>
      </Fold>

      <Button variant="danger" size="sm" className="self-start" onClick={onDelete}>
        Delete step
      </Button>
    </div>
  );
}

const MEDIA = new Set<string>(["image", "video", "audio"]);
const MEDIA_NOUN: Record<string, string> = { image: "images", video: "videos", audio: "sounds" };
type RoleStep = Extract<Step, { kind: "role" }>;

/**
 * Files the model reads with the prompt (MVP item 6): the files of earlier steps that make them, and the brief's
 * file fields. Images and PDFs reach the model as files; text, CSV and JSON files are put in the prompt.
 */

/**
 * Files a model or an agent gets (MVP item 6): the brief's file fields and each earlier step that makes files,
 * as checkboxes. Entries written by hand (an agent's, say) stay listed with Remove.
 */
function AttachFields({ draft, stepKey, chosen, onSet, label, help, warning }: { draft: Draft; stepKey: string; chosen: string[]; onSet: (next: string[]) => void; label: string; help: string; warning?: ReactNode }) {
  const sources = fileSources(draft, stepKey);
  const others = chosen.filter((t) => !sources.some((s) => s.ref === t));
  const toggle = (ref: string, on: boolean) => onSet(on ? [...chosen, ref] : chosen.filter((t) => t !== ref));
  if (!sources.length && !chosen.length) return <p className="m-0 text-xs text-muted">{NO_FILES_YET}</p>;
  return (
    <Field label={label} help={help}>
      <div className="flex flex-col gap-1.5">
        {sources.map((s) => (
          <label key={s.ref} className="flex items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" checked={chosen.includes(s.ref)} onChange={(e) => toggle(s.ref, e.target.checked)} />
            {s.label}
            <span className="font-mono text-xs text-muted">{s.ref}</span>
          </label>
        ))}
        {others.map((t) => (
          <span key={t} className="flex items-center gap-2 text-[13px] text-ink-2">
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{t}</span>
            <button type="button" className="text-xs text-ink-2 transition-colors hover:text-ink" onClick={() => toggle(t, false)}>
              Remove
            </button>
          </span>
        ))}
        {chosen.length && warning ? (
          <span className="flex items-center gap-1.5 text-[13px] text-ink">
            <span className="inline-flex text-warn-ink"><StatusGlyph glyph="wait" size={14} /></span> {warning}
          </span>
        ) : null}
      </div>
    </Field>
  );
}

/**
 * Named values that carry files, for tool arguments and workflow inputs: a name and where its files come from.
 * Ubyss fills them when the step runs, so the files never pass through a model.
 */
function FileValues({ draft, stepKey, values, onChange, label, help, names }: { draft: Draft; stepKey: string; values: Record<string, string>; onChange: (v: Record<string, string>) => void; label: string; help: string; names?: string[] }) {
  const sources = fileSources(draft, stepKey);
  const list = Object.entries(values);
  const listId = useId();
  const set = (next: [string, string][]) => onChange(Object.fromEntries(next.filter(([k]) => k)));
  if (!sources.length && !list.length) return <p className="m-0 text-xs text-muted">{NO_FILES_YET}</p>;
  return (
    <section className="flex flex-col gap-2" aria-label={label}>
      <span className="text-[13px] font-medium">{label}</span>
      <span className="text-xs text-muted">{help}</span>
      {names?.length ? (
        <datalist id={listId}>
          {names.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
      ) : null}
      {list.map(([k, v], i) => (
        <div key={i} className="flex gap-2">
          <Input aria-label={`File value ${i + 1} name`} list={names?.length ? listId : undefined} value={k} onChange={(e) => set(list.map((a, j) => (j === i ? [e.target.value.replace(/\s/g, ""), a[1]] : a)))} className="!h-8 w-36 font-mono text-[12px]" />
          <Select aria-label={`File value ${i + 1} source`} value={v} onChange={(e) => set(list.map((a, j) => (j === i ? [a[0], e.target.value] : a)))} className="!h-8 min-w-0 flex-1 text-[13px]">
            {sources.some((s) => s.ref === v) ? null : <option value={v}>{v}</option>}
            {sources.map((s) => (
              <option key={s.ref} value={s.ref}>
                {s.label}
              </option>
            ))}
          </Select>
          <Button size="sm" variant="ghost" onClick={() => set(list.filter((_, j) => j !== i))}>
            Remove
          </Button>
        </div>
      ))}
      {sources.length ? (
        <Button size="sm" className="self-start" onClick={() => set([...list, [names?.find((n) => !(n in values)) ?? `file${list.length + 1}`, sources[0]!.ref]])}>
          Add a file
        </Button>
      ) : null}
    </section>
  );
}

function RoleFields({ draft, step, ws, onChange }: { draft: Draft; step: RoleStep; ws: WorkspaceDetailDto; onChange: (s: Step) => void }) {
  const role = ws.roles.find((r) => r.key === step.role);
  const tokId = useId();
  const media = MEDIA.has(step.output);
  // What the role's model makes, to warn before a run fails on it.
  const models = useQuery({ queryKey: ["model-list", role?.connectionId], queryFn: () => api.models(role!.connectionId!), enabled: !!role?.connectionId, staleTime: 5 * 60_000 });
  const info = models.data?.find((m) => m.id === role?.model);
  const cannot = media && info && !(info.makes ?? ["text"]).includes(step.output as "image");
  const setOutput = (output: RoleStep["output"]) => {
    const { media: _m, ...rest } = step;
    onChange(MEDIA.has(output) ? { ...rest, output, media: output === "image" ? { size: "1024x1024", quality: "auto" } : output === "video" ? { seconds: info?.fixedVideoSeconds ?? 8 } : {} } : { ...rest, output });
  };
  return (
    <>
      <RolePicker ws={ws} port="model@1" value={step.role} onChange={(role) => onChange({ ...step, role })} />
      {role ? <RoleSetup key={`${role.key}:${role.connectionId}:${role.model}`} ws={ws} role={role} /> : null}
      <Field label="Makes" htmlFor={`${tokId}-o`} help={media ? `The ${step.output === "audio" ? "sound" : step.output} is kept with the task. Later steps read links to it as {{steps.${step.key}.files}}, and image steps after it work from it.` : undefined}>
        <Select id={`${tokId}-o`} value={step.output} onChange={(e) => setOutput(e.target.value as RoleStep["output"])}>
          <option value="text">Text</option>
          <option value="json">JSON</option>
          <option value="image">An image</option>
          <option value="video">A video</option>
          <option value="audio">A sound (speech)</option>
        </Select>
      </Field>
      {cannot ? (
        <p role="alert" className="m-0 text-[13px] text-warn-ink">
          {role!.model} doesn't make {MEDIA_NOUN[step.output]}. Fill the {role!.name} role with a model that does: an OpenAI key adds gpt-image, sora and speech models. A ChatGPT plan used from here writes text only.
        </p>
      ) : null}
      <TemplateField
        label={media ? `What to make` : "Prompt"}
        value={step.prompt}
        onChange={(prompt) => onChange({ ...step, prompt })}
        refs={refsFor(draft, step.key)}
        rows={6}
      />
      <AttachFields
        draft={draft}
        stepKey={step.key}
        chosen={step.attach ?? []}
        onSet={(next) => {
          const { attach: _a, ...rest } = step;
          onChange(next.length ? { ...rest, attach: next } : rest);
        }}
        label="Files to read"
        help="Images and PDFs go to the model as files; text, CSV and JSON files go in the prompt. Each file counts as about 1,600 tokens in the estimate"
        warning={info?.supports?.vision === false ? `${role?.model} can't read images. Choose a model that can in the role, or the step stops before it spends` : undefined}
      />
      {step.output === "json" ? <AnswerShape step={step} onChange={onChange} /> : null}
      {media ? (
        <MediaShape step={step} fixedSeconds={info?.fixedVideoSeconds} onChange={onChange} />
      ) : (
        <>
          <Field label="Maximum output tokens" htmlFor={tokId}>
              <Input className="font-mono tabular-nums"
                id={tokId}
                inputMode="numeric"
                value={String(step.maxTokens)}
                onChange={(e) => onChange({ ...step, maxTokens: Number(e.target.value.replace(/\D/g, "")) || 16 })}
              />
            </Field>
          {ws.plannerEnabled && <Fold title="Task budget" summary="Beta">
          <Field label="Target length in words" htmlFor={tokId + "-words"} help="Optional. Enter 5 to 50,000 words.">
            <Input id={tokId + "-words"} inputMode="numeric" placeholder="No target" className="font-mono tabular-nums"
              key={step.key + "-" + (step.targetWords ?? "")} defaultValue={step.targetWords ?? ""}
              onBlur={e => {
                const raw = e.currentTarget.value.trim();
                const { targetWords, ...rest } = step;
                if (!raw) {
                  if (targetWords) onChange(rest);
                  return;
                }
                const n = Math.min(50000, Math.max(5, Math.round(Number(raw))));
                if (!Number.isFinite(n)) { e.currentTarget.value = String(targetWords ?? ""); return; }
                e.currentTarget.value = String(n);
                if (n !== targetWords) onChange({ ...rest, targetWords: n });
              }} />
          </Field>
          <Field label="Quality review" htmlFor={tokId + "-judge"}
            help="Auto sends the prompt and answer to another model on this connection. Reviews are skipped above 5% of the step cost or $0.001.">
            <Select id={tokId + "-judge"} value={step.qualityJudge ?? ""}
              onChange={e => {
                const { qualityJudge: _, ...rest } = step;
                onChange(e.target.value ? { ...rest, qualityJudge: e.target.value } : rest);
              }}>
              <option value="">Off</option>
              <option value="auto">Auto · lowest cost</option>
              {step.qualityJudge && step.qualityJudge !== "auto" && <option value={step.qualityJudge}>{step.qualityJudge} (pinned)</option>}
            </Select>
          </Field>
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={!!step.keepModel}
              onChange={(e) => {
                const { keepModel: _k, ...rest } = step;
                onChange(e.target.checked ? { ...rest, keepModel: true } : rest);
              }}
            />
            Keep the default model and effort
          </label>
          </Fold>}
        </>
      )}
    </>
  );
}

/** The shape of an image, video or sound: size and quality, length, or voice. */
function MediaShape({ step, onChange, fixedSeconds }: { fixedSeconds: number | undefined; step: RoleStep; onChange: (s: Step) => void }) {
  const id = useId();
  const shape = step.media ?? {};
  const set = (patch: Partial<NonNullable<RoleStep["media"]>>) => onChange({ ...step, media: { ...shape, ...patch } });
  if (step.output === "image") {
    return (
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Shape" htmlFor={`${id}-s`}>
          <Select id={`${id}-s`} value={shape.size ?? "auto"} onChange={(e) => set({ size: e.target.value })}>
            <option value="auto">Model decides</option>
            <option value="1024x1024">Square · 1024×1024</option>
            <option value="1024x1536">Portrait · 1024×1536</option>
            <option value="1536x1024">Landscape · 1536×1024</option>
          </Select>
        </Field>
        <Field label="Quality" htmlFor={`${id}-q`}>
          <Select id={`${id}-q`} value={shape.quality ?? "auto"} onChange={(e) => set({ quality: e.target.value as "auto" })}>
            <option value="auto">Model decides</option>
            <option value="low">Low · fastest</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </Select>
        </Field>
      </div>
    );
  }
  if (step.output === "video") {
    return (
      <div className="grid grid-cols-2 gap-2.5">
        <Field label="Length" htmlFor={`${id}-l`}>
          {fixedSeconds && shape.seconds && shape.seconds !== fixedSeconds ? <Button size="sm" onClick={() => set({seconds:fixedSeconds})}>Use {fixedSeconds} seconds instead of {shape.seconds}</Button> : <Select disabled={!!fixedSeconds} id={`${id}-l`} value={String(fixedSeconds ?? shape.seconds ?? 8)} onChange={(e) => set({ seconds: Number(e.target.value) })}>
            {(fixedSeconds ? [fixedSeconds] : [4, 5, 8, 12]).map((n) => (
              <option key={n} value={n}>
                {n} seconds
              </option>
            ))}
          </Select>}
        </Field>
        <Field label="Shape" htmlFor={`${id}-s`}>
          <Select id={`${id}-s`} value={shape.size ?? "1280x720"} onChange={(e) => set({ size: e.target.value })}>
            <option value="1280x720">Landscape · 1280×720</option>
            <option value="720x1280">Portrait · 720×1280</option>
          </Select>
        </Field>
      </div>
    );
  }
  return (
    <Field label="Voice" htmlFor={`${id}-v`}>
      <Select id={`${id}-v`} value={shape.voice ?? "alloy"} onChange={(e) => set({ voice: e.target.value })}>
        {["alloy", "ash", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer"].map((v) => (
          <option key={v} value={v}>
            {v.replace(/^./, (c) => c.toUpperCase())}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** A Look up step: which source, what to look for, and how many passages to pass on. */
function LookupFields({ draft, step, ws, onChange }: { draft: Draft; step: Extract<Step, { kind: "lookup" }>; ws: WorkspaceDetailDto; onChange: (s: Step) => void }) {
  const role = ws.roles.find((r) => r.key === step.role);
  return (
    <>
      <RolePicker ws={ws} port="knowledge@1" value={step.role} onChange={(role) => onChange({ ...step, role })} />
      {role ? <RoleSetup key={`${role.key}:${role.connectionId}:${role.model}`} ws={ws} role={role} /> : null}
      <TemplateField label="Look for" value={step.query} onChange={(query) => onChange({ ...step, query })} refs={refsFor(draft, step.key)} rows={2} />
      <Field label="Passages to pass on" htmlFor="lookup-limit" help="The best matches, numbered, each with where it came from, so a later step can cite them.">
        <Input
          id="lookup-limit"
          type="number"
          min={1}
          max={20}
          value={step.limit}
          onChange={(e) => onChange({ ...step, limit: Math.max(1, Math.min(20, Math.round(Number(e.target.value)) || 1)) })}
          className="!w-24"
        />
      </Field>
    </>
  );
}

/** A write tool with nothing that lets it run on its own: say what will happen, and offer the fix. */
function WriteToolNote({ draft, stepKey, connectionId, ws }: { draft: Draft; stepKey: string; connectionId: string | null; ws: WorkspaceDetailDto }) {
  const qc = useQueryClient();
  const canEdit = useWorkspaceCan(ws, "workspace:edit");
  const check = useWriteToolChecks(ws, draft).get(stepKey);
  const allow = useMutation({
    mutationFn: () => api.setWorkspacePolicy(ws.id, { connectionId: connectionId!, tool: check!.tool, effect: "allow" }),
    onSuccess: (data) => qc.setQueryData(["policies", ws.id], data),
  });
  if (!check || !connectionId) return null;
  if (check.effect === "deny") {
    return (
      <div role="alert" className="flex flex-col gap-1 rounded-[10px] border border-line bg-raised p-3 text-[13px]">
        <span className="text-ink"><span className="mr-1.5 inline-flex align-[-2px] text-bad"><StatusGlyph glyph="fail" size={14} /></span>
          A rule never lets tasks use {check.tool} on {check.connectionName}, so this step fails every time
        </span>
        <span className="text-xs text-ink-2">Change it in Settings, under What this workspace may use, or pick another tool</span>
      </div>
    );
  }
  return (
    <div role="note" className="flex flex-col gap-2 rounded-[10px] border border-line bg-sunken p-3 text-[13px]">
      <span className="flex items-start gap-2 text-ink">
        <span className="mt-0.5 text-warn-ink">
          <ClockIcon />
        </span>
        <span>
          {check.tool} can change things outside Ubyss, so every run of this step waits for a person to approve it. Add an Approval step before it,
          {canEdit ? " or allow the tool in this workspace" : " or ask a workspace admin to allow the tool"}
        </span>
      </span>
      {canEdit ? (
        <div className="flex flex-wrap items-center gap-2 pl-6">
          <Button size="sm" disabled={allow.isPending} onClick={() => allow.mutate()}>
            Allow this tool here
          </Button>
          <ErrorNote error={allow.error} />
        </div>
      ) : null}
    </div>
  );
}

function ToolFields({ draft, step, ws, onChange }: { draft: Draft; step: Extract<Step, { kind: "tool" }>; ws: WorkspaceDetailDto; onChange: (s: Step) => void }) {
  const role = ws.roles.find((r) => r.key === step.role);
  const http = step.http;
  const args = Object.entries(step.args);
  const setArgs = (list: [string, string][]) => onChange({ ...step, args: Object.fromEntries(list) });
  // What the chosen tool takes, so the step can be checked against it before it runs.
  const tools = useQuery({ queryKey: ["tools", role?.connectionId], queryFn: () => api.tools(role!.connectionId!), enabled: !!role?.connectionId, staleTime: 60_000 });
  const tool = tools.data?.find((t) => t.name === role?.model);
  const inputs = tool ? toolInputs(tool.inputSchema) : [];
  // Placeholders like {{input.topic}} count as given: their value only exists when the task runs.
  const fit = tool ? fitToolArgs(Object.fromEntries(args.map(([k, v]) => [k, v.trim() ? v : ""])), tool.inputSchema) : null;
  const unused = inputs.filter((f) => !(f.key in step.args) && !fit?.renamed.some(([, to]) => to === f.key) && !fit?.missing.some((m) => m.key === f.key));
  return (
    <>
      <RolePicker ws={ws} port="tool@1" value={step.role} onChange={(role) => onChange({ ...step, role })} />
      {role ? <RoleSetup key={`${role.key}:${role.connectionId}:${role.model}`} ws={ws} role={role} /> : null}
      <WriteToolNote draft={draft} stepKey={step.key} connectionId={role?.connectionId ?? null} ws={ws} />
      {(role?.model === "request" || http) && (
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={!!http} onChange={e => onChange({ ...step,
            http: e.target.checked ? { method: "GET", encoding: "json", response: "json", pages: 1, pageKey: "page", batchSize: 0, pauseMs: 0 } : undefined,
            args: e.target.checked ? { ...step.args, method: "GET", path: step.args.path ?? "" } : step.args,
          })} />
          HTTP request
        </label>
      )}
      {http ? <>
        <Field label="Method">
          <Select aria-label="Method" value={http.method} onChange={e => onChange({ ...step, args: { ...step.args, method: e.target.value }, http: { ...http, method: e.target.value as typeof http.method } })}>
            {["GET","POST","PUT","PATCH","DELETE"].map(m => <option key={m}>{m}</option>)}
          </Select>
        </Field>
        <Field label="Path" help="Relative to the base URL in Connections.">
          <Input aria-label="Path" value={step.args.path ?? ""} onChange={e => onChange({ ...step, args: { ...step.args, path: e.target.value } })} />
        </Field>
        <Field label="Query parameters" help="Use a JSON object. Values are URL encoded.">
          <Input aria-label="Query parameters" value={step.args.query ?? ""} onChange={e => onChange({ ...step, args: { ...step.args, query: e.target.value } })} />
        </Field>
        <Field label="Response">
          <Select aria-label="Response" value={http.response} onChange={e => onChange({ ...step, http: { ...http, response: e.target.value as typeof http.response, pages: 1, batchSize: 0 } })}>
            <option value="json">JSON</option><option value="text">Text</option><option value="file">File</option>
          </Select>
        </Field>
        {http.method === "GET" ? http.response !== "file" && <>
          <NumberField label="Pages" value={http.pages} min={1} max={50} onChange={pages => onChange({ ...step, http: { ...http, pages } })} />
          {http.pages > 1 && <Field label="Page parameter"><Input aria-label="Page parameter" value={http.pageKey} onChange={e => onChange({ ...step, http: { ...http, pageKey: e.target.value } })} /></Field>}
        </> : <>
          <Field label="Send as"><Select aria-label="Send as" value={http.encoding} onChange={e => onChange({ ...step, http: { ...http, encoding: e.target.value as typeof http.encoding, batchSize: 0 } })}>
            <option value="json">JSON</option><option value="form">Form</option>
          </Select></Field>
          <Field label="Body" help="Use JSON, including a JSON object for form fields.">
            <Input aria-label="Body" value={step.args.body ?? ""} onChange={e => onChange({ ...step, args: { ...step.args, body: e.target.value } })} />
          </Field>
          {http.encoding === "json" && http.response !== "file" && <NumberField label="Items per batch" value={http.batchSize} min={0} max={1000} onChange={batchSize => onChange({ ...step, http: { ...http, batchSize } })} help="Zero sends one request. Batching needs a JSON array." />}
        </>}
        {(http.method === "GET" ? http.pages > 1 : !!http.batchSize) && <NumberField label="Pause between requests (ms)" min={0} max={3600000} value={http.pauseMs} onChange={pauseMs => onChange({ ...step, http: { ...http, pauseMs } })} />}
      </> : tool?.fields?.length && role?.connectionId ? (
        <TypedToolFields draft={draft} step={step} tool={tool} connectionId={role.connectionId} onChange={onChange} />
      ) : <section className="flex flex-col gap-2" aria-label="Tool arguments">
        <span className="text-[13px] font-medium">Arguments</span>
        {fit && fit.missing.length ? (
          <div role="alert" className="flex flex-col gap-2 rounded-[10px] border border-line bg-raised p-3 text-[13px]">
            <span className="text-ink"><span className="mr-1.5 inline-flex align-[-2px] text-bad"><StatusGlyph glyph="fail" size={14} /></span>{missingInputsText(tool!.name, fit.missing)} The step fails until it does.</span>
            <div className="flex flex-wrap gap-2">
              {fit.missing.map((f) => (
                <Button key={f.key} size="sm" onClick={() => setArgs([...args.filter(([k]) => k !== f.key), [f.key, ""]])}>
                  Add {f.key}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        {fit?.renamed.map(([from, to]) => (
          <span key={from} className="text-xs text-muted">
            <span className="font-mono">{from}</span> is sent as <span className="font-mono">{to}</span>, the name {tool!.name} uses
          </span>
        ))}
        {fit?.unknown.length ? (
          <span className="text-xs text-warn-ink">
            {tool!.name} does not take {fit.unknown.map((k) => `"${k}"`).join(", ")}, so {fit.unknown.length === 1 ? "it is" : "they are"} left out of the call
          </span>
        ) : null}
        {args.map(([k, v], i) => (
          <div key={i} className="flex flex-col gap-1 rounded-[10px] border border-line p-2.5">
            <div className="flex gap-2">
              <Input
                aria-label={`Argument ${i + 1} name`}
                value={k}
                onChange={(e) => setArgs(args.map((a, j) => (j === i ? [e.target.value.replace(/\s/g, ""), a[1]] : a)))}
                className="!h-8 font-mono text-[12px]"
              />
              <Button size="sm" variant="ghost" onClick={() => setArgs(args.filter((_, j) => j !== i))}>
                Remove
              </Button>
            </div>
            <TemplateField label={k || "Value"} value={v} onChange={(val) => setArgs(args.map((a, j) => (j === i ? [a[0], val] : a)))} refs={refsFor(draft, step.key)} rows={2} help={inputs.find((f) => f.key === k)?.description || undefined} />
          </div>
        ))}
        {unused.length ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            Also takes
            {unused.slice(0, 8).map((f) => (
              <button
                key={f.key}
                type="button"
                title={f.description || undefined}
                onClick={() => setArgs([...args, [f.key, ""]])}
                className="rounded-md border border-line px-1.5 py-0.5 font-mono text-[11px] text-ink-2 hover:border-line-strong hover:text-ink"
              >
                {f.key}
              </button>
            ))}
          </div>
        ) : null}
        <Button size="sm" className="self-start" onClick={() => setArgs([...args, [`arg${args.length + 1}`, ""]])}>
          Add an argument
        </Button>
      </section>}
      <FileValues
        draft={draft}
        stepKey={step.key}
        values={step.files ?? {}}
        onChange={(files) => {
          const { files: _f, ...rest } = step;
          onChange(Object.keys(files).length ? { ...rest, files } : rest);
        }}
        label="Files for the tool"
        help="Each argument gets its files in the form the tool asks for: base64, a data URL, or file objects"
        names={inputs.map((f) => f.key).filter((k) => !(k in step.args))}
      />
    </>
  );
}

/** Named values a step sends on, each a template: tool arguments, agent data, workflow inputs. */
function NamedValues({
  draft,
  stepKey,
  label,
  noun,
  values,
  onChange,
}: {
  draft: Draft;
  stepKey: string;
  label: string;
  noun: string;
  values: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
}) {
  const list = Object.entries(values);
  const set = (next: [string, string][]) => onChange(Object.fromEntries(next));
  return (
    <section className="flex flex-col gap-2" aria-label={label}>
      <span className="text-[13px] font-medium">{label}</span>
      {list.length === 0 ? <p className="m-0 text-xs text-muted">None.</p> : null}
      {list.map(([k, v], i) => (
        <div key={i} className="flex flex-col gap-1 rounded-[10px] border border-line p-2.5">
          <div className="flex gap-2">
            <Input
              aria-label={`${noun} ${i + 1} name`}
              value={k}
              onChange={(e) => set(list.map((a, j) => (j === i ? [e.target.value.replace(/\s/g, ""), a[1]] : a)))}
              className="!h-8 font-mono text-[12px]"
            />
            <Button size="sm" variant="ghost" onClick={() => set(list.filter((_, j) => j !== i))}>
              Remove
            </Button>
          </div>
          <TemplateField label={k || "Value"} value={v} onChange={(val) => set(list.map((a, j) => (j === i ? [a[0], val] : a)))} refs={refsFor(draft, stepKey)} rows={2} />
        </div>
      ))}
      <Button size="sm" className="self-start" onClick={() => set([...list, [`${noun.toLowerCase()}${list.length + 1}`, ""]])}>
        Add {noun === "Input" ? "an input" : `a ${noun.toLowerCase()}`}
      </Button>
    </section>
  );
}

/** How long an outside run may take, and the most it may spend. */
function OutsideLimits({ step, onChange }: { step: Extract<Step, { kind: "agent" | "automation" }>; onChange: (s: Step) => void }) {
  const id = useId();
  const minutes = Math.round(step.timeoutMs / 60_000);
  return (
    <div className="grid grid-cols-2 gap-2.5">
      <Field label="Give up after (minutes)" htmlFor={`${id}-t`} help="Includes time waiting for answers.">
        <Input
          id={`${id}-t`}
          inputMode="numeric"
          value={String(minutes)}
          onChange={(e) => onChange({ ...step, timeoutMs: Math.min(10_080, Math.max(1, Number(e.target.value.replace(/\D/g, "")) || 1)) * 60_000 })}
        />
      </Field>
      <Field label="Most it may cost (USD)" htmlFor={`${id}-c`} help="Held from the budget while it runs. Empty: the connection's prices.">
        <Input
          id={`${id}-c`}
          inputMode="decimal"
          placeholder="From prices"
          value={step.maxCostUsd === undefined ? "" : String(step.maxCostUsd)}
          onChange={(e) => {
            const { maxCostUsd: _m, ...rest } = step;
            const n = Number(e.target.value);
            onChange((e.target.value.trim() === "" || !Number.isFinite(n) ? rest : { ...rest, maxCostUsd: Math.max(0, n) }) as Step);
          }}
        />
      </Field>
    </div>
  );
}

function AgentFields({ draft, step, ws, onChange }: { draft: Draft; step: Extract<Step, { kind: "agent" }>; ws: WorkspaceDetailDto; onChange: (s: Step) => void }) {
  const role = ws.roles.find((r) => r.key === step.role);
  const qId = useId();
  return (
    <>
      <RolePicker ws={ws} port="agent@1" value={step.role} onChange={(role) => onChange({ ...step, role })} />
      {role ? <RoleSetup key={`${role.key}:${role.connectionId}:${role.model}`} ws={ws} role={role} /> : null}
      <TemplateField label="Task for the agent" value={step.prompt} onChange={(prompt) => onChange({ ...step, prompt })} refs={refsFor(draft, step.key)} rows={5} />
      <NamedValues draft={draft} stepKey={step.key} label="Data for the agent" noun="Value" values={step.data} onChange={(data) => onChange({ ...step, data })} />
      <AttachFields
        draft={draft}
        stepKey={step.key}
        chosen={step.attach ?? []}
        onSet={(next) => {
          const { attach: _a, ...rest } = step;
          onChange(next.length ? { ...rest, attach: next } : rest);
        }}
        label="Files for the agent"
        help="A2A agents get them as file parts; CLI agents find them in .ubyss-inputs in their folder. An agent that doesn't take files stops the step before it spends"
      />
      <Field label="When the agent asks something" htmlFor={qId}>
        <Select id={qId} value={step.onQuestion} onChange={(e) => onChange({ ...step, onQuestion: e.target.value as "ask" | "fail" })}>
          <option value="ask">Ask in the inbox and send the answer back</option>
          <option value="fail">Fail the step</option>
        </Select>
      </Field>
      <OutsideLimits step={step} onChange={onChange} />
    </>
  );
}

function AutomationFields({ draft, step, ws, onChange }: { draft: Draft; step: Extract<Step, { kind: "automation" }>; ws: WorkspaceDetailDto; onChange: (s: Step) => void }) {
  const role = ws.roles.find((r) => r.key === step.role);
  return (
    <>
      <RolePicker ws={ws} port="workflow@1" value={step.role} onChange={(role) => onChange({ ...step, role })} />
      {role ? <RoleSetup key={`${role.key}:${role.connectionId}:${role.model}`} ws={ws} role={role} /> : null}
      <NamedValues draft={draft} stepKey={step.key} label="Inputs sent to the workflow" noun="Input" values={step.inputs} onChange={(inputs) => onChange({ ...step, inputs })} />
      <FileValues
        draft={draft}
        stepKey={step.key}
        values={step.files ?? {}}
        onChange={(files) => {
          const { files: _f, ...rest } = step;
          onChange(Object.keys(files).length ? { ...rest, files } : rest);
        }}
        label="Files sent to the workflow"
        help="Each input gets { name, mimeType, data, bytes } with the bytes in base64, or a list of them. In n8n, a Convert to File node turns one back into a file"
      />
      <OutsideLimits step={step} onChange={onChange} />
    </>
  );
}

function ApprovalFields({
  draft,
  step,
  ws,
  before,
  onChange,
}: {
  draft: Draft;
  step: Extract<Step, { kind: "approval" }>;
  ws: WorkspaceDetailDto;
  before: string[];
  onChange: (s: Step) => void;
}) {
  const titleId = useId();
  const decider = step.decider;
  const firstModel = ws.roles.find((r) => r.port === "model@1")?.key ?? "";
  return (
    <>
      <Field label="Title" htmlFor={titleId}>
        <Input id={titleId} value={step.title} onChange={(e) => onChange({ ...step, title: e.target.value })} />
      </Field>
      <TemplateField label="Show the approver" value={step.show} onChange={(show) => onChange({ ...step, show })} refs={refsFor(draft, step.key)} />
      <span className="-mb-2 text-[13px] font-medium">Who decides</span>
      <Segmented
        label="Who decides"
        value={decider ? "model" : "person"}
        onChange={(v) => {
          const { decider: _d, ...rest } = step;
          onChange(v === "model" ? { ...rest, decider: { role: firstModel, criteria: "", whenUnsure: "ask" } } : rest);
        }}
        options={[
          { value: "person", label: "A person" },
          { value: "model", label: "A model" },
        ]}
      />
      {decider ? (
        <>
          <RolePicker ws={ws} port="model@1" value={decider.role} onChange={(role) => onChange({ ...step, decider: { ...decider, role } })} />
          <TemplateField
            label="Approve when"
            value={decider.criteria}
            onChange={(criteria) => onChange({ ...step, decider: { ...decider, criteria } })}
            refs={refsFor(draft, step.key)}
            help={`The model reads what the approval shows and these conditions, then approves, rejects${step.revises.length ? " or asks for changes" : ""} with its reason. Any model works, local or hosted.`}
          />
          <span className="-mb-2 text-[13px] font-medium">When it is unsure</span>
          <Segmented
            label="When it is unsure"
            value={decider.whenUnsure}
            onChange={(whenUnsure) => onChange({ ...step, decider: { ...decider, whenUnsure } })}
            options={[
              { value: "ask", label: "Ask a person" },
              { value: "reject", label: "Reject" },
            ]}
          />
        </>
      ) : null}
      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1 p-0 text-[13px] font-medium">If they ask for changes, re-run</legend>
        {before.length === 0 ? <p className="m-0 text-xs text-muted">No earlier steps. Connect one first.</p> : null}
        {before.map((k) => (
          <label key={k} className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              checked={step.revises.includes(k)}
              onChange={(e) => onChange({ ...step, revises: e.target.checked ? [...step.revises, k] : step.revises.filter((r) => r !== k) })}
            />
            {titleOf(draft.workflow.steps.find((s) => s.key === k)!)}
          </label>
        ))}
      </fieldset>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={step.urgent} onChange={(e) => onChange({ ...step, urgent: e.target.checked })} />
        Safety check: reach people even in quiet hours
      </label>
    </>
  );
}

// -------------------------------------------------------- workspace steps

const REPEATS = [
  { value: "none", label: "Once" },
  { value: "times", label: "Times" },
  { value: "each", label: "Each item" },
  { value: "until", label: "Until" },
] as const;

function WorkspaceFields({
  draft,
  step,
  ws,
  targets,
  onChange,
}: {
  draft: Draft;
  step: WorkspaceStep;
  ws: WorkspaceDetailDto;
  targets: CallTargetDto[];
  onChange: (s: Step) => void;
}) {
  const wsId = useId();
  const ttId = useId();
  const untilId = useId();
  const self = step.workspace === "self" || step.workspace === ws.id;
  const target = targets.find((t) => t.workspaceId === (self ? ws.id : step.workspace));
  // In this workspace, the task type being edited is the draft itself, saved or not.
  const own = {
    key: draft.key,
    name: `${draft.name || draft.key} (this one)`,
    description: draft.description,
    inputFields: draft.inputFields,
    steps: draft.workflow.steps.map((s) => ({ key: s.key, kind: s.kind, label: titleOf(s) })),
  };
  const taskTypes = self ? [own, ...(target?.taskTypes ?? []).filter((t) => t.key !== draft.key)] : (target?.taskTypes ?? []);
  const called = taskTypes.find((t) => t.key === step.taskType);
  const recursive = self && step.taskType === draft.key;
  const mode = step.repeat?.mode ?? "none";
  const setRepeat = (r: Repeat | undefined) => {
    const { repeat: _r, ...rest } = step;
    onChange(r ? { ...rest, repeat: r, detached: r.mode === "each" && !!rest.detached } : rest);
  };

  return (
    <>
      <Field label="Workspace" htmlFor={wsId}>
        <Select
          id={wsId}
          value={self ? "self" : step.workspace}
          onChange={(e) => {
            const { until: _u, ...rest } = step;
            onChange({ ...rest, workspace: e.target.value, taskType: "", inputs: {} });
          }}
        >
          <option value="self">This workspace ({ws.name})</option>
          {targets
            .filter((t) => t.workspaceId !== ws.id)
            .map((t) => (
              <option key={t.workspaceId} value={t.workspaceId}>
                {t.workspaceName}
              </option>
            ))}
        </Select>
      </Field>
      <Field label="Task type to run" htmlFor={ttId}>
        <Select
          id={ttId}
          value={called ? step.taskType : ""}
          onChange={(e) => {
            const next = taskTypes.find((t) => t.key === e.target.value);
            const { until: _u, ...rest } = step;
            // Pass each field of the same name straight through, which is what most calls want.
            const inputs = Object.fromEntries((next?.inputFields ?? []).map((f) => [f.key, draft.inputFields.some((d) => d.key === f.key) ? `{{input.${f.key}}}` : ""]));
            onChange({ ...rest, taskType: e.target.value, inputs });
          }}
        >
          <option value="" disabled>
            Choose a task type
          </option>
          {taskTypes.map((t) => (
            <option key={t.key} value={t.key}>
              {t.name}
            </option>
          ))}
        </Select>
        {recursive ? <p className="m-0 text-xs text-warn-ink">It runs itself: set where the inner run stops</p> : null}
      </Field>
      {called ? (
        <>
          <Field label="Run up to" htmlFor={untilId} help="Stop the sub-task after this step; its output is the result here.">
            <Select
              id={untilId}
              value={step.until ?? ""}
              onChange={(e) => {
                const { until: _u, ...rest } = step;
                onChange(e.target.value ? { ...rest, until: e.target.value } : rest);
              }}
            >
              <option value="">All of it</option>
              {called.steps.map((s) => (
                <option key={s.key} value={s.key} disabled={recursive && s.key === step.key}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
          <section className="flex flex-col gap-2.5" aria-label="Sub-task brief">
            <span className="text-[13px] font-medium">Its brief</span>
            {called.inputFields.map((f) => (
              <TemplateField
                key={f.key}
                label={`${f.label}${f.required ? " (required)" : ""}`}
                value={step.inputs[f.key] ?? ""}
                onChange={(v) => onChange({ ...step, inputs: { ...step.inputs, [f.key]: v } })}
                refs={refsFor(draft, step.key, !!step.repeat)}
                rows={2}
              />
            ))}
          </section>
        </>
      ) : null}

      <section className="flex flex-col gap-2.5" aria-label="Repeat">
        <span className="text-[13px] font-medium">How many runs</span>
        <Segmented
          label="How many runs"
          value={mode}
          options={REPEATS.map((r) => ({ value: r.value, label: r.label }))}
          onChange={(m) =>
            setRepeat(
              m === "none"
                ? undefined
                : m === "times"
                  ? { mode: "times", count: 3, parallel: 1 }
                  : m === "each"
                    ? { mode: "each", items: refsFor(draft, step.key)[0]?.token ?? "{{input.request}}", max: 20, parallel: 3 }
                    : { mode: "until", stopWhen: "DONE", max: 5 },
            )
          }
        />
        {(!step.repeat || mode === "each") && (
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={!!step.detached} onChange={e => onChange({ ...step, detached: e.target.checked })} />
            Continue without waiting
          </label>
        )}
        {step.repeat?.mode === "times" ? (
          <div className="grid grid-cols-2 gap-2.5">
            <NumberField
              label="Runs"
              value={step.repeat.count}
              min={1}
              max={50}
              onChange={(count) => setRepeat({ ...(step.repeat as Extract<Repeat, { mode: "times" }>), count })}
            />
            <NumberField
              label="At once"
              value={step.repeat.parallel}
              min={1}
              max={10}
              onChange={(parallel) => setRepeat({ ...(step.repeat as Extract<Repeat, { mode: "times" }>), parallel })}
            />
          </div>
        ) : null}
        {step.repeat?.mode === "each" ? (
          <>
            <TemplateField
              label="The list"
              value={step.repeat.items}
              onChange={(items) => setRepeat({ ...(step.repeat as Extract<Repeat, { mode: "each" }>), items })}
              refs={refsFor(draft, step.key)}
              rows={2}
              mono
              help="A JSON array, or one item per line. Each run reads its item as {{loop.item}}."
            />
            <div className="grid grid-cols-2 gap-2.5">
              <NumberField
                label="Most items"
                value={step.repeat.max}
                min={1}
                max={100}
                onChange={(max) => setRepeat({ ...(step.repeat as Extract<Repeat, { mode: "each" }>), max })}
              />
              {!step.detached && <NumberField
                label="At once"
                value={step.repeat.parallel}
                min={1}
                max={10}
                onChange={(parallel) => setRepeat({ ...(step.repeat as Extract<Repeat, { mode: "each" }>), parallel })}
              />}
            </div>
          </>
        ) : null}
        {step.repeat?.mode === "until" ? (
          <>
            <Field label="Stop when the output contains" htmlFor={`${untilId}-stop`} help="Runs one after another. Each run reads the one before as {{loop.previous}}.">
              <Input
                id={`${untilId}-stop`}
                value={step.repeat.stopWhen}
                onChange={(e) => setRepeat({ ...(step.repeat as Extract<Repeat, { mode: "until" }>), stopWhen: e.target.value })}
              />
            </Field>
            <NumberField
              label="Most runs"
              value={step.repeat.max}
              min={1}
              max={20}
              onChange={(max) => setRepeat({ ...(step.repeat as Extract<Repeat, { mode: "until" }>), max })}
            />
          </>
        ) : null}
        {step.repeat && step.repeat.mode !== "until" ? <p className="m-0 text-xs text-muted">The output is a JSON list of every run's output, in order.</p> : null}
      </section>
      <NumberField
        label="Give up after (hours)"
        value={Math.round(step.timeoutMs / 3_600_000) || 1}
        min={1}
        max={168}
        onChange={(h) => onChange({ ...step, timeoutMs: h * 3_600_000 })}
        help="Counts approvals inside the sub-tasks too."
      />
    </>
  );
}

export function NumberField({ label, value, min, max, onChange, help }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; help?: string }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id} help={help}>
      <Input id={id} type="number" min={min} max={max} value={value} onChange={(e) => onChange(Math.max(min, Math.min(max, Math.round(Number(e.target.value) || min))))} />
    </Field>
  );
}

/** A starting shape: an object with two named fields, to edit rather than write from nothing. */
const STARTER_SHAPE = {
  type: "object",
  required: ["title", "points"],
  properties: {
    title: { type: "string" },
    points: { type: "array", items: { type: "string" } },
  },
};

/**
 * The shape a JSON step's answer must have (JSON Schema). Kept as text while it is typed, saved when it reads as
 * an object; later steps then read its fields as {{steps.key.output.field}}.
 */
export function AnswerShape<S extends { key: string; schema?: Record<string, unknown> }>({ step, onChange }: { step: S; onChange: (s: S) => void }) {
  const id = useId();
  const [textValue, setText] = useState(() => (step.schema ? JSON.stringify(step.schema, null, 2) : ""));
  const [problem, setProblem] = useState("");
  const save = (raw: string) => {
    const { schema: _s, ...rest } = step;
    if (!raw.trim()) {
      setProblem("");
      if (step.schema) onChange(rest as S);
      return;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The shape is a JSON object, such as { \"type\": \"object\" }");
      setProblem("");
      onChange({ ...rest, schema: parsed as Record<string, unknown> } as S);
    } catch (err) {
      setProblem(err instanceof SyntaxError ? `This is not JSON yet: ${err.message}` : (err as Error).message);
    }
  };
  const fields = Object.keys((step.schema?.properties as Record<string, unknown> | undefined) ?? {});
  return (
    <Fold title="Answer shape" summary={step.schema ? (fields.length ? fields.join(", ") : "Set") : "Any JSON"}>
      <Field
        label="JSON Schema"
        htmlFor={id}
        help={
          fields.length
            ? `The model is told this shape, and an answer that does not fit is tried again with the reasons. Later steps read ${fields
                .slice(0, 2)
                .map((k) => `{{steps.${step.key}.output.${k}}}`)
                .join(" or ")}.`
            : "Optional. The model is told this shape, and an answer that does not fit is tried again with the reasons."
        }
      >
        <Textarea
          id={id}
          rows={8}
          spellCheck={false}
          className="font-mono text-[12px]"
          placeholder='{ "type": "object", "required": ["title"], "properties": { "title": { "type": "string" } } }'
          value={textValue}
          onChange={(e) => setText(e.target.value)}
          onBlur={(e) => save(e.currentTarget.value)}
        />
      </Field>
      {problem ? <PlainErrorText raw={problem} compact /> : null}
      {!textValue.trim() ? (
        <Button
          size="sm"
          onClick={() => {
            const t = JSON.stringify(STARTER_SHAPE, null, 2);
            setText(t);
            save(t);
          }}
        >
          Start from an example
        </Button>
      ) : null}
    </Fold>
  );
}

import type { VariableDto, VariableType } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../../lib/api";
import { ago } from "../../lib/format";
import { Button, confirmAction, ErrorNote, Field, Input, LoadingScreen, Segmented, Select, Textarea, Info } from "../../ui";
import { KeyIcon, PlusIcon } from "../../ui/icons";

const KEY = /^[a-z][a-z0-9_]{0,63}$/;

const TYPES: Record<VariableType, { label: string; help: string }> = {
  text: { label: "Text", help: "Read as written" },
  number: { label: "Number", help: "Read as a number, so code can add it up" },
  boolean: { label: "Yes or no", help: "Read as true or false, for If rules and code" },
  list: { label: "List, one item a line", help: "Read as a list: {{vars.name | join:\", \"}}, {{vars.name[0]}}, or vars.name in code" },
  json: { label: "JSON", help: "Read as an object or list: {{vars.name.field}}, or vars.name in code" },
};

/** The same checks the server makes, so a wrong value is caught as it is typed. */
function valueProblem(type: VariableType, value: string): string | null {
  const t = value.trim();
  if (type === "number" && !(t && Number.isFinite(Number(t)))) return "Needs a number, such as 12 or 4.5";
  if (type === "json") {
    try {
      JSON.parse(t);
    } catch {
      return "Not valid JSON yet";
    }
  }
  return null;
}

interface Draft {
  key: string;
  value: string;
  type: VariableType;
  secret: boolean;
  description: string;
  /** Editing an existing variable: its key cannot change. */
  existing: boolean;
  wasSecret: boolean;
}

const blank: Draft = { key: "", value: "", type: "text", secret: false, description: "", existing: false, wasSecret: false };

/**
 * Variables (MVP item 5): named values workflows read as {{vars.key}}, kept once instead of typed into every
 * prompt. In Settings it lists the organisation's; in a workspace, the workspace's own and then the organisation's
 * it can read, each saying when the workspace replaces it. Secrets are written once and never shown again.
 */
export function VariablesPanel({ workspaceId, canEdit }: { workspaceId?: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["variables", workspaceId ?? "org"], queryFn: () => api.variables(workspaceId) });
  const [draft, setDraft] = useState<Draft | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["variables"] });
  const save = useMutation({
    mutationFn: (d: Draft) => api.setVariable(workspaceId, d.key, { value: d.value, type: d.type, secret: d.secret, description: d.description }),
    onSuccess: () => {
      setDraft(null);
      void refresh();
    },
  });
  const remove = useMutation({ mutationFn: (key: string) => api.removeVariable(workspaceId, key), onSuccess: () => void refresh() });

  const own = (list.data ?? []).filter((v) => (workspaceId ? v.scope === "workspace" : true));
  const inherited = workspaceId ? (list.data ?? []).filter((v) => v.scope === "org") : [];
  const edit = (v: VariableDto) =>
    setDraft({ key: v.key, value: v.value, type: v.type, secret: v.secret, description: v.description, existing: true, wasSecret: v.secret });

  return (
    <section className="flex flex-col gap-3" aria-label="Variables">
      <p className="m-0 flex items-center gap-1.5 text-[13px] text-ink-2">
        Values workflows read as <span className="font-mono">{"{{vars.name}}"}</span>
        <Info label="About variables">
          {workspaceId
            ? "Workflows read them as {{vars.name}}, and code steps as vars.name. A value set here wins over the organisation's of the same name."
            : "Workflows in every workspace read them as {{vars.name}}, and code steps as vars.name: a brand's tone, a time zone, a list of products. A workspace can set its own value of the same name."}
        </Info>
      </p>
      <ErrorNote error={list.error ?? remove.error} />
      {list.isLoading ? (
        <LoadingScreen motion="sleepy" label="Loading variables" />
      ) : (
        <>
          {own.length ? (
            <ul className="m-0 flex list-none flex-col p-0">
              {own.map((v) => (
                <Row key={`${v.scope}:${v.key}`} v={v} onEdit={canEdit ? () => edit(v) : undefined} />
              ))}
            </ul>
          ) : (
            <p className="m-0 text-[13px] text-muted">{workspaceId ? "No variables of this workspace's own yet" : "No variables yet"}</p>
          )}
          {inherited.length ? (
            <>
              <h3 className="m-0 mt-1 text-[13px] font-medium text-ink-2">From the organisation</h3>
              <ul className="m-0 flex list-none flex-col p-0">
                {inherited.map((v) => (
                  <Row key={`org:${v.key}`} v={v} />
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
      {draft ? (
        <Editor
          draft={draft}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onSave={() => save.mutate(draft)}
          onRemove={async () => {
            const ok = await confirmAction({
              title: `Remove ${draft.key}?`,
              body: "Workflows that read it keep working until they are next saved, and then are refused until it is added back or they stop reading it.",
              confirm: "Remove variable",
              danger: true,
            });
            if (ok) {
              remove.mutate(draft.key);
              setDraft(null);
            }
          }}
          busy={save.isPending}
          error={save.error}
        />
      ) : canEdit ? (
        <Button className="self-start" onClick={() => setDraft(blank)}>
          <PlusIcon size={16} />
          Add variable
        </Button>
      ) : (
        <p className="m-0 text-xs text-muted">{workspaceId ? "Editors of this workspace change its variables" : "Owners change the organisation's variables"}</p>
      )}
    </section>
  );
}

function Row({ v, onEdit }: { v: VariableDto; onEdit?: (() => void) | undefined }) {
  const body = (
    <>
      <span className="w-40 shrink-0 truncate font-mono text-[13px] text-ink">{v.key}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">
        {v.secret ? (
          <span className="inline-flex items-center gap-1.5 text-muted">
            <KeyIcon size={14} /> Secret, set
          </span>
        ) : (
          (v.type === "list" ? v.value.split(/\r?\n/).filter((l) => l.trim()).join(", ") : v.value) || <span className="text-muted">Empty</span>
        )}
        {!v.secret && v.type !== "text" ? <span className="text-muted"> · {TYPES[v.type].label.split(",")[0]!.toLowerCase()}</span> : null}
        {v.description ? <span className="text-muted"> · {v.description}</span> : null}
      </span>
      <span className="shrink-0 text-xs text-muted">{v.replaced ? "Replaced here" : ago(v.updatedAt)}</span>
    </>
  );
  return (
    <li className="border-b border-line-soft last:border-b-0">
      {onEdit ? (
        <button
          type="button"
          onClick={onEdit}
          className="flex h-10 w-full items-center gap-3 rounded-lg px-2 text-left transition-colors duration-150 hover:bg-raised"
          aria-label={`Change ${v.key}`}
        >
          {body}
        </button>
      ) : (
        <div className="flex h-10 items-center gap-3 px-2">{body}</div>
      )}
    </li>
  );
}

function Editor({
  draft,
  onChange,
  onCancel,
  onSave,
  onRemove,
  busy,
  error,
}: {
  draft: Draft;
  onChange: (d: Draft) => void;
  onCancel: () => void;
  onSave: () => void;
  onRemove: () => void;
  busy: boolean;
  error: unknown;
}) {
  const id = useId();
  const badKey = draft.key !== "" && !KEY.test(draft.key);
  const needsValue = draft.secret && !draft.wasSecret && !draft.value;
  const problem = draft.secret ? null : valueProblem(draft.type, draft.value);
  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!badKey && draft.key && !needsValue && !problem) onSave();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <Field label="Name" htmlFor={`${id}-key`} help={badKey ? "Start with a letter; use lower-case letters, digits and _" : `Read as {{vars.${draft.key || "name"}}}`}>
        <Input
          id={`${id}-key`}
          className="font-mono"
          value={draft.key}
          disabled={draft.existing}
          autoFocus={!draft.existing}
          maxLength={64}
          onChange={(e) => onChange({ ...draft, key: e.target.value.toLowerCase().replace(/[\s-]+/g, "_") })}
        />
      </Field>
      {!draft.secret ? (
        <Field label="Type" htmlFor={`${id}-type`} help={TYPES[draft.type].help}>
          <Select
            id={`${id}-type`}
            value={draft.type}
            onChange={(e) => {
              const type = e.target.value as VariableType;
              onChange({ ...draft, type, value: type === "boolean" && !/^(true|false)$/.test(draft.value) ? "true" : draft.value });
            }}
          >
            {(Object.keys(TYPES) as VariableType[]).map((t) => (
              <option key={t} value={t}>
                {TYPES[t].label}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {!draft.secret && draft.type === "boolean" ? (
        <Segmented
          label="Value"
          value={/^(true|yes|on|1)$/i.test(draft.value.trim()) ? "true" : "false"}
          options={[
            { value: "true", label: "Yes" },
            { value: "false", label: "No" },
          ]}
          onChange={(value) => onChange({ ...draft, value })}
        />
      ) : (
        <Field
          label="Value"
          htmlFor={`${id}-value`}
          help={
            draft.secret
              ? draft.wasSecret
                ? "Leave empty to keep the saved secret. It is never shown again."
                : "Sealed when saved and never shown again."
              : problem && draft.value.trim()
                ? problem
                : undefined
          }
        >
          {draft.secret ? (
            <Input id={`${id}-value`} type="password" autoComplete="off" value={draft.value} autoFocus={draft.existing} onChange={(e) => onChange({ ...draft, value: e.target.value })} />
          ) : draft.type === "number" ? (
            <Input id={`${id}-value`} inputMode="decimal" className="font-mono" value={draft.value} autoFocus={draft.existing} onChange={(e) => onChange({ ...draft, value: e.target.value })} />
          ) : (
            <Textarea
              id={`${id}-value`}
              rows={draft.type === "list" || draft.type === "json" ? 5 : 3}
              spellCheck={draft.type !== "json"}
              className={draft.type === "json" ? "font-mono text-[12px]" : undefined}
              placeholder={draft.type === "list" ? "Lotion\nSerum\nFace wash" : draft.type === "json" ? '{ "tone": "warm" }' : undefined}
              value={draft.value}
              autoFocus={draft.existing}
              onChange={(e) => onChange({ ...draft, value: e.target.value })}
            />
          )}
        </Field>
      )}
      <label className="flex items-start gap-2 text-[13px] text-ink-2">
        <input type="checkbox" className="mt-0.5" checked={draft.secret} onChange={(e) => onChange({ ...draft, secret: e.target.checked, value: "" })} />
        <span>
          Secret, such as an API key. Prompts, text and code can never read it; HTTP steps and connections use it on the server.
        </span>
      </label>
      <Field label="Note" htmlFor={`${id}-note`}>
        <Input id={`${id}-note`} value={draft.description} maxLength={300} placeholder="What it is for" onChange={(e) => onChange({ ...draft, description: e.target.value })} />
      </Field>
      <ErrorNote error={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy || !draft.key || badKey || needsValue || !!problem}>
          {draft.existing ? "Save" : "Add variable"}
        </Button>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        {draft.existing ? (
          <Button type="button" variant="ghost" className="ml-auto !text-bad" onClick={onRemove}>
            Remove…
          </Button>
        ) : null}
      </div>
    </form>
  );
}

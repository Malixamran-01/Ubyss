import type { Step, ToolField, ToolInfo } from "@ubyss/contract";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../../../../lib/api";
import { Field, Select } from "../../../../ui";
import { RefreshIcon } from "../../../../ui/icons";
import { Info } from "../../../../ui/overlay";
import type { Draft } from "./graph";
import { refsFor, TemplateField } from "./Inspector";

type ToolStep = Extract<Step, { kind: "tool" }>;
const isTemplate = (v: string) => v.includes("{{");

/**
 * A tool's typed fields (MVP item 35): pick-lists that load live from the account (a channel, a repository, a
 * label), reloaded when what they depend on changes, and text fields that take templates. Any field can switch to
 * a template, so a task can fill it.
 */
export function TypedToolFields({ draft, step, tool, connectionId, onChange }: { draft: Draft; step: ToolStep; tool: ToolInfo; connectionId: string; onChange: (s: Step) => void }) {
  const set = (key: string, value: string) => {
    const args = { ...step.args };
    if (value === "") delete args[key];
    else args[key] = value;
    // A changed choice clears the fields that depended on it.
    for (const f of tool.fields ?? []) if (f.dependsOn?.includes(key) && args[f.key] && !isTemplate(args[f.key]!)) delete args[f.key];
    onChange({ ...step, args });
  };
  return (
    <section className="flex flex-col gap-3" aria-label={`${tool.label ?? tool.name} fields`}>
      {(tool.fields ?? []).map((f) => (
        <TypedField key={f.key} draft={draft} step={step} tool={tool.name} field={f} connectionId={connectionId} value={step.args[f.key] ?? ""} onChange={(v) => set(f.key, v)} />
      ))}
    </section>
  );
}

function TypedField({ draft, step, tool, field, connectionId, value, onChange }: { draft: Draft; step: ToolStep; tool: string; field: ToolField; connectionId: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  const pickable = field.type === "select" || field.type === "boolean";
  const [typed, setTyped] = useState(() => !pickable || isTemplate(value));
  const deps = Object.fromEntries((field.dependsOn ?? []).map((k) => [k, step.args[k] ?? ""]));
  const waiting = (field.dependsOn ?? []).find((k) => !deps[k] || isTemplate(deps[k]!));
  const options = useQuery({
    queryKey: ["toolOptions", connectionId, tool, field.key, deps],
    queryFn: () => api.toolOptions(connectionId, tool, field.key, deps),
    enabled: field.type === "select" && !!field.dynamic && !typed && !waiting,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const label = `${field.label}${field.required ? "" : " (optional)"}`;
  if (typed || !pickable) {
    return (
      <div className="flex flex-col gap-1">
        <TemplateField label={label} value={value} onChange={onChange} refs={refsFor(draft, step.key)} rows={field.type === "longtext" ? 4 : 1} help={field.help} />
        {pickable ? (
          <button type="button" onClick={() => setTyped(false)} className="self-start text-xs text-accent-ink hover:underline">
            Choose from a list
          </button>
        ) : null}
      </div>
    );
  }
  const list = field.type === "boolean" ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] : field.dynamic ? (options.data ?? []) : (field.choices ?? []);
  const known = !value || list.some((o) => o.value === value);
  return (
    <div className="flex flex-col gap-1">
      <Field label={label} htmlFor={id} help={field.help}>
        <div className="flex items-center gap-1.5">
          <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={!!waiting} className="min-w-0 flex-1">
            <option value="">{waiting ? `Choose ${waiting} first` : options.isFetching ? "Loading" : field.required ? "Choose one" : "None"}</option>
            {known ? null : <option value={value}>{value}</option>}
            {list.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          {field.dynamic ? (
            <button
              type="button"
              aria-label={`Reload ${field.label.toLowerCase()}`}
              disabled={!!waiting || options.isFetching}
              onClick={() => void options.refetch()}
              className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-ink disabled:opacity-40"
            >
              <RefreshIcon size={16} />
            </button>
          ) : null}
        </div>
      </Field>
      {options.error ? (
        <span className="flex items-center gap-1.5 text-xs text-ink">
          <span className="size-1.5 rounded-full bg-bad" aria-hidden />
          Could not load the list
          <Info label="Why the list did not load">{options.error instanceof Error ? options.error.message : String(options.error)}</Info>
        </span>
      ) : null}
      <button type="button" onClick={() => setTyped(true)} className="self-start text-xs text-accent-ink hover:underline">
        Use a template
      </button>
    </div>
  );
}

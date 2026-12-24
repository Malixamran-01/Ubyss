import type { InputField } from "@ubyss/contract";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import { cx, ErrorNote, Select } from "../../../ui";

/**
 * The control for one brief field, by its type (MVP item 29): used in the task box, the test window and hosted
 * forms. Files are handled by the caller, which knows where to upload them.
 */
export function BriefInput({
  field,
  value,
  onChange,
  id,
  className,
  placeholder,
  invalid,
  workspaceId,
}: {
  field: InputField;
  value: string;
  onChange: (v: string) => void;
  id?: string;
  className?: string;
  placeholder?: string;
  invalid?: boolean;
  /** Lets a select field load its choices from an API (`optionsFrom`); without it, such a field takes typed text. */
  workspaceId?: string;
}) {
  const base = cx(
    "w-full rounded-lg border bg-surface px-2.5 text-[13px] text-ink transition-colors outline-none placeholder:text-muted hover:border-line-strong focus:border-accent-ink",
    invalid ? "border-bad" : "border-line",
    className,
  );
  const common = { id, "aria-label": id ? undefined : field.label, "aria-invalid": invalid || undefined, placeholder: placeholder ?? field.placeholder };
  switch (field.type) {
    case "longtext":
      return <textarea {...common} rows={4} value={value} onChange={(e) => onChange(e.target.value)} className={cx(base, "resize-y py-2")} />;
    case "select": {
      if (field.optionsFrom && workspaceId)
        return <ApiSelect field={field} workspaceId={workspaceId} value={value} onChange={onChange} common={common} className={cx(base, "h-9")} />;
      if (field.optionsFrom)
        return <input {...common} type="text" value={value} onChange={(e) => onChange(e.target.value)} placeholder={field.default ? `Default: ${field.default}` : common.placeholder} className={cx(base, "h-9")} />;
      // A default that is one of the options shows as chosen, so each option is listed once; an empty field uses it anyway.
      const options = field.options ?? [];
      const hasDefault = !!field.default && options.includes(field.default);
      return (
        <Select {...common} value={value || (hasDefault ? field.default : "")} onChange={(e) => onChange(e.target.value)} className={cx(base, "h-9")}>
          {hasDefault ? null : <option value="">{field.required ? "Choose one" : "None"}</option>}
          {options.map((o) => (
            <option key={o} value={o}>
              {o === field.default ? `${o} (default)` : o}
            </option>
          ))}
        </Select>
      );
    }
    case "checkbox":
      return (
        <span className="flex items-center gap-2 text-[13px] text-ink">
          <input
            id={id}
            type="checkbox"
            className="h-4 w-4"
            checked={value === "yes"}
            onChange={(e) => onChange(e.target.checked ? "yes" : "no")}
            aria-label={id ? undefined : field.label}
          />
          Yes
        </span>
      );
    case "number":
      return <input {...common} type="number" inputMode="decimal" min={field.min} max={field.max} value={value} onChange={(e) => onChange(e.target.value)} className={cx(base, "h-9 font-mono tabular-nums")} />;
    case "email":
      return <input {...common} type="email" autoComplete="email" value={value} onChange={(e) => onChange(e.target.value)} className={cx(base, "h-9")} />;
    case "url":
      return <input {...common} type="url" inputMode="url" value={value} onChange={(e) => onChange(e.target.value)} className={cx(base, "h-9")} />;
    case "date":
      return <input {...common} type="date" value={value} onChange={(e) => onChange(e.target.value)} className={cx(base, "h-9 font-mono tabular-nums")} />;
    default:
      return <input {...common} value={value} onChange={(e) => onChange(e.target.value)} className={cx(base, "h-9")} />;
  }
}

/** The editor's names for each type. The first field is the task box, so it stays text. */
export const FIELD_TYPES: { value: InputField["type"]; label: string; first?: boolean }[] = [
  { value: "text", label: "Text", first: true },
  { value: "longtext", label: "Long text", first: true },
  { value: "number", label: "Number" },
  { value: "email", label: "Email" },
  { value: "url", label: "Link" },
  { value: "date", label: "Date" },
  { value: "select", label: "Choice" },
  { value: "checkbox", label: "Yes or no" },
  { value: "file", label: "File" },
];

/** A select field whose choices come from an API, through a workspace role's REST API connection. */
function ApiSelect({ field, workspaceId, value, onChange, common, className }: {
  field: InputField; workspaceId: string; value: string; onChange: (v: string) => void;
  common: Record<string, unknown>; className: string;
}) {
  const from = field.optionsFrom!;
  const loaded = useQuery({
    queryKey: ["field-options", workspaceId, from],
    queryFn: () => api.fieldOptions(workspaceId, from),
    staleTime: 60_000,
    retry: false,
  });
  const list = loaded.data ?? [];
  const chosen = value || field.default || "";
  // The chosen value and the default stay listed even when the API no longer offers them, so the box never shows blank.
  const extra = [chosen, field.default].filter((v): v is string => !!v && !list.some((o) => o.value === v));
  const options = [...new Set(extra)].map((v) => ({ value: v, label: v })).concat(list);
  return (
    <span className="flex flex-col gap-1">
      <Select {...common} value={chosen} onChange={(e) => onChange(e.target.value)} className={className} aria-busy={loaded.isLoading || undefined}>
        {chosen ? null : <option value="">{loaded.isLoading ? "Loading choices" : field.required ? "Choose one" : "None"}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.value === field.default ? `${o.label} (default)` : o.label}
          </option>
        ))}
      </Select>
      {loaded.error ? <ErrorNote error={loaded.error} /> : null}
    </span>
  );
}

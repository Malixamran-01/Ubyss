import type { InputField } from "@ubyss/contract";
import { cx } from "../../../ui";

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
}: {
  field: InputField;
  value: string;
  onChange: (v: string) => void;
  id?: string;
  className?: string;
  placeholder?: string;
  invalid?: boolean;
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
    case "select":
      return (
        <select {...common} value={value} onChange={(e) => onChange(e.target.value)} className={cx(base, "h-9")}>
          <option value="">{field.required ? "Choose one" : "None"}</option>
          {(field.options ?? []).map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      );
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

import type { AskStep, InputField, Step } from "@ubyss/contract";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { api } from "../../../../lib/api";
import { Button, Field, Input, Segmented, Select } from "../../../../ui";
import { useWorkspace } from "../../WorkspaceLayout";
import { FIELD_TYPES } from "../../tasks/BriefInput";
import type { Draft } from "./graph";
import { NumberField, refsFor, TemplateField } from "./Inspector";

/** An ask step's settings (MVP item 31): who to ask and how, the question, and what kind of answer. */
export function AskFields({ draft, step, onChange }: { draft: Draft; step: AskStep; onChange: (s: Step) => void }) {
  const id = useId();
  const { workspaceId } = useWorkspace();
  const channels = useQuery({ queryKey: ["channels", workspaceId], queryFn: () => api.channels(workspaceId), enabled: step.via === "channel" });
  const fields = step.fields ?? [];
  const setField = (i: number, patch: Partial<InputField>) => onChange({ ...step, fields: fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] text-ink-2">Send by</span>
        <Segmented
          label="Send by"
          value={step.via}
          onChange={(via) => onChange({ ...step, via })}
          options={[
            { value: "email", label: "Email" },
            { value: "channel", label: "Channel" },
          ]}
        />
      </div>
      {step.via === "email" ? (
        <TemplateField label="To" value={step.to} onChange={(to) => onChange({ ...step, to })} refs={refsFor(draft, step.key)} rows={1} help="Email addresses, comma between them. A template: {{input.email}} works" />
      ) : (
        <Field label="Channel" htmlFor={`${id}-channel`}>
          <Select id={`${id}-channel`} value={step.channelId ?? ""} onChange={(e) => onChange({ ...step, channelId: e.target.value || undefined })}>
            <option value="">Choose a channel</option>
            {(channels.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <TemplateField label="Question" value={step.question} onChange={(question) => onChange({ ...step, question })} refs={refsFor(draft, step.key)} rows={4} help="Markdown. The message carries a link to a page where they answer" />
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] text-ink-2">Answer</span>
        <Segmented
          label="Answer"
          value={step.reply}
          onChange={(reply) => onChange(reply === "form" && !fields.length ? { ...step, reply, fields: [{ key: "answer", label: "Answer", type: "text", required: true }] } : { ...step, reply })}
          options={[
            { value: "text", label: "In words" },
            { value: "choice", label: "A choice" },
            { value: "form", label: "Fields" },
          ]}
        />
      </div>
      {step.reply === "choice" ? (
        <Field label="Choices" htmlFor={`${id}-choices`} help="Comma between them. The chosen one is the step's output, for a branch to read">
          <Input
            id={`${id}-choices`}
            value={step.choices.join(", ")}
            onChange={(e) => onChange({ ...step, choices: e.target.value.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 10) })}
          />
        </Field>
      ) : null}
      {step.reply === "form" ? (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-1 p-0 text-[13px] text-ink-2">Fields</legend>
          {fields.map((f, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-[10px] border border-line p-2">
              <Input aria-label={`Answer field ${i + 1} label`} value={f.label} onChange={(e) => setField(i, { label: e.target.value })} className="!h-8 min-w-0 flex-1 text-[13px]" />
              <Input
                aria-label={`Answer field ${i + 1} key`}
                value={f.key}
                onChange={(e) => setField(i, { key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "") || "field" })}
                className="!h-8 w-28 font-mono text-[12px]"
              />
              <select
                aria-label={`Answer field ${i + 1} type`}
                value={f.type}
                onChange={(e) => setField(i, { type: e.target.value as InputField["type"], ...(e.target.value === "select" && !f.options?.length ? { options: ["First", "Second"] } : {}) })}
                className="h-8 rounded-lg border border-line bg-surface px-2 text-[13px] text-ink"
              >
                {FIELD_TYPES.filter((t) => t.value !== "file").map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
              {f.type === "select" ? (
                <Input
                  aria-label={`Answer field ${i + 1} choices`}
                  placeholder="Choices, comma between"
                  value={(f.options ?? []).join(", ")}
                  onChange={(e) => setField(i, { options: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })}
                  className="!h-8 basis-full text-[13px]"
                />
              ) : null}
              <label className="flex items-center gap-1.5 text-xs">
                <input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} /> Required
              </label>
              <Button size="sm" variant="ghost" disabled={fields.length === 1} onClick={() => onChange({ ...step, fields: fields.filter((_, j) => j !== i) })}>
                Remove
              </Button>
            </div>
          ))}
          <Button
            size="sm"
            className="self-start"
            onClick={() => {
              let key = "field";
              for (let n = 2; fields.some((f) => f.key === key); n++) key = `field_${n}`;
              onChange({ ...step, fields: [...fields, { key, label: "New field", type: "text", required: false }] });
            }}
          >
            Add a field
          </Button>
        </fieldset>
      ) : null}
      <NumberField label="Wait up to (hours)" value={step.timeoutHours} min={1} max={720} onChange={(timeoutHours) => onChange({ ...step, timeoutHours })} />
    </>
  );
}

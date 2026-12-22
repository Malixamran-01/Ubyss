import type { Step, WorkspaceDetailDto } from "@ubyss/contract";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { api } from "../../../../lib/api";
import { Field, Fold, Input, Segmented, Select } from "../../../../ui";
import { NumberField, refsFor, RolePicker, RoleSetup, TemplateField } from "./Inspector";
import type { Draft } from "./graph";

type VectorStep = Extract<Step, { kind: "vectors" }>;

/** A vector store step (MVP item 38): which collection, add / search / delete, and how. */
export function VectorFields({ draft, step, ws, onChange }: { draft: Draft; step: VectorStep; ws: WorkspaceDetailDto; onChange: (s: Step) => void }) {
  const id = useId();
  const role = ws.roles.find((r) => r.key === step.role);
  const collections = useQuery({ queryKey: ["collections", ws.id], queryFn: () => api.collections(ws.id), staleTime: 60_000 });
  const models = useQuery({ queryKey: ["model-list", role?.connectionId], queryFn: () => api.models(role!.connectionId!), enabled: !!role?.connectionId, staleTime: 5 * 60_000 });
  const embedders = (models.data ?? []).filter((m) => /embed/i.test(m.id));
  const refs = refsFor(draft, step.key);
  return (
    <>
      <Segmented
        label="What it does"
        value={step.operation}
        onChange={(operation) => onChange({ ...step, operation: operation as VectorStep["operation"] })}
        options={[
          { value: "search", label: "Search" },
          { value: "add", label: "Add" },
          { value: "delete", label: "Delete" },
        ]}
      />
      <Field label="Collection" htmlFor={`${id}-c`} help="A name in this workspace, such as docs or faq. Steps that use the same name share it">
        <Input
          id={`${id}-c`}
          className="font-mono text-[13px]"
          list={`${id}-cl`}
          value={step.collection}
          onChange={(e) => onChange({ ...step, collection: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 60) || "docs" })}
        />
        <datalist id={`${id}-cl`}>
          {(collections.data ?? []).map((c) => (
            <option key={c.name} value={c.name}>{`${c.docs} documents`}</option>
          ))}
        </datalist>
      </Field>
      {step.operation !== "delete" ? (
        <>
          <RolePicker ws={ws} port="model@1" value={step.role} onChange={(r) => onChange({ ...step, role: r })} />
          {role ? <RoleSetup key={`${role.key}:${role.connectionId}:${role.model}`} ws={ws} role={role} /> : null}
          <Field label="Embedding model" htmlFor={`${id}-m`} help="Adding and searching a collection must use the same model">
            <Input id={`${id}-m`} className="font-mono text-[13px]" list={`${id}-ml`} value={step.model} onChange={(e) => onChange({ ...step, model: e.target.value.trim() || step.model })} />
            <datalist id={`${id}-ml`}>
              {embedders.map((m) => (
                <option key={m.id} value={m.id} />
              ))}
            </datalist>
          </Field>
        </>
      ) : null}
      {step.operation === "add" ? (
        <>
          <Field label="From" htmlFor={`${id}-f`}>
            <Select id={`${id}-f`} value={step.from} onChange={(e) => onChange({ ...step, from: e.target.value as VectorStep["from"] })}>
              <option value="text">Text</option>
              <option value="files">Files (PDF, text, Markdown, CSV, JSON, HTML)</option>
              <option value="links">Web pages, one link per line</option>
            </Select>
          </Field>
          <TemplateField label={step.from === "files" ? "Files" : step.from === "links" ? "Links" : "Text"} value={step.source} onChange={(source) => onChange({ ...step, source })} refs={refs} rows={4} />
          <TemplateField label="Document name" value={step.doc} onChange={(doc) => onChange({ ...step, doc })} refs={refs} rows={1} help="Adding under a name replaces what was there. Empty: the file's name or link" />
          <Fold title="Splitting" summary={`${step.chunkSize} characters`}>
            <NumberField label="Chunk size in characters" value={step.chunkSize} min={100} max={8_000} onChange={(chunkSize) => onChange({ ...step, chunkSize })} />
            <NumberField label="Overlap in characters" value={step.overlap} min={0} max={2_000} onChange={(overlap) => onChange({ ...step, overlap })} />
          </Fold>
        </>
      ) : null}
      {step.operation === "search" ? (
        <>
          <TemplateField label="Look for" value={step.query} onChange={(query) => onChange({ ...step, query })} refs={refs} rows={3} />
          <div className="grid grid-cols-2 gap-2.5">
            <NumberField label="Passages at most" value={step.limit} min={1} max={50} onChange={(limit) => onChange({ ...step, limit })} />
            <Field label="Output" htmlFor={`${id}-o`}>
              <Select id={`${id}-o`} value={step.format} onChange={(e) => onChange({ ...step, format: e.target.value as VectorStep["format"] })}>
                <option value="text">Text</option>
                <option value="json">JSON</option>
              </Select>
            </Field>
          </div>
        </>
      ) : null}
      {step.operation === "delete" ? (
        <TemplateField label="Document name" value={step.doc} onChange={(doc) => onChange({ ...step, doc })} refs={refs} rows={1} help="Empty deletes the whole collection" />
      ) : null}
    </>
  );
}

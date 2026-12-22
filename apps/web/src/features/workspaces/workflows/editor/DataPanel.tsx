import { useState } from "react";
import { Info, Segmented } from "../../../../ui";
import { asJson, pathsOf, peek, useEditorSample } from "./sample";

/**
 * What a step received and gave in a past task (MVP item 18): text as it was, JSON as fields. A field drags into
 * any template box as its reference, or copies with a click.
 */
export function StepData({ stepKey }: { stepKey: string }) {
  const sample = useEditorSample();
  const [side, setSide] = useState<"output" | "input">("output");
  const [view, setView] = useState<"fields" | "text">("fields");
  if (!sample) return null;
  const output = sample.steps[stepKey];
  const received = sample.stepInputs?.[stepKey];
  const raw = side === "output" ? output : received === undefined ? undefined : typeof received === "string" ? received : JSON.stringify(received, null, 2);
  const json = side === "output" ? asJson(output) : typeof received === "string" ? asJson(received) : received;
  const fields = json !== undefined && json !== null && typeof json === "object" ? pathsOf(json, 80) : [];
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-4">
      <h3 className="m-0 flex items-center gap-1.5 text-[13px] font-medium text-ink">
        Data
        <Info label="About this data">
          From {sample.from ? `the task ${sample.from.title}` : "no task yet"}. Drag a field into a later step's text to
          use it there, or click it to copy its reference.
        </Info>
      </h3>
      {!sample.from ? (
        <p className="m-0 text-[13px] text-muted">No task of this type yet</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented
              label="Which data"
              value={side}
              onChange={setSide}
              options={[
                { value: "output", label: "Output" },
                { value: "input", label: "Input", disabled: received === undefined },
              ]}
            />
            {fields.length ? (
              <Segmented
                label="Shown as"
                value={view}
                onChange={setView}
                options={[
                  { value: "fields", label: "Fields" },
                  { value: "text", label: "Text" },
                ]}
              />
            ) : null}
          </div>
          {raw === undefined ? (
            <p className="m-0 text-[13px] text-muted">{side === "output" ? "This step gave no output in that task" : "No input kept for this step"}</p>
          ) : fields.length && view === "fields" ? (
            <ul className="m-0 flex max-h-72 list-none flex-col overflow-auto rounded-lg border border-line p-1">
              {fields.map((f) => (
                <FieldRow key={f.path} token={side === "output" ? `{{steps.${stepKey}.output${f.path}}}` : null} path={f.path} value={peek(f.value)} depth={f.depth} />
              ))}
            </ul>
          ) : (
            <pre className="m-0 max-h-72 overflow-auto rounded-lg border border-line bg-sunken p-3 font-mono text-xs whitespace-pre-wrap text-ink-2">{raw}</pre>
          )}
        </>
      )}
    </div>
  );
}

function FieldRow({ token, path, value, depth }: { token: string | null; path: string; value: string; depth: number }) {
  const [copied, setCopied] = useState(false);
  const name = path.replace(/^.*?([^.[\]"]+)"?\]?$/, "$1");
  const body = (
    <>
      <span className="shrink-0 font-mono text-xs text-ink" style={{ paddingLeft: depth * 12 }}>
        {name}
      </span>
      <span className="min-w-0 flex-1 truncate text-xs text-muted">{copied ? "Copied" : value}</span>
    </>
  );
  if (!token) return <li className="flex min-h-8 items-center gap-3 rounded-md px-2">{body}</li>;
  return (
    <li>
      <button
        type="button"
        draggable
        title={token}
        onDragStart={(e) => {
          e.dataTransfer.setData("text/plain", token);
          e.dataTransfer.effectAllowed = "copy";
        }}
        onClick={() => {
          void navigator.clipboard?.writeText(token).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          });
        }}
        aria-label={`Copy ${token}`}
        className="flex min-h-8 w-full cursor-grab items-center gap-3 rounded-md px-2 text-left transition-colors hover:bg-raised"
      >
        {body}
      </button>
    </li>
  );
}

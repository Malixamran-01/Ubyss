import type { AssistantTool, Step, WorkspaceDetailDto } from "@ubyss/contract";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { api } from "../../../../lib/api";
import { Button, Field, Fold, Input, Select } from "../../../../ui";
import { AnswerShape, NumberField, refsFor, RolePicker, RoleSetup, TemplateField } from "./Inspector";
import type { Draft } from "./graph";

type AssistantStep = Extract<Step, { kind: "assistant" }>;

/** The built-in agent (MVP item 37): its model, prompt, the tools it may call, memory and answer shape. */
export function AssistantFields({ draft, step, ws, onChange }: { draft: Draft; step: AssistantStep; ws: WorkspaceDetailDto; onChange: (s: Step) => void }) {
  const id = useId();
  const role = ws.roles.find((r) => r.key === step.role);
  const toolRoles = ws.roles.filter((r) => r.port === "tool@1");
  const taskTypes = ws.taskTypes.filter((t) => t.key !== draft.key);
  const setTools = (tools: AssistantTool[]) => onChange({ ...step, tools });
  const offered = new Set(step.tools.map((t) => ("taskType" in t ? `task:${t.taskType}` : `role:${t.role}:${t.tool}`)));
  return (
    <>
      <RolePicker ws={ws} port="model@1" value={step.role} onChange={(r) => onChange({ ...step, role: r })} />
      {role ? <RoleSetup key={`${role.key}:${role.connectionId}:${role.model}`} ws={ws} role={role} /> : null}
      <TemplateField label="Prompt" value={step.prompt} onChange={(prompt) => onChange({ ...step, prompt })} refs={refsFor(draft, step.key)} rows={6} />

      <Field label="Tools" htmlFor={`${id}-add`} help="What the model may call. Each call follows the workspace's rules: Never hides a tool, Ask first waits for a person">
        <div className="flex flex-col gap-1.5">
          {step.tools.length === 0 ? <span className="text-[13px] text-muted">No tools yet</span> : null}
          {step.tools.map((t, i) => (
            <ToolRow key={i} ws={ws} tool={t} onChange={(next) => setTools(step.tools.map((x, j) => (j === i ? next : x)))} onRemove={() => setTools(step.tools.filter((_, j) => j !== i))} />
          ))}
          <Select
            id={`${id}-add`}
            value=""
            aria-label="Add a tool"
            disabled={step.tools.length >= 20}
            onChange={(e) => {
              const [kind, key] = e.target.value.split(":") as [string, string];
              if (!key) return;
              setTools([...step.tools, kind === "task" ? { taskType: key } : { role: key, tool: "*" }]);
            }}
          >
            <option value="">Add a tool</option>
            {toolRoles.length ? (
              <optgroup label="Roles with tools">
                {toolRoles.map((r) => (
                  <option key={r.key} value={`role:${r.key}`} disabled={offered.has(`role:${r.key}:*`)}>
                    {r.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {taskTypes.length ? (
              <optgroup label="Task types, run as a sub-task">
                {taskTypes.map((t) => (
                  <option key={t.key} value={`task:${t.key}`} disabled={offered.has(`task:${t.key}`)}>
                    {t.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        </div>
      </Field>

      <Field label="Answer" htmlFor={`${id}-o`}>
        <Select id={`${id}-o`} value={step.output} onChange={(e) => onChange({ ...step, output: e.target.value as AssistantStep["output"] })}>
          <option value="text">Text</option>
          <option value="json">JSON</option>
        </Select>
      </Field>
      {step.output === "json" ? <AnswerShape step={step} onChange={onChange} /> : null}

      <Fold title="Memory" summary={step.memory ? step.memory.key : "Off"}>
        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={!!step.memory}
            onChange={(e) => {
              const { memory: _m, ...rest } = step;
              onChange(e.target.checked ? { ...rest, memory: { key: "{{input.request}}", window: 20 } } : rest);
            }}
          />
          Remember the conversation between tasks
        </label>
        {step.memory ? (
          <>
            <TemplateField
              label="Remember under"
              value={step.memory.key}
              onChange={(key) => onChange({ ...step, memory: { ...step.memory!, key } })}
              refs={refsFor(draft, step.key)}
              rows={1}
              help="Tasks with the same key share a memory, such as one per customer"
            />
            <NumberField label="Messages kept" value={step.memory.window} min={2} max={100} onChange={(window) => onChange({ ...step, memory: { ...step.memory!, window } })} />
          </>
        ) : null}
      </Fold>

      <Fold title="Limits" summary={`${step.maxTurns} turns`}>
        <NumberField label="Turns at most" value={step.maxTurns} min={1} max={30} onChange={(maxTurns) => onChange({ ...step, maxTurns })} help="Each round of tool calls is one turn. Each turn is paid from the task's budget" />
        <Field label="Maximum output tokens per turn" htmlFor={`${id}-tok`}>
          <Input
            id={`${id}-tok`}
            className="font-mono tabular-nums"
            inputMode="numeric"
            value={String(step.maxTokens)}
            onChange={(e) => onChange({ ...step, maxTokens: Number(e.target.value.replace(/\D/g, "")) || 16 })}
          />
        </Field>
      </Fold>
    </>
  );
}

/** One offered tool: a role's tools (all, or one), or a task type. */
function ToolRow({ ws, tool, onChange, onRemove }: { ws: WorkspaceDetailDto; tool: AssistantTool; onChange: (t: AssistantTool) => void; onRemove: () => void }) {
  const id = useId();
  const role = "role" in tool ? ws.roles.find((r) => r.key === tool.role) : undefined;
  const listed = useQuery({ queryKey: ["tools", role?.connectionId], queryFn: () => api.tools(role!.connectionId!), enabled: !!role?.connectionId, staleTime: 5 * 60_000 });
  if ("taskType" in tool) {
    const tt = ws.taskTypes.find((t) => t.key === tool.taskType);
    return (
      <div className="flex items-center gap-2 rounded-lg border border-line px-2.5 py-1.5">
        <span className="min-w-0 flex-1 truncate text-[13px]">
          {tt?.name ?? tool.taskType} <span className="text-muted">· sub-task</span>
        </span>
        <Button size="sm" variant="ghost" onClick={onRemove} aria-label={`Remove ${tt?.name ?? tool.taskType}`}>
          Remove
        </Button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line px-2.5 py-1.5">
      <span className="min-w-0 shrink truncate text-[13px]">{role?.name ?? tool.role}</span>
      <Select id={id} aria-label={`Which tools of ${role?.name ?? tool.role}`} className="min-w-0 flex-1" value={tool.tool} onChange={(e) => onChange({ ...tool, tool: e.target.value })}>
        <option value="*">All its tools</option>
        {(listed.data ?? []).map((t) => (
          <option key={t.name} value={t.name}>
            {t.label ?? t.name}
          </option>
        ))}
        {tool.tool !== "*" && !listed.data?.some((t) => t.name === tool.tool) ? <option value={tool.tool}>{tool.tool}</option> : null}
      </Select>
      <Button size="sm" variant="ghost" onClick={onRemove} aria-label={`Remove ${role?.name ?? tool.role}`}>
        Remove
      </Button>
    </div>
  );
}

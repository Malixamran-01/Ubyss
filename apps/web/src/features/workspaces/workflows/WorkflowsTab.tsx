import type { Step, TaskTypeDto, WorkspaceDetailDto } from "@ubyss/contract";
import { confirmAction } from "../../../ui/confirm";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../../../lib/api";
import { useWorkspaceCan } from "../../../lib/auth";
import { ago, money } from "../../../lib/format";
import { useKept } from "../../../lib/kept";
import { Button, Card, CloseButton, cx, Input, ErrorNote, MenuButton, Modal, Pill, railOf, StepRail, useContextMenu, type MenuItem, Info } from "../../../ui";
import { useWorkspace } from "../WorkspaceLayout";
import { KIND_LOOK, MEDIA_LABEL } from "./editor/graph";
import { downloadTaskType, ImportTaskType } from "./ImportTaskType";
import { GalleryWindow } from "./Gallery";
import { foldersOf, matchesFilter, PlaceDialog } from "../PlaceDialog";
import { RunSettingsDialog } from "./RunSettingsDialog";

const label = (s: Step) => (s.kind === "approval" ? s.title : s.key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));

/** Each task type's workflow, step by step. Open one in the node editor to change it (WF-007). */
export function WorkflowsTab() {
  const { ws } = useWorkspace();
  const editable = useWorkspaceCan(ws.data, "workspace:edit");
  const canRun = useWorkspaceCan(ws.data, "task:run");
  const targets = useQuery({ queryKey: ["call-targets"], queryFn: api.callTargets });
  const tasks = useQuery({ queryKey: ["tasks", ws.data?.id], queryFn: () => api.tasks(ws.data!.id), enabled: !!ws.data });
  const navigate = useNavigate();
  const qc = useQueryClient();
  // Starting a task from here opens the composer on the Tasks tab with this workflow chosen.
  const [, setComposerWorkflow] = useKept(`task:workflow:${ws.data?.id ?? ""}`, "");
  const [, setComposerOpen] = useKept(`task:composer-open:${ws.data?.id ?? ""}`, false);
  const [past, setPast] = useState<TaskTypeDto | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [placing, setPlacing] = useState<TaskTypeDto | null>(null);
  const [tuning, setTuning] = useState<TaskTypeDto | null>(null);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const exportFile = useMutation({ mutationFn: (tt: TaskTypeDto) => downloadTaskType(ws.data!.id, tt.key) });
  const duplicate = useMutation({
    mutationFn: (tt: TaskTypeDto) => {
      const taken = new Set(ws.data!.taskTypes.map((t) => t.key));
      let key = `${tt.key}-copy`;
      for (let n = 2; taken.has(key); n++) key = `${tt.key}-copy-${n}`;
      return api.createTaskType(ws.data!.id, { key, name: `${tt.name} (copy)`, description: tt.description, inputFields: tt.inputFields, workflow: tt.workflow });
    },
    onSuccess: (next) => qc.setQueryData(["workspace", next.id], next),
  });
  const remove = useMutation({
    mutationFn: (tt: TaskTypeDto) => api.deleteTaskType(ws.data!.id, tt.key),
    onSuccess: (next) => qc.setQueryData(["workspace", next.id], next),
  });
  const ranOf = (tt: TaskTypeDto) => (tasks.data ?? []).filter((t) => t.taskTypeId === tt.id);

  /** Everything you can do with a workflow: the card's "⋯" menu, and the same list on right-click. */
  const menuFor = (tt: TaskTypeDto): { title: string; items: MenuItem[] } => {
    const n = ranOf(tt).length;
    const editorPath = `/workspaces/${ws.data!.id}/workflows/${tt.key}`;
    return {
      title: tt.name,
      items: [
        ...(canRun
          ? [
              {
                label: "Start a task with it",
                onSelect: () => {
                  setComposerWorkflow(tt.id);
                  setComposerOpen(true);
                  void navigate({ to: `/workspaces/${ws.data!.id}`, hash: "new-task" });
                },
              },
            ]
          : []),
        { label: n ? `See past tasks (${n})` : "See past tasks", onSelect: () => setPast(tt), disabled: !n, description: n ? undefined : "None yet" },
        ...(editable
          ? [
              { label: "Open editor", to: editorPath, divider: true },
              { label: "Duplicate", onSelect: () => duplicate.mutate(tt) },
              { label: "Export file", onSelect: () => exportFile.mutate(tt) },
              { label: "Folder and tags…", onSelect: () => setPlacing(tt) },
              { label: "Run settings…", onSelect: () => setTuning(tt) },
              { label: "Repeat on a schedule…", to: `/workspaces/${ws.data!.id}/settings` },
            ]
          : []),
        {
          label: copied === tt.key ? "Link copied" : "Copy link",
          divider: !editable,
          onSelect: () => {
            void navigator.clipboard.writeText(`${location.origin}${editorPath}`);
            setCopied(tt.key);
            setTimeout(() => setCopied(null), 1500);
          },
        },
        ...(editable
          ? [
              {
                label: "Delete task type…",
                danger: true,
                divider: true,
                onSelect: () => {
                  const ran = n ? ` Its ${n} past task${n === 1 ? "" : "s"} stay in the history.` : "";
                  void confirmAction({ title: `Delete ${tt.name}?`, body: `New tasks can no longer use this workflow.${ran}`, confirm: "Delete workflow", danger: true }).then((ok) => ok && remove.mutate(tt));
                },
              },
            ]
          : []),
      ],
    };
  };
  const ctx = useContextMenu(menuFor);
  if (!ws.data) return null;
  const w = ws.data;
  const roleName = (key: string) => w.roles.find((r) => r.key === key)?.name ?? key;
  // One level of folders (MVP item 28): named folders in order, then the ones in no folder.
  const folders = foldersOf(w.taskTypes);
  const allTags = [...new Set(w.taskTypes.flatMap((t) => t.tags))].sort();
  const shown = w.taskTypes.filter((t) => matchesFilter(t, query, tag));
  const groups: [string, TaskTypeDto[]][] = [...folders, ""].map((fo) => [fo, shown.filter((t) => t.folder === fo)] as [string, TaskTypeDto[]]).filter(([, items]) => items.length);

  const detail = (s: Step, ttKey: string): string => {
    if (s.kind === "approval") return s.revises.length ? `Approve, or ask for changes and only ${s.revises.join(", ")} re-runs.` : "Approve or reject.";
    if (s.kind === "tool" && s.http) return s.http.method + " " + (s.args.path ?? "") + " · " + s.http.response;
    if (s.kind === "tool") return `Calls the tool chosen for ${roleName(s.role)} with ${Object.keys(s.args).join(", ") || "no arguments"}${s.optional ? " · skipped when no tool is connected" : ""}`;
    if (s.kind === "lookup") return `Looks up to ${s.limit} passages in the source chosen for ${roleName(s.role)}${s.optional ? " · skipped when no source is connected" : ""}`;
    if (s.kind === "workspace") return describeCall(w, s, ttKey, targets.data);
    if (s.kind === "assistant") return `${roleName(s.role)} works with ${s.tools.length ? `${s.tools.length} tool${s.tools.length === 1 ? "" : "s"}` : "no tools"} for up to ${s.maxTurns} turns${s.memory ? ", and remembers" : ""}.`;
    if (s.kind === "agent") return `Hands the task to the agent filling ${roleName(s.role)} and waits up to ${Math.round(s.timeoutMs / 60000)} min${s.onQuestion === "ask" ? "; its questions come to the inbox" : ""}.`;
    if (s.kind === "automation") return `Starts the workflow chosen for ${roleName(s.role)} with ${Object.keys(s.inputs).join(", ") || "no inputs"} and waits for its result.`;
    if (s.kind === "branch") return `Takes the ${s.mode === "all" ? "matching cases" : "first matching case"} of ${s.cases.map((c) => c.label).join(", ")}, else Else.`;
    if (s.kind === "classify") return `${roleName(s.role)} sorts it into ${s.categories.map((c) => c.label).join(", ")}${s.other ? " or Other" : ""}.`;
    if (s.kind === "merge")
      return s.mode === "first"
        ? "Passes on whichever branch ran."
        : s.mode === "concat"
          ? "Joins every input."
          : s.mode === "key"
            ? `Joins the inputs' records on ${s.field || "a field"}.`
            : s.mode === "position"
              ? "Joins the inputs' records item by item."
              : "Collects every input as JSON.";
    if (s.kind === "text") return "Writes text from a template. No model, no cost.";
    if (s.kind === "code") return `Computes with JavaScript, up to ${s.timeoutMs / 1000} s. No model, no cost.`;
    if (s.kind === "image") return `Edits images: ${s.ops.map((o) => o.op).join(", ") || "no edits yet"}. No model, no cost.`;
    if (s.kind === "respond") return "Webhook response " + s.status;
    if (s.kind === "store") return s.operation + " · " + s.table;
    if (s.kind === "wait") return s.waitFor.mode === "duration" ? "Wait " + s.waitFor.seconds + " seconds" : s.waitFor.mode === "time" ? s.waitFor.at + " " + s.waitFor.timeZone : "Wait for a webhook";
    if (s.kind === "media") return `${MEDIA_LABEL[s.action.do]}. No model, no cost.`;
    if (s.kind === "stop") return s.outcome === "succeed" ? "Ends the task as done." : "Ends the task as failed.";
    if (s.kind === "vectors") return s.operation === "add" ? `Adds ${s.from === "files" ? "files" : s.from === "links" ? "web pages" : "text"} to the ${s.collection} collection` : s.operation === "search" ? `Finds up to ${s.limit} passages in the ${s.collection} collection` : `Deletes from the ${s.collection} collection`;
    if (s.kind === "ask") return `Asks ${s.via === "channel" ? "a channel" : s.to || "someone"} and waits up to ${s.timeoutHours} hours`;
    return `Up to ${s.maxTokens.toLocaleString()} output tokens · retries on outages · times out after ${Math.round(s.timeoutMs / 60000)} min`;
  };

  return (
    <main className="flex flex-col gap-4 px-4 py-5 md:px-8 md:py-6">
      <div className="flex flex-wrap items-center gap-3">
        <p className="m-0 flex min-w-[240px] flex-1 items-center gap-1.5 text-sm text-ink-2">
          Task types
          <Info label="About task types">
            Each task type runs one workflow. Steps call roles, so changing a model in Team never breaks a workflow. A step can also run
            another workspace, or this one again.
          </Info>
        </p>
        {editable ? (
          <Button size="sm" variant="ghost" onClick={() => setBrowsing(true)}>
            Templates
          </Button>
        ) : null}
        {editable ? (
          <Button size="sm" variant="ghost" onClick={() => setImporting(true)}>
            Import
          </Button>
        ) : null}
        {editable ? (
          <Link to={`/workspaces/${w.id}/workflows/new`} className="inline-flex h-9 items-center rounded-[9px] bg-accent px-3.5 text-[13px] font-semibold text-on-accent no-underline hover:brightness-110">
            New task type
          </Link>
        ) : null}
      </div>
      <ErrorNote error={duplicate.error ?? remove.error ?? exportFile.error} />
      {editable ? <ImportTaskType open={importing} onClose={() => setImporting(false)} ws={w} /> : null}
      {editable ? <GalleryWindow open={browsing} onClose={() => setBrowsing(false)} ws={w} /> : null}
      {w.taskTypes.length > 4 || allTags.length || folders.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <Input aria-label="Find a task type" placeholder="Find a task type" value={query} onChange={(e) => setQuery(e.target.value)} className="w-60" />
          {allTags.length ? (
            <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by tag">
              {[null, ...allTags].map((t) => (
                <button
                  key={t ?? "all"}
                  type="button"
                  aria-pressed={tag === t}
                  onClick={() => setTag(t)}
                  className={cx("h-7 rounded-md px-2 text-[13px] transition-colors", tag === t ? "bg-selected text-ink" : "text-ink-2 hover:bg-raised")}
                >
                  {t ?? "All"}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {w.taskTypes.length && !shown.length ? <p className="m-0 text-[13px] text-muted">No task types match</p> : null}
      {tuning ? <RunSettingsDialog workspaceId={w.id} tt={tuning} onClose={() => setTuning(null)} /> : null}
      {placing ? (
        <PlaceDialog
          open
          onClose={() => setPlacing(null)}
          title={`File ${placing.name}`}
          folder={placing.folder}
          tags={placing.tags}
          folders={folders}
          onSave={(place) => api.placeTaskType(w.id, placing.key, place).then((next) => qc.setQueryData(["workspace", w.id], next))}
        />
      ) : null}
      {groups.map(([folder, items]) => (
      <div key={folder || "_none"} className="flex flex-col gap-4">
      {folders.length ? (
        <p className="m-0 mt-2 flex items-baseline gap-2 text-sm font-medium text-ink">
          <span>{folder || "No folder"}</span>
          <span className="font-mono text-xs font-normal tabular-nums text-muted">{items.length}</span>
        </p>
      ) : null}
      {items.map((tt) => (
        <Card as="section" key={tt.id} className="flex flex-col gap-4 rounded-2xl p-5" {...ctx.bind(tt)}>
          <div className="flex flex-wrap items-start gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <h2 className="m-0 flex items-baseline gap-2 text-base font-semibold">
                {tt.name}
                <span className="font-mono text-xs font-normal text-muted">v{tt.version}</span>
                {tt.draft ? <span className="text-xs font-normal text-warn-ink">Draft</span> : null}
              </h2>
              <span className="text-[13px] text-muted">{tt.description}</span>
              {tt.tags.length ? <span className="text-xs text-muted">{tt.tags.join(" · ")}</span> : null}
            </div>
            {editable ? (
              <Link
                to={`/workspaces/${w.id}/workflows/${tt.key}`}
                aria-label={`Open editor for ${tt.name}`}
                className="inline-flex h-8 items-center rounded-lg border border-line-strong bg-surface px-3 text-[13px] font-semibold text-ink no-underline hover:bg-sunken"
              >
                Open editor
              </Link>
            ) : null}
            <MenuButton
              items={menuFor(tt).items}
              title={tt.name}
              label={`More for ${tt.name}`}
              width={240}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-line-strong bg-surface text-ink-2 hover:bg-sunken"
            >
              <span aria-hidden className="text-base leading-none">
                ⋯
              </span>
            </MenuButton>
          </div>
          <ol className="m-0 flex list-none flex-col gap-0 p-0">
            {tt.steps.map((s, i) => (
              <li key={s.key} className="flex gap-3">
                <div className="flex flex-col items-center">
                  <span
                    className={cx(
                      "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-medium",
                      s.kind === "approval" ? "bg-warn-soft text-warn-ink" : s.kind === "tool" ? "bg-line-soft text-ink-2" : s.kind === "workspace" ? "bg-line-soft text-ink" : "bg-accent-tint text-accent-ink",
                    )}
                  >
                    {i + 1}
                  </span>
                  {i < tt.steps.length - 1 ? <span className="w-px flex-1 bg-line" aria-hidden /> : null}
                </div>
                <div className="flex flex-1 flex-col gap-1 pb-4">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                    {label(s)}
                    {s.kind === "approval" ? <Pill tone="warn">Asks you</Pill> : s.kind === "workspace" ? <Pill>{KIND_LOOK.workspace.label}</Pill> : "role" in s ? <Pill tone="accent">{roleName(s.role)}</Pill> : <Pill>{KIND_LOOK[s.kind].label}</Pill>}
                    {s.kind === "tool" ? <Pill>tool</Pill> : null}
                    {s.optional ? <Pill>optional</Pill> : null}
                    {s.needs && s.needs.length > 1 ? <Pill>after {s.needs.map((n) => (typeof n === "string" ? n : n.step)).join(" + ")}</Pill> : null}
                    {s.needs?.some((n) => typeof n !== "string" && n.type !== "always") ? <Pill tone="warn">conditional</Pill> : null}
                    {s.disabled ? <Pill>off</Pill> : null}
                    {s.loop ? <Pill tone="accent">↻ back to {s.loop.to}, up to {s.loop.max}×</Pill> : null}
                  </span>
                  <span className="text-[13px] text-muted">{detail(s, tt.key)}</span>
                </div>
              </li>
            ))}
          </ol>
        </Card>
      ))}
      </div>
      ))}
      {ctx.menu}
      <PastTasks tt={past} workspaceId={w.id} tasks={past ? ranOf(past) : []} onClose={() => setPast(null)} />
    </main>
  );
}

/** The tasks a workflow has run, newest first, in a window: open one to see its result and trace. */
function PastTasks({
  tt,
  workspaceId,
  tasks,
  onClose,
}: {
  tt: TaskTypeDto | null;
  workspaceId: string;
  tasks: { id: string; title: string; status: string; costUsd: number; createdAt: string; stepsDone: number; stepsTotal: number }[];
  onClose: () => void;
}) {
  const rows = [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const spent = rows.reduce((sum, t) => sum + t.costUsd, 0);
  return (
    <Modal open={!!tt} onClose={onClose} label={`Past tasks of ${tt?.name ?? ""}`} width={640}>
      <div className="flex items-center gap-3 border-b border-line py-4 pr-4 pl-6">
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="m-0 text-base font-medium">Past tasks of {tt?.name}</h2>
          <span className="text-[13px] text-muted">
            <span className="font-mono">{rows.length}</span> task{rows.length === 1 ? "" : "s"} · <span className="font-mono">{money(spent)}</span> in all
          </span>
        </div>
        <CloseButton onClick={onClose} />
      </div>
      <ul className="m-0 flex max-h-[60vh] list-none flex-col overflow-y-auto p-2">
        {rows.map((t) => (
          <li key={t.id}>
            <Link
              to={`/workspaces/${workspaceId}/tasks/${t.id}`}
              onClick={onClose}
              className="flex h-11 items-center gap-3 rounded-lg px-4 text-[13px] text-ink no-underline transition-colors hover:bg-surface-2"
            >
              <span className="min-w-0 flex-1 truncate">{t.title}</span>
              <StepRail segs={railOf(t as Parameters<typeof railOf>[0])} />
              <span className="w-16 text-right font-mono text-xs text-muted">{money(t.costUsd)}</span>
              <span className="w-24 text-right text-xs text-muted" title={new Date(t.createdAt).toLocaleString()}>
                {ago(t.createdAt)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function describeCall(w: WorkspaceDetailDto, s: Extract<Step, { kind: "workspace" }>, ttKey: string, targets: { workspaceId: string; workspaceName: string; taskTypes: { key: string; name: string }[] }[] | undefined): string {
  const self = s.workspace === "self" || s.workspace === w.id;
  const target = targets?.find((t) => t.workspaceId === (self ? w.id : s.workspace));
  const what = self && s.taskType === ttKey ? "this same workflow" : (target?.taskTypes.find((t) => t.key === s.taskType)?.name ?? s.taskType);
  const where = self ? "" : ` in ${target?.workspaceName ?? "another workspace"}`;
  const times =
    s.repeat?.mode === "times"
      ? `, ${s.repeat.count} times`
      : s.repeat?.mode === "each"
        ? ", once for each item of a list"
        : s.repeat?.mode === "until"
          ? `, again and again until the output says "${s.repeat.stopWhen}" (at most ${s.repeat.max})`
          : "";
  return `Runs ${what}${where}${s.until ? ` up to ${s.until}` : ""}${times}, then carries on with its output.`;
}

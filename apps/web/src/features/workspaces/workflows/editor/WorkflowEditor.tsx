import * as Icons from "../../../../ui/icons";
import { confirmAction } from "../../../../ui/confirm";
import { dialogOpen, Info } from "../../../../ui/overlay";
import {
  edgesOf,
  needKey,
  renameStep,
  taskTypeTemplateSchema,
  wouldCycle,
  type ConnectionDto,
  type Step,
  type StepKind,
  type ToolInfo,
  type TaskTypeDto,
  type TaskTypeFile,
} from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../../lib/api";
import {
  Button,
  cx,
  ErrorNote,
  HoverCard,
  Input,
  MenuButton,
  Modal,
  PopoverButton,
  useScrollLock,
  type MenuItem,
} from "../../../../ui";
import { ago } from "../../../../lib/format";
import { VersionsDialog } from "./Versions";
import { EvalsDialog } from "./EvalsDialog";
import { StepTesting, TestWindow, withPin } from "./TestRun";
import { StepData } from "./DataPanel";
import { EditorSample } from "./sample";
import { copySteps, pasteSteps } from "./clipboard";
import { NODE_H, tidy } from "./graph";
import { DraftWithAssistant } from "./Assistant";
import { PINNABLE_KINDS } from "@ubyss/contract";
import { useCan } from "../../../../lib/auth";
import { useKept } from "../../../../lib/kept";
import { PluginCatalog } from "../../../connections/PluginCatalog";
import { useWorkspace } from "../../WorkspaceLayout";
import { Canvas, type Selection } from "./Canvas";
import { useWriteToolChecks } from "./writeTools";
import {
  connect,
  disconnect,
  draftFrom,
  editorSource,
  makeStep,
  moveNode,
  bottomOf,
  freeSpot,
  NODE_W,
  nodeHeight,
  NOTE_W,
  newDraft,
  removeStep,
  replaceStep,
  setNeeds,
  newLoop,
  setLoop,
  setNotes,
  titleOf,
  uniqueKey,
  updateEdge,
  type Draft,
  MEDIA_LABEL,
} from "./graph";
import { EditorVars, StepPanel, TaskTypePanel } from "./Inspector";
import { WorkflowTriggers } from "../../settings/TriggersCard";
import { AddMenu, toolLabel } from "./AddMenu";
import { ConnectorPanel, LoopPanel } from "./Logic";

interface History {
  /** Which task type this draft is for, so switching resets it. */
  for: string;
  draft: Draft;
  saved: string;
  past: Draft[];
  future: Draft[];
  /** The last change that made an undo step: typing in one step's fields within a moment joins it. */
  last?: { group: string; at: number };
}

/** Changes in one group closer together than this are one undo step: a burst of typing, not each key. */
const TYPING_MS = 1_200;

/** The node editor for one task type (WF-007): a canvas of steps, and a panel for the selected one. */
export function WorkflowEditor() {
  const { workspaceId, ws } = useWorkspace();
  const { key: routeKey } = useParams({ strict: false }) as { key: string };
  const isNew = routeKey === "new";
  // ?run=<task id>: debugging a past task, with its brief and outputs as the editor's data (MVP item 22).
  const { run: debugRun } = useSearch({ strict: false }) as { run?: string };
  const navigate = useNavigate();
  const qc = useQueryClient();
  const targets = useQuery({
    queryKey: ["call-targets"],
    queryFn: api.callTargets,
  });
  // Variables, for the chips under templates and code. Only editors can read them; others see none.
  const variables = useQuery({
    queryKey: ["variables", workspaceId],
    queryFn: () => api.variables(workspaceId),
    retry: false,
  });
  const varKeys = useMemo(() => (variables.data ?? []).filter((v) => !v.secret).map((v) => v.key).filter((k, i, all) => all.indexOf(k) === i), [variables.data]);
  const connections = useQuery({
    queryKey: ["connections"],
    queryFn: api.connections,
  });
  const canConnect = useCan("connection:manage");
  // Connecting an app from the editor: the catalogue window, then straight to the new app's tools.
  const [browsing, setBrowsing] = useState(false);
  const [openApp, setOpenApp] = useState<ConnectionDto | null>(null);
  const openedApp = useCallback(() => setOpenApp(null), []);
  const [appError, setAppError] = useState<unknown>(null);
  const [h, setH] = useState<History | null>(null);
  const [selected, setSelected] = useState<Selection>(null);
  // Several steps chosen with Ctrl+drag or Ctrl+click, to act on together.
  const [picked, setPicked] = useState<string[]>([]);
  const [shortcuts, setShortcuts] = useState(false);
  // What the copy, paste and duplicate keys act on, kept current each render for the window's key handlers.
  const keys = useRef<{ selected: string | null; picked: string[]; copy: (k: string[]) => string; paste: (text: string) => void; duplicate: (k: string) => void; duplicateMany: (k: string[]) => void; deleteMany: (k: string[]) => void; clearPick: () => void; pickAll: () => void }>({
    selected: null,
    picked: [],
    duplicateMany: () => undefined,
    deleteMany: () => undefined,
    clearPick: () => undefined,
    pickAll: () => undefined,
    copy: () => "",
    paste: () => undefined,
    duplicate: () => undefined,
  });
  const [reveal, setReveal] = useState<{ key: string; n: number } | null>(null);
  // Full screen hides the app and workspace chrome, so the canvas gets the whole window.
  const [full, setFull] = useState(false);
  useScrollLock(full);
  useEffect(() => {
    if (!full) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.getElementById("add-step-menu") && !dialogOpen())
        setFull(false);
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [full]);

  const source = ws.data?.taskTypes.find((t) => t.key === routeKey);
  // Unsaved changes are kept while you look elsewhere, and come back with the editor. They are kept
  // against the version they started from: if someone saved a newer one meanwhile, they are dropped.
  const [unsaved, setUnsaved, clearUnsaved] = useKept<{
    base: string;
    draft: Draft;
  } | null>(`workflow:unsaved:${workspaceId}:${routeKey}`, null);
  const [restored, setRestored] = useState(false);
  // Start (or restart) the draft when the task type changes.
  useEffect(() => {
    if (!ws.data || h?.for === routeKey) return;
    if (!isNew && !source) return;
    const fresh = isNew
      ? newDraft(
          ws.data.roles,
          ws.data.taskTypes.map((t) => t.key),
        )
      : draftFrom(editorSource(source!));
    const saved = isNew ? "" : JSON.stringify(fresh);
    const back = unsaved && unsaved.base === saved ? unsaved.draft : null;
    setH({
      for: routeKey,
      draft: back ?? fresh,
      saved,
      past: back ? [fresh] : [],
      future: [],
    });
    setRestored(!!back && JSON.stringify(back) !== saved);
    setSelected(null);
  }, [ws.data, routeKey, isNew, source, h?.for, unsaved]);

  const draft = h?.draft;
  const dirty = !!h && JSON.stringify(h.draft) !== h.saved;
  useEffect(() => {
    if (!h || h.for !== routeKey) return;
    const t = setTimeout(() => {
      if (dirty) setUnsaved({ base: h.saved, draft: h.draft });
      else clearUnsaved();
    }, 300);
    return () => clearTimeout(t);
  }, [h, dirty, routeKey, setUnsaved, clearUnsaved]);
  const discard = () => {
    setH((cur) =>
      cur
        ? {
            ...cur,
            draft: JSON.parse(cur.saved || "null") ?? cur.draft,
            past: [...cur.past, cur.draft],
            future: [],
          }
        : cur,
    );
    setRestored(false);
  };

  const apply = useCallback((fn: (d: Draft) => Draft, record = true, group?: string) => {
    setH((cur) => {
      if (!cur) return cur;
      const now = Date.now();
      const joins = !!group && cur.last?.group === group && now - cur.last.at < TYPING_MS;
      return {
        ...cur,
        draft: fn(cur.draft),
        ...(record && !joins
          ? { past: [...cur.past.slice(-60), cur.draft], future: [] }
          : record
            ? { future: [] }
            : {}),
        ...(record ? { last: group ? { group, at: now } : undefined } : {}),
      };
    });
  }, []);
  const checkpoint = useCallback(
    () =>
      setH((cur) =>
        cur
          ? { ...cur, past: [...cur.past.slice(-60), cur.draft], future: [] }
          : cur,
      ),
    [],
  );
  const undo = useCallback(
    () =>
      setH((cur) =>
        cur && cur.past.length
          ? {
              ...cur,
              draft: cur.past.at(-1)!,
              past: cur.past.slice(0, -1),
              future: [cur.draft, ...cur.future],
            }
          : cur,
      ),
    [],
  );
  const redo = useCallback(
    () =>
      setH((cur) =>
        cur && cur.future.length
          ? {
              ...cur,
              draft: cur.future[0]!,
              past: [...cur.past, cur.draft],
              future: cur.future.slice(1),
            }
          : cur,
      ),
    [],
  );

  // Ctrl+Z and Ctrl+Shift+Z, except while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.tagName === "INPUT" ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          t.isContentEditable)
      )
        return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if (dialogOpen()) {
        return;
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        window.dispatchEvent(new Event("workflow:find"));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d" && keys.current.picked.length > 1) {
        e.preventDefault();
        keys.current.duplicateMany(keys.current.picked);
      } else if ((e.key === "Delete" || e.key === "Backspace") && keys.current.picked.length > 1) {
        e.preventDefault();
        keys.current.deleteMany(keys.current.picked);
      } else if (e.key === "Escape" && keys.current.picked.length) {
        keys.current.clearPick();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && t?.closest?.("[aria-label='Workflow canvas']")) {
        e.preventDefault();
        keys.current.pickAll();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d" && keys.current.selected) {
        e.preventDefault();
        keys.current.duplicate(keys.current.selected);
      } else if (e.key === "?" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setShortcuts(true);
      }
    };
    // Copy and paste use the browser's own events: no permission prompt, and text selected on the page still copies.
    const onCopy = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const chosen = keys.current.picked.length > 1 ? keys.current.picked : keys.current.selected ? [keys.current.selected] : [];
      if (dialogOpen() || !chosen.length || window.getSelection()?.toString()) return;
      e.clipboardData?.setData("text/plain", keys.current.copy(chosen));
      e.preventDefault();
    };
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const text = e.clipboardData?.getData("text/plain") ?? "";
      if (dialogOpen() || !text.includes('"steps@1"')) return;
      e.preventDefault();
      keys.current.paste(text);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("copy", onCopy);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("paste", onPaste);
    };
  }, [undo, redo]);

  // Leaving with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const body = draft
    ? {
        key: draft.key,
        name: draft.name,
        description: draft.description,
        inputFields: draft.inputFields,
        workflow: draft.workflow,
      }
    : null;
  const issues = useMemo(() => {
    if (!body) return [];
    const parsed = taskTypeTemplateSchema.safeParse({
      ...body,
      description: body.description ?? "",
    });
    if (parsed.success) return [];
    return [
      ...new Set(
        parsed.error.issues.map((i) =>
          plainIssue(i.path, i.message, body.workflow.steps),
        ),
      ),
    ].slice(0, 6);
  }, [body]);

  // Start the editor again from what the server holds for a task type: its draft, else the published version.
  const reload = (next: Awaited<ReturnType<typeof api.saveDraft>>, key: string) => {
    qc.setQueryData(["workspace", workspaceId], next);
    void qc.invalidateQueries({ queryKey: ["call-targets"] });
    void qc.invalidateQueries({ queryKey: ["task-type-versions", workspaceId] });
    const tt = next.taskTypes.find((t) => t.key === key);
    if (tt) {
      const fresh = draftFrom(editorSource(tt));
      setH((cur) => ({
        for: tt.key,
        draft: fresh,
        saved: JSON.stringify(fresh),
        past: cur && cur.for === tt.key ? cur.past : [],
        future: [],
      }));
    }
    if (key !== routeKey)
      void navigate({
        to: `/workspaces/${workspaceId}/workflows/${key}`,
        replace: true,
      });
  };
  // A new task type is created as version 1. After that, Save keeps a draft and Publish makes it live (MVP item 23).
  const save = useMutation({
    mutationFn: () =>
      isNew
        ? api.createTaskType(workspaceId, body!)
        : api.saveDraft(workspaceId, routeKey, body!),
    onSuccess: (next) => reload(next, isNew ? body!.key : routeKey),
  });
  const [note, setNote] = useState("");
  const publish = useMutation({
    mutationFn: async () => {
      if (dirty) await api.saveDraft(workspaceId, routeKey, body!);
      return api.publishTaskType(workspaceId, routeKey, note.trim());
    },
    onSuccess: (next) => {
      setNote("");
      reload(next, body!.key);
    },
  });
  const dropDraft = useMutation({
    mutationFn: () => api.discardDraft(workspaceId, routeKey),
    onSuccess: (next) => reload(next, routeKey),
  });
  // Offered as an MCP tool (MVP item 33).
  const offer = useMutation({
    mutationFn: (on: boolean) => api.offerAsTool(workspaceId, routeKey, on),
    onSuccess: (next) => qc.setQueryData(["workspace", workspaceId], next),
  });
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [evalsOpen, setEvalsOpen] = useState(false);
  // Sample data: the debugged task's, else the latest task's (MVP items 18 and 22).
  const sample = useQuery({
    queryKey: ["editor-sample", workspaceId, routeKey, debugRun ?? null],
    queryFn: () => api.codeSample(workspaceId, routeKey, debugRun),
    enabled: !isNew && !!source,
  });
  const [testing, setTesting] = useState<{ until: string | null } | null>(null);
  const [drafting, setDrafting] = useState(false);
  const pin = (key: string, output: string | null) => apply((d) => withPin(d, key, output), true, `pin:${key}`);
  const pinAll = () =>
    apply((d) =>
      d.workflow.steps.reduce(
        (acc, s) => (PINNABLE_KINDS.has(s.kind) && sample.data?.steps[s.key] !== undefined ? withPin(acc, s.key, sample.data.steps[s.key]!) : acc),
        d,
      ),
    );
  // A test runs the stored draft: changes on screen are saved first.
  const beforeTest = async () => {
    if (dirty) await save.mutateAsync();
  };
  // Ctrl+S saves the draft (or creates a new task type), also while typing in a field.
  const canSave = dirty && issues.length === 0 && !save.isPending;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s" || e.shiftKey || e.altKey) return;
      e.preventDefault();
      if (canSave) save.mutate();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canSave, save]);
  const remove = useMutation({
    mutationFn: () => api.deleteTaskType(workspaceId, routeKey),
    onSuccess: (next) => {
      qc.setQueryData(["workspace", workspaceId], next);
      setH((cur) => (cur ? { ...cur, saved: JSON.stringify(cur.draft) } : cur));
      void navigate({ to: `/workspaces/${workspaceId}/workflows` });
    },
  });

  // Write tools that would stop every run to ask a person, or that a rule never allows.
  const writeChecks = useWriteToolChecks(ws.data, draft);

  if (!ws.data) return null;
  if (!isNew && !source && !h) {
    return (
      <main className="px-4 py-5 md:px-8">
        <ErrorNote error={new Error("This task type does not exist.")} />
      </main>
    );
  }
  if (!draft) return null;
  const w = ws.data;
  const roleOf = (key: string) => w.roles.find((r) => r.key === key);

  const describe = (s: Step): string => {
    if (s.kind === "approval") return "Asks a person";
    if (s.kind === "branch")
      return `${s.mode === "all" ? "Every" : "First"} match of ${s.cases.length} case${s.cases.length === 1 ? "" : "s"}`;
    if (s.kind === "merge")
      return s.mode === "first"
        ? "Whichever branch ran"
        : s.mode === "concat"
          ? "All inputs, joined"
          : s.mode === "key"
            ? `Records matched on ${s.field || "a field"}`
            : s.mode === "position"
              ? "Records matched by position"
              : "All inputs as JSON";
    if (s.kind === "text") return "Writes text, no model";
    if (s.kind === "code") return "JavaScript, no model";
    if (s.kind === "image") return `${s.ops.length} edit${s.ops.length === 1 ? "" : "s"}${s.from ? (s.each ? ", every image" : "") : " on a blank card"}, no model`;
    if (s.kind === "respond") return "Webhook response " + s.status;
    if (s.kind === "store") return s.operation + " · " + s.table;
    if (s.kind === "ask") return `Asks ${s.via === "channel" ? "a channel" : s.to.trim() || "someone"}, ${s.reply === "choice" ? s.choices.join(" or ") : s.reply === "form" ? "fields" : "in words"}`;
    if (s.kind === "wait") return s.waitFor.mode === "duration" ? "Wait " + s.waitFor.seconds + " seconds" : s.waitFor.mode === "time" ? s.waitFor.at + " " + s.waitFor.timeZone : "Wait for a webhook";
    if (s.kind === "media") return `${MEDIA_LABEL[s.action.do]}, no model`;
    if (s.kind === "stop")
      return s.outcome === "succeed"
        ? "Ends the task: done"
        : "Ends the task: failed";
    if (s.kind === "classify")
      return `${roleOf(s.role)?.name ?? "Choose a role"} picks a category`;
    if (s.kind === "workspace") {
      const self = s.workspace === "self" || s.workspace === w.id;
      const t = targets.data?.find(
        (x) => x.workspaceId === (self ? w.id : s.workspace),
      );
      const tt =
        self && s.taskType === draft.key
          ? { name: "itself" }
          : t?.taskTypes.find((x) => x.key === s.taskType);
      if (!s.taskType) return "Choose what to run";
      return `${self ? "" : `${t?.workspaceName ?? "Another workspace"} › `}${tt?.name ?? s.taskType}${s.until ? ` to ${s.until}` : ""}`;
    }
    return roleOf(s.role)?.name ?? "Choose a role";
  };
  const warnings = new Map<string, string>();
  for (const s of draft.workflow.steps) {
    if (s.disabled) continue;
    if (
      s.kind === "role" ||
      s.kind === "tool" ||
      s.kind === "lookup" ||
      s.kind === "classify" ||
      s.kind === "assistant" ||
      s.kind === "vectors" ||
      s.kind === "agent" ||
      s.kind === "automation"
    ) {
      const r = roleOf(s.role);
      const pick: Record<string, string> = {
        "model@1": "model",
        "tool@1": "tool",
        "agent@1": "agent",
        "workflow@1": "workflow",
        "knowledge@1": "source",
      };
      if (!r) warnings.set(s.key, "choose a role");
      else if ((!r.connectionId || !r.model) && !s.optional)
        warnings.set(s.key, `${r.name} has no ${pick[r.port] ?? "node"} yet`);
      else {
        const check = writeChecks.get(s.key);
        if (check) warnings.set(s.key, check.effect === "deny" ? "a rule never lets this tool run" : "changes things outside: every run waits for a person");
      }
    } else if (s.kind === "workspace" && !s.taskType)
      warnings.set(s.key, "choose what to run");
    else if (
      s.kind === "workspace" &&
      (s.workspace === "self" || s.workspace === w.id) &&
      s.taskType === draft.key &&
      !s.until
    ) {
      warnings.set(s.key, "it runs itself with no place to stop");
    } else if (s.kind === "workspace" && s.taskType && (s.workspace === "self" || s.workspace === w.id) && !s.until) {
      // Two workflows that call each other run each other until the depth limit.
      const back = callsBack(w.taskTypes, s.taskType, draft.key);
      if (back) warnings.set(s.key, `${back} calls this workflow back, so they would run each other`);
    }
    // Repeats that multiply: this step's runs times what the called workflow repeats inside.
    if (s.kind === "workspace" && s.taskType && s.repeat && (s.workspace === "self" || s.workspace === w.id)) {
      const runs = s.repeat.mode === "times" ? s.repeat.count : s.repeat.max;
      const inner = w.taskTypes.find((t) => t.key === s.taskType)?.workflow.steps.reduce((most, x) => Math.max(most, x.kind === "workspace" && x.repeat ? (x.repeat.mode === "times" ? x.repeat.count : x.repeat.max) : 1), 1) ?? 1;
      if (runs * inner > 100 && !warnings.has(s.key)) warnings.set(s.key, `could start ${runs * inner} sub-tasks; a task stops at 100`);
    }
  }

  const add = (kind: StepKind | "http") => {
    const after = selected?.type === "step" ? selected.key : null;
    const step = makeStep(kind === "http" ? "tool" : kind, draft.workflow, w.roles, after);
    if (kind === "http" && step.kind === "tool") {
      step.key = uniqueKey(draft.workflow, "request");
      step.role = w.roles.find(r => r.port === "tool@1" && r.model === "request" && apps.some(c => c.id === r.connectionId && c.moduleId === "ubyss/http-api"))?.key ?? "";
      step.args = { method: "GET", path: "" };
      step.http = { method: "GET", encoding: "json", response: "json", pages: 1, pageKey: "page", batchSize: 0, pauseMs: 0 };
    }
    const anchor = after ? draft.workflow.layout[after] : null;
    // Right of the step it follows, or under everything; moved down until it overlaps nothing.
    const start = anchor
      ? { x: anchor.x + NODE_W + 60, y: anchor.y }
      : {
          x: (draft.workflow.layout._brief?.x ?? 40) + NODE_W + 60,
          y: bottomOf(draft) + 40,
        };
    const pos = freeSpot(draft, start.x, start.y, NODE_W, nodeHeight(step));
    apply((d) =>
      moveNode(
        {
          ...d,
          workflow: { ...d.workflow, steps: [...d.workflow.steps, step] },
        },
        step.key,
        pos,
      ),
    );
    setSelected({ type: "step", key: step.key });
    setReveal((r) => ({ key: step.key, n: (r?.n ?? 0) + 1 }));
  };
  /** A step that calls one tool of a connected app: a role filled by that app and tool, made once and reused. */
  const addApp = async (app: ConnectionDto, tool: ToolInfo) => {
    setAppError(null);
    try {
      let role = w.roles.find(
        (r) =>
          r.port === "tool@1" &&
          r.connectionId === app.id &&
          r.model === tool.name,
      );
      if (!role) {
        const made = await api.createRole(w.id, {
          name: `${app.name}: ${toolLabel(tool.name)}`.slice(0, 80),
          port: "tool@1",
          description: tool.description?.slice(0, 300) ?? "",
        });
        const fresh = made.roles.find(
          (r) => !w.roles.some((o) => o.key === r.key),
        )!;
        const filled = await api.assignRole(w.id, fresh.key, {
          connectionId: app.id,
          model: tool.name,
        });
        qc.setQueryData(["workspace", w.id], filled);
        role = filled.roles.find((r) => r.key === fresh.key)!;
      }
      const after = selected?.type === "step" ? selected.key : null;
      const base = makeStep("tool", draft.workflow, w.roles, after);
      if (base.kind !== "tool") return;
      const from = after
        ? `{{steps.${after}.output}}`
        : `{{input.${draft.inputFields[0]?.key ?? "request"}}}`;
      const schema = (tool.inputSchema ?? {}) as {
        properties?: Record<string, { type?: string }>;
        required?: string[];
      };
      const props = Object.entries(schema.properties ?? {});
      const required = new Set(schema.required ?? []);
      // The first text input takes what came before; the rest start empty, required ones first.
      const firstText =
        props.find(
          ([k, v]) => required.has(k) && (v.type === "string" || !v.type),
        )?.[0] ?? props.find(([, v]) => v.type === "string")?.[0];
      const args: Record<string, string> = {};
      for (const [k] of [...props]
        .sort(([a], [b]) => Number(required.has(b)) - Number(required.has(a)))
        .slice(0, 12))
        args[k] = k === firstText ? from : "";
      const slug =
        tool.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "")
          .replace(/^(\d)/, "t$1") || "tool";
      const step = {
        ...base,
        key: uniqueKey(draft.workflow, slug.slice(0, 32)),
        role: role.key,
        args,
      };
      const anchor = after ? draft.workflow.layout[after] : null;
      const start = anchor
        ? { x: anchor.x + NODE_W + 60, y: anchor.y }
        : {
            x: (draft.workflow.layout._brief?.x ?? 40) + NODE_W + 60,
            y: bottomOf(draft) + 40,
          };
      const pos = freeSpot(draft, start.x, start.y, NODE_W, nodeHeight(step));
      apply((d) =>
        moveNode(
          {
            ...d,
            workflow: { ...d.workflow, steps: [...d.workflow.steps, step] },
          },
          step.key,
          pos,
        ),
      );
      setSelected({ type: "step", key: step.key });
      setReveal((r) => ({ key: step.key, n: (r?.n ?? 0) + 1 }));
    } catch (err) {
      setAppError(err);
    }
  };
  const apps = (connections.data ?? []).filter(
    (c) =>
      c.ports.includes("tool@1") &&
      c.statusDetail !== "Disabled by the kill switch.",
  );
  const addNote = () => {
    const id = `n${Date.now().toString(36)}`;
    const pos = freeSpot(
      draft,
      draft.workflow.layout._brief?.x ?? 40,
      bottomOf(draft) + 40,
      NOTE_W,
      120,
    );
    apply((d) => setNotes(d, (ns) => [...ns, { id, ...pos, text: "" }]));
  };
  // The assistant's draft opens as this new task type's unsaved draft; roles it adds are created first (MVP item 26).
  const openAssistantDraft = async (file: TaskTypeFile) => {
    let latest = w;
    for (const r of file.roles) {
      if (latest.roles.some((x) => x.key === r.key)) continue;
      try {
        latest = await api.createRole(workspaceId, { key: r.key, name: r.name, description: r.description, instructions: r.instructions, port: r.port });
      } catch (e) {
        return setAppError(e);
      }
    }
    qc.setQueryData(["workspace", workspaceId], latest);
    const taken = new Set(latest.taskTypes.map((t) => t.key));
    let key = file.taskType.key;
    for (let n = 2; taken.has(key); n++) key = `${file.taskType.key}-${n}`;
    apply(() => draftFrom({ ...file.taskType, key, description: file.taskType.description ?? "" } as unknown as TaskTypeDto));
  };
  // A frame around a group of steps, below the graph (MVP item 25).
  const addGroup = () => {
    const id = `g${Date.now().toString(36)}`;
    const pos = freeSpot(draft, draft.workflow.layout._brief?.x ?? 40, bottomOf(draft) + 40, 480, 320);
    apply((d) => setNotes(d, (ns) => [...ns, { id, ...pos, text: "Group", kind: "group", w: 480, h: 320 }]));
  };
  // Copy and paste steps as JSON (MVP item 24). Pasted keys that are taken get a number.
  const copyKeys = (keys: string[]) => {
    if (!keys.length) return;
    void navigator.clipboard?.writeText(copySteps(draft, keys)).catch((e) => setAppError(e));
  };
  const pasteText = (text: string) => {
    const after = selected?.type === "step" ? selected.key : null;
    const out = pasteSteps(draft, text, after);
    if ("error" in out) return setAppError(new Error(out.error));
    apply(() => out.draft);
    setSelected({ type: "step", key: out.keys[0]! });
    setReveal((r) => ({ key: out.keys[0]!, n: (r?.n ?? 0) + 1 }));
  };
  const pasteFromClipboard = () => {
    void navigator.clipboard
      ?.readText()
      .then(pasteText)
      .catch(() => setAppError(new Error("This browser did not allow reading the clipboard. Press Ctrl+V on the canvas instead")));
  };
  const duplicate = (key: string) => {
    const out = pasteSteps(draft, copySteps(draft, [key]), key);
    if ("error" in out) return;
    apply(() => out.draft);
    setSelected({ type: "step", key: out.keys[0]! });
  };
  // Acting on several steps at once (Ctrl+drag or Ctrl+click on the canvas).
  const boundsOf = (ks: string[]) => {
    const boxes = ks.map((k) => {
      const p = draft.workflow.layout[k] ?? { x: 0, y: 0 };
      const s = draft.workflow.steps.find((x) => x.key === k);
      return { x: p.x, y: p.y, r: p.x + NODE_W, b: p.y + (s ? nodeHeight(s) : NODE_H) };
    });
    const x = Math.min(...boxes.map((b) => b.x));
    const y = Math.min(...boxes.map((b) => b.y));
    return { x, y, w: Math.max(...boxes.map((b) => b.r)) - x, h: Math.max(...boxes.map((b) => b.b)) - y };
  };
  const duplicateMany = (ks: string[]) => {
    if (!ks.length) return;
    const out = pasteSteps(draft, copySteps(draft, ks), null, { x: 0, y: boundsOf(ks).h + 60 });
    if ("error" in out) return setAppError(new Error(out.error));
    apply(() => out.draft);
    setPicked(out.keys);
    setSelected(null);
  };
  const frameMany = (ks: string[]) => {
    if (!ks.length) return;
    const b = boundsOf(ks);
    const id = `g${Date.now().toString(36)}`;
    apply((d) => setNotes(d, (ns) => [...ns, { id, x: Math.round(b.x - 32), y: Math.round(b.y - 56), text: "Group", kind: "group", w: Math.round(b.w + 64), h: Math.round(b.h + 88) }]));
  };
  const deleteMany = (ks: string[]) => {
    if (!ks.length) return;
    if (ks.length >= draft.workflow.steps.length) return setAppError(new Error("A workflow keeps at least one step"));
    void confirmAction({
      title: `Delete ${ks.length} steps?`,
      body: "Connectors to and from them are removed too. Undo brings them back.",
      confirm: `Delete ${ks.length} steps`,
      danger: true,
    }).then((ok) => {
      if (!ok) return;
      apply((d) => ks.reduce((acc, k) => removeStep(acc, k), d));
      setPicked([]);
      setSelected(null);
    });
  };
  const pickAll = () => {
    setPicked(draft.workflow.steps.map((s) => s.key));
    setSelected(null);
  };
  /** What can be done to several steps at once: the bar under the canvas and the right-click menu. Delete goes last. */
  const pickedItems = (ks: string[]): MenuItem[] => [
    { label: "Copy", hint: "Ctrl C", onSelect: () => copyKeys(ks) },
    { label: "Duplicate", hint: "Ctrl D", onSelect: () => duplicateMany(ks) },
    { label: "Frame", onSelect: () => frameMany(ks) },
    { label: "Delete…", hint: "Del", danger: true, divider: true, onSelect: () => deleteMany(ks) },
  ];
  keys.current = {
    selected: selected?.type === "step" ? selected.key : null,
    picked,
    copy: (k) => copySteps(draft, k),
    paste: pasteText,
    duplicate,
    duplicateMany,
    deleteMany,
    clearPick: () => setPicked([]),
    pickAll,
  };
  const deleteStep = (key: string) => {
    if (draft.workflow.steps.length === 1) return;
    apply((d) => removeStep(d, key));
    setSelected(null);
  };
  /** The node's right-click menu. Each item is also in the step's settings on the right. */
  const nodeMenu = (key: string): { title: string; items: MenuItem[] } => {
    const s = draft.workflow.steps.find((x) => x.key === key);
    if (!s) return { title: "", items: [] };
    if (picked.length > 1 && picked.includes(key)) return { title: `${picked.length} steps`, items: pickedItems(picked) };
    return {
      title: titleOf(s),
      items: [
        {
          label: "Open settings",
          onSelect: () => setSelected({ type: "step", key }),
          hint: "Enter",
        },
        ...(s.kind === "stop"
          ? []
          : [
              s.loop
                ? {
                    label: "Edit the loop",
                    onSelect: () => setSelected({ type: "loop", key }),
                  }
                : {
                    label: "Repeat until…",
                    onSelect: () => {
                      apply((d) => setLoop(d, key, newLoop(key)));
                      setSelected({ type: "loop", key });
                    },
                  },
            ]),
        {
          label: s.disabled ? "Turn on" : "Turn off",
          description: s.disabled
            ? undefined
            : "Skips it and passes its input on",
          onSelect: () => {
            const { disabled: _d, ...rest } = s;
            apply((d) =>
              replaceStep(
                d,
                key,
                s.disabled
                  ? (rest as Step)
                  : ({ ...rest, disabled: true } as Step),
              ),
            );
          },
          divider: true,
        },
        {
          label: "Copy step",
          onSelect: () => copyKeys([key]),
          hint: "Ctrl C",
          divider: true,
        },
        {
          label: "Duplicate step",
          onSelect: () => duplicate(key),
          hint: "Ctrl D",
        },
        {
          label: "Delete step",
          onSelect: () => deleteStep(key),
          danger: true,
          divider: true,
          disabled: draft.workflow.steps.length === 1,
          hint: "Del",
        },
      ],
    };
  };
  const step =
    selected?.type === "step"
      ? draft.workflow.steps.find((s) => s.key === selected.key)
      : undefined;
  const edge =
    selected?.type === "edge"
      ? edgesOf(draft.workflow).find(
          (e) => e.from === selected.from && e.to === selected.to,
        )
      : undefined;
  const looping =
    selected?.type === "loop"
      ? draft.workflow.steps.find((s) => s.key === selected.key && s.loop)
      : undefined;
  const canDelete = !isNew && w.taskTypes.length > 1;

  return (
    <EditorVars.Provider value={varKeys}>
    <main
      data-scroll-lock-allow={full ? "" : undefined}
      className={
        full
          ? "fixed inset-x-0 bottom-0 top-[var(--bar-h)] z-40 flex flex-col overflow-y-auto overscroll-contain bg-bg lg:overflow-hidden"
          : "flex flex-1 flex-col lg:min-h-0"
      }
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2 md:px-8">
        <Link
          to={`/workspaces/${w.id}/workflows`}
          className="text-[13px] text-muted no-underline hover:text-ink"
        >
          ← Workflows
        </Link>
        <h2 className="m-0 text-[15px] font-medium">
          {draft.name || "Untitled"}
        </h2>
        {dirty ? (
          <span className="flex items-center gap-2 text-[13px] text-warn-ink">
            {restored ? "Your unsaved changes are back" : "Not saved"}
            {restored && h?.saved ? (
              <button
                type="button"
                onClick={discard}
                className="text-muted underline-offset-2 hover:text-ink-2 hover:underline"
              >
                Discard them
              </button>
            ) : null}
          </span>
        ) : source?.draft ? (
          <span className="text-[13px] text-muted" title={new Date(source.draft.savedAt).toLocaleString()}>
            Draft saved {ago(source.draft.savedAt)} · <span className="font-mono text-xs">v{source.version}</span> live
          </span>
        ) : source ? (
          <span className="text-[13px] text-muted">
            Published · <span className="font-mono text-xs">v{source.version}</span>
          </span>
        ) : null}
        <span className="flex-1" />
        <AddMenu
          onAdd={add}
          onNote={addNote}
          onGroup={addGroup}
          onPaste={pasteFromClipboard}
          after={
            selected?.type === "step"
              ? titleOf(
                  draft.workflow.steps.find((s) => s.key === selected.key) ??
                    draft.workflow.steps[0]!,
                )
              : null
          }
          apps={apps}
          onAddApp={(a, t) => void addApp(a, t)}
          {...(canConnect ? { onBrowseApps: () => setBrowsing(true) } : {})}
          openApp={openApp}
          onOpenedApp={openedApp}
        />
        {issues.length ? (
          <HoverCard
            align="end"
            width={320}
            card={
              <div className="flex flex-col gap-2">
                <span className="text-warn-ink">Fix before saving</span>
                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-ink">
                  {issues.map((i) => (
                    <li key={i}>{i}</li>
                  ))}
                </ul>
                <span className="text-xs text-muted">
                  Click to jump to a step
                </span>
              </div>
            }
          >
            <MenuButton
              label={`${issues.length} to fix before saving`}
              title="Fix before saving"
              width={320}
              items={issues.map((i) => {
                const target = draft.workflow.steps.find((st) =>
                  i.startsWith(`${titleOf(st)}:`),
                );
                return {
                  label: i,
                  onSelect: () =>
                    setSelected(
                      target
                        ? { type: "step", key: target.key }
                        : { type: "brief" },
                    ),
                };
              })}
              className="press flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-warn-ink transition-colors hover:bg-raised"
            >
              <Icons.WarnIcon size={16} />
              <span className="font-mono text-xs">{issues.length}</span>{" "}
              <span className="max-sm:hidden">to fix</span>
            </MenuButton>
          </HoverCard>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          onClick={undo}
          disabled={!h!.past.length}
          aria-keyshortcuts="Control+Z"
        >
          Undo
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={redo}
          disabled={!h!.future.length}
          aria-keyshortcuts="Control+Shift+Z"
        >
          Redo
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={full}
          onClick={() => setFull((f) => !f)}
        >
          {full ? "Exit full screen" : "Full screen"}
        </Button>
        {!isNew ? (
          <Button size="sm" variant="ghost" disabled={issues.length > 0} onClick={() => setTesting({ until: null })}>
            Test
          </Button>
        ) : null}
        {!isNew ? (
          <Button size="sm" variant="ghost" onClick={() => setVersionsOpen(true)}>
            Versions
          </Button>
        ) : null}
        {!isNew && source ? (
          <Button size="sm" variant="ghost" onClick={() => setEvalsOpen(true)}>
            Evaluate
          </Button>
        ) : null}
        {isNew ? (
          <Button size="sm" variant="ghost" onClick={() => setDrafting(true)}>
            Draft from a description
          </Button>
        ) : null}
        {isNew ? (
          <Button
            variant="primary"
            size="sm"
            disabled={!dirty || issues.length > 0 || save.isPending}
            onClick={() => save.mutate()}
          >
            {save.isPending ? "Creating…" : "Create task type"}
          </Button>
        ) : (
          <>
            <Button
              size="sm"
              disabled={!dirty || issues.length > 0 || save.isPending}
              onClick={() => save.mutate()}
              aria-keyshortcuts="Control+S"
            >
              {save.isPending ? "Saving…" : "Save draft"}
            </Button>
            {(dirty || source?.draft) && issues.length === 0 ? (
              <PopoverButton
                label="Publish"
                width={300}
                className="press inline-flex h-8 items-center rounded-lg bg-accent px-3 text-[13px] font-medium text-on-accent transition-colors hover:bg-accent-hover"
                card={
                  <form
                    className="flex flex-col gap-3 p-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      publish.mutate();
                    }}
                  >
                    <label className="flex flex-col gap-1.5 text-[13px] text-ink-2">
                      Note
                      <Input value={note} maxLength={200} placeholder="What changed" onChange={(e) => setNote(e.target.value)} />
                    </label>
                    {source?.draft?.problems.length && !dirty ? (
                      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px] text-ink">
                        {source.draft.problems.slice(0, 4).map((p) => (
                          <li key={p}>{p}</li>
                        ))}
                      </ul>
                    ) : null}
                    <Button type="submit" variant="primary" size="sm" disabled={publish.isPending}>
                      {publish.isPending ? "Publishing…" : `Publish version ${(source?.version ?? 0) + 1}`}
                    </Button>
                    <ErrorNote error={publish.error} />
                  </form>
                }
              >
                Publish
              </PopoverButton>
            ) : null}
          </>
        )}
      </div>
      {save.error || dropDraft.error ? (
        <div className="border-b border-line bg-surface px-4 py-2.5 md:px-8">
          <ErrorNote error={save.error ?? dropDraft.error} />
        </div>
      ) : null}
      {debugRun && sample.data?.from ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-4 py-2 md:px-8">
          <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">
            Data from <span className="text-ink">{sample.data.from.title}</span>
            {sample.data.from.status ? <span className="text-muted"> · {sample.data.from.status}</span> : null}
          </span>
          <Button size="sm" variant="ghost" onClick={pinAll}>
            Pin all outputs
          </Button>
          <Button size="sm" variant="ghost" disabled={issues.length > 0} onClick={() => setTesting({ until: null })}>
            Test with this brief
          </Button>
          <Link to={`/workspaces/${workspaceId}/workflows/${routeKey}`} className="text-[13px] text-muted no-underline hover:text-ink-2">
            Use the latest task
          </Link>
        </div>
      ) : (
        <ErrorNote error={debugRun ? sample.error : null} />
      )}
      {isNew ? (
        <DraftWithAssistant
          open={drafting}
          onClose={() => setDrafting(false)}
          workspaceId={workspaceId}
          onUse={(file) => void openAssistantDraft(file)}
        />
      ) : null}
      {!isNew && source ? (
        <TestWindow
          open={!!testing}
          onClose={() => setTesting(null)}
          workspaceId={workspaceId}
          taskTypeKey={routeKey}
          draft={draft}
          brief={sample.data?.input ?? {}}
          until={testing?.until ?? null}
          beforeStart={beforeTest}
          onPin={pin}
          onFix={(fix) => apply((d) => replaceStep(d, fix.key, fix))}
        />
      ) : null}
      {!isNew && source && evalsOpen ? (
        <EvalsDialog open={evalsOpen} onClose={() => setEvalsOpen(false)} workspaceId={workspaceId} taskTypeId={source.id} fields={source.draft?.inputFields ?? source.inputFields} hasDraft={!!source.draft} />
      ) : null}
      {!isNew && source ? (
        <VersionsDialog
          open={versionsOpen}
          onClose={() => setVersionsOpen(false)}
          workspaceId={workspaceId}
          taskTypeKey={routeKey}
          current={draft}
          canEdit
          onRestored={(next) => reload(next, routeKey)}
        />
      ) : null}

      {/* The canvas and its settings fill what is left of the window, and only the settings column scrolls. */}
      <div className="flex flex-1 flex-col lg:min-h-0 lg:flex-row">
        <div className="relative h-[62vh] min-h-[420px] lg:h-auto lg:flex-1">
          <Canvas
            draft={draft}
            selected={selected}
            onSelect={setSelected}
            onMoveStart={checkpoint}
            onMove={(key, pos) => apply((d) => moveNode(d, key, pos), false)}
            onConnect={(from, to, opts) => {
              apply((d) => connect(d, from, to, opts));
              setSelected({ type: "edge", from, to });
            }}
            onNotes={(fn, record = true) =>
              apply((d) => setNotes(d, fn), record)
            }
            onLoop={(from, to) => {
              const existing = draft.workflow.steps.find(
                (s) => s.key === from,
              )?.loop;
              apply((d) =>
                setLoop(d, from, existing ? { ...existing, to } : newLoop(to)),
              );
              setSelected({ type: "loop", key: from });
            }}
            onDelete={deleteStep}
            nodeMenu={nodeMenu}
            describe={describe}
            warnings={warnings}
            fitKey={`${h!.for}:${full}`}
            reveal={reveal}
            onTidy={() => apply(tidy)}
            onShortcuts={() => setShortcuts(true)}
            onFound={(key) => {
              setSelected({ type: "step", key });
              setReveal((r) => ({ key, n: (r?.n ?? 0) + 1 }));
            }}
            onCopySteps={copyKeys}
            picked={picked}
            onPick={setPicked}
            overlay={picked.length > 1 ? (
            <div
              role="toolbar"
              aria-label={`${picked.length} steps selected`}
              className="flex items-center gap-1 rounded-xl border border-line-strong bg-raised p-1 pl-3 shadow-[0_8px_24px_rgba(0,0,0,.5)]"
            >
              <span className="mr-2 font-mono text-xs tabular-nums text-ink-2">{picked.length} steps</span>
              {pickedItems(picked).map((it) => (
                <button
                  key={it.label}
                  type="button"
                  onClick={it.onSelect}
                  title={it.hint}
                  className={cx(
                    "h-8 rounded-lg px-2.5 text-[13px] transition-colors hover:bg-raised-2",
                    it.danger ? "text-bad" : "text-ink",
                  )}
                >
                  {it.label}
                </button>
              ))}
            </div>
            ) : null}
          />
        </div>
        <EditorSample.Provider value={sample.data ?? null}>
        <aside
          aria-label={
            looping
              ? "Loop settings"
              : edge
                ? "Connector settings"
                : step
                  ? `Settings for ${titleOf(step)}`
                  : "Task type settings"
          }
          className="flex flex-col gap-4 border-t border-line bg-surface p-4 lg:min-h-0 lg:w-[380px] lg:overflow-y-auto lg:overscroll-contain lg:border-t-0 lg:border-l"
        >
          <InspectorTop key={looping ? `loop:${looping.key}` : edge ? `edge:${edge.from}>${edge.to}` : step ? `step:${step.key}` : "type"} />
          {looping ? (
            <LoopPanel
              key={`loop-${looping.key}`}
              draft={draft}
              step={looping}
              onChange={(loop) => {
                apply((d) => setLoop(d, looping.key, loop));
                if (!loop) setSelected({ type: "step", key: looping.key });
              }}
            />
          ) : edge ? (
            <ConnectorPanel
              key={`${edge.from}-${edge.to}`}
              draft={draft}
              edge={edge}
              onChange={(patch) => apply((d) => updateEdge(d, edge, patch))}
              onRemove={() => {
                apply((d) => disconnect(d, edge.from, edge.to));
                setSelected(null);
              }}
            />
          ) : step ? (
            <StepPanel
              key={step.key}
              draft={draft}
              step={step}
              ws={w}
              targets={targets.data ?? []}
              onChange={(next) => apply((d) => replaceStep(d, step.key, next), true, `step:${step.key}`)}
              onRename={(to) => {
                if (draft.workflow.steps.some((s) => s.key === to))
                  return `Another step is already called "${to}".`;
                apply((d) => ({
                  ...d,
                  workflow: {
                    ...renameStep(d.workflow, step.key, to),
                    layout: Object.fromEntries(
                      Object.entries(d.workflow.layout).map(([k, v]) => [
                        k === step.key ? to : k,
                        v,
                      ]),
                    ),
                  },
                }));
                setSelected({ type: "step", key: to });
                return null;
              }}
              onNeeds={(needs) =>
                apply((d) =>
                  setNeeds(
                    d,
                    step.key,
                    needs.filter(
                      (n) =>
                        !wouldCycle(d.workflow, needKey(n), step.key) ||
                        (step.needs ?? []).map(needKey).includes(needKey(n)),
                    ),
                  ),
                )
              }
              onDelete={() => deleteStep(step.key)}
              onSelectEdge={(from, to) =>
                setSelected({ type: "edge", from, to })
              }
              onLoop={(loop) => apply((d) => setLoop(d, step.key, loop))}
              onSelectLoop={() => setSelected({ type: "loop", key: step.key })}
            />
          ) : (
            <>
              <div className="flex flex-col gap-1">
                <h2 className="m-0 flex items-center gap-2 text-[15px] font-semibold">
                  {selected?.type === "brief" ? "Brief" : "Task type"}
                  <Info label="How to build a workflow">
                    Add steps with + Add. Drag from a step's right-hand dot to another step to say it runs after it, or use
                    Runs after in a step's settings. Click a connector's label to make it conditional, a failure path, or to
                    give the next step an instruction.
                  </Info>
                </h2>
              </div>
              <TaskTypePanel draft={draft} ws={ws.data} onChange={(d) => apply(() => d)} />
              {ws.data ? (
                <WorkflowTriggers
                  ws={ws.data}
                  taskTypeId={isNew ? null : (source?.id ?? null)}
                  unsavedFields={JSON.stringify(draft.inputFields) !== JSON.stringify(source?.inputFields ?? draft.inputFields)}
                />
              ) : null}
              {source ? (
                <div className="flex flex-col gap-2 border-t border-line pt-4">
                  <label className="flex items-center gap-2 text-[13px] text-ink">
                    <input
                      type="checkbox"
                      role="switch"
                      className="h-4 w-4"
                      checked={source.mcp}
                      disabled={offer.isPending}
                      onChange={(e) => offer.mutate(e.target.checked)}
                    />
                    Offer as an MCP tool
                    <Info label="About MCP tools">
                      Agents such as Claude Code call this task type as a tool, with its brief fields as the input, and get its result back. They sign in with an access token from Settings and run as its owner, with the same budgets and approvals.
                    </Info>
                  </label>
                  {source.mcp ? (
                    <div className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 truncate rounded-md bg-raised px-2 py-1 font-mono text-xs text-ink-2">{`${window.location.origin}/v1/mcp/${workspaceId}/${source.key}`}</code>
                      <Button size="sm" variant="ghost" onClick={() => void navigator.clipboard?.writeText(`${window.location.origin}/v1/mcp/${workspaceId}/${source.key}`)}>
                        Copy
                      </Button>
                    </div>
                  ) : null}
                  <ErrorNote error={offer.error} />
                </div>
              ) : null}
              {source?.draft ? (
                <div className="flex flex-col gap-1.5 border-t border-line pt-4">
                  <Button
                    variant="danger"
                    size="sm"
                    className="self-start"
                    disabled={dropDraft.isPending}
                    onClick={() => {
                      void confirmAction({
                        title: "Discard the draft?",
                        body: `Changes saved since version ${source.version} are lost. The published version stays.`,
                        confirm: "Discard draft",
                        danger: true,
                      }).then((ok) => ok && dropDraft.mutate());
                    }}
                  >
                    Discard draft…
                  </Button>
                </div>
              ) : null}
              {canDelete ? (
                <div className="flex flex-col gap-1.5 border-t border-line pt-4">
                  <Button
                    variant="danger"
                    size="sm"
                    className="self-start"
                    disabled={remove.isPending}
                    onClick={() => {
                      void confirmAction({
                        title: `Delete ${draft.name}?`,
                        body: "New tasks can no longer use this workflow. Past tasks stay in the history.",
                        confirm: "Delete workflow",
                        danger: true,
                      }).then((ok) => ok && remove.mutate());
                    }}
                  >
                    Delete task type
                  </Button>
                  <ErrorNote error={remove.error} />
                </div>
              ) : null}
            </>
          )}
          {step && !isNew ? <StepData key={`data:${step.key}`} stepKey={step.key} /> : null}
          {step && !isNew ? (
            <StepTesting
              key={step.key}
              stepKey={step.key}
              pinnable={PINNABLE_KINDS.has(step.kind)}
              pin={draft.workflow.pins?.[step.key]}
              sample={sample.data?.steps[step.key]}
              sampleFrom={sample.data?.from?.title ?? null}
              onPin={pin}
              onTest={() => setTesting({ until: step.key })}
              canTest={issues.length === 0}
              failed={sample.data?.failed?.stepKey === step.key && sample.data.from ? { workspaceId, runId: sample.data.from.runId, error: sample.data.failed.error } : undefined}
              onFix={(fix) => apply((d) => replaceStep(d, fix.key, fix))}
            />
          ) : null}
          {step ? (
            <p className="m-0 text-xs text-muted">Changes apply to new tasks once published</p>
          ) : null}
        </aside>
        </EditorSample.Provider>
      </div>
      <Modal open={shortcuts} onClose={() => setShortcuts(false)} label="Keyboard shortcuts" width={440}>
        <div className="flex items-center gap-2 border-b border-line px-5 py-4">
          <h2 className="m-0 mr-auto text-[15px] font-medium">Keyboard shortcuts</h2>
          <Button size="sm" variant="ghost" onClick={() => setShortcuts(false)}>
            Close
          </Button>
        </div>
        <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-6 gap-y-2 px-5 py-4 text-[13px]">
          {SHORTCUTS.map(([what, keys]) => (
            <div key={what} className="contents">
              <dt className="text-ink-2">{what}</dt>
              <dd className="m-0 flex justify-end gap-1">
                {keys.map((k) => (
                  <kbd key={k} className="rounded-[5px] border border-line-strong bg-raised px-1.5 font-mono text-[11px] leading-5 text-ink">
                    {k}
                  </kbd>
                ))}
              </dd>
            </div>
          ))}
        </dl>
      </Modal>
      {appError ? (
        <div className="fixed right-4 bottom-4 z-50 max-w-sm">
          <ErrorNote error={appError} />
        </div>
      ) : null}
      <Modal
        open={browsing}
        onClose={() => setBrowsing(false)}
        label="Connect an app"
        width={980}
        height={760}
      >
        <PluginCatalog
          title="Connect an app"
          onClose={() => setBrowsing(false)}
          onConnected={(c) => {
            setBrowsing(false);
            void qc.invalidateQueries({ queryKey: ["connections"] });
            // Apps with tools open straight to them; models and the rest are ready for roles.
            if (c.ports.includes("tool@1")) setOpenApp(c);
          }}
        />
      </Modal>
    </main>
    </EditorVars.Provider>
  );
}

const FIELD_HINTS: Record<string, string> = {
  taskType: "choose a task type to run",
  role: "choose a role",
  key: "keys are lowercase letters, digits and underscores, starting with a letter",
  prompt: "write a prompt",
  title: "give it a title",
  items: "say which list to repeat over",
  stopWhen: "say what text ends the repeat",
};

/** Schema problems in words: "Subtask: choose a task type to run" rather than a path and a pattern. */
function plainIssue(
  path: PropertyKey[],
  message: string,
  steps: Step[],
): string {
  const at = path.indexOf("steps");
  const step =
    at >= 0 && path[0] === "workflow" ? steps[Number(path[at + 1])] : undefined;
  const field = String(path.at(-1) ?? "");
  if (step)
    return `${titleOf(step)}: ${FIELD_HINTS[field] ?? message.toLowerCase()}`;
  if (path[0] === "inputFields")
    return `Brief field ${Number(path[1]) + 1}: ${field === "key" ? FIELD_HINTS.key : message.toLowerCase()}`;
  if (path[0] === "key") return `Task type key: ${FIELD_HINTS.key}`;
  if (path[0] === "name") return "Give the task type a name.";
  return message;
}

/**
 * Whether the task type `from` calls `target` again, directly or through
 * others in this workspace, with nothing set to stop the inner run. Returns
 * the name of the workflow that closes the circle.
 */
function callsBack(taskTypes: { key: string; name: string; workflow: { steps: { kind: string; workspace?: string; taskType?: string; until?: string; disabled?: boolean }[] } }[], from: string, target: string): string | null {
  const byKey = new Map(taskTypes.map((t) => [t.key, t]));
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length) {
    const key = queue.shift()!;
    if (seen.has(key)) continue;
    seen.add(key);
    const tt = byKey.get(key);
    if (!tt) continue;
    for (const step of tt.workflow.steps) {
      if (step.kind !== "workspace" || step.disabled || step.until || !step.taskType || (step.workspace && step.workspace !== "self")) continue;
      if (step.taskType === target) return tt.name;
      queue.push(step.taskType);
    }
  }
  return null;
}

/**
 * Keyed by what the inspector shows, so it mounts again when that changes: the settings then start at their
 * top. A page scrolled past that top (phones, where the inspector sits under the canvas) comes back to it,
 * clear of the pinned header; one tapped from the canvas above is left where it is.
 */
function InspectorTop() {
  const ref = useCallback((el: HTMLSpanElement | null) => {
    const panel = el?.parentElement;
    if (!panel) return;
    if (panel.scrollTop) panel.scrollTop = 0;
    const clear = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    if (panel.getBoundingClientRect().top < clear) panel.scrollIntoView({ block: "start" });
  }, []);
  return <span ref={ref} hidden />;
}

/** The keyboard shortcuts sheet (MVP item 25). */
const SHORTCUTS: [string, string[]][] = [
  ["Save the draft", ["Ctrl", "S"]],
  ["Undo", ["Ctrl", "Z"]],
  ["Redo", ["Ctrl", "Shift", "Z"]],
  ["Copy the selected steps", ["Ctrl", "C"]],
  ["Paste steps", ["Ctrl", "V"]],
  ["Duplicate the selected steps", ["Ctrl", "D"]],
  ["Find a step", ["Ctrl", "F"]],
  ["Open a focused step", ["Enter"]],
  ["Move a focused step", ["←", "↑", "→", "↓"]],
  ["Delete a focused step", ["Del"]],
  ["Step menu", ["Shift", "F10"]],
  ["Select several steps", ["Ctrl", "drag"]],
  ["Add or remove a step from the selection", ["Ctrl", "click"]],
  ["Select every step", ["Ctrl", "A"]],
  ["Delete the selected steps", ["Del"]],
  ["Clear the selection", ["Esc"]],
  ["Leave full screen", ["Esc"]],
  ["This list", ["?"]],
];

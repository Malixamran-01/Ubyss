import type { MarkName } from "../../../../ui/marks";
import {
  autoLayout,
  describeCondition,
  edgesOf as contractEdges,
  explicitNeeds,
  needKey,
  portsOf,
  resolveNeeds,
  toNeed,
  type CanvasNote,
  type Edge,
  type InputField,
  type Loop,
  type Need,
  type NodePosition,
  type RoleDto,
  type Step,
  type StepKind,
  type TaskTypeDto,
  type TaskTypeInput,
  type WorkflowDefinition,
} from "@ubyss/contract";
import type { TilePalette } from "../../../../lib/palette";

/** What the editor holds while you work: a task type with every dependency written out and every node placed. */
export interface Draft {
  key: string;
  name: string;
  description: string;
  inputFields: InputField[];
  workflow: WorkflowDefinition & { layout: Record<string, NodePosition> };
}

export type { Edge };
export const BRIEF = "_brief";
export const NODE_W = 220;
export const NODE_H = 78;
/** Nodes with named outputs (If/Switch, AI router) grow a row per output. */
export const PORT_TOP = 58;
export const PORT_ROW = 24;

export const KIND_LOOK: Record<StepKind, { label: string; short: string; mark: MarkName; palette: TilePalette; help: string; brief: string; group: "Work" | "Logic" | "People" }> = {
  role: { label: "Model step", short: "M", mark: "model", palette: "blue", help: "A role writes, plans or checks with a model.", brief: "Writes with a model", group: "Work" },
  tool: { label: "Tool step", short: "T", mark: "tool", palette: "teal", help: "Calls one tool, such as a web search.", brief: "Calls one tool", group: "Work" },
  lookup: { label: "Look up", short: "Lk", mark: "lookup", palette: "amber", help: "Finds the passages that answer a question in a knowledge source, such as your notes or docs.", brief: "Searches a knowledge source", group: "Work" },
  workspace: { label: "Run a workspace", short: "W", mark: "workspace", palette: "violet", help: "Runs a task type of a workspace as a sub-task, this one included, and optionally waits for it.", brief: "Runs a workspace task", group: "Work" },
  assistant: { label: "Built-in agent", short: "Ai", mark: "agent", palette: "blue", help: "A model that calls tools and task types in a loop until it answers. Each call follows the workspace's rules.", brief: "A model that uses tools", group: "Work" },
  vectors: { label: "Vector store", short: "V", mark: "lookup", palette: "teal", help: "Adds text, files or web pages to a collection of this workspace, finds the passages closest in meaning to a question, or deletes them.", brief: "Stores and searches by meaning", group: "Work" },
  agent: { label: "Agent", short: "Ag", mark: "agent", palette: "green", help: "Hands the task to an outside agent and waits, however long it takes. Its questions come to your inbox.", brief: "Hands work to an agent", group: "Work" },
  automation: { label: "Automation", short: "Au", mark: "workflow", palette: "sky", help: "Starts a workflow in an outside engine and waits for its result.", brief: "Runs an outside workflow", group: "Work" },
  text: { label: "Text", short: "Tx", mark: "text", palette: "mint", help: "Writes text from a template, with no model and no cost.", brief: "Fills in a template", group: "Work" },
  image: { label: "Image", short: "Im", mark: "media", palette: "violet", help: "Resizes, crops, writes text on, adds a logo to and converts images, or makes a card from text. No model, no cost.", brief: "Resizes and captions images", group: "Work" },
  media: { label: "Video and sound", short: "Av", mark: "pulse", palette: "peach", help: "Works on video and sound with ffmpeg: takes a frame or thumbnails, trims, joins, makes a video from images and a sound, burns in a caption, or changes the format. No model, no cost.", brief: "Trims, joins and captions", group: "Work" },
  code: { label: "Code", short: "{}", mark: "code", palette: "grey", help: "Computes with JavaScript: pick at random by weight, reshape JSON, do date maths. No model, no cost, nothing outside reachable.", brief: "Runs JavaScript", group: "Logic" },
  branch: { label: "If / Switch", short: "If", mark: "branch", palette: "peach", help: "Tests rules and takes the matching way: one case is an If, more is a Switch.", brief: "Takes a way by rules", group: "Logic" },
  classify: { label: "AI router", short: "AI", mark: "router", palette: "sky", help: "A model reads the text and picks one of your categories; that way is taken.", brief: "A model picks the way", group: "Logic" },
  merge: { label: "Merge", short: "Mg", mark: "merge", palette: "green", help: "Brings branches back together: the one that ran, or all of them.", brief: "Joins branches", group: "Logic" },
  stop: { label: "Stop", short: "■", mark: "stop", palette: "grey", help: "Ends the task here, as done with a result or as failed with a reason.", brief: "Ends the task", group: "Logic" },
  store: { label: "Workspace store", short: "S", mark: "lookup", palette: "teal", help: "Read and update records between runs.", brief: "Remembers values", group: "Logic" },
  respond: { label: "Respond", short: "R", mark: "tool", palette: "teal", help: "Reply to a webhook caller.", brief: "Sends a webhook reply", group: "Logic" },
  wait: { label: "Wait", short: "W", mark: "approval", palette: "amber", help: "Pause until a time or a webhook call.", brief: "Pauses the task", group: "Logic" },
  approval: { label: "Approval", short: "A", mark: "approval", palette: "amber", help: "Stops and asks a person to approve, reject or ask for changes.", brief: "Asks a person", group: "People" },
  ask: { label: "Ask", short: "?", mark: "approval", palette: "amber", help: "Sends a question by email or to a channel, with a link to answer, and waits for the answer.", brief: "Asks anyone", group: "People" },
};

/** Where a step can take files from: the brief's file fields, and earlier steps that make files. */
export function fileSources(draft: Draft, stepKey: string): { ref: string; label: string }[] {
  return [
    ...draft.inputFields.filter((f) => f.type === "file").map((f) => ({ ref: `{{input.${f.key}}}`, label: `${f.label} (from the brief)` })),
    ...draft.workflow.steps
      .filter((s) => s.key !== stepKey && ((s.kind === "role" && (s.output === "image" || s.output === "video" || s.output === "audio")) || s.kind === "image" || s.kind === "media"))
      .map((s) => ({ ref: `{{steps.${s.key}.files}}`, label: `What ${titleOf(s)} makes` })),
  ];
}

export const NO_FILES_YET = "No files yet: add a File field to the brief, or a step that makes files before this one";

export const CONNECTOR_LOOK = {
  always: { label: "Always", stroke: "var(--line-dashed)", help: "Runs the next step when this one finishes." },
  if: { label: "Only if", stroke: "var(--accent)", help: "Runs the next step only when the rules hold for this step's output." },
  else: { label: "Otherwise", stroke: "var(--warn-strong)", help: "Runs the next step when none of this step's Only if connectors are taken." },
  error: { label: "On failure", stroke: "var(--bad)", help: "Runs the next step only if this one fails, after its retries. The task carries on." },
} as const;

export const LOOP_LOOK = {
  label: "Loop back",
  stroke: "var(--tile-violet-fg)",
  help: "Runs again from an earlier step until rules hold for this step's output, up to a limit.",
};

/** A loop's short label: what ends it and its limit. */
export function loopLabel(loop: Loop): string {
  const head = loop.label || (loop.until ? `until ${describeCondition(loop.until)}` : `${loop.max} rounds`);
  const text = head.length > 30 ? `${head.slice(0, 29)}…` : head;
  return `↻ ${text}${loop.until && !loop.label ? ` · max ${loop.max}` : ""}`;
}

/** Add, change or remove a step's loop. */
export function setLoop(draft: Draft, key: string, loop: Loop | undefined): Draft {
  return {
    ...draft,
    workflow: {
      ...draft.workflow,
      steps: draft.workflow.steps.map((s) => {
        if (s.key !== key) return s;
        const { loop: _l, ...rest } = s;
        return (loop ? { ...rest, loop } : rest) as Step;
      }),
    },
  };
}

export const newLoop = (to: string): Loop => ({ to, max: 3, onMax: "continue", carry: true, until: { match: "all", rules: [{ field: "", op: "contains", value: "DONE", ignoreCase: true }] } });

/** What the editor opens: the saved draft when there is one, else the published version (MVP item 23). */
export function editorSource(tt: TaskTypeDto): TaskTypeDto {
  if (!tt.draft) return tt;
  const d = tt.draft;
  return { ...tt, key: d.key, name: d.name, description: d.description ?? "", inputFields: d.inputFields, workflow: d.workflow, steps: d.workflow.steps };
}

/** What changed from one version of a task type to another, in a few plain lines. */
export function compareTaskTypes(from: TaskTypeInput, to: TaskTypeInput): string[] {
  const out: string[] = [];
  if (from.name !== to.name) out.push(`Name: ${from.name} → ${to.name}`);
  if (from.key !== to.key) out.push(`Key: ${from.key} → ${to.key}`);
  if ((from.description ?? "") !== (to.description ?? "")) out.push("Description changed");
  const fieldKeys = (t: TaskTypeInput) => t.inputFields.map((f) => f.key);
  for (const k of fieldKeys(to)) if (!fieldKeys(from).includes(k)) out.push(`Brief field added: ${k}`);
  for (const k of fieldKeys(from)) if (!fieldKeys(to).includes(k)) out.push(`Brief field removed: ${k}`);
  for (const f of to.inputFields) {
    const old = from.inputFields.find((x) => x.key === f.key);
    if (old && JSON.stringify(old) !== JSON.stringify(f)) out.push(`Brief field changed: ${f.key}`);
  }
  const before = new Map(from.workflow.steps.map((s) => [s.key, s]));
  const after = new Map(to.workflow.steps.map((s) => [s.key, s]));
  for (const [k, s] of after) if (!before.has(k)) out.push(`Step added: ${titleOf(s)}`);
  for (const [k, s] of before) if (!after.has(k)) out.push(`Step removed: ${titleOf(s)}`);
  for (const [k, s] of after) {
    const old = before.get(k);
    if (!old) continue;
    const a = old as Record<string, unknown>;
    const b = s as Record<string, unknown>;
    const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => JSON.stringify(a[f]) !== JSON.stringify(b[f]));
    if (fields.length) out.push(`${titleOf(s)}: ${fields.join(", ")}`);
  }
  if ((from.workflow.output ?? "") !== (to.workflow.output ?? "")) out.push("The task's result comes from another step");
  return out;
}

export function draftFrom(tt: TaskTypeDto): Draft {
  const def = explicitNeeds(tt.workflow);
  return { key: tt.key, name: tt.name, description: tt.description, inputFields: tt.inputFields, workflow: { ...def, layout: autoLayout(def, 280, 132, nodeHeight) } };
}

/** Lay every step out again from its connectors; notes and frames stay where they are (MVP item 25). */
export function tidy(d: Draft): Draft {
  return { ...d, workflow: { ...d.workflow, layout: autoLayout({ steps: d.workflow.steps, layout: { _brief: d.workflow.layout._brief ?? { x: 40, y: 40 } } }, 280, 132, nodeHeight) } };
}

export function newDraft(roles: RoleDto[], taken: string[]): Draft {
  const role = roles.find((r) => r.port === "model@1");
  let key = "new_task";
  for (let i = 2; taken.includes(key); i++) key = `new_task_${i}`;
  const steps: Step[] = [
    role
      ? { kind: "role", key: "respond", role: role.key, prompt: "{{input.request}}", maxTokens: 4_000, output: "text", timeoutMs: 300_000, optional: false, needs: [] }
      : { kind: "approval", key: "review", title: "Review the request", show: "{{input.request}}", revises: [], urgent: false, optional: false, needs: [] },
  ];
  const def: WorkflowDefinition = { version: 1, steps };
  return {
    key,
    name: "New task",
    description: "",
    inputFields: [{ key: "request", label: "Request", type: "longtext", required: true }],
    workflow: { ...def, layout: autoLayout(def, 280, 132, nodeHeight) },
  };
}

export const titleOf = (s: Step) => (s.kind === "approval" ? s.title : s.key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));

export function uniqueKey(def: WorkflowDefinition, base: string): string {
  const keys = new Set(def.steps.map((s) => s.key));
  if (!keys.has(base)) return base;
  for (let i = 2; ; i++) if (!keys.has(`${base}_${i}`)) return `${base}_${i}`;
}

const rule = (op: "contains" | "not_empty", value = "") => ({ match: "all" as const, rules: [{ field: "", op, value, ignoreCase: true }] });

/** A connector from `after`, leaving from its first output when it has named ones. */
export function needFrom(def: WorkflowDefinition, after: string): Need {
  const source = def.steps.find((s) => s.key === after);
  const port = source ? portsOf(source)[0]?.key : undefined;
  return port ? { step: after, type: "always", port } : after;
}

/** A new step of a kind, wired after `after` when given. */
export function makeStep(kind: StepKind, def: WorkflowDefinition, roles: RoleDto[], after: string | null): Step {
  const needs = after ? [needFrom(def, after)] : [];
  const from = after ? `{{steps.${after}.output}}` : "{{input.request}}";
  const base = { needs, optional: false };
  const model = roles.find((r) => r.port === "model@1");
  switch (kind) {
    case "role":
      return { ...base, kind, key: uniqueKey(def, "write"), role: model?.key ?? "", prompt: from, maxTokens: 4_000, output: "text", timeoutMs: 300_000 };
    case "tool": {
      const role = roles.find((r) => r.port === "tool@1");
      return { ...base, kind, key: uniqueKey(def, "search"), role: role?.key ?? "", args: { query: from }, timeoutMs: 120_000 };
    }
    case "lookup": {
      const role = roles.find((r) => r.port === "knowledge@1");
      return { ...base, kind, key: uniqueKey(def, "lookup"), role: role?.key ?? "", query: from, limit: 5, timeoutMs: 60_000 };
    }
    case "approval":
      return { ...base, kind, key: uniqueKey(def, "review"), title: "Review", show: from, revises: after ? [after] : [], urgent: false };
    case "store": return { ...base, kind, key: uniqueKey(def, "store"), table: "memory", operation: "get", record: "cursor", value: "" };
    case "respond": return { ...base, kind, key: uniqueKey(def, "respond"), body: "", status: 200, headers: {}, file: false };
    case "wait": return { ...base, kind, key: uniqueKey(def, "wait"), waitFor: { mode: "duration", seconds: 60 } };
    case "ask":
      return { ...base, kind, key: uniqueKey(def, "ask"), via: "email", to: "", question: from ? `Please look at this:\n\n${from}` : "Your question", reply: "text", choices: ["Yes", "No"], timeoutHours: 72 };
    case "workspace":
      return { ...base, kind, key: uniqueKey(def, "subtask"), workspace: "self", taskType: "", inputs: {}, timeoutMs: 24 * 3_600_000 };
    case "assistant": {
      const tools = roles.find((r) => r.port === "tool@1");
      return { ...base, kind, key: uniqueKey(def, "agent"), role: model?.key ?? "", prompt: from, tools: tools ? [{ role: tools.key, tool: "*" }] : [], maxTurns: 8, output: "text", maxTokens: 4_000, timeoutMs: 300_000 };
    }
    case "vectors":
      return { ...base, kind, key: uniqueKey(def, "search_docs"), role: model?.key ?? "", model: "text-embedding-3-small", collection: "docs", operation: "search", source: "", from: "text", doc: "", chunkSize: 1_000, overlap: 150, query: from, limit: 5, format: "text", timeoutMs: 300_000 };
    case "agent": {
      const role = roles.find((r) => r.port === "agent@1");
      return { ...base, kind, key: uniqueKey(def, "agent"), role: role?.key ?? "", prompt: from, data: {}, onQuestion: "ask", timeoutMs: 3_600_000 };
    }
    case "automation": {
      const role = roles.find((r) => r.port === "workflow@1");
      return { ...base, kind, key: uniqueKey(def, "automation"), role: role?.key ?? "", inputs: { text: from }, timeoutMs: 3_600_000 };
    }
    case "branch":
      return { ...base, kind, key: uniqueKey(def, "check"), value: "", mode: "first", cases: [{ key: "yes", label: "Yes", when: rule("contains", "yes") }] };
    case "classify":
      return {
        ...base,
        kind,
        key: uniqueKey(def, "route"),
        role: model?.key ?? "",
        value: "",
        categories: [
          { key: "question", label: "Question", description: "" },
          { key: "request", label: "Request", description: "" },
        ],
        other: true,
        maxTokens: 64,
        timeoutMs: 120_000,
      };
    case "merge":
      return { ...base, kind, key: uniqueKey(def, "merge"), mode: "first", separator: "\n\n", keep: "left" };
    case "text":
      return { ...base, kind, key: uniqueKey(def, "text"), template: from };
    case "code":
      return {
        ...base,
        kind,
        key: uniqueKey(def, "compute"),
        code: after
          ? `// steps.${after}.output is that step's output (parsed when it is JSON).\nconst value = steps.${after}.output;\nreturn { value };`
          : "// input holds the brief, one field per name. Return what later steps should read.\nreturn { ...input };",
        output: "json",
        timeoutMs: 2_000,
        memoryMb: 64,
      };
    case "media": {
      // The files of the step before when it makes some, else the brief's first file field; a thumbnail to start.
      const prior = after ? def.steps.find((s) => s.key === after) : undefined;
      const makesFiles = prior && ((prior.kind === "role" && (prior.output === "video" || prior.output === "audio")) || prior.kind === "media");
      const source = makesFiles ? `{{steps.${after}.files}}` : "{{input.video}}";
      return { ...base, kind, key: uniqueKey(def, "thumbnail"), from: source, action: { do: "frame", count: 1, type: "jpeg" }, timeoutSec: 600 };
    }
    case "image": {
      // From the files of the step before when it makes some, else the first file field of the brief, else a card.
      const prior = after ? def.steps.find((s) => s.key === after) : undefined;
      const makesFiles = prior && ((prior.kind === "role" && (prior.output === "image" || prior.output === "video")) || prior.kind === "image");
      return makesFiles
        ? { ...base, kind, key: uniqueKey(def, "image"), from: `{{steps.${after}.files}}`, each: false, ops: [{ op: "resize", width: 1080, height: 1080, fit: "cover", position: "centre", background: "transparent", noEnlarge: false }] }
        : {
            ...base,
            kind,
            key: uniqueKey(def, "card"),
            canvas: { width: 1200, height: 630, background: "#0b0b0c" },
            each: false,
            ops: [{ op: "text", text: from, gravity: "centre", font: "sans", bold: true, size: 64, colour: "#ffffff", padding: 64, width: 0.9, align: "centre" }],
          };
    }
    case "stop":
      return { ...base, kind, key: uniqueKey(def, "stop"), outcome: "succeed", message: from };
  }
}

export const edgesOf = (def: WorkflowDefinition): Edge[] => contractEdges(def);

/** Replace a step's connectors, keeping an approval's "re-run" list to steps before it. */
export function setNeeds(draft: Draft, key: string, needs: Need[]): Draft {
  const keys = needs.map(needKey);
  return {
    ...draft,
    workflow: {
      ...draft.workflow,
      steps: draft.workflow.steps.map((s) => {
        if (s.key !== key) return s;
        const next = { ...s, needs };
        return next.kind === "approval" ? { ...next, revises: next.revises.filter((r) => keys.includes(r) || isUpstream(draft.workflow, r, keys)) } : next;
      }),
    },
  };
}

/** Add a connector, or replace the one between the same two steps. */
export function connect(draft: Draft, from: string, to: string, opts: { port?: string; type?: Edge["type"] } = {}): Draft {
  const target = draft.workflow.steps.find((s) => s.key === to);
  if (!target) return draft;
  const source = draft.workflow.steps.find((s) => s.key === from);
  const port = opts.type === "error" ? undefined : (opts.port ?? (source ? portsOf(source)[0]?.key : undefined));
  const need = toNeed({ from, type: opts.type ?? "always", ...(port ? { port } : {}) });
  const others = (target.needs ?? []).filter((n) => needKey(n) !== from);
  return setNeeds(draft, to, [...others, need]);
}

export function disconnect(draft: Draft, from: string, to: string): Draft {
  const target = draft.workflow.steps.find((s) => s.key === to);
  return target ? setNeeds(draft, to, (target.needs ?? []).filter((n) => needKey(n) !== from)) : draft;
}

/** Change one connector's type, rules, output, note or label. */
export function updateEdge(draft: Draft, edge: Edge, patch: Partial<Omit<Edge, "from" | "to">>): Draft {
  const target = draft.workflow.steps.find((s) => s.key === edge.to);
  if (!target) return draft;
  const next = { ...edge, ...patch };
  const needs = (target.needs ?? []).map((n) => (needKey(n) === edge.from ? toNeed(next) : n));
  return setNeeds(draft, edge.to, needs);
}

function isUpstream(def: WorkflowDefinition, key: string, needs: string[]): boolean {
  const all = resolveNeeds(def);
  const seen = new Set<string>();
  const stack = [...needs];
  while (stack.length) {
    const k = stack.pop()!;
    if (k === key) return true;
    if (seen.has(k)) continue;
    seen.add(k);
    stack.push(...(all.get(k) ?? []));
  }
  return false;
}

export function removeStep(draft: Draft, key: string): Draft {
  const { [key]: _gone, ...layout } = draft.workflow.layout;
  const steps = draft.workflow.steps
    .filter((s) => s.key !== key)
    .map((s) => {
      const next = { ...s, needs: (s.needs ?? []).filter((n) => needKey(n) !== key) };
      if (next.loop?.to === key) delete next.loop;
      return next.kind === "approval" ? { ...next, revises: next.revises.filter((r) => r !== key) } : next;
    });
  const { output, ...rest } = draft.workflow;
  return { ...draft, workflow: { ...rest, steps, layout, ...(output && output !== key ? { output } : {}) } };
}

/** Replace a step. If its named outputs changed, connectors from outputs that are gone move to the first one. */
export function replaceStep(draft: Draft, key: string, step: Step): Draft {
  const ports = portsOf(step).map((p) => p.key);
  const steps = draft.workflow.steps.map((s) => {
    if (s.key === key) return step;
    if (!ports.length || !s.needs) return s;
    return {
      ...s,
      needs: s.needs.map((n) => (typeof n !== "string" && n.step === key && n.port && !ports.includes(n.port) ? { ...n, port: ports[0] } : n)),
    };
  });
  return { ...draft, workflow: { ...draft.workflow, steps } };
}

export function moveNode(draft: Draft, key: string, pos: NodePosition): Draft {
  return { ...draft, workflow: { ...draft.workflow, layout: { ...draft.workflow.layout, [key]: { x: Math.round(pos.x), y: Math.round(pos.y) } } } };
}

export function setNotes(draft: Draft, fn: (notes: CanvasNote[]) => CanvasNote[]): Draft {
  const notes = fn(draft.workflow.notes ?? []);
  const { notes: _n, ...rest } = draft.workflow;
  return { ...draft, workflow: notes.length ? { ...rest, notes } : rest };
}

/** The step whose output becomes the task's result: the chosen one, or the last step that writes. */
export const resultKey = (def: WorkflowDefinition) =>
  def.output ?? [...def.steps].reverse().find((s) => (s.kind === "tool" && s.http) || ["respond", "store", "role", "workspace", "merge", "text", "agent", "automation"].includes(s.kind))?.key;

export const nodeHeight = (s: Step) => {
  const n = portsOf(s).length;
  return n ? PORT_TOP + n * PORT_ROW + 8 : NODE_H;
};

/** Bounds of every node and note, for fitting the view. */
export function bounds(draft: Draft) {
  const boxes = [
    ...Object.entries(draft.workflow.layout).map(([k, p]) => {
      const s = draft.workflow.steps.find((x) => x.key === k);
      return { x: p.x, y: p.y, w: NODE_W, h: s ? nodeHeight(s) : NODE_H };
    }),
    ...(draft.workflow.notes ?? []).map((n) => ({ x: n.x, y: n.y, w: NOTE_W, h: 120 })),
  ];
  if (boxes.length === 0) return { x: 0, y: 0, w: NODE_W, h: NODE_H };
  const minX = Math.min(...boxes.map((b) => b.x));
  const minY = Math.min(...boxes.map((b) => b.y));
  const maxX = Math.max(...boxes.map((b) => b.x + b.w));
  const maxY = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export const NOTE_W = 200;

/** Every box on the canvas: steps, the brief and notes. */
function boxesOf(draft: Draft) {
  return [
    ...Object.entries(draft.workflow.layout).map(([k, p]) => {
      const s = draft.workflow.steps.find((x) => x.key === k);
      return { x: p.x, y: p.y, w: NODE_W, h: s ? nodeHeight(s) : NODE_H };
    }),
    ...(draft.workflow.notes ?? []).map((n) => ({ x: n.x, y: n.y, w: NOTE_W, h: 120 })),
  ];
}

/** The first spot at or below (x, y) where a box of this size overlaps nothing. */
export function freeSpot(draft: Draft, x: number, y: number, w = NODE_W, h = NODE_H): NodePosition {
  const boxes = boxesOf(draft);
  const gap = 24;
  let top = y;
  for (let i = 0; i < 200; i++) {
    const hit = boxes.find((b) => x < b.x + b.w + gap && x + w + gap > b.x && top < b.y + b.h + gap && top + h + gap > b.y);
    if (!hit) return { x, y: top };
    top = hit.y + hit.h + gap;
  }
  return { x, y: top };
}

/** The lowest edge of anything on the canvas. */
export const bottomOf = (draft: Draft) => Math.max(0, ...boxesOf(draft).map((b) => b.y + b.h));

/** What a media step does, in a few words. */
export const MEDIA_LABEL: Record<"frame" | "trim" | "join" | "slideshow" | "caption" | "convert", string> = {
  frame: "Takes frames",
  trim: "Trims",
  join: "Joins files",
  slideshow: "Makes a slideshow",
  caption: "Burns in a caption",
  convert: "Converts",
};

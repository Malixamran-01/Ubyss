import { z } from "zod";
import { conditionSchema, testCondition, type Condition } from "./conditions";

/**
 * Workflows are data, not code: a DAG of steps (SRS 4.6). Because the
 * definition is declarative, the engine makes runs durable by checkpointing
 * each step's result; nothing has to be replayed.
 */

const stepKey = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,47}$/, "Step keys are lowercase letters, digits and underscores, starting with a letter.");

export const retryPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(10).default(3),
  backoffMs: z.number().int().min(0).max(600_000).default(1_000),
  factor: z.number().min(1).max(10).default(2),
});
export type RetryPolicy = z.infer<typeof retryPolicySchema>;

/** An output of an If/Switch or AI router node. "else", "other" and "error" are reserved. */
const portKey = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,31}$/, "Output keys are lowercase letters, digits and underscores, starting with a letter.")
  .refine((k) => !["else", "other", "error"].includes(k), "else, other and error are reserved output names.");

/**
 * A connector into a step (WF-009). A plain key is an "always" connector.
 * - always: taken when the step before finishes.
 * - if: taken only when `when` holds for the step before's output.
 * - else: taken when none of the "if" connectors leaving the same step (and output) are.
 * - error: taken only when the step before fails; the failure is then handled, not fatal.
 * `port` picks which output of an If/Switch or AI router node it leaves from.
 * `note` is an instruction for the next step about this input.
 */
export const connectorSchema = z.object({
  step: stepKey,
  type: z.enum(["always", "if", "else", "error"]).default("always"),
  when: conditionSchema.optional(),
  port: z.string().max(32).optional(),
  note: z.string().max(2_000).optional(),
  label: z.string().max(60).optional(),
});
export type Connector = z.infer<typeof connectorSchema>;
export type ConnectorType = Connector["type"];
export const needSchema = z.union([stepKey, connectorSchema]);
export type Need = z.infer<typeof needSchema>;

/**
 * A loop connector (WF-010): after this step finishes, run again from `to`
 * (an earlier step, or this one) until the rules hold for this step's output,
 * at most `max` rounds in all. Later steps wait for the last round.
 */
export const loopSchema = z.object({
  to: stepKey,
  delay: z.number().int().min(0).max(604800).optional(),
  /** Stop repeating once these hold. Without rules, it runs all `max` rounds. */
  until: conditionSchema.optional(),
  max: z.number().int().min(1).max(20).default(3),
  /** At the limit without the rules holding: carry on with the last round, or fail the task. */
  onMax: z.enum(["continue", "fail"]).default("continue"),
  /** Tell the step the loop starts at what the last round ended with. */
  carry: z.boolean().default(true),
  label: z.string().max(60).optional(),
});
export type Loop = z.infer<typeof loopSchema>;

const baseStep = {
  key: stepKey,
  /** Steps that must finish first, as keys or connectors. Omitted = the previous step (linear). */
  needs: z.array(needSchema).optional(),
  /** Skip the step, instead of failing, when its role has no node. Later steps see an empty output. */
  optional: z.boolean().default(false),
  /**
   * When several connectors arrive (WF-009):
   * - any (default): wait until each is decided, run if at least one was taken.
   * - all: run only if every one was taken.
   * - first: run as soon as one is taken.
   */
  join: z.enum(["any", "all", "first"]).optional(),
  /** Turned off: the step does not run and passes its input on. */
  disabled: z.boolean().optional(),
  /** Run again from an earlier step until rules hold (WF-010). */
  loop: loopSchema.optional(),
};

export const roleStepSchema = z.object({
  ...baseStep,
  kind: z.literal("role"),
  /** The role this step calls; workflows call roles, never specific models. */
  role: z.string().min(1),
  /** Template rendered with {{input.x}} and {{steps.key.output}}. */
  prompt: z.string().min(1),
  maxTokens: z.number().int().min(16).max(128_000).default(4_000),
  /**
   * The answer's length, in words. The step is told to keep to it and to leave out preamble and
   * alternatives, and its output cap drops to fit (with room for thinking), so the estimate and the
   * money held for it drop too.
   */
  targetWords: z.number().int().min(5).max(50_000).optional(),
  /** A budget plan never moves this step to a cheaper model or lower effort. */
  keepModel: z.boolean().optional(),
  /** Use "auto" for the lowest priced eligible reviewer, or pin a model ID. */
  qualityJudge: z.string().trim().min(1).max(200).optional(),
  /** What the step makes: text, JSON, or a file (image, video, audio) from a model that can make it. */
  output: z.enum(["text", "json", "image", "video", "audio"]).default("text"),
  /**
   * JSON steps: the shape the answer must have, as a JSON Schema. The model is told it, and an answer that does
   * not fit fails the attempt with the reasons; the next attempt (by the step's retry setting) sees them.
   */
  schema: z
    .record(z.string(), z.unknown())
    .refine((s) => JSON.stringify(s).length <= 20_000, "An answer shape is at most 20,000 characters")
    .optional(),
  /**
   * Files the model reads with the prompt (MVP item 6): templates that give file links, such as
   * {{steps.photo.files}} or {{input.product_photo}}. Images and PDFs go to the model as files; text, CSV and
   * JSON files are put in the prompt. Image, video and audio steps work from the images among them.
   */
  attach: z.array(z.string().min(1).max(2_000)).max(20).optional(),
  /** Image, video and audio steps: the shape of what to make. */
  media: z
    .object({
      size: z.string().max(20).optional(),
      quality: z.enum(["low", "medium", "high", "auto"]).optional(),
      seconds: z.number().int().min(1).max(60).optional(),
      voice: z.string().max(40).optional(),
    })
    .optional(),
  retry: retryPolicySchema.optional(),
  timeoutMs: z.number().int().min(1_000).max(3_600_000).default(300_000),
  /** Per-call price for nodes that neither meter nor report usage (COST-004). */
  pricePerCallUsd: z.number().min(0).optional(),
});

/**
 * A model role that answers an approval in place of a person. It reads what the approval shows and
 * the criteria, then approves, rejects or asks for changes, with a reason; when it is unsure, or cannot
 * be reached, the approval goes to people (or is rejected, if `whenUnsure` says so).
 */
export const deciderSchema = z.object({
  /** A role on the model port: any model, local or hosted. */
  role: z.string().min(1),
  /** What must hold to approve, and what means reject. A template, like the step's other text. */
  criteria: z.string().min(1).max(4_000),
  whenUnsure: z.enum(["ask", "reject"]).default("ask"),
});
export type Decider = z.infer<typeof deciderSchema>;

export const approvalStepSchema = z.object({
  ...baseStep,
  kind: z.literal("approval"),
  title: z.string().min(1),
  /** Template shown to the approver. */
  show: z.string().default(""),
  /** Steps re-run with the approver's feedback when changes are requested (TASK-004). */
  revises: z.array(stepKey).default([]),
  /** A safety check: it reaches people even during quiet hours (NOTE-004). */
  urgent: z.boolean().default(false),
  /** A model decides instead of a person; people are asked only when it is unsure. */
  decider: deciderSchema.optional(),
});

/** Calls one tool of the Tool-port node filling `role` (WF-001). The tool is chosen when the role is filled. */
export const toolStepSchema = z.object({
  ...baseStep,
  kind: z.literal("tool"),
  /** Typed mode of the HTTP API connection's request tool. */
  http: z.object({
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    encoding: z.enum(["json", "form"]),
    response: z.enum(["json", "text", "file"]),
    pages: z.number().int().min(1).max(50).default(1),
    pageKey: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,48}$/).default("page"),
    batchSize: z.number().int().min(0).max(1000).default(0),
    pauseMs: z.number().int().min(0).max(3600000).default(0),
  }).optional(),
  role: z.string().min(1),
  /** Tool arguments; each value is a template like the prompt of a role step. */
  args: z.record(z.string(), z.string()).default({}),
  /**
   * Arguments that take files: argument name → a template giving file links ({{steps.photo.files}},
   * {{input.photo}}). The files go in the form the tool's input schema asks for: base64, a data URL, or
   * { name, mimeType, data } objects, one or a list.
   */
  files: z.record(z.string(), z.string().min(1).max(2_000)).optional(),
  retry: retryPolicySchema.optional(),
  timeoutMs: z.number().int().min(1_000).max(3_600_000).default(120_000),
  /** Overrides the connection's per-call price (COST-004). */
  pricePerCallUsd: z.number().min(0).optional(),
});

/**
 * Looks something up in the knowledge source filling `role` (Knowledge port,
 * SRS 4.11) and passes the passages on, numbered, with where each came from.
 * The source is chosen when the role is filled.
 */
export const lookupStepSchema = z.object({
  ...baseStep,
  kind: z.literal("lookup"),
  role: z.string().min(1),
  /** What to look for, as a template. */
  query: z.string().min(1).max(10_000),
  /** Most passages to pass on. */
  limit: z.number().int().min(1).max(20).default(5),
  retry: retryPolicySchema.optional(),
  timeoutMs: z.number().int().min(1_000).max(3_600_000).default(60_000),
  /** Overrides the connection's per-call price (COST-004). */
  pricePerCallUsd: z.number().min(0).optional(),
});

/**
 * Hands a task to the outside agent filling `role` (Agent port, SRS 4.11) and
 * waits for it, across restarts. Its questions reach the inbox and the answer
 * goes back to the agent (MESH-006). The skill is chosen when the role is filled.
 */
export const agentStepSchema = z.object({
  ...baseStep,
  kind: z.literal("agent"),
  role: z.string().min(1),
  /** What the agent should do, as a template. */
  prompt: z.string().min(1).max(50_000),
  /** Extra named values for the agent, each a template. */
  data: z.record(z.string(), z.string()).default({}),
  /** Files the agent gets with the task: templates giving file links. Sent only to agents that take files. */
  attach: z.array(z.string().min(1).max(2_000)).max(20).optional(),
  /** ask: questions go to the inbox. fail: a question fails the step. */
  onQuestion: z.enum(["ask", "fail"]).default("ask"),
  /** Most this step may spend; reserved before it starts (COST). Omitted = the connection's prices. */
  maxCostUsd: z.number().min(0).max(10_000).optional(),
  /** Outside runs are not idempotent, so a failed one is tried again only when this says so. */
  retry: retryPolicySchema.optional(),
  /** The whole run, including time waiting for answers. */
  timeoutMs: z.number().int().min(10_000).max(7 * 24 * 3_600_000).default(3_600_000),
});

/**
 * Starts a workflow in an outside engine (Workflow port, SRS 4.11) and waits
 * for its result: at once, by polling, or by callback. The workflow is chosen
 * when the role is filled.
 */
export const automationStepSchema = z.object({
  ...baseStep,
  kind: z.literal("automation"),
  role: z.string().min(1),
  /** Named values sent to the workflow, each a template. */
  inputs: z.record(z.string(), z.string()).default({}),
  /** Inputs that carry files: input name → a template giving file links. Each is sent as { name, mimeType, data, bytes } (base64), or a list of them. */
  files: z.record(z.string(), z.string().min(1).max(2_000)).optional(),
  maxCostUsd: z.number().min(0).max(10_000).optional(),
  retry: retryPolicySchema.optional(),
  timeoutMs: z.number().int().min(10_000).max(7 * 24 * 3_600_000).default(3_600_000),
});

/**
 * How often a workspace step runs the called task type.
 * - times: a fixed number of runs, `parallel` at once.
 * - each: one run per item of a list (JSON array, or one item per line) rendered from `items`.
 * - until: one run after another, each seeing the previous output as {{loop.previous}},
 *   until the output contains `stopWhen` or `max` runs are used up.
 */
export const repeatSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("times"),
    count: z.number().int().min(1).max(50),
    parallel: z.number().int().min(1).max(10).default(1),
  }),
  z.object({
    mode: z.literal("each"),
    items: z.string().min(1),
    max: z.number().int().min(1).max(100).default(20),
    parallel: z.number().int().min(1).max(10).default(3),
  }),
  z.object({
    mode: z.literal("until"),
    stopWhen: z.string().min(1).max(200),
    max: z.number().int().min(1).max(20).default(5),
  }),
]);
export type Repeat = z.infer<typeof repeatSchema>;

/**
 * Runs a task type of a workspace as a sub-task and waits for it: another
 * workspace, or this same one ("self"), which makes recursion possible.
 * Its output is the sub-task's output (a JSON array of outputs for times and each).
 */
export const workspaceStepSchema = z.object({
  ...baseStep,
  kind: z.literal("workspace"),
  /** "self" is this workspace, and survives export. Otherwise the id of a workspace in the same organisation. */
  workspace: z.union([z.literal("self"), z.string().uuid()]).default("self"),
  /** Key of the task type to run there. */
  taskType: z.string().regex(/^[a-z][a-z0-9_-]*$/),
  /** The sub-task's brief: a template for each of the called task type's input fields. */
  inputs: z.record(z.string(), z.string()).default({}),
  /** Run the called workflow only up to this step and what it needs; that step's output is the result. */
  until: stepKey.optional(),
  repeat: repeatSchema.optional(),
  detached: z.boolean().optional(),
  /** The whole call, including every repeat and any approvals inside it. */
  timeoutMs: z.number().int().min(60_000).max(7 * 24 * 3_600_000).default(24 * 3_600_000),
});

/**
 * If / Switch (WF-009): tests a value against each case's rules and takes the
 * matching outputs, or "else" when none match. With one case it is an If.
 */
export const branchStepSchema = z.object({
  ...baseStep,
  kind: z.literal("branch"),
  /** What to test, as a template. Empty = the output of the step before. */
  value: z.string().max(50_000).default(""),
  cases: z
    .array(z.object({ key: portKey, label: z.string().min(1).max(60), when: conditionSchema }))
    .min(1)
    .max(20),
  /** first: the first matching case only. all: every matching case, run in parallel. */
  mode: z.enum(["first", "all"]).default("first"),
});

/** AI router (WF-009): a model reads the value and picks one category; that output is taken. */
export const classifyStepSchema = z.object({
  ...baseStep,
  kind: z.literal("classify"),
  role: z.string().min(1),
  value: z.string().max(50_000).default(""),
  categories: z
    .array(z.object({ key: portKey, label: z.string().min(1).max(60), description: z.string().max(500).default("") }))
    .min(2)
    .max(20),
  /** Add an "other" output for answers that fit no category. Without it, such an answer fails the step. */
  other: z.boolean().default(true),
  maxTokens: z.number().int().min(16).max(2_000).default(64),
  retry: retryPolicySchema.optional(),
  timeoutMs: z.number().int().min(1_000).max(3_600_000).default(120_000),
  pricePerCallUsd: z.number().min(0).optional(),
});

/**
 * A built-in agent (MVP item 37): a model that calls tools in a loop until it answers. Its tools are roles whose
 * nodes give tools (any connection, the REST API, MCP servers) and task types of this workspace; every call goes
 * through the workspace's Allow / Ask first / Never rules, and every model turn is paid from the task's budget.
 */
export const assistantToolSchema = z.union([
  z.object({
    /** A role whose node gives tools. */
    role: z.string().min(1),
    /** One of its tools, or "*" for all of them. */
    tool: z.string().min(1).max(200).default("*"),
  }),
  z.object({
    /** A task type of this workspace, started as a sub-task; its output is the tool's result. */
    taskType: z.string().regex(/^[a-z][a-z0-9_-]*$/),
    /** What the model is told the tool does. Empty: the task type's own description. */
    description: z.string().max(500).optional(),
  }),
]);
export type AssistantTool = z.infer<typeof assistantToolSchema>;

export const assistantStepSchema = z.object({
  ...baseStep,
  kind: z.literal("assistant"),
  /** The role whose model thinks and calls the tools. */
  role: z.string().min(1),
  prompt: z.string().min(1).max(50_000),
  tools: z.array(assistantToolSchema).max(20).default([]),
  /** Model turns at most, counting each round of tool calls as one. */
  maxTurns: z.number().int().min(1).max(30).default(8),
  /** Remember the conversation between tasks under a key (a template, such as {{input.customer}}). */
  memory: z
    .object({
      key: z.string().min(1).max(200),
      /** Messages kept, newest first. */
      window: z.number().int().min(2).max(100).default(20),
    })
    .optional(),
  output: z.enum(["text", "json"]).default("text"),
  /** JSON answers: the shape they must have. One answer that does not fit is sent back once to be fixed. */
  schema: z
    .record(z.string(), z.unknown())
    .refine((s) => JSON.stringify(s).length <= 20_000, "An answer shape is at most 20,000 characters")
    .optional(),
  maxTokens: z.number().int().min(16).max(128_000).default(4_000),
  retry: retryPolicySchema.optional(),
  /** Each model turn and each tool call. */
  timeoutMs: z.number().int().min(1_000).max(3_600_000).default(300_000),
});
export type AssistantStep = z.infer<typeof assistantStepSchema>;

/**
 * A vector store (MVP item 38): add text, files or web pages to a collection of this workspace (split, then turned
 * into vectors by a role's embedding model), search it by meaning, or delete from it. Kept in the server's own
 * Postgres with pgvector.
 */
export const vectorStepSchema = z.object({
  ...baseStep,
  kind: z.literal("vectors"),
  /** The role whose connection makes the vectors. */
  role: z.string().min(1),
  /** The embedding model on that connection, such as text-embedding-3-small or nomic-embed-text. */
  model: z.string().min(1).max(200),
  /** The collection's name in this workspace. */
  collection: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,59}$/),
  operation: z.enum(["add", "search", "delete"]),
  /** add: what to add, as a template: text, file links (such as {{input.document}}) or web links, one per line. */
  source: z.string().max(200_000).default(""),
  from: z.enum(["text", "files", "links"]).default("text"),
  /** add and delete: the document's name in the collection. Adding under a name replaces what was there. */
  doc: z.string().max(500).default(""),
  /** add: chunk size and overlap, in characters. */
  chunkSize: z.number().int().min(100).max(8_000).default(1_000),
  overlap: z.number().int().min(0).max(2_000).default(150),
  /** search: what to look for, as a template. */
  query: z.string().max(10_000).default(""),
  limit: z.number().int().min(1).max(50).default(5),
  /** search: leave out passages less alike than this (0 to 1). */
  minScore: z.number().min(0).max(1).optional(),
  /** search: passages as text to read, or JSON for later steps. */
  format: z.enum(["text", "json"]).default("text"),
  retry: retryPolicySchema.optional(),
  timeoutMs: z.number().int().min(1_000).max(3_600_000).default(300_000),
});
export type VectorStep = z.infer<typeof vectorStepSchema>;

/** Merge (WF-009): brings branches back together without a model. */
export const mergeStepSchema = z.object({
  ...baseStep,
  kind: z.literal("merge"),
  /**
   * first: the first non-empty input (after an If, the branch that ran). concat: all of them. json: an object by
   * step. key: lists of records joined on a field, in connector order. position: lists joined item by item.
   */
  mode: z.enum(["first", "concat", "json", "key", "position"]).default("first"),
  separator: z.string().max(40).default("\n\n"),
  /** For key: the field the records share, a name or a dotted path such as "sku" or "product.id". */
  field: z.string().max(200).optional(),
  /** For key: inner keeps only records found in every input; left keeps every record of the first; outer keeps all. */
  keep: z.enum(["inner", "left", "outer"]).default("left"),
});

/** Text (WF-009): writes its output from a template, with no model and no cost. */
export const textStepSchema = z.object({
  ...baseStep,
  kind: z.literal("text"),
  template: z.string().min(1).max(50_000),
});

/**
 * Code: JavaScript that computes the step's output with no model and no cost. It reads `input`, `steps`
 * (`steps.plan.output` is parsed JSON when the step wrote JSON, `.text` the text, `.files` the links), `loop`,
 * `vars`, `now` and `today`, and `return` gives the output. Math.random is seeded from the task and step, so a
 * run can be replayed; `pick({ reel: 40, carousel: 35 })` makes a weighted choice. No network, files or Node.
 */
/** A colour: #rgb, #rrggbb or #rrggbbaa, or "transparent". */
const imageColour = z.string().regex(/^(#[0-9a-f]{3}|#[0-9a-f]{6}|#[0-9a-f]{8}|transparent)$/i, "A colour is #rgb, #rrggbb, #rrggbbaa or transparent");
/** Where on the image: the middle, a side or a corner. */
export const IMAGE_GRAVITIES = ["centre", "north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"] as const;
const gravity = z.enum(IMAGE_GRAVITIES).default("centre");
const side = z.number().int().min(1).max(8_000);

/** One operation of an image step, applied in order (MVP item 7). */
export const imageOpSchema = z.discriminatedUnion("op", [
  /** Make it this size. fit: cover crops to fill, contain letterboxes, fill stretches, inside and outside keep the shape. */
  z.object({
    op: z.literal("resize"),
    width: side.optional(),
    height: side.optional(),
    fit: z.enum(["cover", "contain", "fill", "inside", "outside"]).default("cover"),
    /** What cover keeps, and where contain places the image. "attention" keeps the busiest part. */
    position: z.enum([...IMAGE_GRAVITIES, "attention", "entropy"]).default("centre"),
    /** The bars contain adds. */
    background: imageColour.default("transparent"),
    /** Never make a small image bigger. */
    noEnlarge: z.boolean().default(false),
  }).refine((o) => o.width || o.height, "A resize needs a width, a height or both"),
  /** Cut out a rectangle, in pixels from the top left. */
  z.object({ op: z.literal("crop"), left: z.number().int().min(0), top: z.number().int().min(0), width: side, height: side }),
  /** Turn it; corners a turn opens up get the background. */
  z.object({ op: z.literal("rotate"), angle: z.number().min(-360).max(360), background: imageColour.default("transparent") }),
  /** Mirror it. */
  z.object({ op: z.literal("flip"), direction: z.enum(["horizontal", "vertical"]) }),
  /** Put another image on top: a logo, a badge. file is a template giving a file link. */
  z.object({
    op: z.literal("overlay"),
    file: z.string().min(1).max(2_000),
    gravity,
    /** Its width, as a share of the image's width (0.2 = a fifth). Left out: its own size. */
    scale: z.number().min(0.01).max(1).optional(),
    /** Space from the edge it sits against, in pixels. */
    margin: z.number().int().min(0).max(2_000).default(0),
    opacity: z.number().min(0).max(1).default(1),
  }),
  /** Write text on it: a title on a card, a caption. text is a template. */
  z.object({
    op: z.literal("text"),
    text: z.string().min(1).max(2_000),
    gravity,
    font: z.enum(["sans", "serif", "mono"]).default("sans"),
    bold: z.boolean().default(false),
    /** Letter height in pixels. */
    size: z.number().int().min(6).max(600).default(48),
    colour: imageColour.default("#ffffff"),
    /** A box behind the text, for reading over a photo. */
    background: imageColour.optional(),
    /** Space inside the box, and from the image's edge, in pixels. */
    padding: z.number().int().min(0).max(400).default(24),
    /** Lines wrap at this share of the image's width. */
    width: z.number().min(0.1).max(1).default(0.9),
    align: z.enum(["left", "centre", "right"]).default("left"),
  }),
  /** Blur or sharpen, or make it black and white. */
  z.object({ op: z.literal("adjust"), blur: z.number().min(0).max(100).optional(), sharpen: z.boolean().optional(), greyscale: z.boolean().optional() }),
  /** Save as this format. Without it, PNG. */
  z.object({ op: z.literal("format"), type: z.enum(["png", "jpeg", "webp", "avif"]), quality: z.number().int().min(1).max(100).default(85) }),
]);
export type ImageOp = z.infer<typeof imageOpSchema>;

/**
 * Edits images in the task, with no model and no cost (MVP item 7): resize, crop, rotate, flip, overlay a logo,
 * write text and pick a format, in order. It starts from the files `from` gives, or from a blank `canvas` for a
 * card; with `each`, every file is done the same way. What it makes is kept like any step's files.
 */
export const imageStepSchema = z
  .object({
    ...baseStep,
    kind: z.literal("image"),
    /** A template giving file links: {{steps.photo.files}} or {{input.photo}}. Left out: start from the canvas. */
    from: z.string().min(1).max(2_000).optional(),
    /** A blank image to start from, for cards made from text. */
    canvas: z.object({ width: side, height: side, background: imageColour.default("#0b0b0c") }).optional(),
    /** Do every image `from` gives; else only the first. At most 50. */
    each: z.boolean().default(false),
    ops: z.array(imageOpSchema).max(30).default([]),
    /** The file name, a template, without the extension. Left out: the step's key. */
    name: z.string().max(200).optional(),
  })
  .refine((s) => s.from || s.canvas, "An image step starts from files (from) or a blank canvas");

const mediaSeconds = z.number().min(0).max(86_400);
/** What a media step can save: video, an animated GIF, or sound. */
export const MEDIA_FORMATS = ["mp4", "webm", "gif", "mp3", "m4a", "wav", "ogg"] as const;
const mediaFormat = z.enum(MEDIA_FORMATS);
const mediaSide = z.number().int().min(16).max(3840);

/** One thing a media step does (MVP item 8). Each step does one; chain steps for more. */
export const mediaActionSchema = z.discriminatedUnion("do", [
  /** Stills from a video: one at `at` seconds (the middle when left out), or `count` spread evenly. */
  z.object({
    do: z.literal("frame"),
    at: mediaSeconds.optional(),
    count: z.number().int().min(1).max(20).default(1),
    width: mediaSide.optional(),
    type: z.enum(["jpeg", "png", "webp"]).default("jpeg"),
  }),
  /** A part of a video or a sound, from `start` to `end` seconds (the end when left out). */
  z
    .object({ do: z.literal("trim"), start: mediaSeconds.default(0), end: mediaSeconds.optional(), format: mediaFormat.optional() })
    .refine((a) => a.end === undefined || a.end > a.start, "A trim's end comes after its start"),
  /** Every file `from` gives, one after another. Videos take the first one's size. */
  z.object({ do: z.literal("join"), format: mediaFormat.optional() }),
  /** Images shown in turn, over a sound if `from` gives one: `seconds` each, or the sound's length shared out. */
  z.object({
    do: z.literal("slideshow"),
    seconds: z.number().min(0.5).max(600).optional(),
    width: mediaSide.optional(),
    height: mediaSide.optional(),
    format: z.enum(["mp4", "webm", "gif"]).default("mp4"),
  }),
  /** Text burned into a video, from `from` to `until` seconds (all of it when left out). */
  z.object({
    do: z.literal("caption"),
    text: z.string().min(1).max(2_000),
    position: z.enum(["top", "middle", "bottom"]).default("bottom"),
    size: z.number().int().min(8).max(300).default(48),
    colour: imageColour.default("#ffffff"),
    background: imageColour.optional(),
    from: mediaSeconds.optional(),
    until: mediaSeconds.optional(),
    format: mediaFormat.optional(),
  }),
  /** Another format: a video as WebM or GIF, the sound of a video as MP3, and so on. */
  z.object({
    do: z.literal("convert"),
    format: mediaFormat,
    width: mediaSide.optional(),
    fps: z.number().int().min(1).max(60).optional(),
    mute: z.boolean().default(false),
  }),
]);
export type MediaAction = z.infer<typeof mediaActionSchema>;

/**
 * Works on video and sound with ffmpeg, with no model and no cost (MVP item 8): a frame or thumbnails, a trim,
 * a join, images and a sound made into a video, a caption burned in, or another format. It runs as the task's
 * job, shows how far it has got, and keeps what it makes as the step's files.
 */
const storeTable = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/);
export const storeStepSchema = z.object({
  ...baseStep,
  kind: z.literal("store"),
  table: storeTable,
  operation: z.enum(["get", "set", "delete", "list"]),
  record: z.string().max(500).default(""),
  value: z.string().max(8192).default(""),
});

export const respondStepSchema = z.object({
  ...baseStep,
  kind: z.literal("respond"),
  status: z.number().int().min(200).max(599).default(200),
  headers: z.record(z.string().regex(/^(x-(?!accel|sendfile)[a-z0-9-]+|cache-control|retry-after|content-language)$/i), z.string().max(512).regex(/^[\x20-\x7e]*$/)).default({}),
  body: z.string().max(64000).default(""),
  file: z.boolean().default(false),
});

export const waitStepSchema = z.object({
  ...baseStep,
  kind: z.literal("wait"),
  waitFor: z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("duration"), seconds: z.number().int().min(1).max(31536000) }),
    z.object({ mode: z.literal("time"), at: z.iso.datetime({ local: true, precision: -1 }).refine(v => !v.endsWith("Z")), timeZone: z.string().min(1).max(80).refine(zone => {
      try { new Intl.DateTimeFormat("en", { timeZone: zone }); return /^[A-Za-z_]+(?:\/[a-zA-Z0-9_+-]+)*$/.test(zone); } catch { return false; }
    }) }),
    z.object({ mode: z.literal("webhook") }),
  ]),
});

/**
 * Ask (MVP item 31): send a question to anyone, by email or to a workspace channel, with a one-time link to a reply
 * page, and wait until they answer: in words, by choosing, or by filling in fields. The answer is the step's output
 * (the fields as JSON). Nobody answering in time fails the step, which its failure connector can handle.
 */
export const askStepSchema = z.object({
  ...baseStep,
  kind: z.literal("ask"),
  via: z.enum(["email", "channel"]).default("email"),
  /** Email: addresses, a template, comma between them. */
  to: z.string().max(1_000).default(""),
  /** Channel: one of the workspace's channels. */
  channelId: z.string().max(64).optional(),
  /** The question, a template in markdown. */
  question: z.string().min(1).max(10_000),
  reply: z.enum(["text", "choice", "form"]).default("text"),
  /** Choice: the answers to pick from. */
  choices: z.array(z.string().min(1).max(100)).max(10).default(["Yes", "No"]),
  /** Form: the fields to fill in. */
  fields: z.lazy(() => z.array(inputFieldSchema).max(30)).optional(),
  /** How long to wait for an answer. */
  timeoutHours: z.number().int().min(1).max(720).default(72),
});

export const mediaStepSchema = z.object({
  ...baseStep,
  kind: z.literal("media"),
  /** A template giving file links: {{steps.clip.files}}, {{input.video}}, or several lines of them. */
  from: z.string().min(1).max(2_000),
  action: mediaActionSchema,
  /** The file name, a template, without the extension. Left out: the step's key. */
  name: z.string().max(200).optional(),
  /** The most it may take, in seconds. */
  timeoutSec: z.number().int().min(10).max(1_800).default(600),
});

export const codeStepSchema = z.object({
  ...baseStep,
  kind: z.literal("code"),
  storeTable: storeTable.optional(),
  code: z.string().min(1).max(50_000),
  /** json: the returned value as JSON (the default). text: a string as it is, anything else as JSON. */
  output: z.enum(["json", "text"]).default("json"),
  /** How long it may run. Data steps finish in milliseconds; the limit stops loops that never end. */
  timeoutMs: z.number().int().min(100).max(10_000).default(2_000),
  memoryMb: z.number().int().min(8).max(256).default(64),
  /** Fixes Math.random's seed, to test a step or replay a choice. Otherwise it follows from the task and attempt. */
  seed: z.number().int().min(0).max(4_294_967_295).optional(),
});

/** Stop (WF-009): ends the task here, as done with a result or as failed with a reason. */
export const stopStepSchema = z.object({
  ...baseStep,
  kind: z.literal("stop"),
  outcome: z.enum(["succeed", "fail"]).default("succeed"),
  message: z.string().max(10_000).default(""),
});

export const stepSchema = z.discriminatedUnion("kind", [
  roleStepSchema,
  approvalStepSchema,
  toolStepSchema,
  lookupStepSchema,
  workspaceStepSchema,
  agentStepSchema,
  assistantStepSchema,
  vectorStepSchema,
  automationStepSchema,
  branchStepSchema,
  classifyStepSchema,
  mergeStepSchema,
  codeStepSchema,
  imageStepSchema,
  mediaStepSchema,
  waitStepSchema,
  askStepSchema,
  respondStepSchema,
  storeStepSchema,
  textStepSchema,
  stopStepSchema,
]);
export type BranchStep = z.infer<typeof branchStepSchema>;
export type AskStep = z.infer<typeof askStepSchema>;
export type ClassifyStep = z.infer<typeof classifyStepSchema>;
export type MergeStep = z.infer<typeof mergeStepSchema>;
export type TextStep = z.infer<typeof textStepSchema>;
export type CodeStep = z.infer<typeof codeStepSchema>;
export type ImageStep = z.infer<typeof imageStepSchema>;
export type MediaStep = z.infer<typeof mediaStepSchema>;
export type StopStep = z.infer<typeof stopStepSchema>;
export type RoleStep = z.infer<typeof roleStepSchema>;
export type ApprovalStep = z.infer<typeof approvalStepSchema>;
export type ToolStep = z.infer<typeof toolStepSchema>;
export type LookupStep = z.infer<typeof lookupStepSchema>;
export type WorkspaceStep = z.infer<typeof workspaceStepSchema>;
export type AgentStep = z.infer<typeof agentStepSchema>;
export type AutomationStep = z.infer<typeof automationStepSchema>;
/** Steps that hand work to an outside node and wait for it. */
export type ExternalStep = AgentStep | AutomationStep;
/** The port a role must be filled on for a step kind, or null when the step calls no role. */
export function portForStep(s: Step): "model@1" | "tool@1" | "agent@1" | "workflow@1" | "knowledge@1" | null {
  switch (s.kind) {
    case "role":
    case "classify":
    case "assistant":
    case "vectors":
      return "model@1";
    case "tool":
      return "tool@1";
    case "lookup":
      return "knowledge@1";
    case "agent":
      return "agent@1";
    case "automation":
      return "workflow@1";
    default:
      return null;
  }
}
export type Step = z.infer<typeof stepSchema>;
export type StepKind = Step["kind"];

/** Where the node editor draws a step. Only the editor reads it. */
export const nodePositionSchema = z.object({ x: z.number().min(-100_000).max(100_000), y: z.number().min(-100_000).max(100_000) });
export type NodePosition = z.infer<typeof nodePositionSchema>;

/** A sticky note on the canvas. Only the editor reads it. */
export const canvasNoteSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,40}$/i),
  x: z.number().min(-100_000).max(100_000),
  y: z.number().min(-100_000).max(100_000),
  /** Markdown. For a group frame, its first line is the frame's title. */
  text: z.string().max(4_000).default(""),
  /** A sticky note, or a frame drawn around a group of steps that move with it (MVP item 25). */
  kind: z.enum(["note", "group"]).optional(),
  /** A frame's size. Notes size to their text. */
  w: z.number().min(120).max(10_000).optional(),
  h: z.number().min(80).max(10_000).optional(),
  color: z.enum(["amber", "navy", "green", "red", "grey"]).optional(),
});
export type CanvasNote = z.infer<typeof canvasNoteSchema>;

/** Steps whose failure a connector can catch: the ones that call something. */
export const canFail = (s: Step) =>
  s.kind === "role" || s.kind === "tool" || s.kind === "lookup" || s.kind === "workspace" || s.kind === "classify" || s.kind === "assistant" || s.kind === "vectors" || s.kind === "agent" || s.kind === "automation" || s.kind === "code" || s.kind === "image" || s.kind === "media" || (s.kind === "merge" && (s.mode === "key" || s.mode === "position"));

/** The named outputs of a step: an If/Switch's cases and "else", an AI router's categories and "other". */
export function portsOf(s: Step): { key: string; label: string }[] {
  if (s.kind === "branch") return [...s.cases.map((c) => ({ key: c.key, label: c.label })), { key: "else", label: "Else" }];
  if (s.kind === "classify") return [...s.categories.map((c) => ({ key: c.key, label: c.label })), ...(s.other ? [{ key: "other", label: "Other" }] : [])];
  return [];
}

export const needKey = (n: Need): string => (typeof n === "string" ? n : n.step);

/** A connector with both ends named. */
export interface Edge {
  from: string;
  to: string;
  type: ConnectorType;
  when?: Condition;
  port?: string;
  note?: string;
  label?: string;
}

/** Every connector in the workflow, with the linear default written out. */
export function edgesOf(def: Pick<WorkflowDefinition, "steps">): Edge[] {
  return def.steps.flatMap((step, i) => {
    const prev = def.steps[i - 1];
    const needs: Need[] = step.needs ?? (prev ? [prev.key] : []);
    return needs.map((n): Edge => {
      if (typeof n === "string") return { from: n, to: step.key, type: "always" };
      const { step: from, ...rest } = n;
      return { from, to: step.key, ...rest, type: rest.type ?? "always" };
    });
  });
}

/** A connector in its stored form: a plain key when it carries nothing but "always". */
export function toNeed(e: Omit<Edge, "to">): Need {
  const extra = e.type !== "always" || e.port || e.note || e.label || e.when;
  if (!extra) return e.from;
  return {
    step: e.from,
    type: e.type,
    ...(e.type === "if" && e.when ? { when: e.when } : {}),
    ...(e.port ? { port: e.port } : {}),
    ...(e.note ? { note: e.note } : {}),
    ...(e.label ? { label: e.label } : {}),
  };
}

/**
 * Whether a connector is taken, given the step before's state. Shared by the
 * engine and the editor. `chosen` is the outputs an If/Switch or router took.
 */
export function connectorTaken(
  edge: Edge,
  source: { status: "succeeded" | "skipped" | "failed" | "not_taken"; output: string; chosen?: string[] },
  siblings: Edge[],
): boolean {
  if (source.status === "not_taken") return false;
  if (source.status === "failed") return edge.type === "error";
  if (edge.type === "error") return false;
  // A skipped step (no node, or turned off) passes through: every output is open.
  if (edge.port && source.status === "succeeded" && source.chosen && !source.chosen.includes(edge.port)) return false;
  if (edge.type === "if") return !!edge.when && testCondition(edge.when, source.output);
  if (edge.type === "else") {
    return !siblings.some((e) => e.type === "if" && (e.port ?? "") === (edge.port ?? "") && !!e.when && testCondition(e.when, source.output));
  }
  return true;
}

export const workflowDefinitionSchema = z
  .object({
    version: z.literal(1),
    steps: z.array(stepSchema).min(1).max(200),
    /** Which step's output becomes the run's output. Defaults to the last step that produces text. */
    output: stepKey.optional(),
    /** Node positions for the editor, by step key. The brief's node is "_brief". */
    layout: z.record(z.string(), nodePositionSchema).optional(),
    /** Sticky notes on the canvas. */
    notes: z.array(canvasNoteSchema).max(100).optional(),
    /**
     * Pinned outputs by step key (MVP item 20): test runs use them instead of running the step. Only drafts hold
     * pins; publishing drops them, and tasks that are not tests never read them.
     */
    pins: z.record(stepKey, z.string().max(65_536)).optional(),
  })
  .superRefine((def, ctx) => {
    const keys = new Set<string>();
    for (const step of def.steps) {
      if (keys.has(step.key)) {
        ctx.addIssue({ code: "custom", message: `Duplicate step key "${step.key}".` });
      }
      keys.add(step.key);
    }
    for (const step of def.steps) {
      for (const dep of (step.needs ?? []).map(needKey)) {
        if (!keys.has(dep)) ctx.addIssue({ code: "custom", message: `Step "${step.key}" needs unknown step "${dep}".` });
        if (dep === step.key) ctx.addIssue({ code: "custom", message: `Step "${step.key}" cannot need itself.` });
      }
      if (step.kind === "approval") {
        for (const r of step.revises) {
          if (!keys.has(r)) ctx.addIssue({ code: "custom", message: `Approval "${step.key}" revises unknown step "${r}".` });
        }
      }
    }
    const byKey = new Map(def.steps.map((st) => [st.key, st]));
    for (const step of def.steps) {
      const seen = new Set<string>();
      for (const from of (step.needs ?? []).map(needKey)) {
        if (seen.has(from)) ctx.addIssue({ code: "custom", message: `Step "${step.key}" is connected from "${from}" twice.` });
        seen.add(from);
      }
      if (step.kind === "branch" && new Set(step.cases.map((c) => c.key)).size !== step.cases.length) {
        ctx.addIssue({ code: "custom", message: `Step "${step.key}" has two cases with the same key.` });
      }
      if (step.kind === "classify" && new Set(step.categories.map((c) => c.key)).size !== step.categories.length) {
        ctx.addIssue({ code: "custom", message: `Step "${step.key}" has two categories with the same key.` });
      }
    }
    for (const step of def.steps) {
      if (!step.loop) continue;
      if (step.kind === "stop") ctx.addIssue({ code: "custom", message: `The Stop step "${step.key}" cannot loop.` });
      else if (!byKey.has(step.loop.to)) ctx.addIssue({ code: "custom", message: `Step "${step.key}" loops back to unknown step "${step.loop.to}".` });
      else if (!upstreamOf(def as WorkflowDefinition, step.key).has(step.loop.to)) {
        ctx.addIssue({ code: "custom", message: `Step "${step.key}" can only loop back to itself or a step that runs before it, not "${step.loop.to}".` });
      }
    }
    // Every connector, the implicit "previous step" ones included.
    for (const e of edgesOf(def as WorkflowDefinition)) {
      const source = byKey.get(e.from);
      if (!source) continue;
      if (source.kind === "stop") ctx.addIssue({ code: "custom", message: `Nothing can run after the Stop step "${e.from}".` });
      if (e.type === "if" && !e.when) ctx.addIssue({ code: "custom", message: `The connector from "${e.from}" to "${e.to}" is "Only if" but has no rule.` });
      if (e.type === "error" && !canFail(source)) ctx.addIssue({ code: "custom", message: `"${e.from}" cannot fail, so an "On failure" connector from it never runs.` });
      const ports = portsOf(source).map((p) => p.key);
      if (e.port && !ports.includes(e.port)) ctx.addIssue({ code: "custom", message: `"${e.from}" has no output "${e.port}".` });
      if (!e.port && ports.length && e.type !== "error") ctx.addIssue({ code: "custom", message: `Choose which output of "${e.from}" connects to "${e.to}".` });
    }
    for (const step of def.steps) {
      if (step.kind === "workspace" && step.detached && step.repeat && step.repeat.mode !== "each")
        ctx.addIssue({ code: "custom", message: "Background tasks run once or once per item." });
      if (step.kind === "workspace" && step.repeat?.mode === "each" && !/\{\{\s*(input|steps)\./i.test(step.repeat.items)) {
        ctx.addIssue({ code: "custom", message: `Step "${step.key}" repeats for each item of a list, but its list names no input or step.` });
      }
    }
    if (def.output && !keys.has(def.output)) {
      ctx.addIssue({ code: "custom", message: `Workflow output names unknown step "${def.output}".` });
    }
    const cycle = findCycle(resolveNeeds(def as WorkflowDefinition));
    if (cycle) ctx.addIssue({ code: "custom", message: `Steps form a cycle: ${cycle.join(" -> ")}.` });
  });
export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;

/** Dependencies of each step with the linear default applied. */
export function resolveNeeds(def: Pick<WorkflowDefinition, "steps">): Map<string, string[]> {
  const needs = new Map<string, string[]>();
  def.steps.forEach((step, i) => {
    const prev = def.steps[i - 1];
    needs.set(step.key, step.needs ? step.needs.map(needKey) : prev ? [prev.key] : []);
  });
  return needs;
}

/** `key` and every step it needs, directly or transitively. */
export function upstreamOf(def: Pick<WorkflowDefinition, "steps">, key: string): Set<string> {
  const needs = resolveNeeds(def);
  const result = new Set<string>();
  const visit = (k: string) => {
    if (result.has(k)) return;
    result.add(k);
    for (const d of needs.get(k) ?? []) visit(d);
  };
  visit(key);
  return result;
}

/**
 * The workflow cut down to `until` and what it needs, for running a task
 * type "up to a step". Every step's needs are written out, because the
 * linear default would otherwise point at steps that were cut.
 */
export function truncateWorkflow(def: WorkflowDefinition, until: string): WorkflowDefinition {
  const keep = upstreamOf(def, until);
  const pins = def.pins ? Object.fromEntries(Object.entries(def.pins).filter(([k]) => keep.has(k))) : undefined;
  return {
    version: 1,
    ...(pins && Object.keys(pins).length ? { pins } : {}),
    steps: def.steps
      .map((s, i): Step => ({ ...s, needs: s.needs ?? (def.steps[i - 1] ? [def.steps[i - 1]!.key] : []) }))
      .filter((s) => keep.has(s.key))
      .map((s) => {
        const next = { ...s, needs: (s.needs ?? []).filter((n) => keep.has(needKey(n))) };
        return next.kind === "approval" ? { ...next, revises: next.revises.filter((r) => keep.has(r)) } : next;
      }),
    output: until,
  };
}

/**
 * Steps a pin can stand in for in a test run (MVP item 20): those whose output is plain data. Branches and
 * classifiers choose a route, approvals wait for people, and image and media steps make files a pin can't hold.
 */
export const PINNABLE_KINDS: ReadonlySet<StepKind> = new Set<StepKind>(["role", "tool", "lookup", "agent", "automation", "code", "workspace", "store", "wait", "text", "merge"]);

/** The same workflow with every step's needs written out, so it reads the same as a graph. */
export function explicitNeeds(def: WorkflowDefinition): WorkflowDefinition {
  return { ...def, steps: def.steps.map((s, i) => ({ ...s, needs: s.needs ?? (def.steps[i - 1] ? [def.steps[i - 1]!.key] : []) })) };
}

/**
 * The steps a loop runs again: `to` and everything after it. Steps after the
 * loop's end wait for its last round, so re-running them is harmless; side
 * branches that already ran see each round too.
 */
export function loopBody(def: Pick<WorkflowDefinition, "steps">, step: Pick<Step, "key" | "loop">): Set<string> {
  if (!step.loop) return new Set();
  return downstreamOf(def, [step.loop.to]);
}

/** The steps between a loop's start and its end, both included: what one round is. */
export function loopRound(def: Pick<WorkflowDefinition, "steps">, step: Pick<Step, "key" | "loop">): Set<string> {
  if (!step.loop) return new Set();
  const up = upstreamOf(def, step.key);
  return new Set([...downstreamOf(def, [step.loop.to])].filter((k) => up.has(k)));
}

/** True when adding the edge from -> to (to needs from) would make a cycle. */
export function wouldCycle(def: Pick<WorkflowDefinition, "steps">, from: string, to: string): boolean {
  return from === to || upstreamOf(def, from).has(to);
}

/**
 * Rename a step and every reference to it: needs, revises, the output,
 * the layout, {{steps.key...}} in templates and steps.key in code steps.
 */
export function renameStep(def: WorkflowDefinition, from: string, to: string): WorkflowDefinition {
  const ref = new RegExp(`(\\{\\{\\s*steps\\.)${from}(?=[.\\s}|\\[])`, "gi");
  // In code: steps.key and steps["key"].
  const inCode = new RegExp(`(\\bsteps\\.)${from}\\b|(\\bsteps\\[\\s*["'])${from}(?=["']\\s*\\])`, "g");
  const swap = (k: string) => (k === from ? to : k);
  const text = (t: string) => t.replace(ref, `$1${to}`);
  const steps = def.steps.map((s): Step => {
    const base = {
      ...s,
      key: swap(s.key),
      ...(s.needs ? { needs: s.needs.map((n) => (typeof n === "string" ? swap(n) : { ...n, step: swap(n.step) })) } : {}),
      ...(s.loop ? { loop: { ...s.loop, to: swap(s.loop.to) } } : {}),
    };
    switch (base.kind) {
      case "role":
        return { ...base, prompt: text(base.prompt), ...(base.attach ? { attach: base.attach.map(text) } : {}) };
      case "assistant":
        return { ...base, prompt: text(base.prompt), ...(base.memory ? { memory: { ...base.memory, key: text(base.memory.key) } } : {}) };
      case "vectors":
        return { ...base, source: text(base.source), doc: text(base.doc), query: text(base.query) };
      case "approval":
        return { ...base, show: text(base.show), revises: base.revises.map(swap) };
      case "tool":
        return {
          ...base,
          args: Object.fromEntries(Object.entries(base.args).map(([k, v]) => [k, text(v)])),
          ...(base.files ? { files: Object.fromEntries(Object.entries(base.files).map(([k, v]) => [k, text(v)])) } : {}),
        };
      case "lookup":
        return { ...base, query: text(base.query) };
      case "agent":
        return {
          ...base,
          prompt: text(base.prompt),
          data: Object.fromEntries(Object.entries(base.data).map(([k, v]) => [k, text(v)])),
          ...(base.attach ? { attach: base.attach.map(text) } : {}),
        };
      case "automation":
        return {
          ...base,
          inputs: Object.fromEntries(Object.entries(base.inputs).map(([k, v]) => [k, text(v)])),
          ...(base.files ? { files: Object.fromEntries(Object.entries(base.files).map(([k, v]) => [k, text(v)])) } : {}),
        };
      case "workspace":
        return {
          ...base,
          inputs: Object.fromEntries(Object.entries(base.inputs).map(([k, v]) => [k, text(v)])),
          ...(base.repeat?.mode === "each" ? { repeat: { ...base.repeat, items: text(base.repeat.items) } } : {}),
        };
      case "branch":
      case "classify":
        return { ...base, value: text(base.value) };
      case "text":
        return { ...base, template: text(base.template) };
      case "image":
        return {
          ...base,
          ...(base.from ? { from: text(base.from) } : {}),
          ...(base.name ? { name: text(base.name) } : {}),
          ops: base.ops.map((o) => (o.op === "overlay" ? { ...o, file: text(o.file) } : o.op === "text" ? { ...o, text: text(o.text) } : o)),
        };
      case "store": return { ...base, record: text(base.record), value: text(base.value) };
      case "respond": return { ...base, body: text(base.body) };
      case "wait": return base;
      case "ask": return { ...base, to: text(base.to), question: text(base.question) };
      case "media":
        return {
          ...base,
          from: text(base.from),
          ...(base.name ? { name: text(base.name) } : {}),
          action: base.action.do === "caption" ? { ...base.action, text: text(base.action.text) } : base.action,
        };
      case "stop":
        return { ...base, message: text(base.message) };
      case "merge":
        return base;
      case "code":
        return { ...base, code: base.code.replace(inCode, (_m, dot: string | undefined, bracket: string | undefined) => `${dot ?? bracket}${to}`) };
    }
  });
  const layout = def.layout ? Object.fromEntries(Object.entries(def.layout).map(([k, v]) => [swap(k), v])) : undefined;
  const pins = def.pins ? Object.fromEntries(Object.entries(def.pins).map(([k, v]) => [swap(k), v])) : undefined;
  return { ...def, steps, ...(def.output ? { output: swap(def.output) } : {}), ...(layout ? { layout } : {}), ...(pins ? { pins } : {}) };
}

/**
 * Positions for steps the layout does not place: columns by how deep a step
 * is in the graph, rows in definition order. The brief sits in column 0.
 * With `heightOf`, tall nodes (many outputs) push the next row down so nodes never overlap.
 */
export function autoLayout(
  def: Pick<WorkflowDefinition, "steps" | "layout">,
  gapX = 280,
  gapY = 132,
  heightOf?: (s: Step) => number,
): Record<string, NodePosition> {
  const needs = resolveNeeds(def);
  const depth = new Map<string, number>();
  const depthOf = (k: string, seen = new Set<string>()): number => {
    const known = depth.get(k);
    if (known !== undefined) return known;
    if (seen.has(k)) return 0;
    seen.add(k);
    const d = 1 + Math.max(0, ...(needs.get(k) ?? []).map((n) => depthOf(n, seen)));
    depth.set(k, d);
    return d;
  };
  // The next free y in each column.
  const next = new Map<number, number>();
  const out: Record<string, NodePosition> = { _brief: def.layout?._brief ?? { x: 40, y: 40 } };
  for (const step of def.steps) {
    const d = depthOf(step.key);
    const y = next.get(d) ?? 40;
    next.set(d, y + (heightOf ? Math.max(gapY, heightOf(step) + 54) : gapY));
    out[step.key] = def.layout?.[step.key] ?? { x: 40 + d * gapX, y };
  }
  return out;
}

/** Every step that depends on `key`, directly or transitively. */
export function downstreamOf(def: Pick<WorkflowDefinition, "steps">, keys: string[]): Set<string> {
  const needs = resolveNeeds(def);
  const result = new Set<string>(keys);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [step, deps] of needs) {
      if (!result.has(step) && deps.some((d) => result.has(d))) {
        result.add(step);
        grew = true;
      }
    }
  }
  return result;
}

function findCycle(needs: Map<string, string[]>): string[] | null {
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const visit = (node: string): string[] | null => {
    const s = state.get(node);
    if (s === "done") return null;
    if (s === "visiting") return [...stack.slice(stack.indexOf(node)), node];
    state.set(node, "visiting");
    stack.push(node);
    for (const dep of needs.get(node) ?? []) {
      const found = visit(dep);
      if (found) return found;
    }
    stack.pop();
    state.set(node, "done");
    return null;
  };
  for (const node of needs.keys()) {
    const found = visit(node);
    if (found) return found;
  }
  return null;
}

// ------------------------------------------------------------ Task types, roles

export const inputFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]*$/),
  label: z.string(),
  /**
   * file: a file chosen when the task starts (at most 50 MB); templates read it as its link. The others (MVP item
   * 29) are checked when a task starts and shown as the right control in forms: a choice from `options`, a yes or
   * no ("yes"/"no"), a number within `min` and `max`, a date (YYYY-MM-DD), an email address or a link.
   */
  type: z.enum(["text", "longtext", "file", "number", "email", "url", "date", "select", "checkbox"]).default("text"),
  required: z.boolean().default(true),
  placeholder: z.string().optional(),
  /** The choices of a select field. */
  options: z.array(z.string().min(1).max(200)).max(100).optional(),
  /**
   * A select field's choices read from an API instead of `options`: a GET of `path` through `role`, a workspace role
   * filled by a REST API connection. `list` is the dotted path to the list in the answer (found by itself when it is
   * the answer, `data`, `items`, `models` or `results`); `value` and `label` name each item's fields (default `id`);
   * `contains` keeps only choices with that text.
   */
  optionsFrom: z
    .object({
      role: z.string().regex(/^[a-z][a-z0-9_]*$/),
      path: z.string().min(1).max(500).regex(/^\/?[^\s:]*$/, "Give a path under the connection's base URL, such as /models"),
      list: z.string().max(100).optional(),
      value: z.string().max(100).optional(),
      label: z.string().max(100).optional(),
      contains: z.string().max(100).optional(),
    })
    .optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  /** The page of a hosted form this field is on, from 1 (MVP item 29). */
  page: z.number().int().min(1).max(20).optional(),
  /** A short hint under the field in forms. */
  help: z.string().max(300).optional(),
  /** Set once in the workflow: used whenever a task's brief leaves the field empty. */
  default: z.string().max(50_000).optional(),
});
export type InputField = z.infer<typeof inputFieldSchema>;

/** The brief with each empty field filled from the workflow's default for it, when it has one. */
export function withDefaults(fields: InputField[], brief: Record<string, string>): Record<string, string> {
  const out = { ...brief };
  for (const f of fields) {
    if ((out[f.key] === undefined || out[f.key] === "") && f.default) out[f.key] = f.default;
  }
  return out;
}

export const taskTypeTemplateSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_-]*$/),
  name: z.string(),
  description: z.string().default(""),
  inputFields: z.array(inputFieldSchema).min(1),
  workflow: workflowDefinitionSchema,
});
export type TaskTypeTemplate = z.infer<typeof taskTypeTemplateSchema>;

export const roleTemplateSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]*$/),
  name: z.string(),
  description: z.string().default(""),
  instructions: z.string().default(""),
  /** The port a node must implement to fill this role (MKT-006). */
  port: z.enum(["model@1", "tool@1", "agent@1", "workflow@1", "knowledge@1"]).default("model@1"),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
});
export type RoleTemplate = z.infer<typeof roleTemplateSchema>;

export const workspaceTemplateSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  roles: z.array(roleTemplateSchema).min(1),
  taskTypes: z.array(taskTypeTemplateSchema).min(1),
  budget: z.object({ taskUsd: z.number().positive(), monthUsd: z.number().positive() }),
});
export type WorkspaceTemplate = z.infer<typeof workspaceTemplateSchema>;

/**
 * A task type as a file (MVP items 24 and 27): what Export downloads, Import reads, and the gallery ships. It
 * carries the roles its steps call, so another workspace can add the ones it lacks. Pins never travel.
 */
export const taskTypeFileSchema = z.object({
  ubyss: z.literal("task-type@1"),
  taskType: taskTypeTemplateSchema,
  roles: z.array(roleTemplateSchema).max(50).default([]),
  /** For the gallery: what it is for, in a line, and words to find it by. */
  summary: z.string().max(200).optional(),
  tags: z.array(z.string().max(30)).max(8).optional(),
});
export type TaskTypeFile = z.infer<typeof taskTypeFileSchema>;

/** Read a task type file, or a bare task type (as the API returns one), into the file shape. */
export function readTaskTypeFile(data: unknown): { ok: true; file: TaskTypeFile } | { ok: false; problems: string[] } {
  const wrapped = data && typeof data === "object" && "ubyss" in data ? data : { ubyss: "task-type@1", taskType: data, roles: [] };
  const parsed = taskTypeFileSchema.safeParse(wrapped);
  if (parsed.success) return { ok: true, file: parsed.data };
  return { ok: false, problems: parsed.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "file"}: ${i.message}`) };
}

/** Validate a brief against a task type's fields (TASK-001). Returns error messages. */
/** A file field's value: the link of one uploaded file. */
export const FILE_LINK = /^(?:https?:\/\/[^/\s]+)?\/v1\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What is wrong with one typed value, or null. Shared by the server and forms in the browser. */
export function fieldProblem(field: InputField, value: string): string | null {
  const v = value.trim();
  switch (field.type) {
    case "number": {
      const n = Number(v);
      if (!v || !Number.isFinite(n)) return `${field.label} must be a number.`;
      if (field.min !== undefined && n < field.min) return `${field.label} must be ${field.min} or more.`;
      if (field.max !== undefined && n > field.max) return `${field.label} must be ${field.max} or less.`;
      return null;
    }
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? null : `${field.label} must be an email address.`;
    case "url":
      return /^https?:\/\/\S+$/i.test(v) ? null : `${field.label} must be a link starting with http:// or https://.`;
    case "date":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? null : `${field.label} must be a date (YYYY-MM-DD).`;
    case "select":
      // Choices read from an API change over time; the API itself turns down one it doesn't know.
      if (field.optionsFrom) return null;
      return (field.options ?? []).includes(value) ? null : `${field.label} must be one of: ${(field.options ?? []).join(", ")}.`;
    case "checkbox":
      return v === "yes" || v === "no" ? null : `${field.label} must be yes or no.`;
    default:
      return null;
  }
}

export function validateBrief(fields: InputField[], brief: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const field of fields) {
    const value = brief[field.key];
    if (value === undefined || value === null || value === "") {
      if (field.required) errors.push(`${field.label} is required.`);
      continue;
    }
    if (typeof value !== "string") errors.push(`${field.label} must be text.`);
    else if (field.type === "file" && !FILE_LINK.test(value)) errors.push(`${field.label} needs a file: upload it first and give its link (/v1/files/…).`);
    else if (fieldProblem(field, value)) errors.push(fieldProblem(field, value)!);
    else if (value.length > 50_000) errors.push(`${field.label} is longer than 50,000 characters.`);
  }
  const known = new Set(fields.map((f) => f.key));
  for (const key of Object.keys(brief)) {
    if (!known.has(key)) errors.push(`Unknown field "${key}".`);
  }
  return errors;
}

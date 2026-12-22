import type { ErrorCode, NodeCall, NodeEvent, NodeInput } from "./call";

/**
 * Ports (SRS 4.11): typed, versioned interfaces a module plugs into.
 * Core code only knows these; it never names an outside product.
 */
export const portNames = [
  "model",
  "agent",
  "workflow",
  "tool",
  "knowledge",
  "trigger",
  "channel",
  "speech",
  "device",
  "storage",
  "media",
  "identity",
  "secrets",
] as const;
export type PortName = (typeof portNames)[number];

/** A port with its major version, for example "model@1". */
export type PortRef = `${PortName}@${number}`;

export function parsePortRef(ref: string): { port: PortName; major: number } {
  const match = /^([a-z]+)@(\d+)$/.exec(ref);
  if (!match || !(portNames as readonly string[]).includes(match[1]!)) {
    throw new Error(`Invalid port reference "${ref}". Expected <port>@<major>, e.g. model@1.`);
  }
  return { port: match[1] as PortName, major: Number(match[2]) };
}

/** What every port call receives besides its own arguments. */
export interface CallContext {
  call: NodeCall;
  signal: AbortSignal;
  emit(event: Omit<NodeEvent, "at">): void;
}

// ---------------------------------------------------------------- Model port

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface Pricing {
  /** USD per 1M input tokens. */
  inputPerMTok: number;
  /** USD per 1M output tokens. */
  outputPerMTok: number;
  /** USD per 1M input tokens read from the prompt cache. Omitted: 0.1x the input price. */
  cacheReadPerMTok?: number;
  /** USD per 1M input tokens written to the prompt cache. Omitted: 1.25x the input price. */
  cacheWritePerMTok?: number;
}

/** Where a model's price came from: the module's own list, the shared model catalog, or free (local and plan). */
export type PriceSource = "module" | "catalog" | "free";

/** What a model can make besides text. */
export const mediaKinds = ["image", "video", "audio"] as const;
export type MediaKind = (typeof mediaKinds)[number];

export interface ModelInfo {
  /** A video model which always produces clips of one length. */
  fixedVideoSeconds?: number;
  id: string;
  displayName?: string;
  pricing?: Pricing;
  /**
   * What the model makes. Omitted means text only. A model listed with
   * "image" can be the role behind an image step, and so on. "embedding" marks a model only for vector steps.
   */
  makes?: ("text" | MediaKind | "embedding")[];
  /** Flat prices for media, when the provider charges per item rather than per token. */
  mediaPricing?: { perImageUsd?: number; perSecondUsd?: number; perMCharsUsd?: number };
  /** Filled in by Ubyss from the model catalog when the module does not say. */
  priceSource?: PriceSource;
  /** When the catalog last checked the price (ISO time), for prices from the catalog. */
  priceCheckedAt?: string;
  /** Most tokens the model reads in one call. */
  contextTokens?: number;
  /** Most tokens the model writes in one call. */
  maxOutputTokens?: number;
  /** What the model can do, where the catalog knows. */
  supports?: { tools?: boolean; vision?: boolean; pdf?: boolean; json?: boolean; reasoning?: boolean };
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /**
   * Files the model reads with this message: images and PDFs, as bytes. Only sent to a module whose model port
   * says it `reads` them; text files are put in `content` instead.
   */
  attachments?: MediaFile[];
  /** An assistant turn that called tools (MVP item 37): the calls, in order. */
  toolCalls?: ModelToolCall[];
  /** A user turn carrying what those calls returned. */
  toolResults?: { id: string; content: string; isError?: boolean }[];
}

/** Texts to turn into vectors, in order (MVP item 38). */
export interface EmbedRequest {
  model: string;
  input: string[];
}

export interface EmbedResult {
  /** One vector per input, in the same order. */
  vectors: number[][];
  model: string;
  usage: { inputTokens: number };
}

/** A tool the model may call (MVP item 37). */
export interface ModelTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface ModelToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface GenerateRequest {
  model: string;
  system?: string;
  messages: ChatMessage[];
  maxTokens: number;
  effort?: Effort;
  responseFormat?: "text" | "json";
  /**
   * A hint for how varied the answer may be: 0 asks for the same answer to the same input, as an
   * approval decider needs. Modules whose models cannot take it ignore it.
   */
  temperature?: number;
  /** Tools the model may call. Only sent to a module whose port says `toolCalling`. */
  tools?: ModelTool[];
}

export interface GenerateResult {
  text: string;
  /** The tools the model asked to call, when the request offered some. */
  toolCalls?: ModelToolCall[];
  model: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    /** Prompt-cache reads and writes, when the provider reports them. */
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
  /** "estimated" when the provider returned no usage and the module counted characters. */
  usageSource?: "reported" | "estimated";
  stopReason: string;
}

/** A file a model made, or one handed to it to work from. */
export interface MediaFile {
  mimeType: string;
  data: Uint8Array;
  /** A file name to save it as, without a folder. */
  name?: string;
  width?: number;
  height?: number;
  /** Length of a video or sound, in seconds. */
  seconds?: number;
}

export interface MediaRequest {
  model: string;
  kind: MediaKind;
  /** What to make, in words. */
  prompt: string;
  system?: string;
  /** Files to work from: an image to edit, a reference picture. */
  inputs?: MediaFile[];
  /** "1024x1024", "1536x1024", "1024x1536" or "auto" for images; "1280x720" and the like for video. */
  size?: string;
  quality?: "low" | "medium" | "high" | "auto";
  /** Video length. */
  seconds?: number;
  /** Speech: the voice to use. */
  voice?: string;
}

export interface MediaResult {
  files: MediaFile[];
  /** Words that came with the files: the prompt the model actually used, a caption. */
  text?: string;
  model: string;
  usage: GenerateResult["usage"];
  usageSource?: "reported" | "estimated";
  /** The price of the call, when the provider charges per item and the module knows it. */
  costUsd?: number;
}

export interface ModelPortV1 {
  listModels(): Promise<ModelInfo[]>;
  generate(req: GenerateRequest, ctx: CallContext): Promise<GenerateResult>;
  /**
   * Make an image, a video or a sound. Optional: modules that only write text
   * leave it out, and steps that ask them for media fail before any spend.
   */
  generateMedia?(req: MediaRequest, ctx: CallContext): Promise<MediaResult>;
  /** True when generate takes `tools` and returns `toolCalls` natively; otherwise Ubyss uses a JSON protocol. */
  toolCalling?: boolean;
  /** Turn texts into vectors for search (MVP item 38). Optional: modules without embedding models leave it out. */
  embed?(req: EmbedRequest, ctx: CallContext): Promise<EmbedResult>;
  /**
   * The files this module can hand its models with a message (ChatMessage.attachments). A module that leaves it
   * out is never sent files: a step that attaches one fails before any spend, instead of the files being dropped.
   */
  reads?: FileReads | (() => Promise<FileReads>);
}

/** Which files a model can read with a message. */
export interface FileReads {
  image?: boolean;
  pdf?: boolean;
}

/**
 * A file handed to an agent, a tool or an outside workflow, as plain JSON so it crosses CMP, bridges and HTTP:
 * the bytes are base64.
 */
export interface FileInput {
  name: string;
  mimeType: string;
  /** The bytes, base64. */
  data: string;
  bytes: number;
}

// ----------------------------------------------------------------- Tool port

/**
 * A typed field of a tool's action (MVP item 35): what the editor shows instead of a free argument. A field with
 * `dynamic` has its choices loaded live from the account (`options`), reloaded when a field in `dependsOn` changes.
 * Every field also takes a template, so a task can fill it.
 */
export interface ToolField {
  key: string;
  label: string;
  type: "text" | "longtext" | "number" | "boolean" | "select";
  required?: boolean;
  help?: string;
  /** Fixed choices for a select. */
  choices?: { value: string; label: string }[];
  /** Choices come from the account, through ToolPortV1.options. */
  dynamic?: boolean;
  /** Fields whose values the live choices depend on. */
  dependsOn?: string[];
}

export interface ToolOption {
  value: string;
  label: string;
}

export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  /** Writes default to sensitive until reviewed (SRS 5.1). */
  sensitive?: boolean;
  /** A short name for people, like "Post a message". */
  label?: string;
  /** Typed fields, in order, for the editor (MVP item 35). */
  fields?: ToolField[];
}

/** An input schema from typed fields: numbers and booleans may still come as text from a template. */
export function schemaOfFields(fields: ToolField[]): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: fields.filter((f) => f.required).map((f) => f.key),
    properties: Object.fromEntries(
      fields.map((f) => [f.key, { ...(f.type === "number" ? { type: ["number", "string"] } : f.type === "boolean" ? { type: ["boolean", "string"] } : { type: "string" }), description: f.help ?? f.label }]),
    ),
  };
}

export interface ToolPortV1 {
  listTools(): Promise<ToolInfo[]>;
  /** Live choices for a dynamic field, given the values already chosen (MVP item 35). */
  options?(tool: string, field: string, values: Record<string, string>, ctx: { signal?: AbortSignal }): Promise<ToolOption[]>;
  call(name: string, args: Record<string, unknown>, ctx: CallContext): Promise<{ data: unknown; files?: MediaFile[] }>;
}

// ---------------------------------------------------------------- Agent port

/** What an outside node reports it spent, when it knows (COST-006). */
export interface ReportedUsage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export interface AgentSkill {
  id: string;
  name?: string;
  description?: string;
}

export interface AgentRunInput {
  /** One of listSkills(); omitted means the agent's default. */
  skill?: string;
  text: string;
  data?: Record<string, unknown>;
  /** Files the step attaches. Only sent to a port whose `takesFiles` says so. */
  files?: FileInput[];
}

/**
 * A run the agent is doing. Kept in the step's checkpoint, so it must be
 * plain JSON: after a restart the orchestrator passes it back to resume watching.
 */
export interface AgentRunHandle {
  externalRunId: string;
  /** Anything else the module needs to find the run again. */
  state?: Record<string, unknown>;
}

export type AgentEvent =
  | { type: "progress"; text: string }
  /** The agent needs an answer or an approval from a person (MESH-006). */
  | { type: "needs_input"; prompt: string }
  | { type: "completed"; text: string; data?: unknown; usage?: ReportedUsage }
  | { type: "failed"; message: string; code?: ErrorCode; retryable?: boolean };

/**
 * Agent port (SRS 4.11): long-running agents with their own tools and memory.
 * streamEvents may be called again for a run already under way (after a
 * restart or a dropped connection). It yields what happens from then on, and a
 * finished run yields its final event again.
 */
export interface AgentPortV1 {
  /**
   * The agent takes files with a run (AgentRunInput.files). Left out: a step that attaches files fails before any
   * spend, instead of the files being dropped. A function when the answer comes from the module process (CMP).
   */
  takesFiles?: boolean | (() => Promise<boolean>);
  listSkills(): Promise<AgentSkill[]>;
  startRun(input: AgentRunInput, ctx: CallContext): Promise<AgentRunHandle>;
  streamEvents(handle: AgentRunHandle, ctx: CallContext): AsyncIterable<AgentEvent>;
  provideInput(handle: AgentRunHandle, answer: string, ctx: CallContext): Promise<void>;
  cancel(handle: AgentRunHandle): Promise<void>;
}

// ------------------------------------------------------------- Workflow port

export interface WorkflowInfo {
  id: string;
  name?: string;
  description?: string;
}

/** An execution in the outside engine; plain JSON, kept in the step's checkpoint. */
export interface WorkflowExecution {
  executionId: string;
  state?: Record<string, unknown>;
}

export type WorkflowStatus =
  | { state: "running"; progress?: string }
  | { state: "succeeded"; output: { text?: string; data?: unknown }; usage?: ReportedUsage }
  | { state: "failed"; message: string; code?: ErrorCode; retryable?: boolean }
  | { state: "cancelled" };

export interface TriggerContext extends CallContext {
  /**
   * A one-time URL the outside engine can POST its result to. Only modules
   * that implement `callback` should hand it out.
   */
  callbackUrl?: string;
}

/**
 * Workflow port (SRS 4.11): outside workflow engines. trigger may finish at
 * once (a synchronous webhook) or return "running"; the orchestrator then
 * polls, or waits for the callback, and survives restarts while it waits.
 */
export interface WorkflowPortV1 {
  listWorkflows(): Promise<WorkflowInfo[]>;
  trigger(workflowId: string, input: NodeInput, ctx: TriggerContext): Promise<{ execution: WorkflowExecution; status: WorkflowStatus }>;
  poll?(execution: WorkflowExecution, ctx: CallContext): Promise<WorkflowStatus>;
  /** Turn a body POSTed to the callback URL into a status. */
  callback?(execution: WorkflowExecution, body: unknown, headers: Record<string, string>): Promise<WorkflowStatus>;
  cancel?(execution: WorkflowExecution): Promise<void>;
}

// ------------------------------------------------------------ Knowledge port

/** A body of knowledge a connection can search: a folder of notes, an index, a collection. */
export interface KnowledgeSource {
  id: string;
  name?: string;
  description?: string;
}

/** One piece of text that answers a query, with where it came from. */
export interface Passage {
  text: string;
  source: {
    /** The document, stable across searches. */
    id: string;
    title?: string;
    /** Where a person can open it: a URL or a path. */
    uri?: string;
  };
  /** How well it fits, 0 to 1, when the store says. Higher is better. */
  score?: number;
}

export interface KnowledgeSearchRequest {
  query: string;
  /** Limit the search to these sources; omitted means all of them. */
  sources?: string[];
  /** Most passages to return. */
  limit: number;
}

export interface KnowledgeSearchResult {
  /** Best first. */
  passages: Passage[];
  usage?: ReportedUsage;
}

/**
 * Knowledge port (SRS 4.11): find the passages that answer a query, in a
 * store that already exists. How the store was filled (chunking, embeddings,
 * indexing) is the module's business and never Ubyss's.
 */
export interface KnowledgePortV1 {
  listSources(): Promise<KnowledgeSource[]>;
  search(req: KnowledgeSearchRequest, ctx: CallContext): Promise<KnowledgeSearchResult>;
}

// -------------------------------------------------------------- Channel port

/** A button under a message. Its id comes back in a "button" event when someone presses it. */
export interface ChannelButton {
  id: string;
  label: string;
  style?: "primary" | "danger";
}

/** A message Ubyss sends into a chat or an inbox. */
export interface OutgoingMessage {
  /** The first line, bold where the channel can. */
  title: string;
  /** The body, plain text. Channels may shorten it to fit. */
  text: string;
  /** Where to read the whole thing, usually the task in Ubyss. */
  link?: { label: string; url: string };
  files?: { name: string; url: string; mimeType: string }[];
  buttons?: ChannelButton[];
  /** Reply inside this thread or to this message, where the channel has threads. */
  thread?: string;
  /** An unguessable key a reply carries back (email puts it in the reply address). */
  replyKey?: string;
  /** A line under the body, in a quieter style where the channel has one: how to answer. */
  hint?: string;
}

export interface SentMessage {
  /** The channel's id for the message, so replies to it and later edits can find it. */
  id?: string;
  /** The thread it started or joined. */
  thread?: string;
}

/** Who wrote in, as the channel knows them. */
export interface ChannelSender {
  id: string;
  name?: string;
  /** Set by channels whose senders are email addresses. */
  email?: string;
}

/** Something that arrived from a channel. */
export type ChannelEvent =
  | {
      kind: "message";
      /** The chat, channel or address it came from; matched against a channel's address. */
      address: string;
      from: ChannelSender;
      text: string;
      /** The channel's id for this message. */
      messageId?: string;
      /** The thread it is in, so an answer can go there too. */
      thread?: string;
      /** The id of the message it answers (a reply, or a message in a thread Ubyss started). */
      replyTo?: string;
      /** The reply key of the message it answers, when the channel carries one (email). */
      replyKey?: string;
      /** True for a direct message to the bot. */
      direct?: boolean;
    }
  | {
      kind: "button";
      address: string;
      from: ChannelSender;
      buttonId: string;
      /** The message the button was under. */
      messageId?: string;
      thread?: string;
      /** What the channel needs to answer the press (a callback id, a response URL). Opaque to core. */
      ack?: string;
    };

/** A request that arrived at a channel's webhook address, as the module needs it to check and read it. */
export interface ChannelRequest {
  headers: Record<string, string>;
  /** The body exactly as it arrived, so signatures can be checked. */
  body: string;
}

export interface ChannelReceipt {
  events: ChannelEvent[];
  /** What to answer the caller, when the channel expects something particular (a challenge, an empty 200). */
  response?: { status: number; body?: string; contentType?: string };
}

/** A chat or channel the module can see, offered when someone links one. */
export interface ChannelAddress {
  id: string;
  name?: string;
}

/**
 * Channel port (SRS 4.11): chat apps and email. Ubyss sends results and
 * approvals out, and reads messages and button presses back in, through a
 * webhook address or by asking the channel for what is new.
 */
export interface ChannelPortV1 {
  /** How messages arrive: the channel calls Ubyss's address, or Ubyss asks it every few seconds. */
  receiveMode: "webhook" | "poll";
  /** Senders are email addresses: Ubyss matches them to its members by email instead of a linking code. */
  identifiesByEmail?: boolean;
  send(address: string, message: OutgoingMessage, ctx?: { signal?: AbortSignal }): Promise<SentMessage>;
  /** Check and read a webhook request. Throws an auth error when its signature is wrong. */
  receive(req: ChannelRequest): Promise<ChannelReceipt>;
  /** What is new since the cursor (receiveMode "poll"). */
  poll?(cursor: string | null, ctx?: { signal?: AbortSignal }): Promise<{ events: ChannelEvent[]; cursor: string | null }>;
  /** Inspect only pending approval threads sent by the connected mailbox. */
  approvalReply?(thread: string, messageId: string, replyKey: string, signal: AbortSignal): Promise<Extract<ChannelEvent, { kind: "message" }> | null>;
  /** Tell the channel where to send events, when it can be told (Telegram's setWebhook). Returns what it said. */
  register?(hookUrl: string): Promise<string>;
  /** Chats the bot is in, to choose from. */
  listAddresses?(): Promise<ChannelAddress[]>;
  /** Answer a button press, shown only to the person who pressed. */
  acknowledge?(event: Extract<ChannelEvent, { kind: "button" }>, text: string): Promise<void>;
  /** Change a message already sent, for example to take its buttons away once answered. */
  update?(address: string, messageId: string, message: OutgoingMessage): Promise<void>;
}

/**
 * Trigger port: events in other systems that start tasks (an issue opened, a
 * new item in a feed, a payment). A module only reads and checks events; core
 * keeps every event first (deduplicated on the sender's id), then filters it,
 * applies the trigger's limits and starts the task, so modules stay small and
 * every event can be looked at and replayed.
 */
export interface TriggerEventType {
  /** Dotted name, like "issues.opened". Triggers may also match "issues.*" or "*". */
  type: string;
  label: string;
  description?: string;
  /** What one looks like, for building filters and the brief, and for trying a trigger before a real event comes. */
  sample: IncomingEvent;
}

/** One event from another system, in the same shape whatever sent it (after CloudEvents). */
export interface IncomingEvent {
  /** The sender's own id for the event. A second event with the same id from the same connection is a duplicate. */
  id: string;
  type: string;
  /** What the event is about, like "acme/site#42". Limits such as "one task at a time" count per subject. */
  subject?: string;
  /** One line a person can read: "Issue #42 opened: Login fails on Safari". */
  summary?: string;
  /** When it happened, ISO 8601. */
  time?: string;
  /** Where to see it in the other system. */
  link?: string;
  /** Who caused it. `self` marks Ubyss's own actions (its token or bot), which never start tasks, so a task cannot set itself off. */
  actor?: { id: string; name?: string; bot?: boolean; self?: boolean };
  /** The event's own fields, read by filters and by {{event.data.field}} in the brief. */
  data: unknown;
}

export interface TriggerReceipt {
  events: IncomingEvent[];
  /** What to answer the caller, when the sender expects something particular (a ping, a challenge). */
  response?: { status: number; body?: string; contentType?: string };
}

export interface TriggerPortV1 {
  /** The other system calls Ubyss's address, Ubyss asks it every minute, or events come in through the connection's chat channel. */
  receiveMode: "webhook" | "poll" | "channel";
  /** The kinds of event it can send, each with a sample. */
  eventTypes(): TriggerEventType[];
  /** Check and read a webhook request. Throws an auth error when its signature is wrong. */
  receive?(req: ChannelRequest): Promise<TriggerReceipt>;
  /**
   * What is new since the cursor. Called with null the first time: return the
   * current cursor and no events, so a new trigger starts from now, not from
   * everything the other system ever had.
   */
  poll?(cursor: string | null, ctx?: { signal?: AbortSignal }): Promise<{ events: IncomingEvent[]; cursor: string | null }>;
  /** Point the other system at Ubyss's address. Must be safe to call again. Returns what it did, for people to read. */
  register?(hookUrl: string): Promise<string>;
  /** Stop the other system calling, when the last trigger on this connection is deleted. */
  unregister?(hookUrl: string): Promise<void>;
}

/**
 * Storage port: a place outside the server that keeps a workspace's files (a bucket, a cloud drive, a
 * WebDAV share). Core decides names, sizes and limits and keeps the index; the module only moves bytes.
 */
export interface StoragePortV1 {
  /** Keep a file under `path` ("<workspace>/<yyyy-mm>/<id>-<name>"); returns the key to read it back with. */
  put(path: string, data: Uint8Array, mimeType: string, ctx?: { signal?: AbortSignal }): Promise<{ key: string }>;
  get(key: string, ctx?: { signal?: AbortSignal }): Promise<Uint8Array>;
  /** Remove for good. A key that is already gone is not an error. */
  delete(key: string, ctx?: { signal?: AbortSignal }): Promise<void>;
  /** Space on the account, when the service says: bytes used and in all (null when there is no fixed size). */
  space?(ctx?: { signal?: AbortSignal }): Promise<{ used: number; total: number | null }>;
}

/**
 * The ports a module instance provides. Ports without an implementation yet
 * are typed as `unknown` so modules can be declared before core supports them.
 */
export interface PortImplementations {
  model?: ModelPortV1;
  tool?: ToolPortV1;
  agent?: AgentPortV1;
  workflow?: WorkflowPortV1;
  knowledge?: KnowledgePortV1;
  trigger?: TriggerPortV1;
  channel?: ChannelPortV1;
  speech?: import("./speech").SpeechPortV1;
  device?: unknown;
  storage?: StoragePortV1;
  media?: unknown;
  identity?: unknown;
  secrets?: unknown;
}

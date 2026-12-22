/**
 * Running in production (Phase 7): limits on tasks running at once, how long run data is kept, insights per
 * task type, and the destinations audit events and task outcomes stream to.
 */

/** Which finished tasks keep their contents, and for how long (MVP item 44). Cost and timings are always kept. */
export interface RunRetention {
  saveSucceeded: boolean;
  saveFailed: boolean;
  /** Test runs from the editor. */
  saveTests: boolean;
  /** Remove contents this many days after the task finished. Null keeps them. */
  maxAgeDays: number | null;
  /** Keep the contents of only this many most recent finished tasks. Null keeps them all. */
  keepLast: number | null;
}

export const DEFAULT_RETENTION: RunRetention = { saveSucceeded: true, saveFailed: true, saveTests: true, maxAgeDays: null, keepLast: null };

/** A task type's production settings. */
export interface TaskTypeRunSettings {
  /** Tasks of this type running at once; the rest wait in the queue. Null: no limit of its own (MVP item 43). */
  maxRunning: number | null;
  retention: RunRetention;
  /** Minutes of a person's work one successful task saves, for insights (MVP item 45). */
  minutesSaved: number | null;
}

/** The organisation's limit on tasks running at once (MVP item 43). */
export interface OrgRunSettingsDto {
  maxRunning: number | null;
  /** Top-level tasks running now, and queued behind a limit now. */
  running: number;
  held: number;
}

/** One task type over a period (MVP item 45). Test runs from the editor and sub-tasks are left out. */
export interface TaskTypeInsightDto {
  taskTypeId: string;
  workspaceId: string;
  workspaceName: string;
  name: string;
  runs: number;
  failed: number;
  /** Failed and cancelled over finished, 0 to 1; null with nothing finished. */
  failureRate: number | null;
  /** Median and 90th percentile seconds from start to finish of the succeeded ones. */
  medianSeconds: number | null;
  p90Seconds: number | null;
  costUsd: number;
  minutesSaved: number | null;
  /** minutesSaved times the succeeded tasks. Null when the task type has no minutes set. */
  savedMinutes: number | null;
  /** One entry per day, oldest first. */
  daily: { day: string; runs: number; failed: number }[];
}

export interface TaskTypeInsightsDto {
  days: number;
  since: string;
  totals: { runs: number; failed: number; failureRate: number | null; savedMinutes: number; medianSeconds: number | null };
  /** The same totals for the same number of days before `since`. */
  previous: { runs: number; failed: number; failureRate: number | null; savedMinutes: number };
  taskTypes: TaskTypeInsightDto[];
}

/** Where a log stream sends (MVP item 46). */
export type LogStreamKind = "webhook" | "syslog" | "sentry";
/** What it sends: everything, the audit trail only, task outcomes only, or failed tasks only. */
export type LogStreamEvents = "all" | "audit" | "tasks" | "failures";

export const LOG_STREAM_KINDS: { kind: LogStreamKind; name: string }[] = [
  { kind: "webhook", name: "Webhook" },
  { kind: "syslog", name: "Syslog" },
  { kind: "sentry", name: "Sentry" },
];

export const LOG_STREAM_EVENTS: { value: LogStreamEvents; label: string }[] = [
  { value: "all", label: "Audit trail and task outcomes" },
  { value: "audit", label: "Audit trail" },
  { value: "tasks", label: "Task outcomes" },
  { value: "failures", label: "Failed tasks" },
];

/**
 * A stream's settings. Webhook: url, and a signing secret (an HMAC-SHA256 of the body in X-Ubyss-Signature).
 * Syslog: host, port, protocol (tcp, tls or udp), RFC 5424 with octet counting on TCP. Sentry: the project's DSN,
 * kept as a secret.
 */
export interface LogStreamConfig {
  url?: string;
  host?: string;
  port?: number;
  protocol?: "tcp" | "tls" | "udp";
  /** Syslog app name. */
  appName?: string;
}

export interface LogStreamDto {
  id: string;
  name: string;
  kind: LogStreamKind;
  events: LogStreamEvents;
  config: LogStreamConfig;
  /** A signing secret or a DSN is set; never returned. */
  hasSecret: boolean;
  enabled: boolean;
  sentCount: number;
  lastSentAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  createdAt: string;
}

/** One streamed event, the same for every destination. */
export interface LogEvent {
  id: string;
  /** "audit.<action>" or "task.succeeded", "task.failed", "task.cancelled". */
  type: string;
  at: string;
  orgId: string;
  actor: { id: string; name: string; email: string } | null;
  target: string | null;
  detail: Record<string, unknown>;
}

/** The processes serving this Ubyss (MVP item 42). */
export interface ServerProcessDto {
  id: string;
  role: "all" | "api" | "worker";
  startedAt: string;
  seenAt: string;
}

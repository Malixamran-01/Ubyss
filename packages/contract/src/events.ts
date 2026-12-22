import type { InboxItemDto, RunSummaryDto, StepDto } from "./api";

/** Events published through the outbox to every open client (SRS 7.3). */
export type UbyssEvent =
  | { type: "run.updated"; run: RunSummaryDto }
  | { type: "step.updated"; runId: string; step: StepDto }
  | { type: "step.delta"; runId: string; stepKey: string; text: string }
  | { type: "inbox.updated"; item: InboxItemDto }
  /** Show a desktop notification for this item now (NOTE-003); quiet hours already applied. */
  | { type: "notification"; item: InboxItemDto }
  /** Something Ubyss itself did, for system triggers (MVP item 34). Never sent to browsers. */
  | { type: "system"; orgId: string; name: string; id: string; workspaceId?: string; summary: string; data: unknown };

export interface EventEnvelope {
  /** Monotonic per instance; clients send their last seq on reconnect. */
  seq: number;
  topics: string[];
  event: UbyssEvent;
  at: string;
}

export const topics = {
  inbox: (userId: string) => `user:${userId}:inbox`,
  workspaceRuns: (workspaceId: string) => `workspace:${workspaceId}:runs`,
  run: (runId: string) => `run:${runId}`,
};

/** Messages a client sends over the realtime socket. */
export type ClientMessage =
  | { type: "subscribe"; topics: string[]; lastSeq?: number }
  | { type: "unsubscribe"; topics: string[] };

/** Messages the server sends over the realtime socket. */
export type ServerMessage =
  | { type: "event"; envelope: EventEnvelope }
  | { type: "refetch"; topics: string[] }
  | { type: "hello"; seq: number }
  /** Topics not followed: not allowed for this person, or past the limit of topics one socket may follow. */
  | { type: "refused"; topics: string[]; reason: "forbidden" | "limit" };

/** Topics one realtime socket may follow at once, and per subscribe message. */
export const REALTIME_MAX_TOPICS = 500;
export const REALTIME_TOPICS_PER_MESSAGE = 100;

import { REALTIME_TOPICS_PER_MESSAGE, type UbyssEvent, type InboxItemDto, type RunDetailDto, type RunSummaryDto, type ServerMessage } from "@ubyss/contract";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { useEffect, useSyncExternalStore } from "react";
import { showDesktop } from "./notify";

/**
 * One WebSocket per client, multiplexed topics (SRS 7.3). Events update the
 * query cache directly, so a step finishing updates the task list, the task
 * panel, Home and the inbox at once.
 */
/** Rows a live list may hold beyond what it was loaded with. */
const LIST_PAGE = 100;

class Realtime {
  private ws: WebSocket | null = null;
  private readonly counts = new Map<string, number>();
  private lastSeq = 0;
  private retry = 0;
  private client: QueryClient | null = null;
  private readonly deltas = new Map<string, string>();
  private readonly deltaListeners = new Set<() => void>();
  private connected = false;
  private readonly statusListeners = new Set<() => void>();
  private readonly pending = new Map<string, QueryKey>();
  private flushTimer: ReturnType<typeof setTimeout> | undefined;

  private running = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private opened = false;

  /** Opens an app path; the shell sets it so clicking a notification uses the router. */
  navigate: (path: string) => void = (path) => location.assign(path);

  attach(client: QueryClient) {
    this.client = client;
  }

  /** Open the socket; called once someone is signed in (the socket needs the session). */
  start() {
    if (this.running) return;
    this.running = true;
    this.retry = 0;
    this.connect();
  }

  /** Close the socket on sign-out and stop reconnecting. */
  stop() {
    this.running = false;
    clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
    this.setConnected(false);
  }

  private connect() {
    if (!this.running) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/v1/realtime`);
    this.ws = ws;
    ws.onopen = () => {
      // Back after a drop: the server may have been updated (see useUpdateWatch).
      if (this.opened) window.dispatchEvent(new Event("ubyss:reconnected"));
      this.opened = true;
      this.retry = 0;
      this.setConnected(true);
      this.send(ws, [...this.counts.keys()]);
    };
    ws.onmessage = (e) => this.handle(JSON.parse(String(e.data)) as ServerMessage);
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.setConnected(false);
      if (this.running) this.reconnectTimer = setTimeout(() => this.connect(), Math.min(10_000, 500 * 2 ** this.retry++));
    };
  }

  /** Subscribe in batches the server accepts in one message. */
  private send(ws: WebSocket, topics: string[]) {
    for (let i = 0; i < topics.length; i += REALTIME_TOPICS_PER_MESSAGE) {
      ws.send(JSON.stringify({ type: "subscribe", topics: topics.slice(i, i + REALTIME_TOPICS_PER_MESSAGE), lastSeq: this.lastSeq }));
    }
  }

  private setConnected(value: boolean) {
    this.connected = value;
    for (const l of this.statusListeners) l();
  }

  isConnected = () => this.connected;
  onStatus = (fn: () => void) => {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  };

  subscribe(topics: string[]): () => void {
    const added = topics.filter((t) => {
      const n = this.counts.get(t) ?? 0;
      this.counts.set(t, n + 1);
      return n === 0;
    });
    if (added.length && this.ws?.readyState === WebSocket.OPEN) this.send(this.ws, added);
    return () => {
      const removed = topics.filter((t) => {
        const n = (this.counts.get(t) ?? 1) - 1;
        if (n <= 0) this.counts.delete(t);
        else this.counts.set(t, n);
        return n <= 0;
      });
      if (removed.length && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "unsubscribe", topics: removed }));
    };
  }

  delta(runId: string, stepKey: string): string {
    return this.deltas.get(`${runId}:${stepKey}`) ?? "";
  }
  onDelta = (fn: () => void) => {
    this.deltaListeners.add(fn);
    return () => this.deltaListeners.delete(fn);
  };

  /**
   * Coalesce refetches that many events ask for at once. The first request starts the clock and later ones
   * join it, so a steady stream of events still refreshes every 250 ms instead of putting it off forever.
   */
  private invalidateSoon(key: QueryKey) {
    this.pending.set(JSON.stringify(key), key);
    if (this.flushTimer !== undefined) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      const keys = [...this.pending.values()];
      this.pending.clear();
      for (const k of keys) void this.client?.invalidateQueries({ queryKey: k });
    }, 250);
  }

  private handle(msg: ServerMessage) {
    const qc = this.client;
    if (!qc) return;
    if (msg.type === "hello") {
      if (this.lastSeq === 0) this.lastSeq = msg.seq;
      return;
    }
    if (msg.type === "refetch") {
      void qc.invalidateQueries();
      return;
    }
    if (msg.type === "refused") {
      // Topics past the socket's limit get no live updates; their views still load fresh data when opened.
      if (msg.reason === "limit") console.warn(`Live updates are off for ${msg.topics.length} topics: the limit per connection was reached.`);
      return;
    }
    // The server replays by the order it published in, so remember the last event received, not the highest seq.
    if (msg.envelope.seq > 0) this.lastSeq = msg.envelope.seq;
    if (msg.envelope.event.type === "notification") {
      showDesktop(msg.envelope.event.item, msg.envelope.at, this.navigate);
      return;
    }
    this.apply(qc, msg.envelope.event);
  }

  private apply(qc: QueryClient, event: UbyssEvent) {
    switch (event.type) {
      case "run.updated": {
        const run = event.run;
        qc.setQueryData<RunDetailDto>(["task", run.id], (old) => (old ? { ...old, ...run } : old));
        const upsert = (old: RunSummaryDto[] | undefined) => {
          if (!old) return old;
          const i = old.findIndex((r) => r.id === run.id);
          // A new task goes on top; the list keeps the length it was loaded with (at least a page), so it never grows without end.
          if (i === -1) return [run, ...old].slice(0, Math.max(old.length, LIST_PAGE));
          const next = [...old];
          next[i] = run;
          return next;
        };
        qc.setQueryData<RunSummaryDto[]>(["tasks", run.workspaceId], upsert);
        // Activity's totals are counted on the server; re-read them, batched with other events.
        this.invalidateSoon(["tasks", run.workspaceId, "totals"]);
        qc.setQueryData<RunSummaryDto[]>(["active"], (old) => {
          const next = upsert(old);
          return next?.filter((r) => ["queued", "running", "waiting"].includes(r.status));
        });
        this.invalidateSoon(["workspaces"]);
        // A task can start waiting during the initial detail fetch, before the
        // run topic is subscribed, or when a model hands a decision to a person.
        if (run.status === "waiting" && qc.getQueryState(["task", run.id])) {
          this.invalidateSoon(["task", run.id]);
        }
        if (["succeeded", "failed", "cancelled"].includes(run.status)) {
          // Older pages of finished tasks only change when a task settles (or is resumed from one).
          this.invalidateSoon(["tasks", run.workspaceId, "older"]);
          this.invalidateSoon(["tasks", run.workspaceId, "library"]);
          this.invalidateSoon(["task", run.id]);
          this.invalidateSoon(["workspace", run.workspaceId]);
          this.invalidateSoon(["connections"]);
        }
        break;
      }
      case "step.updated": {
        // Reconcile conditional routes on the server without sending expressions to viewers.
        const changed = event.step;
        if (["succeeded","skipped","failed","not_taken"].includes(changed.status)) {
          const graph = qc.getQueryData<RunDetailDto>(["task", event.runId])?.graph;
          if (graph && (changed.kind === "branch" || changed.kind === "classify" || graph.edges.some(e => e.from === changed.key && e.type !== "always"))) {
            this.invalidateSoon(["task", event.runId]);
          }
        }
        qc.setQueryData<RunDetailDto>(["task", event.runId], (old) => {
          if (!old) return old;
          const i = old.steps.findIndex((s) => s.id === event.step.id);
          const steps = [...old.steps];
          if (i === -1) steps.push(event.step);
          else steps[i] = event.step;
          return { ...old, steps };
        });
        if (event.step.status !== "running") {
          this.deltas.delete(`${event.runId}:${event.step.key}`);
          for (const l of this.deltaListeners) l();
        }
        break;
      }
      case "step.delta": {
        const key = `${event.runId}:${event.stepKey}`;
        this.deltas.set(key, (this.deltas.get(key) ?? "") + event.text);
        for (const l of this.deltaListeners) l();
        break;
      }
      case "inbox.updated": {
        qc.setQueryData<InboxItemDto[]>(["inbox"], (old) => {
          if (!old) return old;
          const i = old.findIndex((x) => x.id === event.item.id);
          if (i === -1) return [event.item, ...old].slice(0, Math.max(old.length, LIST_PAGE));
          const next = [...old];
          next[i] = event.item;
          return next;
        });
        // The paged views and their counts are read again, batched with other events every 250 ms.
        this.invalidateSoon(["inbox", "page"]);
        this.invalidateSoon(["inbox", "counts"]);
        break;
      }
      case "notification":
        break;
    }
  }
}

export const realtime = new Realtime();

export function useTopics(topics: string[]) {
  const key = topics.join("|");
  useEffect(() => realtime.subscribe(key ? key.split("|") : []), [key]);
}

export function useDelta(runId: string, stepKey: string): string {
  return useSyncExternalStore(realtime.onDelta, () => realtime.delta(runId, stepKey));
}

export function useConnected(): boolean {
  return useSyncExternalStore(realtime.onStatus, realtime.isConnected);
}

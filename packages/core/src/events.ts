import type { UbyssEvent, EventEnvelope } from "@ubyss/contract";
import { iso, json, num, type Db, type Queryable } from "@ubyss/db";

/**
 * Events (SRS 8.4). Durable events are written to the outbox in the same
 * transaction as the change, then relayed to the in-process bus (the Lite
 * EventBus). Text deltas are transient: they go straight to the bus.
 */

export async function emit(q: Queryable, topics: string[], event: UbyssEvent): Promise<void> {
  await q.query(`insert into outbox (topics, payload) values ($1::jsonb, $2::jsonb)`, [json(topics), json(event)]);
}

type Listener = (envelope: EventEnvelope) => void;

export class EventBus {
  private readonly listeners = new Set<{ topics: Set<string> | "*"; fn: Listener }>();
  private readonly buffer: EventEnvelope[] = [];
  private readonly bufferSize: number;
  private transientSeq = 0;
  /** The durable seq published last. Events are published in commit order, which is not always seq order. */
  lastSeq = 0;

  constructor(bufferSize = 2_000) {
    this.bufferSize = bufferSize;
  }

  subscribe(topics: string[] | "*", fn: Listener): () => void {
    const entry = { topics: topics === "*" ? ("*" as const) : new Set(topics), fn };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  publish(envelope: EventEnvelope): void {
    if (envelope.seq > 0) {
      this.lastSeq = envelope.seq;
      this.buffer.push(envelope);
      if (this.buffer.length > this.bufferSize) this.buffer.shift();
    }
    for (const l of this.listeners) {
      if (l.topics === "*" || envelope.topics.some((t) => (l.topics as Set<string>).has(t))) {
        try {
          l.fn(envelope);
        } catch (err) {
          console.error("[events] listener failed", err);
        }
      }
    }
  }

  /** Transient events (text deltas) are not replayed after reconnects. */
  publishTransient(topics: string[], event: UbyssEvent): void {
    this.transientSeq--;
    this.publish({ seq: this.transientSeq, topics, event, at: new Date().toISOString() });
  }

  /**
   * Events published after the one with `afterSeq`, for these topics, or null when this server cannot tell
   * what came after it (it is no longer buffered, or never was here): then the client refetches. Seqs are
   * outbox ids, given at insert and published at commit, so "after" means published after, not a higher seq.
   */
  replay(topics: string[], afterSeq: number): EventEnvelope[] | null {
    const wanted = new Set(topics);
    const pick = (list: EventEnvelope[]) => list.filter((e) => e.topics.some((t) => wanted.has(t)));
    if (afterSeq === this.lastSeq) return [];
    for (let i = this.buffer.length - 1; i >= 0; i--) if (this.buffer[i]!.seq === afterSeq) return pick(this.buffer.slice(i + 1));
    return null;
  }
}

/** How long an outbox id below the cursor is waited for: the longest transaction that emits events. */
const GAP_WAIT_MS = 60_000;

/**
 * Moves outbox rows to this server's bus. Every server relays every event (each keeps its own cursor),
 * so sockets and listeners on each see everything. Ids are given at insert but rows appear at commit,
 * so an id skipped over may still arrive: it is watched for a while, then given up.
 */
export class OutboxRelay {
  private readonly db: Db;
  private readonly bus: EventBus;
  private timer: NodeJS.Timeout | undefined;
  private stopped = true;
  private draining: Promise<number> | undefined;
  private cursor: number | undefined;
  /** Ids below the cursor not seen yet, with when they were first missed. */
  private readonly gaps = new Map<number, number>();

  constructor(db: Db, bus: EventBus) {
    this.db = db;
    this.bus = bus;
  }

  start(pollMs = 100): void {
    this.stopped = false;
    const loop = async () => {
      if (this.stopped) return;
      try {
        await this.drain();
      } catch (err) {
        console.error("[outbox] relay failed", err);
      }
      if (!this.stopped) this.timer = setTimeout(loop, pollMs);
    };
    void loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.draining;
  }

  /** Publish everything pending. Safe to call concurrently. */
  drain(): Promise<number> {
    this.draining ??= this.drainOnce().finally(() => {
      this.draining = undefined;
    });
    return this.draining;
  }

  private async drainOnce(): Promise<number> {
    if (this.cursor === undefined) {
      // Start after what is already out: from the oldest event no server has relayed, else from the newest.
      const [row] = await this.db.query<{ start: string | number | null }>(
        `select coalesce((select min(id) - 1 from outbox where published_at is null), (select max(id) from outbox), 0) as start`,
      );
      this.cursor = num(row?.start);
    }
    const now = Date.now();
    for (const [id, since] of this.gaps) if (now - since > GAP_WAIT_MS) this.gaps.delete(id);
    let total = 0;
    while (true) {
      const rows = await this.db.query<{ id: number | string; topics: string[]; payload: UbyssEvent; created_at: Date }>(
        `select id, topics, payload, created_at from outbox where id > $1 or id = any($2::bigint[]) order by id limit 200`,
        [this.cursor, [...this.gaps.keys()]],
      );
      const fresh = rows.filter((r) => num(r.id) > this.cursor! || this.gaps.has(num(r.id)));
      if (fresh.length === 0) return total;
      for (const row of fresh) {
        const id = num(row.id);
        if (id > this.cursor!) {
          for (let missing = this.cursor! + 1; missing < id && this.gaps.size < 10_000; missing++) this.gaps.set(missing, now);
          this.cursor = id;
        } else this.gaps.delete(id);
        this.bus.publish({ seq: id, topics: row.topics, event: row.payload, at: iso(row.created_at)! });
      }
      await this.db.query(`update outbox set published_at = now() where id = any($1::bigint[]) and published_at is null`, [fresh.map((r) => num(r.id))]);
      total += fresh.length;
      if (rows.length < 200) return total;
    }
  }
}

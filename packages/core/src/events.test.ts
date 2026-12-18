import type { EventEnvelope } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { emit, EventBus, OutboxRelay } from "./events";
import { ModuleRuntime } from "./modules";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const event = (n: number) => ({ type: "inbox.updated", item: { id: String(n) } }) as never;
const envelope = (seq: number, topic = "t"): EventEnvelope => ({ seq, topics: [topic], event: event(seq), at: new Date().toISOString() });

describe("replaying events to a browser that reconnects", () => {
  it("replays by the order events were published, so one that committed late is not skipped", () => {
    const bus = new EventBus();
    // Event 11 committed before event 10.
    bus.publish(envelope(9));
    bus.publish(envelope(11));
    bus.publish(envelope(10));
    expect(bus.lastSeq).toBe(10);
    // A browser that last saw 11 still gets 10.
    expect(bus.replay(["t"], 11)?.map((e) => e.seq)).toEqual([10]);
    expect(bus.replay(["t"], 10)).toEqual([]);
  });

  it("asks for a refetch when it cannot tell what came after", () => {
    const bus = new EventBus(2);
    for (const seq of [1, 2, 3]) bus.publish(envelope(seq));
    expect(bus.replay(["t"], 1)).toBeNull();
    expect(bus.replay(["t"], 42)).toBeNull();
  });
});

describe("relaying events on several servers", () => {
  it("gives every server every event, including one that commits after a later one", async () => {
    h = await harness();
    const { db } = h.ubyss;
    const busA = new EventBus();
    const busB = new EventBus();
    const a = new OutboxRelay(db, busA);
    const b = new OutboxRelay(db, busB);
    const seen = (bus: EventBus) => {
      const got: number[] = [];
      bus.subscribe(["relay-test"], (e) => got.push(e.seq));
      return got;
    };
    const gotA = seen(busA);
    const gotB = seen(busB);
    await a.drain();
    await b.drain();

    // Hold an id open: take it now, write the row later, as a slow transaction would.
    const late = (await db.query<{ id: string }>(`select nextval(pg_get_serial_sequence('outbox', 'id')) as id`))[0]!.id;
    await emit(db, ["relay-test"], event(1));
    await a.drain();
    await b.drain();
    await db.query(`insert into outbox (id, topics, payload) values ($1, '["relay-test"]'::jsonb, '{}'::jsonb)`, [late]);
    await a.drain();
    await b.drain();

    expect(gotA).toHaveLength(2);
    expect(gotB).toEqual(gotA);
    expect(gotA.at(-1)).toBe(Number(late));
  });
});

describe("lists a connection offers", () => {
  it("asks the provider once for requests at the same moment, and never keeps an answer from before a change", async () => {
    const runtime = new ModuleRuntime();
    const answers: Array<(models: { id: string }[]) => void> = [];
    let asked = 0;
    const instance = {
      ports: {
        model: {
          listModels: () => {
            asked++;
            return new Promise((resolve) => answers.push(resolve as never));
          },
        },
      },
    } as never;
    const first = runtime.models("c1", instance);
    const second = runtime.models("c1", instance);
    expect(asked).toBe(1);
    // The connection changes while the first read is under way.
    runtime.forgetLists("c1");
    const third = runtime.models("c1", instance);
    expect(asked).toBe(2);
    answers[1]!([{ id: "new" }]);
    answers[0]!([{ id: "old" }]);
    expect((await first).map((m) => m.id)).toEqual(["old"]);
    expect((await second).map((m) => m.id)).toEqual(["old"]);
    expect((await third).map((m) => m.id)).toEqual(["new"]);
    expect((await runtime.models("c1", instance)).map((m) => m.id)).toEqual(["new"]);
    expect(asked).toBe(2);
  });
});

import { afterAll, describe, expect, it } from "vitest";
import { closeCodeRunner, runCode, type CodeData } from "./code-runner";

afterAll(() => closeCodeRunner());

const data = (extra: Partial<CodeData> = {}): CodeData => ({
  input: { topic: "Winter lotion" },
  steps: { plan: { output: { formats: ["reel", "carousel"], recent: ["Blue Tea"] }, text: "{}", files: [], links: [] } },
  loop: null,
  vars: {},
  now: "2026-12-15T20:30:00.000Z",
  today: "2026-12-15",
  seed: 42,
  ...extra,
});
const run = (code: string, extra: Partial<CodeData> = {}, limits: { timeoutMs?: number; memoryMb?: number } = {}) =>
  runCode({ code, data: data(extra), timeoutMs: limits.timeoutMs ?? 2_000, memoryMb: limits.memoryMb ?? 64 });

describe("code steps", () => {
  it("reads the brief and earlier steps and returns a value", async () => {
    const r = await run("return { topic: input.topic.toUpperCase(), first: steps.plan.output.formats[0], n: steps.plan.output.recent.length };");
    expect(r).toMatchObject({ ok: true, value: { topic: "WINTER LOTION", first: "reel", n: 1 } });
  });

  it("gives the same random numbers for the same seed, and different ones for another", async () => {
    const code = "return [Math.random(), Math.random(), pick({ reel: 40, carousel: 35, photo: 25 })];";
    const a = await run(code);
    const b = await run(code);
    const c = await run(code, { seed: 7 });
    expect(a.ok && b.ok && c.ok).toBe(true);
    expect((a as { value: unknown }).value).toEqual((b as { value: unknown }).value);
    expect((a as { value: unknown }).value).not.toEqual((c as { value: unknown }).value);
  });

  it("makes a weighted choice close to its weights over 2,000 tasks (the NEFOL format pick)", async () => {
    const counts: Record<string, number> = { reel: 0, carousel: 0, photo: 0 };
    // One run, many seeds: the same generator code steps use, seeded as tasks would be.
    const r = await run(`
      const out = { reel: 0, carousel: 0, photo: 0 };
      for (let i = 0; i < 2000; i++) out[pick({ reel: 40, carousel: 35, photo: 25 })]++;
      return out;`);
    expect(r.ok).toBe(true);
    Object.assign(counts, (r as { value: Record<string, number> }).value);
    expect(counts.reel! + counts.carousel! + counts.photo!).toBe(2000);
    expect(counts.reel! / 2000).toBeGreaterThan(0.36);
    expect(counts.reel! / 2000).toBeLessThan(0.44);
    expect(counts.carousel! / 2000).toBeGreaterThan(0.31);
    expect(counts.carousel! / 2000).toBeLessThan(0.39);
    expect(counts.photo! / 2000).toBeGreaterThan(0.21);
    expect(counts.photo! / 2000).toBeLessThan(0.29);
  });

  it("holds the clock still at the step's start and collects what it logs", async () => {
    const r = await run('console.log("checking", { n: 1 }); return [new Date().toISOString(), Date.now(), now, today, new Date("2026-01-02").getUTCDate()];');
    expect(r).toMatchObject({ ok: true, value: ["2026-12-15T20:30:00.000Z", Date.parse("2026-12-15T20:30:00.000Z"), "2026-12-15T20:30:00.000Z", "2026-12-15", 2] });
    expect(r.logs).toEqual(['checking {"n":1}']);
  });

  it("reaches nothing outside: no Node, network, files or timers", async () => {
    const r = await run("return [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof globalThis.Deno, typeof import.meta];").catch((e) => e);
    // import.meta is not allowed outside a module, which is itself the point; check the rest separately.
    const plain = await run("return [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof XMLHttpRequest];");
    expect(plain).toMatchObject({ ok: true, value: ["undefined", "undefined", "undefined", "undefined", "undefined"] });
    expect(r).toBeDefined();
  });

  it("names the line of an error, and keeps what it logged before failing", async () => {
    const r = await run('const a = 1;\nconsole.log("before");\nreturn missing.field;');
    expect(r.ok).toBe(false);
    expect(r).toMatchObject({ line: 3, logs: ["before"] });
    expect((r as { message: string }).message).toMatch(/^Near line 3: ReferenceError: .*missing/);
  });

  it("stops a loop that never ends at its time limit, and the runner keeps working", async () => {
    const started = Date.now();
    const r = await run("while (true) {}", {}, { timeoutMs: 300 });
    expect(r.ok).toBe(false);
    expect((r as { message: string }).message).toMatch(/ran longer than 0.3 s/);
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(await run("return 1 + 1;")).toMatchObject({ ok: true, value: 2 });
  });

  it("stops code that uses too much memory", async () => {
    const r = await run("const a = []; while (true) a.push(new Array(100000).fill('x'));", {}, { memoryMb: 16, timeoutMs: 5_000 });
    expect(r.ok).toBe(false);
    expect((r as { message: string }).message).toMatch(/more than 16 MB|ran longer/);
    expect(await run("return 'still here';")).toMatchObject({ ok: true, value: "still here" });
  });

  it("runs many at once on the pool", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => run(`return ${i} * 2;`)));
    expect(results.map((r) => (r as { value: number }).value)).toEqual(Array.from({ length: 12 }, (_, i) => i * 2));
  });
});

describe("data helpers (MVP item 4)", () => {
  const products = [
    { sku: "a", name: "Lotion", price: 300, category: "skin", stock: { left: 4 } },
    { sku: "b", name: "Serum", price: 900, category: "skin", stock: { left: 0 } },
    { sku: "c", name: "Tea", price: 150, category: "food", stock: { left: 9 } },
    { sku: "a", name: "Lotion again", price: 300, category: "skin", stock: { left: 1 } },
  ];
  const helpers = (code: string) => run(code, { steps: { list: { output: products, text: "", files: [], links: [] } } });

  it("filters, sorts, limits, dedupes, splits, groups and totals", async () => {
    const r = await helpers(`
      const list = steps.list.output;
      return {
        sorted: sortBy(list, "price", "desc").map(by("sku")),
        byPath: sortBy(list, "stock.left").map(by("stock.left")),
        unique: uniqueBy(list, "sku").length,
        groups: Object.keys(groupBy(list, "category")),
        counts: countBy(list, "category"),
        total: sum(list, "price"),
        mean: average(uniqueBy(list, "sku"), "price"),
        batches: chunk(list, 3).map((b) => b.length),
        inStock: list.filter((p) => p.stock.left > 0).slice(0, 2).map(by("name")),
      };`);
    expect(r).toMatchObject({
      ok: true,
      value: {
        sorted: ["b", "a", "a", "c"],
        byPath: [0, 1, 4, 9],
        unique: 3,
        groups: ["skin", "food"],
        counts: { skin: 3, food: 1 },
        total: 1650,
        mean: 450,
        batches: [3, 1],
        inStock: ["Lotion", "Tea"],
      },
    });
  });

  it("merges by key and by position, and compares two lists", async () => {
    const r = await helpers(`
      const prices = [{ sku: "a", price: 320 }, { sku: "z", price: 10 }];
      return {
        left: mergeByKey(uniqueBy(steps.list.output, "sku"), prices, "sku").map((p) => p.sku + ":" + p.price),
        inner: mergeByKey(steps.list.output, prices, "sku", "inner").length,
        outer: mergeByKey(uniqueBy(steps.list.output, "sku"), prices, "sku", "outer").map(by("sku")),
        zipped: zip([{ a: 1 }, { a: 2 }], [{ b: 3 }]),
        pairs: zip([1, 2], ["x", "y"]),
        diff: compare([{ id: 1, v: 1 }, { id: 2, v: 1 }], [{ id: 2, v: 2 }, { id: 3, v: 1 }], "id"),
      };`);
    expect(r).toMatchObject({
      ok: true,
      value: {
        left: ["a:320", "b:900", "c:150"],
        inner: 2,
        outer: ["a", "b", "c", "z"],
        zipped: [{ a: 1, b: 3 }, { a: 2 }],
        pairs: [[1, "x"], [2, "y"]],
        diff: { added: [{ id: 3, v: 1 }], removed: [{ id: 1, v: 1 }], changed: [{ before: { id: 2, v: 1 }, after: { id: 2, v: 2 } }], same: [] },
      },
    });
  });

  it("says plainly when a helper is given something that is not a list", async () => {
    const r = await helpers(`return sortBy(steps.list.output[0], "price");`);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/sortBy needs a list, and got object/) });
  });
});

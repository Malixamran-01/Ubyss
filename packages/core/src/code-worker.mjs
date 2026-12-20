// Runs a workflow's code step inside QuickJS, compiled to WebAssembly, on a worker thread.
//
// Plain JavaScript on purpose: it runs the same under the server's tsx loader, the tests and the desktop app.
// The code sees only the data it is handed (the brief, earlier steps' outputs, the loop) and a few helpers.
// There is no network, no file system, no Node, no host object: nothing outside is reachable, because nothing
// outside is passed in. The engine stops it at its deadline and its memory cap; the pool in code-runner.ts kills
// this whole thread if even that fails.
import { parentPort } from "node:worker_threads";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-ng-wasmfile-release-sync";

const engine = await newQuickJSWASMModuleFromVariant(variant);

// Set up inside the sandbox before the step's code: the data as globals, a seeded Math.random, a fixed clock,
// and console.log that collects lines. Written on one line, so the step's code starts on line 2.
/**
 * Data helpers (MVP item 4): filter, sort, dedupe, split, group, total, compare and merge lists of records without
 * a model. A key is a field name, a dotted path ("price.amount"), or a function of the item.
 */
const DATA_HELPERS = `
const __get = (key) => typeof key === "function" ? key : key == null ? (x) => x : (x) => String(key).split(".").reduce((v, k) => (v == null ? undefined : v[k]), x);
const __list = (v, name) => { if (Array.isArray(v)) return v; if (v == null) return []; throw new TypeError(name + " needs a list, and got " + typeof v); };
globalThis.by = (key) => __get(key);
globalThis.sortBy = (list, key, order = "asc") => {
  const get = __get(key), sign = order === "desc" ? -1 : 1;
  const cmp = (a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true }));
  return __list(list, "sortBy").map((x, i) => [get(x), i, x]).sort((p, q) => (p[0] == null) - (q[0] == null) || sign * cmp(p[0], q[0]) || p[1] - q[1]).map((p) => p[2]);
};
globalThis.uniqueBy = (list, key) => { const get = __get(key), seen = new Set(); return __list(list, "uniqueBy").filter((x) => { const k = JSON.stringify(get(x)); if (seen.has(k)) return false; seen.add(k); return true; }); };
globalThis.groupBy = (list, key) => { const get = __get(key), out = {}; for (const x of __list(list, "groupBy")) { const k = String(get(x)); (out[k] ??= []).push(x); } return out; };
globalThis.countBy = (list, key) => { const get = __get(key), out = {}; for (const x of __list(list, "countBy")) { const k = String(get(x)); out[k] = (out[k] ?? 0) + 1; } return out; };
globalThis.sum = (list, key) => { const get = __get(key); return __list(list, "sum").reduce((s, x) => s + (Number(get(x)) || 0), 0); };
globalThis.average = (list, key) => { const l = __list(list, "average"); return l.length ? sum(l, key) / l.length : 0; };
globalThis.chunk = (list, size) => { const l = __list(list, "chunk"), n = Math.max(1, Math.floor(size)), out = []; for (let i = 0; i < l.length; i += n) out.push(l.slice(i, i + n)); return out; };
globalThis.mergeByKey = (left, right, key, join = "left") => {
  const get = __get(key), rightBy = new Map(), used = new Set();
  for (const r of __list(right, "mergeByKey")) { const k = JSON.stringify(get(r)); if (!rightBy.has(k)) rightBy.set(k, r); }
  const out = [];
  for (const l of __list(left, "mergeByKey")) {
    const k = JSON.stringify(get(l)), r = rightBy.get(k);
    if (r) { used.add(k); out.push({ ...l, ...r }); } else if (join !== "inner") out.push({ ...l });
  }
  if (join === "outer") for (const [k, r] of rightBy) if (!used.has(k)) out.push({ ...r });
  return out;
};
globalThis.zip = (...lists) => {
  const ls = lists.map((l) => __list(l, "zip")), n = Math.max(0, ...ls.map((l) => l.length)), out = [];
  for (let i = 0; i < n; i++) { const row = ls.map((l) => l[i]); const rec = (v) => v && typeof v === "object" && !Array.isArray(v); out.push(row.every((v) => v === undefined || rec(v)) ? Object.assign({}, ...row.filter(rec)) : row); }
  return out;
};
globalThis.compare = (before, after, key) => {
  const get = __get(key), was = new Map(__list(before, "compare").map((x) => [JSON.stringify(get(x)), x])), out = { added: [], removed: [], changed: [], same: [] };
  const now = new Set();
  for (const x of __list(after, "compare")) {
    const k = JSON.stringify(get(x)); now.add(k);
    const old = was.get(k);
    if (old === undefined) out.added.push(x); else if (JSON.stringify(old) === JSON.stringify(x)) out.same.push(x); else out.changed.push({ before: old, after: x });
  }
  for (const [k, x] of was) if (!now.has(k)) out.removed.push(x);
  return out;
};
`;

const PRELUDE = [
  "const __d = JSON.parse(globalThis.__json); delete globalThis.__json;",
  "globalThis.input = __d.input; globalThis.steps = __d.steps; globalThis.loop = __d.loop; globalThis.vars = __d.vars; globalThis.store = __d.store || {};",
  "globalThis.now = __d.now; globalThis.today = __d.today;",
  // sfc32, seeded from the step: the same seed gives the same numbers, so a run can be replayed and checked.
  "{ let a = __d.seed >>> 0, b = 0x9e3779b9, c = 0x243f6a88, e = 0xb7e15162;",
  "  const next = () => { a >>>= 0; b >>>= 0; c >>>= 0; e >>>= 0; let t = (a + b) | 0; a = b ^ (b >>> 9); b = (c + (c << 3)) | 0; c = (c << 21) | (c >>> 11); e = (e + 1) | 0; t = (t + e) | 0; c = (c + t) | 0; return (t >>> 0) / 4294967296; };",
  "  for (let i = 0; i < 15; i++) next();",
  "  Math.random = next; }",
  // One moment for the whole step: new Date() and Date.now() give the time the step started.
  "{ const Real = Date; const at = Real.parse(__d.now);",
  "  globalThis.Date = class Date extends Real { constructor(...a) { if (a.length) super(...a); else super(at); } static now() { return at; } }; }",
  "{ const lines = []; globalThis.__logs = lines; const show = (v) => typeof v === 'string' ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })();",
  "  const log = (...a) => { if (lines.length < 200) lines.push(a.map(show).join(' ').slice(0, 2000)); };",
  "  globalThis.console = { log, info: log, warn: log, error: log }; }",
  // Helpers a workflow often needs, so it does not write them each time.
  "globalThis.pick = (weights) => { const entries = Object.entries(weights).filter(([, w]) => w > 0); const total = entries.reduce((s, [, w]) => s + w, 0); if (!total) return undefined; let r = Math.random() * total; for (const [k, w] of entries) { r -= w; if (r < 0) return k; } return entries[entries.length - 1][0]; };",
  "globalThis.shuffle = (list) => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };",
  DATA_HELPERS,
].join(" ");

function describe(ctx, handle) {
  const err = ctx.dump(handle);
  if (err && typeof err === "object") {
    const name = err.name ?? "Error";
    const message = err.message ?? String(err);
    const line = /code\.js:(\d+)/.exec(String(err.stack ?? ""));
    // QuickJS-ng numbers lines inside the wrapper function from the code's own first line (give or take one), so
    // the number is shown as "near"; a syntax error is counted from the file, where line 1 is the wrapper.
    const n = line ? Number(line[1]) - (name === "SyntaxError" ? 1 : 0) : undefined;
    return { name, message, line: n ? Math.max(1, n) : undefined };
  }
  return { name: "Error", message: String(err) };
}

/** What the code logged before it stopped, when it failed. */
function logsOf(ctx) {
  try {
    const r = ctx.evalCode("JSON.stringify(globalThis.__logs ?? [])", "logs.js");
    if (r.error) {
      r.error.dispose();
      return [];
    }
    const out = JSON.parse(ctx.getString(r.value));
    r.value.dispose();
    return out;
  } catch {
    return [];
  }
}

function run({ code, json, timeoutMs, memoryMb }) {
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(memoryMb * 1024 * 1024);
  runtime.setMaxStackSize(1024 * 1024);
  const deadline = Date.now() + timeoutMs;
  let timedOut = false;
  runtime.setInterruptHandler(() => (Date.now() > deadline ? (timedOut = true) : false));
  const ctx = runtime.newContext();
  try {
    const data = ctx.newString(json);
    ctx.setProp(ctx.global, "__json", data);
    data.dispose();
    const prelude = ctx.evalCode(PRELUDE, "prelude.js");
    if (prelude.error) {
      const e = describe(ctx, prelude.error);
      prelude.error.dispose();
      return { ok: false, kind: "internal", message: e.message };
    }
    prelude.value.dispose();
    // The step's code is a function body: `return` gives the output. Line 1 is the wrapper.
    const wrapped = `JSON.stringify({ v: (function () { "use strict";\n${code}\n})(), logs: __logs }, (k, v) => (typeof v === "bigint" ? String(v) : v))`;
    const result = ctx.evalCode(wrapped, "code.js");
    if (result.error) {
      const e = describe(ctx, result.error);
      result.error.dispose();
      if (timedOut || /interrupted/i.test(e.message)) return { ok: false, kind: "timeout" };
      if (/out of memory/i.test(e.message)) return { ok: false, kind: "memory" };
      return { ok: false, kind: "error", ...e, logs: logsOf(ctx) };
    }
    const out = ctx.getString(result.value);
    result.value.dispose();
    return { ok: true, out };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/out of memory|memory access/i.test(message)) return { ok: false, kind: "memory" };
    return { ok: false, kind: "internal", message };
  } finally {
    ctx.dispose();
    runtime.dispose();
  }
}

parentPort.on("message", (job) => {
  let reply;
  try {
    reply = run(job);
  } catch (err) {
    reply = { ok: false, kind: "internal", message: err instanceof Error ? err.message : String(err) };
  }
  parentPort.postMessage({ id: job.id, ...reply });
});
parentPort.postMessage({ ready: true });

import { availableParallelism } from "node:os";
import { Worker } from "node:worker_threads";
import { readJson } from "./render";

/**
 * Runs workflow code steps (WF code step). Each run gets a fresh QuickJS context, compiled to WebAssembly, on
 * a pool of worker threads, so a slow script never holds up the server and several run at once.
 *
 * Chosen over node:vm and vm2 (not security boundaries), isolated-vm (maintenance mode, needs a compiler and an
 * Electron rebuild), SES (cannot stop a loop), Wasmtime or Deno (another runtime to ship), and a container per
 * run (kept for large installs later). See docs/after-mvp.md, MVP item 2.
 *
 * Three limits hold a script: the engine's memory cap, its interrupt deadline, and, if both somehow fail, the
 * pool terminates the thread a second after the deadline and starts a new one.
 */

export interface CodeData {
  input: Record<string, string>;
  steps: Record<string, { output: unknown; text: string; files: string[]; links: string[] }>;
  loop: { index: number; item?: unknown; previous?: string } | null;
  vars: Record<string, unknown>;
  store?: Record<string, unknown>;
  /** ISO time the step started; new Date() inside the code gives this. */
  now: string;
  today: string;
  seed: number;
}

export interface CodeJob {
  code: string;
  data: CodeData;
  timeoutMs: number;
  memoryMb: number;
}

export type CodeResult =
  | { ok: true; value: unknown; logs: string[]; ms: number }
  | { ok: false; message: string; line?: number; logs: string[]; ms: number };

/** Data handed in, and output handed back, are capped so one step cannot swamp the server. */
const MAX_IN = 8 * 1024 * 1024;
const MAX_OUT = 2 * 1024 * 1024;

type Reply = { id: number; ok: true; out: string } | { id: number; ok: false; kind: "error" | "timeout" | "memory" | "internal"; name?: string; message?: string; line?: number; logs?: string[] };

interface Slot {
  worker: Worker;
  ready: Promise<void>;
  busy: boolean;
}

class Pool {
  private slots: Slot[] = [];
  private queue: { job: CodeJob & { id: number }; resolve: (r: Reply) => void }[] = [];
  private nextId = 1;
  private readonly size: number;
  constructor() {
    const fromEnv = Number(process.env.UBYSS_CODE_WORKERS);
    this.size = Number.isInteger(fromEnv) && fromEnv > 0 ? Math.min(fromEnv, 64) : Math.max(1, Math.min(4, availableParallelism() - 1));
  }

  private spawn(): Slot {
    const worker = new Worker(new URL("./code-worker.mjs", import.meta.url));
    // Idle workers never keep the process alive.
    worker.unref();
    const slot: Slot = {
      worker,
      busy: false,
      ready: new Promise((resolve, reject) => {
        const first = (m: { ready?: boolean }) => {
          if (m?.ready) {
            worker.off("message", first);
            resolve();
          }
        };
        worker.on("message", first);
        worker.once("error", reject);
      }),
    };
    slot.ready.catch(() => undefined);
    return slot;
  }

  run(job: CodeJob): Promise<Reply> {
    return new Promise((resolve) => {
      this.queue.push({ job: { ...job, id: this.nextId++ }, resolve });
      this.pump();
    });
  }

  private pump() {
    while (this.queue.length) {
      let slot = this.slots.find((s) => !s.busy);
      if (!slot && this.slots.length < this.size) {
        slot = this.spawn();
        this.slots.push(slot);
      }
      if (!slot) return;
      const next = this.queue.shift()!;
      slot.busy = true;
      void this.dispatch(slot, next.job, next.resolve);
    }
  }

  private async dispatch(slot: Slot, job: CodeJob & { id: number }, resolve: (r: Reply) => void) {
    let settled = false;
    const done = (r: Reply, keep: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(kill);
      slot.worker.off("message", onMessage);
      slot.worker.off("error", onError);
      slot.worker.off("exit", onExit);
      if (keep) slot.busy = false;
      else this.replace(slot);
      resolve(r);
      this.pump();
    };
    const onMessage = (m: Reply) => m?.id === job.id && done(m, true);
    const onError = (err: Error) => done({ id: job.id, ok: false, kind: "internal", message: err.message }, false);
    const onExit = () => done({ id: job.id, ok: false, kind: "internal", message: "The code runner stopped." }, false);
    // The engine stops the script at its deadline; this is the backstop if it cannot.
    const kill = setTimeout(() => {
      void slot.worker.terminate();
      done({ id: job.id, ok: false, kind: "timeout" }, false);
    }, job.timeoutMs + 1_000 + 2_000);
    slot.worker.on("message", onMessage);
    slot.worker.once("error", onError);
    slot.worker.once("exit", onExit);
    try {
      await slot.ready;
    } catch (err) {
      return done({ id: job.id, ok: false, kind: "internal", message: err instanceof Error ? err.message : String(err) }, false);
    }
    slot.worker.postMessage({ id: job.id, code: job.code, json: JSON.stringify(job.data), timeoutMs: job.timeoutMs, memoryMb: job.memoryMb });
  }

  private replace(slot: Slot) {
    const i = this.slots.indexOf(slot);
    if (i >= 0) this.slots.splice(i, 1);
    void slot.worker.terminate().catch(() => undefined);
  }

  async close() {
    const all = this.slots.splice(0);
    await Promise.all(all.map((s) => s.worker.terminate().catch(() => undefined)));
  }
}

let pool: Pool | null = null;

/** Stops the code runner's threads (tests, shutdown). The next run starts them again. */
export async function closeCodeRunner(): Promise<void> {
  const p = pool;
  pool = null;
  await p?.close();
}

/** A step's earlier outputs as code sees them: JSON parsed when it is JSON, the text as written, file links. */
export function codeSteps(steps: Record<string, { output: string; files?: string; links?: string }>): CodeData["steps"] {
  return Object.fromEntries(
    Object.entries(steps).map(([key, s]) => {
      const parsed = readJson(s.output);
      return [key, { output: parsed === undefined ? s.output : parsed, text: s.output, files: (s.files ?? "").split(/\r?\n/).filter(Boolean), links: (s.links ?? "").split(/\r?\n/).filter(Boolean) }];
    }),
  );
}

/** A 32-bit seed from text, so a step's seed follows from the task, the step and the attempt. */
export function seedFrom(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const seconds = (ms: number) => (ms % 1000 === 0 ? `${ms / 1000} s` : `${(ms / 1000).toFixed(1)} s`);

export async function runCode(job: CodeJob): Promise<CodeResult> {
  const started = Date.now();
  const size = JSON.stringify(job.data).length;
  if (size > MAX_IN) return { ok: false, message: `The data handed to this step is ${(size / 1_048_576).toFixed(1)} MB; code steps take at most 8 MB.`, logs: [], ms: 0 };
  pool ??= new Pool();
  const reply = await pool.run(job);
  const ms = Date.now() - started;
  if (!reply.ok) {
    const message =
      reply.kind === "timeout"
        ? `It ran longer than ${seconds(job.timeoutMs)} and was stopped. Look for a loop that never ends, or raise the time limit.`
        : reply.kind === "memory"
          ? `It used more than ${job.memoryMb} MB and was stopped.`
          : reply.kind === "error"
            ? `${reply.line ? `Near line ${reply.line}: ` : ""}${reply.name ?? "Error"}: ${reply.message ?? "failed"}`
            : `The code runner failed: ${reply.message ?? "unknown"}`;
    return { ok: false, message, ...(reply.kind === "error" && reply.line ? { line: reply.line } : {}), logs: reply.logs ?? [], ms };
  }
  if (reply.out.length > MAX_OUT) return { ok: false, message: `It returned ${(reply.out.length / 1_048_576).toFixed(1)} MB; a code step returns at most 2 MB.`, logs: [], ms };
  const parsed = JSON.parse(reply.out) as { v?: unknown; logs: string[] };
  return { ok: true, value: parsed.v, logs: parsed.logs ?? [], ms };
}

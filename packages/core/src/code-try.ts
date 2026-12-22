import type { Db } from "@ubyss/db";
import { codeSteps, runCode, seedFrom, type CodeResult } from "./code-runner";
import { notFound, type Actor } from "./errors";
import { varsFor } from "./variables";

/** What a code step can be tried on: the brief and the earlier steps' outputs, as text. */
export interface CodeSample {
  input: Record<string, string>;
  steps: Record<string, string>;
  /** What each step was given when it ran, by step key. */
  stepInputs?: Record<string, unknown>;
  /** The task the sample came from, when there was one. */
  from: { runId: string; title: string; at: string; status?: string } | null;
  failed?: { stepKey: string; error: string };
}

export interface CodeTryInput {
  code: string;
  output: "json" | "text";
  timeoutMs: number;
  memoryMb: number;
  seed?: number | undefined;
  input: Record<string, string>;
  steps: Record<string, string>;
}

/**
 * "Try it" for a code step (MVP items 19 and 21, the code step's part): run the code in the editor on sample data,
 * in the same sandbox and with the same limits as a task, without starting one. The sample is the latest task of
 * the task type, or a blank brief, and can be edited before trying.
 */
export class CodeTry {
  constructor(private readonly db: Db) {}

  /** The latest task of this task type: its brief and each step's latest readable output. */
  /**
   * Sample data for the editor (MVP items 18 and 22): the brief, each step's input and output, from the task type's
   * latest task, or from `runId`, any task of it (a failed one, to debug it with its own data).
   */
  async sample(actor: Actor, workspaceId: string, taskType: string, runId?: string): Promise<CodeSample> {
    const [run] = await this.db.query<{ id: string; title: string; status: string; brief: Record<string, string>; created_at: Date }>(
      `select r.id, r.title, r.status, r.brief, r.created_at from runs r join task_types t on t.id = r.task_type_id
       where r.org_id = $1 and r.workspace_id = $2 and t.key = $3 and ($4::uuid is null and r.parent_run_id is null or r.id = $4::uuid)
       order by r.created_at desc limit 1`,
      [actor.orgId, workspaceId, taskType, runId ?? null],
    );
    if (!run && runId) throw notFound("Task");
    if (!run) return { input: {}, steps: {}, stepInputs: {}, from: null };
    const rows = await this.db.query<{ step_key: string; output: string | null; input: unknown }>(
      `select distinct on (step_key) step_key, output, input from run_steps
       where run_id = $1 and (status = 'succeeded' or output is null) order by step_key, (status = 'succeeded') desc, attempt desc`,
      [run.id],
    );
    const [failed] = run.status === "failed"
      ? await this.db.query<{ step_key: string; error: string | null }>(`select step_key, error from run_steps where run_id = $1 and status = 'failed' order by finished_at desc nulls last limit 1`, [run.id])
      : [];
    return {
      ...(failed ? { failed: { stepKey: failed.step_key, error: failed.error ?? "" } } : {}),
      input: run.brief,
      steps: Object.fromEntries(rows.filter((r) => r.output !== null).map((r) => [r.step_key, r.output ?? ""])),
      stepInputs: Object.fromEntries(rows.filter((r) => r.input !== null && r.input !== undefined).map((r) => [r.step_key, r.input])),
      from: { runId: run.id, title: run.title, at: run.created_at.toISOString(), status: run.status },
    };
  }

  async run(actor: Actor, workspaceId: string, job: CodeTryInput): Promise<CodeResult & { seed: number; output: string }> {
    const now = new Date();
    const seed = job.seed ?? seedFrom(`${actor.userId}:${now.getTime()}`);
    const result = await runCode({
      code: job.code,
      data: {
        input: job.input,
        steps: codeSteps(Object.fromEntries(Object.entries(job.steps).map(([k, output]) => [k, { output }]))),
        loop: null,
        vars: await varsFor(this.db, actor.orgId, workspaceId),
        now: now.toISOString(),
        today: now.toISOString().slice(0, 10),
        seed,
      },
      timeoutMs: job.timeoutMs,
      memoryMb: job.memoryMb,
    });
    const output = !result.ok
      ? ""
      : result.value === undefined || result.value === null
        ? ""
        : job.output === "text" && typeof result.value === "string"
          ? result.value
          : JSON.stringify(result.value, null, job.output === "json" ? 2 : 0);
    return { ...result, seed, output };
  }
}

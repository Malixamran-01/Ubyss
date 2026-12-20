import type { Db } from "@ubyss/db";
import { codeSteps, runCode, seedFrom, type CodeResult } from "./code-runner";
import type { Actor } from "./errors";
import { varsFor } from "./variables";

/** What a code step can be tried on: the brief and the earlier steps' outputs, as text. */
export interface CodeSample {
  input: Record<string, string>;
  steps: Record<string, string>;
  /** The task the sample came from, when there was one. */
  from: { runId: string; title: string; at: string } | null;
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
  async sample(actor: Actor, workspaceId: string, taskType: string): Promise<CodeSample> {
    const [run] = await this.db.query<{ id: string; title: string; brief: Record<string, string>; created_at: Date }>(
      `select r.id, r.title, r.brief, r.created_at from runs r join task_types t on t.id = r.task_type_id
       where r.org_id = $1 and r.workspace_id = $2 and t.key = $3 and r.parent_run_id is null
       order by r.created_at desc limit 1`,
      [actor.orgId, workspaceId, taskType],
    );
    if (!run) return { input: {}, steps: {}, from: null };
    const rows = await this.db.query<{ step_key: string; output: string | null }>(
      `select distinct on (step_key) step_key, output from run_steps
       where run_id = $1 and status = 'succeeded' and output is not null order by step_key, attempt desc`,
      [run.id],
    );
    return {
      input: run.brief,
      steps: Object.fromEntries(rows.map((r) => [r.step_key, r.output ?? ""])),
      from: { runId: run.id, title: run.title, at: run.created_at.toISOString() },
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

import { newId, traceparent } from "@ubyss/contract";
import type { Db } from "@ubyss/db";
import { z } from "zod";
import { costOf, pricingFor } from "./budget";
import type { Connections } from "./connections";
import { invalid, notFound, type Actor } from "./errors";
import type { Orchestrator } from "./orchestrator";
import { readJson } from "./render";

/**
 * Evaluations (MVP item 39): a dataset of briefs and expected answers kept per task type. Each row runs as a task
 * (of the saved workflow, or of the draft), and its output is scored by a rule or by a model judge. Runs keep the
 * scorer they used, so they compare side by side.
 */

export const scorerSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("equals"), caseSensitive: z.boolean().default(false) }),
  z.object({ kind: z.literal("contains"), caseSensitive: z.boolean().default(false) }),
  /** The expected answer is a regular expression. */
  z.object({ kind: z.literal("pattern") }),
  /** A field of the JSON output, by dot path, equals the expected answer. */
  z.object({ kind: z.literal("json"), field: z.string().min(1).max(200) }),
  /** A model scores 1 to 5 against the expected answer and the criteria. */
  z.object({ kind: z.literal("judge"), connectionId: z.string().uuid(), model: z.string().min(1).max(200), criteria: z.string().max(4_000).default("") }),
]);
export type Scorer = z.infer<typeof scorerSchema>;

export const evalSetInputSchema = z.object({
  taskTypeId: z.string().uuid(),
  name: z.string().trim().min(1).max(80),
  scorer: scorerSchema.default({ kind: "contains", caseSensitive: false }),
  rows: z
    .array(z.object({ brief: z.record(z.string(), z.string().max(50_000)), expected: z.string().max(50_000).default("") }))
    .max(100),
});
export type EvalSetInput = z.infer<typeof evalSetInputSchema>;

export interface EvalSetDto {
  id: string;
  taskTypeId: string;
  name: string;
  scorer: Scorer;
  rows: { id: string; brief: Record<string, string>; expected: string }[];
  updatedAt: string;
}

export interface EvalRunDto {
  id: string;
  setId: string;
  target: "saved" | "draft";
  scorer: Scorer;
  status: "running" | "done";
  /** The mean score, 0 to 1, of the rows scored so far. */
  score: number | null;
  scored: number;
  total: number;
  costUsd: number;
  createdAt: string;
  finishedAt: string | null;
  results: { rowId: string; runId: string | null; status: "running" | "scored" | "failed"; output: string | null; score: number | null; reason: string | null }[];
}

const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);
const num = (v: unknown) => Number(v ?? 0);

/** A rule's score for one output: 1 or 0, and why. */
export function scoreByRule(scorer: Exclude<Scorer, { kind: "judge" }>, output: string, expected: string): { score: number; reason: string } {
  const fold = (s: string) => ("caseSensitive" in scorer && scorer.caseSensitive ? s : s.toLowerCase());
  const out = output.trim();
  const want = expected.trim();
  switch (scorer.kind) {
    case "equals":
      return fold(out) === fold(want) ? { score: 1, reason: "Equal" } : { score: 0, reason: "Not equal" };
    case "contains":
      return fold(out).includes(fold(want)) ? { score: 1, reason: "Contains it" } : { score: 0, reason: "Does not contain it" };
    case "pattern": {
      let re: RegExp;
      try {
        re = new RegExp(want.slice(0, 500));
      } catch {
        return { score: 0, reason: "The expected answer is not a valid pattern" };
      }
      return re.test(out.slice(0, 100_000)) ? { score: 1, reason: "Matches" } : { score: 0, reason: "Does not match" };
    }
    case "json": {
      const parsed = readJson(out);
      if (parsed === undefined) return { score: 0, reason: "The output is not JSON" };
      let v: unknown = parsed;
      for (const part of scorer.field.split(".")) v = v && typeof v === "object" ? (v as Record<string, unknown>)[part] : undefined;
      const got = typeof v === "string" ? v : JSON.stringify(v ?? null);
      return got.trim() === want ? { score: 1, reason: `${scorer.field} is ${got.slice(0, 80)}` } : { score: 0, reason: `${scorer.field} is ${got.slice(0, 80)}` };
    }
  }
}

export class Evals {
  constructor(
    private readonly db: Db,
    private readonly orchestrator: Orchestrator,
    private readonly connections: Connections,
  ) {}

  private async workspace(actor: Actor, workspaceId: string): Promise<void> {
    const [ws] = await this.db.query(`select 1 from workspaces where id = $1 and org_id = $2`, [workspaceId, actor.orgId]);
    if (!ws) throw notFound("Workspace");
  }

  private async set(actor: Actor, workspaceId: string, id: string): Promise<EvalSetDto & { workspaceId: string }> {
    await this.workspace(actor, workspaceId);
    const [row] = await this.db.query<{ id: string; task_type_id: string; name: string; scorer: Scorer; updated_at: Date }>(
      `select id, task_type_id, name, scorer, updated_at from eval_sets where id = $1 and workspace_id = $2`,
      [id, workspaceId],
    );
    if (!row) throw notFound("Evaluation");
    const rows = await this.db.query<{ id: string; brief: Record<string, string>; expected: string }>(`select id, brief, expected from eval_rows where set_id = $1 order by position`, [id]);
    return { id: row.id, workspaceId, taskTypeId: row.task_type_id, name: row.name, scorer: row.scorer, rows, updatedAt: row.updated_at.toISOString() };
  }

  async list(actor: Actor, workspaceId: string, taskTypeId?: string): Promise<(EvalSetDto & { lastRun: Omit<EvalRunDto, "results"> | null })[]> {
    await this.workspace(actor, workspaceId);
    const sets = await this.db.query<{ id: string }>(
      `select id from eval_sets where workspace_id = $1 ${taskTypeId ? "and task_type_id = $2" : ""} order by name`,
      taskTypeId ? [workspaceId, taskTypeId] : [workspaceId],
    );
    const out = [];
    for (const s of sets) {
      const set = await this.set(actor, workspaceId, s.id);
      const [last] = await this.db.query<{ id: string }>(`select id from eval_runs where set_id = $1 order by created_at desc limit 1`, [s.id]);
      const run = last ? await this.run(actor, workspaceId, last.id) : null;
      out.push({ ...set, lastRun: run ? { ...run, results: undefined } : null });
    }
    return out as never;
  }

  async get(actor: Actor, workspaceId: string, id: string): Promise<EvalSetDto> {
    const { workspaceId: _w, ...set } = await this.set(actor, workspaceId, id);
    return set;
  }

  async save(actor: Actor, workspaceId: string, id: string | null, raw: unknown): Promise<EvalSetDto> {
    await this.workspace(actor, workspaceId);
    const parsed = evalSetInputSchema.safeParse(raw);
    if (!parsed.success) throw invalid(parsed.error.issues.map((i) => `${i.path.join(".") || "evaluation"}: ${i.message}`));
    const input = parsed.data;
    const [tt] = await this.db.query<{ id: string; input_fields: { key: string }[] }>(`select id, input_fields from task_types where id = $1 and workspace_id = $2 and archived_at is null`, [input.taskTypeId, workspaceId]);
    if (!tt) throw notFound("Task type");
    const known = new Set(tt.input_fields.map((f) => f.key));
    const unknown = [...new Set(input.rows.flatMap((r) => Object.keys(r.brief).filter((k) => !known.has(k))))];
    if (unknown.length) throw invalid([`The task type has no field ${unknown.map((k) => `"${k}"`).join(", ")}.`]);
    if (input.scorer.kind === "judge") await this.connections.get(actor, input.scorer.connectionId);
    const setId = id ?? newId();
    await this.db.tx(async (q) => {
      if (id) {
        const done = await q.query(`update eval_sets set name = $3, scorer = $4::jsonb, updated_at = now() where id = $1 and workspace_id = $2 returning id`, [id, workspaceId, input.name, JSON.stringify(input.scorer)]);
        if (!done.length) throw notFound("Evaluation");
        await q.query(`delete from eval_rows where set_id = $1`, [id]);
      } else {
        await q.query(`insert into eval_sets (id, workspace_id, task_type_id, name, scorer) values ($1, $2, $3, $4, $5::jsonb)`, [setId, workspaceId, input.taskTypeId, input.name, JSON.stringify(input.scorer)]);
      }
      for (const [i, r] of input.rows.entries()) {
        await q.query(`insert into eval_rows (id, set_id, position, brief, expected) values ($1, $2, $3, $4::jsonb, $5)`, [newId(), setId, i, JSON.stringify(r.brief), r.expected]);
      }
    });
    return this.get(actor, workspaceId, setId);
  }

  async remove(actor: Actor, workspaceId: string, id: string): Promise<void> {
    await this.workspace(actor, workspaceId);
    const done = await this.db.query(`delete from eval_sets where id = $1 and workspace_id = $2 returning id`, [id, workspaceId]);
    if (!done.length) throw notFound("Evaluation");
  }

  /** Run every row as a task. Rows that cannot start (a brief that does not fit, no budget left) fail with the reason. */
  async start(actor: Actor, workspaceId: string, id: string, target: "saved" | "draft"): Promise<EvalRunDto> {
    const set = await this.set(actor, workspaceId, id);
    if (!set.rows.length) throw invalid(["Add a row first."]);
    const runId = newId();
    await this.db.query(`insert into eval_runs (id, set_id, target, scorer, total, created_by) values ($1, $2, $3, $4::jsonb, $5, $6)`, [
      runId,
      id,
      target,
      JSON.stringify(set.scorer),
      set.rows.length,
      actor.userId || null,
    ]);
    for (const row of set.rows) {
      let taskId: string | null = null;
      let failed: string | null = null;
      try {
        const task = await this.orchestrator.start(actor, { workspaceId, taskTypeId: set.taskTypeId, brief: row.brief }, undefined, target === "draft" ? {} : undefined);
        taskId = task.id;
      } catch (err) {
        failed = err instanceof Error ? ((err as { detail?: string }).detail ?? err.message) : String(err);
      }
      await this.db.query(`insert into eval_results (id, eval_run_id, row_id, run_id, status, reason) values ($1, $2, $3, $4, $5, $6)`, [
        newId(),
        runId,
        row.id,
        taskId,
        failed ? "failed" : "running",
        failed?.slice(0, 1_000) ?? null,
      ]);
    }
    return this.run(actor, workspaceId, runId);
  }

  async runs(actor: Actor, workspaceId: string, setId: string): Promise<EvalRunDto[]> {
    await this.set(actor, workspaceId, setId);
    const rows = await this.db.query<{ id: string }>(`select id from eval_runs where set_id = $1 order by created_at desc limit 20`, [setId]);
    return Promise.all(rows.map((r) => this.run(actor, workspaceId, r.id)));
  }

  /** One run, scoring first any row whose task has ended since. */
  async run(actor: Actor, workspaceId: string, id: string): Promise<EvalRunDto> {
    await this.workspace(actor, workspaceId);
    const [r] = await this.db.query<{ id: string; set_id: string; target: "saved" | "draft"; scorer: Scorer; status: "running" | "done"; total: number; cost_usd: string; created_at: Date; finished_at: Date | null }>(
      `select e.* from eval_runs e join eval_sets s on s.id = e.set_id where e.id = $1 and s.workspace_id = $2`,
      [id, workspaceId],
    );
    if (!r) throw notFound("Evaluation run");
    if (r.status === "running") await this.score(actor, id);
    const [live] = await this.db.query<{ status: "running" | "done"; cost_usd: string; finished_at: Date | null }>(`select status, cost_usd, finished_at from eval_runs where id = $1`, [id]);
    const results = await this.db.query<{ row_id: string; run_id: string | null; status: "running" | "scored" | "failed"; output: string | null; score: string | null; reason: string | null }>(
      `select x.row_id, x.run_id, x.status, x.output, x.score, x.reason from eval_results x left join eval_rows w on w.id = x.row_id where x.eval_run_id = $1 order by w.position nulls last`,
      [id],
    );
    const scored = results.filter((x) => x.score !== null);
    return {
      id: r.id,
      setId: r.set_id,
      target: r.target,
      scorer: r.scorer,
      status: live!.status,
      score: scored.length ? scored.reduce((n, x) => n + num(x.score), 0) / scored.length : null,
      scored: scored.length,
      total: r.total,
      costUsd: num(live!.cost_usd),
      createdAt: r.created_at.toISOString(),
      finishedAt: live!.finished_at?.toISOString() ?? null,
      results: results.map((x) => ({ rowId: x.row_id, runId: x.run_id, status: x.status, output: x.output, score: x.score === null ? null : num(x.score), reason: x.reason })),
    };
  }

  /** Score the rows of a run whose tasks ended, and close the run when none is left. */
  private async score(actor: Actor, evalRunId: string): Promise<void> {
    const [r] = await this.db.query<{ scorer: Scorer; workspace_id: string }>(`select e.scorer, s.workspace_id from eval_runs e join eval_sets s on s.id = e.set_id where e.id = $1`, [evalRunId]);
    if (!r) return;
    const open = await this.db.query<{ id: string; run_id: string; expected: string; brief: Record<string, string>; status: string; output: string | null; error: string | null }>(
      `select x.id, x.run_id, w.expected, w.brief, t.status, t.output, t.error from eval_results x
         join runs t on t.id = x.run_id left join eval_rows w on w.id = x.row_id
        where x.eval_run_id = $1 and x.status = 'running'`,
      [evalRunId],
    );
    for (const row of open) {
      if (!TERMINAL.has(row.status)) continue;
      if (row.status !== "succeeded") {
        await this.db.query(`update eval_results set status = 'failed', score = 0, reason = $2 where id = $1`, [row.id, `The task ${row.status}${row.error ? `: ${row.error.slice(0, 500)}` : ""}`]);
        continue;
      }
      const output = row.output ?? "";
      try {
        const got = r.scorer.kind === "judge" ? await this.judge(actor, r.workspace_id, row.run_id, r.scorer, row.brief ?? {}, output, row.expected ?? "") : { ...scoreByRule(r.scorer, output, row.expected ?? ""), costUsd: 0 };
        await this.db.tx(async (q) => {
          await q.query(`update eval_results set status = 'scored', output = $2, score = $3, reason = $4, cost_usd = $5 where id = $1`, [row.id, output.slice(0, 20_000), got.score, got.reason.slice(0, 1_000), got.costUsd]);
          await q.query(`update eval_runs set cost_usd = cost_usd + $2 where id = $1`, [evalRunId, got.costUsd]);
        });
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        await this.db.query(`update eval_results set status = 'failed', output = $2, score = 0, reason = $3 where id = $1`, [row.id, output.slice(0, 20_000), `Could not score: ${why.slice(0, 500)}`]);
      }
    }
    await this.db.query(
      `update eval_runs set status = 'done', finished_at = now() where id = $1 and status = 'running' and not exists (select 1 from eval_results where eval_run_id = $1 and status = 'running')`,
      [evalRunId],
    );
  }

  /** A model scores one output from 1 to 5. Its cost goes to the ledger, against the row's task. */
  private async judge(actor: Actor, workspaceId: string, taskId: string, scorer: Extract<Scorer, { kind: "judge" }>, brief: Record<string, string>, output: string, expected: string) {
    const { instance, row: conn } = await this.connections.instance(actor, scorer.connectionId);
    const model = instance.ports.model;
    if (!model) throw new Error(`${conn.name} has no models.`);
    const listed = await this.connections.runtime.models(conn.id, instance).catch(() => []);
    const pricing = pricingFor(listed, scorer.model);
    const prompt = [
      "Score how well the output answers the brief, from 1 (wrong or useless) to 5 (fully right).",
      scorer.criteria ? `Criteria:\n${scorer.criteria}` : "",
      `Brief:\n${JSON.stringify(brief).slice(0, 8_000)}`,
      expected ? `Expected answer:\n${expected.slice(0, 8_000)}` : "",
      `Output:\n${output.slice(0, 16_000)}`,
      'Answer with only JSON: {"score": <1-5>, "reason": "<one sentence>"}',
    ]
      .filter(Boolean)
      .join("\n\n");
    const result = await model.generate(
      { model: scorer.model, messages: [{ role: "user", content: prompt }], maxTokens: 300, responseFormat: "json" },
      {
        call: { callId: newId(), runId: taskId, parentCallId: null, depth: 0, nodeId: conn.id, input: { text: prompt }, budget: { usd: 1 }, permissions: [`call:node:${conn.id}`], trace: { traceparent: traceparent(taskId, newId()) }, idempotencyKey: `eval:${taskId}` },
        signal: AbortSignal.timeout(120_000),
        emit: () => {},
      },
    );
    const parsed = readJson(result.text) as { score?: unknown; reason?: unknown } | undefined;
    const raw = Math.round(Number(parsed?.score));
    if (!(raw >= 1 && raw <= 5)) throw new Error("The judge gave no score from 1 to 5.");
    const costUsd = costOf(pricing, result.usage);
    const [org] = await this.db.query<{ org_id: string }>(`select org_id from workspaces where id = $1`, [workspaceId]);
    await this.db.query(
      `insert into usage_ledger (id, org_id, workspace_id, run_id, connection_id, role_key, module_id, model, tokens_in, tokens_out, cost_usd, cost_source)
       values ($1, $2, $3, $4, $5, 'evaluation judge', $6, $7, $8, $9, $10, $11)`,
      [newId(), org!.org_id, workspaceId, taskId, conn.id, conn.moduleId, result.model, result.usage.inputTokens, result.usage.outputTokens, costUsd, result.usageSource === "estimated" ? "estimated" : "metered"],
    );
    return { score: (raw - 1) / 4, reason: `${raw}/5 · ${String(parsed?.reason ?? "").slice(0, 300)}`, costUsd };
  }

  /** Score every open run: called on a timer, so results arrive without anyone looking. */
  async tick(): Promise<void> {
    const open = await this.db.query<{ id: string; org_id: string; workspace_id: string; created_by: string | null }>(
      `select e.id, w.org_id, s.workspace_id, e.created_by from eval_runs e join eval_sets s on s.id = e.set_id join workspaces w on w.id = s.workspace_id where e.status = 'running' limit 50`,
    );
    for (const r of open) await this.score({ orgId: r.org_id, userId: r.created_by ?? "" }, r.id).catch(() => {});
  }
}

import type { SearchResultsDto, SearchTaskHitDto, SearchWorkflowHitDto } from "@ubyss/contract";
import type { Db } from "@ubyss/db";
import { Access } from "./access";
import type { Actor } from "./errors";

/** Marks around the matched words in a snippet: control characters no task text can carry through to the page. */
export const MARK_START = "\u0002";
export const MARK_END = "\u0003";

/** How strongly each ranked list counts when they are fused; the constant is the usual 60 from Reciprocal Rank Fusion. */
const RRF_K = 60;
const WEIGHT = { words: 1, typos: 0.7, recent: 0.35, exactTitle: 1 } as const;
/** Matching tasks ranked per query, newest first. Bounds the cost of ranking for very common words. */
const CANDIDATES = 400;

/**
 * Search across every workspace the caller can see: tasks (title, brief, result) and workflows.
 *
 * Two ranked lists are fused with Reciprocal Rank Fusion (score = Σ weight / (60 + rank)):
 * - words: Postgres full-text search on a weighted index (title > brief > result > error), with
 *   prefix matching on every word so results appear while typing, ranked by ts_rank_cd;
 * - typos: trigram similarity on titles (pg_trgm), when the extension is installed.
 * A smaller third list, recency among the matches, breaks near ties toward newer work.
 * Ranks rather than raw scores are fused, so the two scales never need tuning against each other.
 */
export class Search {
  private trigrams: Promise<boolean> | undefined;

  constructor(private readonly db: Db) {}

  async run(actor: Actor, input: { q: string; workspaceId?: string; limit?: number }): Promise<SearchResultsDto> {
    const text = input.q.trim().slice(0, 200);
    const terms = searchTerms(text);
    if (!terms.length) return { tasks: [], workflows: [] };
    const limit = Math.min(Math.max(input.limit ?? 12, 1), 30);
    // Finished words match by their stem ("pumps" finds "pump"); the last word may still be being
    // typed, so it also matches as the start of a word, unstemmed ("superm" finds "supermarkets",
    // while "humming" does not find "human" through the stem "hum").
    const done = terms.slice(0, -1).join(" & ");
    const last = terms[terms.length - 1]!;
    const [{ tq: prefix } = { tq: "" }] = await this.db.query<{ tq: string }>(
      `select (case when $1 = '' then to_tsquery('english', $2) || to_tsquery('simple', $2 || ':*')
                    else to_tsquery('english', $1) && (to_tsquery('english', $2) || to_tsquery('simple', $2 || ':*')) end)::text as tq`,
      [done, last],
    );
    if (!prefix) return { tasks: [], workflows: [] };
    const ws = input.workspaceId ?? null;
    const visible = `select w.id from workspaces w where w.org_id = $1 and w.archived_at is null and ${Access.visibleWorkspace("w", "$2")} and ($3::uuid is null or w.id = $3)`;
    const fuzzy = await this.hasTrigrams();

    const [words, typos] = await Promise.all([
      this.db.query<{ id: string; created_at: string | Date }>(
        `with q as (select $4::tsquery as tq),
              hits as (
                select r.id, r.created_at, r.search from runs r, q
                 where r.org_id = $1 and r.workspace_id in (${visible}) and r.search @@ q.tq
                 order by r.created_at desc limit ${CANDIDATES})
         select h.id, h.created_at from hits h, q order by ts_rank_cd(h.search, q.tq, 1) desc, h.created_at desc limit 60`,
        [actor.orgId, actor.userId, ws, prefix],
      ),
      fuzzy
        ? this.db.query<{ id: string; created_at: string | Date }>(
            `select r.id, r.created_at from runs r
              where r.org_id = $1 and r.workspace_id in (${visible}) and $4 <% r.title
              order by public.word_similarity($4, r.title) desc, r.created_at desc limit 30`,
            [actor.orgId, actor.userId, ws, text],
          )
        : Promise.resolve([]),
    ]);

    const scores = new Map<string, number>();
    const add = (id: string, rank: number, weight: number) => scores.set(id, (scores.get(id) ?? 0) + weight / (RRF_K + rank));
    words.forEach((r, i) => add(r.id, i + 1, WEIGHT.words));
    typos.forEach((r, i) => add(r.id, i + 1, WEIGHT.typos));
    const when = new Map<string, number>();
    for (const r of [...words, ...typos]) when.set(r.id, new Date(r.created_at).getTime());
    [...when.entries()].sort((a, b) => b[1] - a[1]).forEach(([id], i) => add(id, i + 1, WEIGHT.recent));

    const top = [...scores.entries()].sort((a, b) => b[1] - a[1] || (when.get(b[0]) ?? 0) - (when.get(a[0]) ?? 0)).slice(0, limit * 2).map(([id]) => id);

    const tasks = top.length
      ? await this.db.query<{
          id: string;
          workspace_id: string;
          workspace_name: string;
          title: string;
          status: string;
          task_type_name: string;
          parent_run_id: string | null;
          created_at: string | Date;
          snippet: string | null;
        }>(
          `select r.id, r.workspace_id, w.name as workspace_name, r.title, r.status, t.name as task_type_name, r.parent_run_id, r.created_at,
                  case when r.output is not null and to_tsvector('english', left(r.output, 200000)) @@ $3::tsquery
                       then ts_headline('english', left(r.output, 20000), $3::tsquery, $4)
                       when to_tsvector('english', r.brief) @@ $3::tsquery
                       then ts_headline('english', left((select string_agg(v, ' · ') from jsonb_each_text(r.brief) as b(k, v)), 4000), $3::tsquery, $4)
                       else null end as snippet
             from runs r join workspaces w on w.id = r.workspace_id join task_types t on t.id = r.task_type_id
            where r.org_id = $1 and r.id = any($2::uuid[])`,
          [actor.orgId, top, prefix, `StartSel=${MARK_START}, StopSel=${MARK_END}, MaxWords=28, MinWords=12, MaxFragments=1, FragmentDelimiter=" … "`],
        )
      : [];
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const lower = text.toLowerCase();
    // A title that holds the whole query as typed goes first: the strongest sign it is the one meant.
    for (const id of top) if (byId.get(id)?.title.toLowerCase().includes(lower)) add(id, 1, WEIGHT.exactTitle);
    const ordered = top
      .filter((id) => byId.has(id))
      .sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0))
      .slice(0, limit);

    const taskHits: SearchTaskHitDto[] = ordered.map((id) => {
      const t = byId.get(id)!;
      return {
        id: t.id,
        workspaceId: t.workspace_id,
        workspaceName: t.workspace_name,
        title: t.title,
        status: t.status as SearchTaskHitDto["status"],
        taskTypeName: t.task_type_name,
        subTask: !!t.parent_run_id,
        createdAt: new Date(t.created_at).toISOString(),
        snippet: t.snippet ? cleanSnippet(t.snippet) : null,
      };
    });

    const workflows = await this.db.query<{ id: string; workspace_id: string; workspace_name: string; name: string; description: string }>(
      `select t.id, t.workspace_id, w.name as workspace_name, t.name, t.description
         from task_types t join workspaces w on w.id = t.workspace_id
        where w.id in (${visible}) and t.archived_at is null
          and (to_tsvector('english', t.name || ' ' || t.description) @@ $4::tsquery
               ${fuzzy ? "or $5 <% t.name" : "or position(lower($5) in lower(t.name)) > 0"})
        order by ts_rank_cd(to_tsvector('english', t.name || ' ' || t.description), $4::tsquery) desc, t.name
        limit 5`,
      [actor.orgId, actor.userId, ws, prefix, text],
    );
    const workflowHits: SearchWorkflowHitDto[] = workflows.map((w) => ({
      id: w.id,
      workspaceId: w.workspace_id,
      workspaceName: w.workspace_name,
      name: w.name,
      description: w.description,
    }));

    return { tasks: taskHits, workflows: workflowHits };
  }

  /** Whether pg_trgm is installed; checked once. */
  private hasTrigrams(): Promise<boolean> {
    this.trigrams ??= this.db
      .query<{ ok: boolean }>(`select exists (select 1 from pg_extension where extname = 'pg_trgm' and extnamespace = 'public'::regnamespace) as ok`)
      .then(([r]) => !!r?.ok)
      .catch(() => false);
    return this.trigrams;
  }
}

/**
 * The words to look for: letters and digits only, so nothing the user types can change the shape
 * of the query (no operators, quotes or brackets reach to_tsquery). At most eight words.
 */
export function searchTerms(q: string): string[] {
  const words = q.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words)].filter((w) => w.length <= 64).slice(0, 8);
}

/** One line, no JSON punctuation from a brief, trimmed. */
function cleanSnippet(s: string): string {
  return s
    .replace(/[#*`>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

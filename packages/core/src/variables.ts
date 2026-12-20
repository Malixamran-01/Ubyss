import { newId, VARIABLE_KEY, type VariableDto, type VariableInput, type VariableType } from "@ubyss/contract";
import { iso, type Db, type Queryable } from "@ubyss/db";
import { audit } from "./connections";
import { invalid, notFound, type Actor } from "./errors";
import type { SecretVault } from "./secrets";

interface Row {
  id: string;
  workspace_id: string | null;
  key: string;
  value: string;
  type: VariableType;
  secret_id: string | null;
  description: string;
  updated_at: Date;
}

const MAX_PER_SCOPE = 200;

/**
 * A variable's text read as its type, the way workflows see it. Values are checked when saved, so this only
 * falls back to the text for rows written before types existed.
 */
export function typedValue(type: VariableType, text: string): unknown {
  switch (type) {
    case "number": {
      const n = Number(text.trim());
      return text.trim() && Number.isFinite(n) ? n : text;
    }
    case "boolean":
      return /^(true|yes|on|1)$/i.test(text.trim()) ? true : /^(false|no|off|0|)$/i.test(text.trim()) ? false : text;
    case "list":
      return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    case "json":
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    default:
      return text;
  }
}

/** Why a value does not fit its type, in plain words, or null. */
function typeProblem(type: VariableType, text: string): string | null {
  const t = text.trim();
  if (type === "number" && !(t && Number.isFinite(Number(t)))) return "A number variable needs a number, such as 12 or 4.5.";
  if (type === "boolean" && !/^(true|false|yes|no|on|off|1|0)$/i.test(t)) return "A yes or no variable needs true or false.";
  if (type === "json") {
    try {
      JSON.parse(t);
    } catch (e) {
      return `The value is not valid JSON: ${(e as Error).message}.`;
    }
  }
  return null;
}

const toDto = (r: Row, replaced = false): VariableDto => ({
  key: r.key,
  value: r.secret_id ? "" : r.value,
  type: r.type,
  secret: !!r.secret_id,
  description: r.description,
  scope: r.workspace_id ? "workspace" : "org",
  ...(replaced ? { replaced: true } : {}),
  updatedAt: iso(r.updated_at)!,
});

/**
 * Variables (MVP item 5): named values a workflow reads as {{vars.key}}, kept once instead of typed into every
 * prompt. The organisation's apply everywhere; a workspace's own value of the same key wins inside it. Secrets
 * are sealed with the organisation's data key, never shown again, and never handed to a template, code or a
 * prompt: they are for the HTTP step's headers and connections, which read them on the server.
 */
export class Variables {
  constructor(
    private readonly db: Db,
    private readonly vault: SecretVault,
  ) {}

  /** The organisation's variables. */
  async listOrg(actor: Actor): Promise<VariableDto[]> {
    const rows = await this.db.query<Row>(`select * from variables where org_id = $1 and workspace_id is null order by key`, [actor.orgId]);
    return rows.map((r) => toDto(r));
  }

  /** A workspace's variables, then the organisation's, each marked when the workspace replaces it. */
  async listWorkspace(actor: Actor, workspaceId: string): Promise<VariableDto[]> {
    const rows = await this.db.query<Row>(
      `select * from variables where org_id = $1 and (workspace_id = $2 or workspace_id is null) order by workspace_id nulls last, key`,
      [actor.orgId, workspaceId],
    );
    const own = new Set(rows.filter((r) => r.workspace_id).map((r) => r.key));
    return rows.map((r) => toDto(r, !r.workspace_id && own.has(r.key)));
  }

  async set(actor: Actor, workspaceId: string | null, key: string, input: VariableInput): Promise<VariableDto> {
    if (!VARIABLE_KEY.test(key)) throw invalid(["A name starts with a letter and has only lower-case letters, digits and _ (at most 64)."]);
    return this.db.tx(async (q) => {
      const [existing] = await q.query<Row>(
        `select * from variables where org_id = $1 and key = $2 and workspace_id is not distinct from $3 for update`,
        [actor.orgId, key, workspaceId],
      );
      const secret = input.secret ?? !!existing?.secret_id;
      const type: VariableType = secret ? "text" : (input.type ?? existing?.type ?? "text");
      if (!secret) {
        const problem = typeProblem(type, input.value);
        if (problem) throw invalid([problem]);
      }
      if (!existing) {
        const [{ n }] = (await q.query<{ n: string }>(
          `select count(*) as n from variables where org_id = $1 and workspace_id is not distinct from $2`,
          [actor.orgId, workspaceId],
        )) as [{ n: string }];
        if (Number(n) >= MAX_PER_SCOPE) throw invalid([`A ${workspaceId ? "workspace" : "organisation"} has at most ${MAX_PER_SCOPE} variables.`]);
      }
      // A secret keeps its sealed value when it is saved again with an empty value (its form never shows it).
      let secretId = existing?.secret_id ?? null;
      if (secret && input.value) {
        if (secretId) await this.vault.replace(q, secretId, { value: input.value });
        else secretId = await this.vault.store(q, actor.orgId, { value: input.value });
      } else if (secret && !secretId) {
        throw invalid(["Give the secret a value."]);
      } else if (!secret && secretId) {
        await q.query(`delete from secrets where id = $1`, [secretId]);
        secretId = null;
      }
      const description = input.description ?? existing?.description ?? "";
      const value = secret ? "" : input.value;
      const id = existing?.id ?? newId();
      const [row] = await q.query<Row>(
        existing
          ? `update variables set value = $2, secret_id = $3, description = $4, updated_by = $5, type = $6, updated_at = now() where id = $1 returning *`
          : `insert into variables (id, value, secret_id, description, updated_by, type, org_id, workspace_id, key) values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
        existing ? [id, value, secretId, description, actor.userId, type] : [id, value, secretId, description, actor.userId, type, actor.orgId, workspaceId, key],
      );
      await audit(q, actor, existing ? "variable.changed" : "variable.added", id, { key, workspaceId, secret });
      return toDto(row!);
    });
  }

  async remove(actor: Actor, workspaceId: string | null, key: string): Promise<void> {
    await this.db.tx(async (q) => {
      const [row] = await q.query<Row>(
        `delete from variables where org_id = $1 and key = $2 and workspace_id is not distinct from $3 returning *`,
        [actor.orgId, key, workspaceId],
      );
      if (!row) throw notFound("Variable");
      if (row.secret_id) await q.query(`delete from secrets where id = $1`, [row.secret_id]);
      await audit(q, actor, "variable.removed", row.id, { key, workspaceId });
    });
  }
}

/**
 * What {{vars.key}} reads in a workspace: the organisation's values with the workspace's on top. Secrets are
 * left out, so a template that names one is refused when it is saved and reads nothing if it slips through.
 */
export async function varsFor(q: Queryable, orgId: string, workspaceId: string): Promise<Record<string, unknown>> {
  const rows = await q.query<{ key: string; value: string; type: VariableType }>(
    `select key, value, type from variables where org_id = $1 and (workspace_id = $2 or workspace_id is null) and secret_id is null
     order by workspace_id nulls first`,
    [orgId, workspaceId],
  );
  const out: Record<string, unknown> = {};
  for (const r of rows) out[r.key] = typedValue(r.type, r.value);
  return out;
}

/** Every variable name a workspace can see, secret or not: for checks when a task type is saved. */
export async function varNames(q: Queryable, orgId: string, workspaceId: string): Promise<Map<string, { secret: boolean }>> {
  const rows = await q.query<{ key: string; secret: boolean }>(
    `select key, secret_id is not null as secret from variables where org_id = $1 and (workspace_id = $2 or workspace_id is null)
     order by workspace_id nulls first`,
    [orgId, workspaceId],
  );
  return new Map(rows.map((r) => [r.key, { secret: r.secret }]));
}

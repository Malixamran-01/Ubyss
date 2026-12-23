import { createHash } from "node:crypto";
import type { Db } from "@ubyss/db";
import { z } from "zod";
import type { Connections } from "./connections";
import { setStarterDailyCap } from "./budget";

/**
 * Starter connections (MVP item 40): keys the server holds, added to every organisation so models and media work on
 * day one. Every organisation draws on one allowance, in USD from the ledger, across all of them; once it is used,
 * calls on them are refused and people add their own keys. Nobody can read, change or move the keys.
 */
export const starterConfigSchema = z.object({
  allowanceUsd: z.number().min(0).max(1_000).default(1),
  /** What all organisations together may spend on starter keys in a day, so free sign-ups can't drain them. */
  dailyCapUsd: z.number().min(0).max(1_000_000).nullable().default(null),
  connections: z
    .array(
      z.object({
        key: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
        moduleId: z.string().min(1),
        name: z.string().min(1).max(80),
        values: z.record(z.string(), z.unknown()),
      }),
    )
    .max(20)
    .default([]),
});
export type StarterConfig = z.input<typeof starterConfigSchema>;

/** Read the starter settings from the environment: UBYSS_STARTER_CONNECTIONS (JSON) and UBYSS_STARTER_ALLOWANCE_USD. */
export function starterFromEnv(env: NodeJS.ProcessEnv): StarterConfig | undefined {
  const raw = env.UBYSS_STARTER_CONNECTIONS?.trim();
  if (!raw) return undefined;
  const parsed = starterConfigSchema.parse({
    connections: JSON.parse(raw),
    ...(env.UBYSS_STARTER_ALLOWANCE_USD ? { allowanceUsd: Number(env.UBYSS_STARTER_ALLOWANCE_USD) } : {}),
    ...(env.UBYSS_STARTER_DAILY_USD ? { dailyCapUsd: Number(env.UBYSS_STARTER_DAILY_USD) } : {}),
  });
  return parsed;
}

const hashOf = (c: z.infer<typeof starterConfigSchema>["connections"][number]) => createHash("sha256").update(JSON.stringify([c.moduleId, c.name, c.values])).digest("hex");

export class Starters {
  private readonly config: z.infer<typeof starterConfigSchema> | undefined;

  constructor(
    private readonly db: Db,
    private readonly connections: Connections,
    config: StarterConfig | undefined,
  ) {
    this.config = config ? starterConfigSchema.parse(config) : undefined;
    setStarterDailyCap(this.config?.dailyCapUsd ?? null);
  }

  /** Make every organisation's starter connections match the settings. */
  async ensureAll(): Promise<void> {
    const orgs = await this.db.query<{ id: string }>(`select id from orgs`);
    for (const o of orgs) await this.ensure(o.id).catch(() => {});
  }

  /** Add, refresh or remove one organisation's starter connections, and set its allowance once. */
  async ensure(orgId: string): Promise<void> {
    const wanted = this.config?.connections ?? [];
    const have = await this.db.query<{ id: string; starter_key: string; starter_hash: string | null }>(`select id, starter_key, starter_hash from connections where org_id = $1 and starter_key is not null`, [orgId]);
    if (!wanted.length && !have.length) return;
    const [owner] = await this.db.query<{ user_id: string }>(`select user_id from memberships where org_id = $1 order by case role when 'owner' then 0 when 'admin' then 1 else 2 end limit 1`, [orgId]);
    if (!owner) return;
    const actor = { orgId, userId: owner.user_id };
    if (wanted.length) await this.db.query(`update orgs set starter_allowance_usd = $2 where id = $1 and starter_allowance_usd is null`, [orgId, this.config!.allowanceUsd]);
    for (const c of wanted) {
      const found = have.find((h) => h.starter_key === c.key);
      const hash = hashOf(c);
      if (!found) {
        const made = await this.connections.create(actor, { moduleId: c.moduleId, name: c.name, values: c.values });
        await this.db.query(`update connections set starter_key = $2, starter_hash = $3 where id = $1`, [made.id, c.key, hash]);
      } else if (found.starter_hash !== hash) {
        // The server's key was rotated or its settings changed.
        await this.connections.update(actor, found.id, { name: c.name, values: c.values }, { system: true });
        await this.db.query(`update connections set starter_hash = $2 where id = $1`, [found.id, hash]);
      }
    }
    for (const h of have) if (!wanted.some((c) => c.key === h.starter_key)) await this.connections.remove(actor, h.id, { system: true }).catch(() => {});
  }

  /** What an organisation has left of its allowance. */
  async allowance(orgId: string): Promise<{ allowanceUsd: number; spentUsd: number; leftUsd: number } | null> {
    const [row] = await this.db.query<{ allowance: string | null; spent: string; n: string }>(
      `select o.starter_allowance_usd as allowance,
              (select count(*) from connections k where k.org_id = o.id and k.starter_key is not null) as n,
              coalesce((select sum(u.cost_usd) from usage_ledger u join connections k on k.id = u.connection_id where k.org_id = o.id and k.starter_key is not null), 0) as spent
         from orgs o where o.id = $1`,
      [orgId],
    );
    if (!row || Number(row.n) === 0) return null;
    const allowanceUsd = Number(row.allowance ?? 0);
    const spentUsd = Number(row.spent);
    return { allowanceUsd, spentUsd, leftUsd: Math.max(0, allowanceUsd - spentUsd) };
  }
}

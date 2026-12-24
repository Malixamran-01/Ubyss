import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import pg from "pg";
import { migrations } from "./migrations";

/**
 * One small interface over node-postgres (Standard, Scale) and PGlite
 * (Lite and tests). Core code writes plain SQL against it, so both
 * backends run exactly the same statements.
 */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  readonly kind: "pglite" | "postgres";
  /** Run `fn` in one transaction; it commits when `fn` resolves and rolls back when it throws. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  probe?(): Promise<boolean>;
  close(): Promise<void>;
}

/**
 * - `pglite:memory` — in-memory, for tests
 * - `pglite:<dir>` — PGlite persisted to a folder (Lite profile without a Postgres server)
 * - `postgres://…` — a real Postgres server
 */
export async function createDb(url: string, opts: { schema?: string; dropSchemaOnClose?: boolean } = {}): Promise<Db> {
  if (url.startsWith("pglite:")) {
    const target = url.slice("pglite:".length);
    // pg_trgm gives search its typo matching; it is part of Postgres, and PGlite loads it here.
    // vector stores embeddings for search steps (MVP item 38); Docker runs Postgres with pgvector.
    const extensions = { pg_trgm, vector };
    const lite = target === "memory" || target === "" ? new PGlite({ extensions }) : new PGlite(target, { extensions });
    await lite.waitReady;
    return new PgliteDb(lite);
  }
  if (url.startsWith("postgres://") || url.startsWith("postgresql://")) {
    const schema = opts.schema;
    if (schema && !/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw new Error(`Invalid schema name "${schema}".`);
    const pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 5000, ...(schema ? {options:`-c search_path=${schema},public`} : {}) });
    if (schema) {
      // Every pooled connection works inside the schema, so migrations and queries need no prefixes.
      // Registered before the first query, so no connection ever starts outside it.

      await pool.query(`create schema if not exists "${schema}"`);
    }
    await pool.query("select 1");
    return new PostgresDb(pool, schema && opts.dropSchemaOnClose ? schema : undefined);
  }
  throw new Error(`Unsupported database URL "${url}". Use pglite:memory, pglite:<dir> or postgres://…`);
}

let migratedTemplate: Promise<Blob> | undefined;
async function makeTemplate(): Promise<Blob> {
  const lite = new PGlite({ extensions: { pg_trgm, vector } });
  await lite.waitReady;
  await migrate(new PgliteDb(lite));
  const dump = await lite.dumpDataDir("none");
  await lite.close();
  return dump;
}

/**
 * A fresh database for one test: in-memory PGlite by default, or its own
 * schema on a real Postgres when UBYSS_TEST_DATABASE_URL is set (dropped on close).
 */
export async function createTestDb(): Promise<Db> {
  const url = process.env.UBYSS_TEST_DATABASE_URL ?? process.env.CONCLAVE_TEST_DATABASE_URL;
  if (!url) {
    // Each test process migrates one database once and copies it, instead of replaying every migration per
    // test: under a full parallel run that replay is what pushed slow tests past their timeout.
    const lite = new PGlite({ extensions: { pg_trgm, vector }, loadDataDir: await (migratedTemplate ??= makeTemplate()) });
    await lite.waitReady;
    return new PgliteDb(lite);
  }
  const schema = `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return createDb(url, { schema, dropSchemaOnClose: true });
}

class PgliteDb implements Db {
  readonly kind = "pglite" as const;
  private readonly lite: PGlite;

  constructor(lite: PGlite) {
    this.lite = lite;
  }

  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.lite.query<T>(sql, params);
    return result.rows;
  }

  async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    return this.lite.transaction(async (tx) =>
      fn({
        query: async <R>(sql: string, params: unknown[] = []) => (await tx.query<R>(sql, params)).rows,
      }),
    );
  }

  async close(): Promise<void> {
    await this.lite.close();
  }
}

class PostgresDb implements Db {
  readonly kind = "postgres" as const;
  private readonly pool: pg.Pool;
  async probe() {
    return this.tx(async q => {
      await q.query("set local statement_timeout='2s'");
      return (await q.query("select 1 from schema_migrations limit 1")).length > 0;
    });
  }
  private readonly dropSchema: string | undefined;

  constructor(pool: pg.Pool, dropSchema?: string) {
    this.pool = pool;
    this.dropSchema = dropSchema;
  }

  async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    const result = await this.pool.query(sql, params);
    return result.rows as T[];
  }

  async tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let tail = Promise.resolve();
    try {
      await client.query("begin");
      const value = await fn({
        query: <R>(sql: string, params: unknown[] = []) => {
          const work = tail.then(async () => (await client.query(sql, params)).rows as R[]);
          tail = work.then(() => {}, () => {});
          return work;
        },
      });
      await tail;
      await client.query("commit");
      return value;
    } catch (err) {
      await tail;
      await client.query("rollback").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    if (this.dropSchema) await this.pool.query(`drop schema if exists "${this.dropSchema}" cascade`).catch(() => {});
    await this.pool.end();
  }
}

/** Apply pending migrations in order. Migrations are forward-only (SRS 9.6). */
/** Held while migrating, so several servers starting at once (MVP item 42) apply each migration once. */
const MIGRATE_LOCK = 72_628_410;

export async function migrate(db: Db): Promise<string[]> {
  await db.tx(async (q) => {
    await q.query(`select pg_advisory_xact_lock($1)`, [MIGRATE_LOCK]);
    await q.query(`create table if not exists schema_migrations (id text primary key, applied_at timestamptz not null default now())`);
  });
  const done = new Set((await db.query<{ id: string }>(`select id from schema_migrations`)).map((r) => r.id));
  const applied: string[] = [];
  for (const m of migrations) {
    if (done.has(m.id)) continue;
    const ran = await db.tx(async (q) => {
      await q.query(`select pg_advisory_xact_lock($1)`, [MIGRATE_LOCK]);
      // Another server may have applied it while this one waited for the lock.
      const [already] = await q.query(`select 1 from schema_migrations where id = $1`, [m.id]);
      if (already) return false;
      for (const statement of splitStatements(m.sql)) await q.query(statement);
      await q.query(`insert into schema_migrations (id) values ($1)`, [m.id]);
      return true;
    });
    if (ran) applied.push(m.id);
  }
  return applied;
}

function splitStatements(sql: string): string[] {
  return sql
    .split(/;\s*$/m)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Numeric and bigint columns come back as strings from Postgres; read them as numbers. */
export const num = (value: unknown): number => (value === null || value === undefined ? 0 : Number(value));
export const iso = (value: unknown): string | null =>
  value === null || value === undefined ? null : value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
/** JSON parameters are always sent as text and cast to jsonb in SQL. */
export const json = (value: unknown): string => JSON.stringify(value ?? null);

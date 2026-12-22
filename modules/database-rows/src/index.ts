import { NodeCallError, type IncomingEvent } from "@ubyss/contract";
import { defineModule, requireString, statusForError } from "@ubyss/module-sdk";
import pg from "pg";

/**
 * New rows in a database table (MVP item 32). Every minute Ubyss asks a Postgres database, read-only, for rows
 * past the highest value it has seen in a column that only grows (an id, a created-at time). A new trigger starts
 * from the rows there now. Works with any Postgres: Supabase, Neon, RDS, a server of your own.
 */

const NAME = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const BATCH = 100;

/** A quoted identifier, or a clear error: "public.orders" → "public"."orders". */
export function quoted(value: string, what: string): string {
  const parts = value.trim().split(".");
  if (!parts.length || parts.length > 2 || !parts.every((p) => NAME.test(p))) throw new NodeCallError("invalid_request", `${what} should be a plain name, like orders or public.orders.`, false);
  return parts.map((p) => `"${p}"`).join(".");
}

/** A value as the cursor keeps it: dates as ISO text, everything else as text. */
const keep = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

/** Rows as events, in order, each with its own id. */
export function rowEvents(rows: Record<string, unknown>[], table: string, column: string): IncomingEvent[] {
  return rows.map((row) => {
    const key = keep(row[column]);
    const data = Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : Buffer.isBuffer(v) ? "(binary)" : v]));
    const label = ["name", "title", "email", "subject"].map((k) => row[k]).find((v) => typeof v === "string" && v.trim()) as string | undefined;
    return { id: `${table}:${key}`, type: "row.added", subject: `${table}:${key}`, summary: `New row in ${table}${label ? `: ${label.slice(0, 120)}` : ` (${column} ${key})`}`, data };
  });
}

export default defineModule({
  manifest: {
    id: "ubyss/database-rows",
    version: "1.0.0",
    name: "Database rows (Postgres)",
    description: "Each new row in a Postgres table starts a task, with the row's columns. Read every minute, read-only.",
    ports: ["trigger@1"],
    docks: ["protocol"],
    config: [
      { key: "url", label: "Connection string", type: "secret", required: true, placeholder: "postgres://reader:password@db.example.com:5432/app", help: "A user that can only read this table is best" },
      { key: "table", label: "Table", type: "string", required: true, placeholder: "public.orders" },
      { key: "column", label: "Column that grows", type: "string", required: true, placeholder: "id", help: "An id or a created-at time: each new row has a higher value" },
    ],
    permissions: { egress: [], secrets: ["url"] },
    reference: true,
  },
  create(ctx) {
    const table = () => quoted(requireString(ctx.config.table, "Table"), "The table");
    const column = () => quoted(requireString(ctx.config.column, "Column that grows"), "The column");
    const plainColumn = () => requireString(ctx.config.column, "Column that grows").trim().split(".").pop()!;

    async function read<T extends pg.QueryResultRow>(sql: string, params: unknown[], signal?: AbortSignal): Promise<T[]> {
      const client = new pg.Client({ connectionString: requireString(ctx.secrets.url, "Connection string"), connectionTimeoutMillis: 10_000, statement_timeout: 15_000, query_timeout: 20_000 });
      const stop = () => void client.end().catch(() => undefined);
      signal?.addEventListener("abort", stop, { once: true });
      try {
        await client.connect();
        await client.query("begin read only");
        const res = await client.query<T>(sql, params);
        await client.query("rollback");
        return res.rows;
      } catch (err) {
        const e = err as { code?: string; message?: string };
        if (e.code === "28P01" || e.code === "28000") throw new NodeCallError("auth", "The database refused the user or password.", false);
        if (e.code === "42P01") throw new NodeCallError("invalid_request", "The database has no such table.", false);
        if (e.code === "42703") throw new NodeCallError("invalid_request", "The table has no such column.", false);
        if (e.code === "42501") throw new NodeCallError("auth", "This user may not read the table.", false);
        throw new NodeCallError("unavailable", `Could not read the database: ${e.message ?? String(err)}`, true);
      } finally {
        signal?.removeEventListener("abort", stop);
        stop();
      }
    }

    return {
      ports: {
        trigger: {
          receiveMode: "poll",
          eventTypes: () => [
            {
              type: "row.added",
              label: "New row",
              description: "A row is added to the table",
              sample: rowEvents([{ id: 1042, email: "ada@example.com", plan: "team", created_at: "2026-12-14T09:00:00.000Z" }], "public.orders", "id")[0]!,
            },
          ],
          async poll(cursor, opts) {
            const t = table();
            const c = column();
            if (cursor === null) {
              const [top] = await read<{ top: unknown }>(`select max(${c}) as top from ${t}`, [], opts?.signal);
              return { events: [], cursor: top?.top == null ? "" : keep(top.top) };
            }
            const rows = await read<Record<string, unknown>>(
              cursor === "" ? `select * from ${t} where ${c} is not null order by ${c} limit ${BATCH}` : `select * from ${t} where ${c} > $1 order by ${c} limit ${BATCH}`,
              cursor === "" ? [] : [cursor],
              opts?.signal,
            );
            const name = plainColumn();
            const last = rows.at(-1);
            return { events: rowEvents(rows, requireString(ctx.config.table, "Table").trim(), name), cursor: last ? keep(last[name]) : cursor };
          },
        },
      },
      async health() {
        try {
          const [n] = await read<{ n: string }>(`select count(*)::text as n from ${table()}`, []);
          return { status: "working", detail: `${Number(n?.n ?? 0).toLocaleString("en")} rows now. Read every minute.` };
        } catch (err) {
          return statusForError(err);
        }
      },
    };
  },
});

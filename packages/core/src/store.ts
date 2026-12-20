import { type Queryable } from "@ubyss/db";
import { invalid } from "./errors";

export async function records(q: Queryable, workspace: string, table: string) {
  return q.query<{ key: string; value: unknown }>(
    "select key, value from store_records where workspace_id=$1 and bucket=$2 order by key", [workspace, table]);
}

// Mutations and their step result commit together. Lock one workspace for the quota check.
export async function accessStore(q: Queryable, workspace: string, table: string, op: "get" | "set" | "delete" | "list", key: string, value: unknown) {
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/.test(table)) throw invalid(["Choose a valid table name."]);
  if (op === "list") return records(q, workspace, table);
  if (!key.trim() || key.length > 128 || key.includes("\0")) throw invalid(["Use a key of 1 to 128 characters."]);
  const args = [workspace, table, key];
  const where = " where workspace_id=$1 and bucket=$2 and key=$3";
  if (op === "get") return (await q.query<{ value: unknown }>("select value from store_records" + where, args))[0]?.value ?? null;
  await q.query("select id from workspaces where id=$1 for update", [workspace]);
  if (op === "delete") return (await q.query("delete from store_records" + where + " returning key", args)).length > 0;
  const data = JSON.stringify(value);
  if (!data || Buffer.byteLength(data) > 8192) throw invalid(["A value can hold up to 8 KB."]);
  const [count] = await q.query<{ n: number }>("select count(*)::int n from store_records where workspace_id=$1 and not (bucket=$2 and key=$3)", args);
  if (count!.n >= 500) throw invalid(["This workspace already has 500 records."]);
  await q.query("insert into store_records(workspace_id,bucket,key,value) values($1,$2,$3,$4::jsonb) on conflict(workspace_id,bucket,key) do update set value=excluded.value, updated_at=now()", [...args, data]);
  return value;
}

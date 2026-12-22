import { expect, it } from "vitest";
import { createTestDb } from "./index";

it("has pgvector with an HNSW index per size (MVP item 38)", async () => {
  const db = await createTestDb();
  const [t] = await db.query<{ n: string }>(`select count(*) as n from pg_indexes where tablename = 'vector_chunks' and indexdef ilike '%hnsw%'`);
  expect(Number(t!.n)).toBe(4);
  const [d] = await db.query<{ d: number }>(`select ('[1,0,0]'::vector <=> '[0,1,0]'::vector) as d`);
  expect(Number(d!.d)).toBeCloseTo(1);
  await db.close();
});

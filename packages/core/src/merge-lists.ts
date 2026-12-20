import { readJson } from "./render";

type Rec = Record<string, unknown>;
type Result = { ok: true; value: unknown[] } | { ok: false; message: string };

const get = (path: string) => (x: unknown) =>
  path.split(".").reduce<unknown>((v, k) => (v !== null && typeof v === "object" ? (v as Rec)[k] : undefined), x);

const isRecord = (v: unknown): v is Rec => v !== null && typeof v === "object" && !Array.isArray(v);

/** An input as a list: a JSON list, a single JSON object as a list of one, or nothing. */
function listOf(input: { output: string; title: string }): unknown[] | string {
  if (!input.output.trim()) return [];
  const parsed = readJson(input.output);
  if (Array.isArray(parsed)) return parsed;
  if (isRecord(parsed)) {
    // A JSON step often wraps its list: { "products": [...] }. One list inside is taken as the list.
    const lists = Object.values(parsed).filter(Array.isArray);
    return lists.length === 1 ? lists[0]! : [parsed];
  }
  return `${input.title} did not give a list of records`;
}

/**
 * The Merge step's key and position modes (MVP item 4), without a model or the code sandbox: lists of records
 * from each input, joined on a shared field in connector order, or item by item.
 *  - key, left: every record of the first input, with the matching record of each later one added on.
 *  - key, inner: only records whose key is in every input.  - key, outer: every record of every input.
 *  - position: the first items together, then the second, and so on.
 * Later inputs win where two records have the same field.
 */
export function mergeLists(mode: "key" | "position", inputs: { output: string; title: string }[], key: string, join: "inner" | "left" | "outer"): Result {
  const lists: unknown[][] = [];
  for (const input of inputs) {
    const l = listOf(input);
    if (typeof l === "string") return { ok: false, message: `${l}, so it cannot be merged. Give it JSON output, such as a list of objects.` };
    lists.push(l);
  }
  if (mode === "position") {
    const n = Math.max(0, ...lists.map((l) => l.length));
    return {
      ok: true,
      value: Array.from({ length: n }, (_, i) => {
        const row = lists.map((l) => l[i]);
        return row.every((v) => v === undefined || isRecord(v)) ? Object.assign({}, ...row.filter(isRecord)) : row;
      }),
    };
  }
  if (!key.trim()) return { ok: false, message: "Choose the field the records share to merge by key." };
  const read = get(key.trim());
  const keyOf = (x: unknown) => JSON.stringify(read(x) ?? null);
  let merged: Rec[] = (lists[0] ?? []).filter(isRecord).map((r) => ({ ...r }));
  for (const next of lists.slice(1)) {
    const byKey = new Map<string, Rec>();
    for (const r of next.filter(isRecord)) if (!byKey.has(keyOf(r))) byKey.set(keyOf(r), r);
    const used = new Set<string>();
    const out: Rec[] = [];
    for (const l of merged) {
      const k = keyOf(l);
      const r = byKey.get(k);
      if (r) {
        used.add(k);
        out.push({ ...l, ...r });
      } else if (join !== "inner") out.push(l);
    }
    if (join === "outer") for (const [k, r] of byKey) if (!used.has(k)) out.push({ ...r });
    merged = out;
  }
  return { ok: true, value: merged };
}

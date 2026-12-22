import type { Queryable } from "@ubyss/db";

/**
 * Retrieval building blocks (MVP item 38): a recursive splitter, text from files and pages, and the queries on
 * pgvector. Vectors live in vector_chunks, one collection per workspace and name.
 */

const SEPARATORS = ["\n\n", "\n", ". ", " ", ""];

/**
 * Split text into chunks of at most `size` characters, at the largest separator that fits (paragraphs, then lines,
 * sentences, words), with `overlap` characters of the previous chunk repeated at the start of the next.
 */
export function splitText(text: string, size: number, overlap: number): string[] {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];
  const pieces = splitBy(clean, size, 0);
  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (current && current.length + piece.length > size) {
      chunks.push(current.trim());
      const tail = overlap > 0 ? current.slice(-overlap) : "";
      current = tail && tail.length + piece.length <= size ? tail : "";
    }
    current += piece;
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks.filter(Boolean);
}

function splitBy(text: string, size: number, level: number): string[] {
  if (text.length <= size) return [text];
  const sep = SEPARATORS[level] ?? "";
  if (sep === "") {
    const out: string[] = [];
    for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
    return out;
  }
  const parts = text.split(sep);
  const out: string[] = [];
  parts.forEach((p, i) => {
    const piece = i < parts.length - 1 ? p + sep : p;
    if (piece.length > size) out.push(...splitBy(piece, size, level + 1));
    else if (piece) out.push(piece);
  });
  return out;
}

/** Readable text from an HTML page: scripts, styles and tags out, entities decoded, blank runs folded. */
export function htmlText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article|br)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Text from a file's bytes: PDFs through unpdf, text, Markdown, CSV, JSON and HTML as they are. Null for others. */
export async function fileText(name: string, mimeType: string, bytes: Uint8Array): Promise<string | null> {
  if (mimeType === "application/pdf" || /\.pdf$/i.test(name)) {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: true });
    return Array.isArray(text) ? text.join("\n\n") : text;
  }
  const text = Buffer.from(bytes).toString("utf8");
  if (mimeType.includes("html") || /\.html?$/i.test(name)) return htmlText(text);
  if (mimeType.startsWith("text/") || /json|xml|csv|yaml|markdown/.test(mimeType) || /\.(txt|md|csv|json|ya?ml|xml|log)$/i.test(name)) return text;
  return null;
}

/** True when this database has pgvector and the chunks table. */
export async function hasVectors(q: Queryable): Promise<boolean> {
  const [row] = await q.query<{ ok: boolean }>(`select to_regclass('vector_chunks') is not null as ok`);
  return !!row?.ok;
}

const literal = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? x : 0)).join(",")}]`;

/** Replace a document's chunks in a collection. */
export async function addChunks(
  q: Queryable,
  at: { workspaceId: string; collection: string; doc: string; model: string },
  chunks: { text: string; vector: number[]; meta?: Record<string, unknown> }[],
  newId: () => string,
): Promise<void> {
  await q.query(`delete from vector_chunks where workspace_id = $1 and collection = $2 and doc = $3`, [at.workspaceId, at.collection, at.doc]);
  for (const [i, c] of chunks.entries()) {
    await q.query(
      `insert into vector_chunks (id, workspace_id, collection, doc, chunk, text, meta, model, dims, embedding) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::vector)`,
      [newId(), at.workspaceId, at.collection, at.doc, i, c.text, JSON.stringify(c.meta ?? {}), at.model, c.vector.length, literal(c.vector)],
    );
  }
}

export interface Passage {
  text: string;
  doc: string;
  chunk: number;
  score: number;
}

/**
 * The nearest chunks by cosine distance. A size with its own HNSW index is cast to it, so the index is used; any other
 * size is searched in full.
 */
export async function searchChunks(q: Queryable, at: { workspaceId: string; collection: string; model: string }, vector: number[], limit: number): Promise<Passage[]> {
  const dims = vector.length;
  const indexed = [384, 768, 1024, 1536].includes(dims);
  const col = indexed ? `embedding::vector(${dims})` : "embedding";
  const val = indexed ? `$4::vector(${dims})` : "$4::vector";
  const rows = await q.query<{ text: string; doc: string; chunk: number; distance: number }>(
    `select text, doc, chunk, (${col} <=> ${val}) as distance from vector_chunks
      where workspace_id = $1 and collection = $2 and model = $3 and dims = ${dims}
      order by ${col} <=> ${val} limit ${Math.max(1, Math.min(50, Math.floor(limit)))}`,
    [at.workspaceId, at.collection, at.model, literal(vector)],
  );
  return rows.map((r) => ({ text: r.text, doc: r.doc, chunk: Number(r.chunk), score: Math.max(0, Math.min(1, 1 - Number(r.distance))) }));
}

/** Delete a document from a collection, or the whole collection when no document is named. Returns chunks removed. */
export async function deleteChunks(q: Queryable, at: { workspaceId: string; collection: string; doc: string }): Promise<number> {
  const rows = at.doc
    ? await q.query(`delete from vector_chunks where workspace_id = $1 and collection = $2 and doc = $3 returning id`, [at.workspaceId, at.collection, at.doc])
    : await q.query(`delete from vector_chunks where workspace_id = $1 and collection = $2 returning id`, [at.workspaceId, at.collection]);
  return rows.length;
}

/** The collections of a workspace, with how many documents and chunks each holds. */
export async function listCollections(q: Queryable, workspaceId: string): Promise<{ name: string; docs: number; chunks: number; model: string; updatedAt: string }[]> {
  if (!(await hasVectors(q))) return [];
  const rows = await q.query<{ collection: string; docs: string; chunks: string; model: string; at: Date }>(
    `select collection, count(distinct doc) as docs, count(*) as chunks, max(model) as model, max(created_at) as at from vector_chunks where workspace_id = $1 group by collection order by collection`,
    [workspaceId],
  );
  return rows.map((r) => ({ name: r.collection, docs: Number(r.docs), chunks: Number(r.chunks), model: r.model, updatedAt: new Date(r.at).toISOString() }));
}

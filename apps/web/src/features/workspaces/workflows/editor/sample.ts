import type { CodeSampleDto } from "@ubyss/contract";
import { createContext, useContext } from "react";

/**
 * The editor's sample data (MVP items 18 and 19): a past task's brief and step outputs, used for the Data view,
 * template completion of JSON fields, and the live preview. Null while there is no task of this type yet.
 */
export const EditorSample = createContext<CodeSampleDto | null>(null);
export const useEditorSample = () => useContext(EditorSample);

/** A JSON text as data, or undefined when it is plain text. */
export function asJson(text: string | undefined): unknown {
  if (!text) return undefined;
  const t = text.trim();
  if (!(t.startsWith("{") || t.startsWith("["))) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

export interface DataPath {
  /** The path after the root, such as ".title" or ".items[0].name". */
  path: string;
  value: unknown;
  depth: number;
}

/** Every field of a JSON value, a few levels down; a list shows its first item, as templates read it. */
export function pathsOf(value: unknown, max = 60): DataPath[] {
  const out: DataPath[] = [];
  const walk = (v: unknown, path: string, depth: number) => {
    if (out.length >= max || depth > 4) return;
    if (Array.isArray(v)) {
      if (v.length) {
        out.push({ path: `${path}[0]`, value: v[0], depth });
        walk(v[0], `${path}[0]`, depth + 1);
      }
      return;
    }
    if (v && typeof v === "object") {
      for (const [k, child] of Object.entries(v)) {
        if (out.length >= max) return;
        const p = /^[A-Za-z_][\w]*$/.test(k) ? `${path}.${k}` : `${path}["${k}"]`;
        out.push({ path: p, value: child, depth });
        walk(child, p, depth + 1);
      }
    }
  };
  walk(value, "", 0);
  return out;
}

/** A short look at a value for a row: text as is, objects and lists by size. */
export function peek(v: unknown): string {
  if (v === null || v === undefined) return "empty";
  if (Array.isArray(v)) return `${v.length} ${v.length === 1 ? "item" : "items"}`;
  if (typeof v === "object") return `${Object.keys(v).length} fields`;
  const s = String(v).replace(/\s+/g, " ");
  return s.length > 80 ? `${s.slice(0, 80)}…` : s;
}

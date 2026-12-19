import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";

/**
 * The shape a JSON step must answer in (a JSON Schema). The model is told the shape, its answer is checked
 * against it, and an answer that does not fit fails the attempt with the reasons, so the next attempt can fix
 * them. Formats such as "email" are not checked: models write plain strings, and a wrong format is the
 * workflow's business, not a reason to pay for another call.
 */
const ajv = new Ajv({ allErrors: true, strict: false, validateFormats: false });
const compiled = new Map<string, ValidateFunction>();

function compile(schema: Record<string, unknown>): ValidateFunction {
  const key = JSON.stringify(schema);
  let fn = compiled.get(key);
  if (!fn) {
    fn = ajv.compile(schema);
    if (compiled.size > 500) compiled.clear();
    compiled.set(key, fn);
  }
  return fn;
}

/** Why a schema cannot be used, in words; null when it is fine. */
export function schemaProblem(schema: Record<string, unknown>): string | null {
  try {
    compile(schema);
    return null;
  } catch (err) {
    return `its answer shape is not a valid JSON Schema (${err instanceof Error ? err.message : String(err)})`;
  }
}

/** One problem per line, by where in the answer it is: "reel.voiceover: must be string". */
function describe(errors: ErrorObject[]): string[] {
  return errors.slice(0, 12).map((e) => {
    const where = e.instancePath ? e.instancePath.slice(1).replace(/\//g, ".") : "the answer";
    if (e.keyword === "required") return `${where === "the answer" ? "" : `${where}: `}missing "${(e.params as { missingProperty: string }).missingProperty}"`;
    if (e.keyword === "additionalProperties") return `${where}: has "${(e.params as { additionalProperty: string }).additionalProperty}", which is not allowed`;
    if (e.keyword === "enum") return `${where}: must be one of ${((e.params as { allowedValues: unknown[] }).allowedValues ?? []).map((v) => JSON.stringify(v)).join(", ")}`;
    return `${where}: ${e.message ?? "does not fit"}`;
  });
}

/** What does not fit the shape; empty when the answer fits. */
export function shapeErrors(schema: Record<string, unknown>, value: unknown): string[] {
  const fn = compile(schema);
  return fn(value) ? [] : describe(fn.errors ?? []);
}

/** Said to the model after its prompt. */
export const shapeNote = (schema: Record<string, unknown>) =>
  `\n\n---\nAnswer with JSON only, in exactly this shape (JSON Schema):\n${JSON.stringify(schema, null, 2)}`;

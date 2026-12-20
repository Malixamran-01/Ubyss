/**
 * Renders step templates. Braces never execute code: a template is a path into the task's data, then filters.
 *
 *   {{input.topic}}                       a brief field
 *   {{input.brand.name}}                  a field inside a brief field that holds JSON
 *   {{steps.plan.output}}                 a step's whole output
 *   {{steps.plan.output.reel.voiceover}}  one field of a step's JSON output
 *   {{steps.plan.output.items[0].title}}  into a list
 *   {{steps.picture.files}}               links to the files a step made, one per line
 *   {{steps.picture.links}}               public links to them, for services outside (when the workspace allows)
 *   {{today}}, {{now}}                    the date (UTC) and the moment the step runs
 *   {{loop.index}}, {{loop.item}}, {{loop.item.field}}, {{loop.previous}}  in a repeated step
 *   {{vars.brand_tone}}                   an organisation or workspace variable
 *
 * Filters, after a bar: {{now | tz:"Asia/Kolkata" | date:"EEE d MMM"}}, {{steps.list.output | count}},
 * {{input.note | default:"none"}}. The list is fixed (FILTERS below).
 *
 * Unknown references render as an empty string. A reference that cannot be read at all (an unknown scope, an
 * unknown filter, a bad time zone) is left as written, so it shows up in the trace; `templateProblems` finds
 * those before a workflow is saved.
 */
export interface RenderContext {
  input: Record<string, string>;
  /** files: the step's files as absolute links, one per line; links: public links to them, when made. */
  steps: Record<string, { output: string; files?: string; links?: string }>;
  loop?: { index: number; item?: unknown; previous?: string };
  /** Organisation and workspace variables. Never secrets. */
  vars?: Record<string, unknown>;
  /** The moment the step runs, fixed for the whole step so its templates agree. Defaults to the clock. */
  now?: Date;
}

/** A moment, with the time zone it is shown in. dateOnly: shown as a date unless a format says otherwise. */
interface When {
  kind: "when";
  ms: number;
  tz: string;
  dateOnly: boolean;
}
type Value = string | number | boolean | null | undefined | When | Value[] | { [k: string]: Value };

/** Marks a reference that cannot be read: the template keeps it as written. */
const UNREADABLE = Symbol("unreadable");
type Result = Value | typeof UNREADABLE;

const isWhen = (v: unknown): v is When => !!v && typeof v === "object" && (v as When).kind === "when";

const text = (v: Value): string => {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (isWhen(v)) return v.dateOnly ? format(v, "yyyy-MM-dd") : v.tz === "UTC" ? new Date(v.ms).toISOString() : format(v, "yyyy-MM-dd HH:mm");
  return JSON.stringify(v);
};

/** Today's date as YYYY-MM-DD (UTC), for {{today}}. */
export const today = (): string => new Date().toISOString().slice(0, 10);

// ------------------------------------------------------------------------------------------------ JSON

/**
 * Reads JSON the way models write it: bare, inside a ```json fence, or after a sentence. Undefined when there is
 * none, so a path into plain text reads as empty.
 */
export function readJson(raw: string): unknown {
  const s = raw.trim();
  if (!s) return undefined;
  const attempt = (t: string) => {
    try {
      return { ok: true as const, value: JSON.parse(t) as unknown };
    } catch {
      return { ok: false as const };
    }
  };
  const bare = attempt(s);
  if (bare.ok) return bare.value;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fenced) {
    const f = attempt(fenced[1]!.trim());
    if (f.ok) return f.value;
  }
  const start = s.search(/[[{]/);
  if (start >= 0) {
    const close = s[start] === "{" ? "}" : "]";
    const end = s.lastIndexOf(close);
    if (end > start) {
      const inner = attempt(s.slice(start, end + 1));
      if (inner.ok) return inner.value;
    }
  }
  return undefined;
}

// ------------------------------------------------------------------------------------------------ parsing

type Segment = { name: string } | { index: number };
interface Path {
  head: string;
  segments: Segment[];
}
type Expr = { literal: Value } | { path: Path };
interface Filter {
  name: string;
  args: Value[];
}

/** Splits on a character outside quotes. */
function splitOutside(s: string, by: string): string[] {
  const parts: string[] = [];
  let quote = "";
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === by) {
      parts.push(s.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(s.slice(from));
  return parts;
}

function literal(raw: string): Value | typeof UNREADABLE {
  const t = raw.trim();
  const q = /^"((?:[^"\\]|\\.)*)"$|^'((?:[^'\\]|\\.)*)'$/.exec(t);
  if (q) return (q[1] ?? q[2]!).replace(/\\(.)/g, (_m, c: string) => (c === "n" ? "\n" : c));
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
  if (t === "true" || t === "false") return t === "true";
  return UNREADABLE;
}

function parsePath(raw: string): Path | null {
  let rest = raw.trim();
  const head = /^([A-Za-z_]\w*)/.exec(rest);
  if (!head) return null;
  rest = rest.slice(head[0].length);
  const segments: Segment[] = [];
  while (rest) {
    let m: RegExpExecArray | null;
    if ((m = /^\.([A-Za-z0-9_-]+)/.exec(rest))) segments.push({ name: m[1]! });
    else if ((m = /^\[\s*(-?\d+)\s*\]/.exec(rest))) segments.push({ index: Number(m[1]) });
    else if ((m = /^\[\s*"([^"]*)"\s*\]/.exec(rest)) || (m = /^\[\s*'([^']*)'\s*\]/.exec(rest))) segments.push({ name: m[1]! });
    else return null;
    rest = rest.slice(m[0].length);
  }
  return { head: head[1]!, segments };
}

interface Parsed {
  expr: Expr;
  filters: Filter[];
}

/** What is between the braces, parsed; null when it is not a reference at all. */
function parse(inner: string): Parsed | null {
  const [first, ...rest] = splitOutside(inner, "|");
  const lit = literal(first!);
  let expr: Expr;
  if (lit !== UNREADABLE) expr = { literal: lit };
  else {
    const path = parsePath(first!);
    if (!path) return null;
    expr = { path };
  }
  const filters: Filter[] = [];
  for (const raw of rest) {
    const colon = splitOutside(raw, ":");
    const name = colon[0]!.trim();
    if (!/^[A-Za-z]\w*$/.test(name)) return null;
    const argText = colon.slice(1).join(":").trim();
    const args: Value[] = [];
    if (argText) {
      for (const a of splitOutside(argText, ",")) {
        const v = literal(a);
        if (v === UNREADABLE) return null;
        args.push(v);
      }
    }
    filters.push({ name, args });
  }
  return { expr, filters };
}

// ------------------------------------------------------------------------------------------------ reading

const SCOPES = new Set(["input", "steps", "loop", "vars", "today", "now"]);

function walk(value: unknown, segments: Segment[]): Value {
  let v: unknown = value;
  for (const seg of segments) {
    if (typeof v === "string") v = readJson(v);
    if (v === null || v === undefined) return undefined;
    if ("index" in seg) {
      if (!Array.isArray(v)) return undefined;
      v = v[seg.index < 0 ? v.length + seg.index : seg.index];
    } else if (Array.isArray(v) && seg.name === "length") v = v.length;
    else if (typeof v === "object") v = (v as Record<string, unknown>)[seg.name];
    else return undefined;
  }
  return v as Value;
}

function resolve(path: Path, ctx: RenderContext): Result {
  const now = (ctx.now ?? new Date()).getTime();
  const [first, ...more] = path.segments;
  const key = first && "name" in first ? first.name : undefined;
  switch (path.head.toLowerCase()) {
    case "today":
      return path.segments.length ? UNREADABLE : { kind: "when", ms: now, tz: "UTC", dateOnly: true };
    case "now":
      return path.segments.length ? UNREADABLE : { kind: "when", ms: now, tz: "UTC", dateOnly: false };
    case "input":
      if (!key) return UNREADABLE;
      return more.length ? walk(ctx.input[key] ?? "", more) : (ctx.input[key] ?? "");
    case "vars":
      if (!key) return UNREADABLE;
      return more.length ? walk(ctx.vars?.[key] ?? "", more) : ((ctx.vars?.[key] ?? "") as Value);
    case "steps": {
      if (!key) return UNREADABLE;
      const step = ctx.steps[key];
      const [part, ...deeper] = more;
      if (!part) return step?.output ?? "";
      if (!("name" in part)) return UNREADABLE;
      const which = part.name.toLowerCase();
      if (which === "files" || which === "links") {
        const files = (which === "files" ? step?.files : step?.links) ?? "";
        return deeper.length ? walk(files.split(/\r?\n/).filter(Boolean), deeper) : files;
      }
      if (which !== "output") return UNREADABLE;
      return deeper.length ? walk(step?.output ?? "", deeper) : (step?.output ?? "");
    }
    case "loop": {
      if (!key) return UNREADABLE;
      if (!ctx.loop) return "";
      if (key === "index") return ctx.loop.index;
      if (key === "previous") return ctx.loop.previous ?? "";
      if (key !== "item") return "";
      return more.length ? walk(ctx.loop.item, more) : (ctx.loop.item as Value);
    }
    default:
      return UNREADABLE;
  }
}

// ------------------------------------------------------------------------------------------------ dates

const zoneCache = new Map<string, Intl.DateTimeFormat>();
function zone(tz: string): Intl.DateTimeFormat {
  let f = zoneCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    });
    zoneCache.set(tz, f);
  }
  return f;
}

/** True when the time zone is one the runtime knows (an IANA name such as Asia/Kolkata). */
export function knownTimeZone(tz: string): boolean {
  try {
    zone(tz);
    return true;
  } catch {
    return false;
  }
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function parts(w: When) {
  const p = Object.fromEntries(zone(w.tz).formatToParts(new Date(w.ms)).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
    weekday: WEEKDAYS.indexOf(String(p.weekday).slice(0, 3).toLowerCase()),
  };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** Formats a moment in its time zone. Tokens: yyyy yy MMMM MMM MM M dd d EEEE EEE HH H mm ss; 'quoted' text stays. */
function format(w: When, pattern: string): string {
  const p = parts(w);
  return pattern.replace(/'([^']*)'|yyyy|yy|MMMM|MMM|MM|M|dd|d|EEEE|EEE|HH|H|mm|ss/g, (t, quoted: string | undefined) => {
    if (quoted !== undefined) return quoted;
    switch (t) {
      case "yyyy":
        return String(p.year);
      case "yy":
        return pad(p.year % 100);
      case "MMMM":
        return MONTH_NAMES[p.month - 1]!;
      case "MMM":
        return MONTH_NAMES[p.month - 1]!.slice(0, 3);
      case "MM":
        return pad(p.month);
      case "M":
        return String(p.month);
      case "dd":
        return pad(p.day);
      case "d":
        return String(p.day);
      case "EEEE":
        return DAY_NAMES[p.weekday]!;
      case "EEE":
        return DAY_NAMES[p.weekday]!.slice(0, 3);
      case "HH":
        return pad(p.hour);
      case "H":
        return String(p.hour);
      case "mm":
        return pad(p.minute);
      default:
        return pad(p.second);
    }
  });
}

/** A value as a moment: a moment already, or a date or time written as text or a number of milliseconds. */
function asWhen(v: Value): When | null {
  if (isWhen(v)) return v;
  if (typeof v === "number") return { kind: "when", ms: v, tz: "UTC", dateOnly: false };
  if (typeof v === "string" && v.trim()) {
    const t = v.trim();
    const ms = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(t) ? `${t}T00:00:00Z` : t);
    if (!Number.isNaN(ms)) return { kind: "when", ms, tz: "UTC", dateOnly: /^\d{4}-\d{2}-\d{2}$/.test(t) };
  }
  return null;
}

const DAY = 86_400_000;

// ------------------------------------------------------------------------------------------------ filters

const empty = (v: Value) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const asList = (v: Value): Value[] => {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") {
    const parsed = readJson(v);
    if (Array.isArray(parsed)) return parsed as Value[];
    return v.split(/\r?\n/).filter((l) => l.trim());
  }
  return empty(v) ? [] : [v];
};
const asText = (v: Value) => text(v);
const num = (a: Value, fallback: number) => (typeof a === "number" ? a : typeof a === "string" && a.trim() && !Number.isNaN(Number(a)) ? Number(a) : fallback);

type FilterFn = (v: Value, args: Value[]) => Result;
const shift = (unit: number) => (v: Value, [n]: Value[]) => {
  const w = asWhen(v);
  return w ? { ...w, ms: w.ms + num(n ?? 0, 0) * unit } : UNREADABLE;
};

/** Every filter a template may use. Each is plain data handling: none reaches the network, files or code. */
export const FILTERS: Record<string, { help: string; fn: FilterFn }> = {
  tz: {
    help: 'Shows a date or time in a time zone: now | tz:"Asia/Kolkata"',
    fn: (v, [tz]) => {
      const w = asWhen(v);
      return w && typeof tz === "string" && knownTimeZone(tz) ? { ...w, tz } : UNREADABLE;
    },
  },
  date: {
    help: 'Formats a date or time: date:"EEE d MMM yyyy", date:"HH:mm". Default yyyy-MM-dd',
    fn: (v, [pattern]) => {
      const w = asWhen(v);
      if (!w) return empty(v) ? "" : UNREADABLE;
      return format(w, typeof pattern === "string" ? pattern : "yyyy-MM-dd");
    },
  },
  addDays: { help: "Moves a date by whole days (negative goes back): addDays:2", fn: shift(DAY) },
  addHours: { help: "Moves a time by hours: addHours:-3", fn: shift(3_600_000) },
  addMinutes: { help: "Moves a time by minutes: addMinutes:30", fn: shift(60_000) },
  nextWeekday: {
    help: 'The next of these days after the date, in its time zone: nextWeekday:"tue,wed,thu"',
    fn: (v, [days]) => {
      const w = asWhen(v);
      if (!w || typeof days !== "string") return UNREADABLE;
      const wanted = new Set(days.split(/[\s,]+/).map((d) => WEEKDAYS.indexOf(d.slice(0, 3).toLowerCase())).filter((d) => d >= 0));
      if (!wanted.size) return UNREADABLE;
      const start = parts(w).weekday;
      for (let n = 1; n <= 7; n++) if (wanted.has((start + n) % 7)) return { ...w, ms: w.ms + n * DAY, dateOnly: true };
      return UNREADABLE;
    },
  },
  json: { help: "Writes the value as JSON", fn: (v) => (isWhen(v) ? JSON.stringify(text(v)) : JSON.stringify(v ?? null)) },
  join: { help: 'Joins a list: join:", "', fn: (v, [sep]) => asList(v).map(asText).join(typeof sep === "string" ? sep : ", ") },
  split: { help: 'Splits text into a list: split:","', fn: (v, [sep]) => asText(v).split(typeof sep === "string" ? sep : ",").map((s) => s.trim()).filter(Boolean) },
  default: { help: 'Used when the value is empty: default:"none"', fn: (v, [d]) => (empty(v) ? (d ?? "") : v) },
  upper: { help: "Capital letters", fn: (v) => asText(v).toUpperCase() },
  lower: { help: "Small letters", fn: (v) => asText(v).toLowerCase() },
  trim: { help: "Removes spaces at the ends", fn: (v) => asText(v).trim() },
  slug: {
    help: "Letters, digits and dashes, for names and paths",
    fn: (v) =>
      asText(v)
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, ""),
  },
  count: { help: "How many items in a list (or lines in text)", fn: (v) => asList(v).length },
  first: { help: "The first item of a list", fn: (v) => asList(v)[0] },
  last: { help: "The last item of a list", fn: (v) => asList(v).at(-1) },
  truncate: {
    help: "Cuts text to a number of characters, with an ellipsis: truncate:280",
    fn: (v, [n]) => {
      const s = asText(v);
      const max = Math.max(1, num(n ?? 280, 280));
      return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
    },
  },
  round: {
    help: "Rounds a number: round:2",
    fn: (v, [d]) => {
      const n = num(v, NaN);
      if (Number.isNaN(n)) return UNREADABLE;
      const f = 10 ** Math.max(0, Math.min(10, num(d ?? 0, 0)));
      return Math.round(n * f) / f;
    },
  },
};

// ------------------------------------------------------------------------------------------------ render

const BRACES = /\{\{([^{}]*)\}\}/g;

function evaluate(parsed: Parsed, ctx: RenderContext): Result {
  let v: Result = "literal" in parsed.expr ? parsed.expr.literal : resolve(parsed.expr.path, ctx);
  for (const f of parsed.filters) {
    if (v === UNREADABLE) return v;
    const def = FILTERS[f.name];
    if (!def) return UNREADABLE;
    try {
      v = def.fn(v, f.args);
    } catch {
      return UNREADABLE;
    }
  }
  return v;
}

export function render(template: string, ctx: RenderContext): string {
  // One moment for the whole template, so {{now}} and {{today}} agree with each other.
  const fixed: RenderContext = ctx.now ? ctx : { ...ctx, now: new Date() };
  return template.replace(BRACES, (match, inner: string) => {
    const parsed = parse(inner);
    if (!parsed) return match;
    if ("path" in parsed.expr && !SCOPES.has(parsed.expr.path.head.toLowerCase())) return match;
    const v = evaluate(parsed, fixed);
    return v === UNREADABLE ? match : text(v);
  });
}

/** Step keys a template reads from, for validation and estimates. */
export function referencedSteps(template: string): string[] {
  return [...template.matchAll(/\{\{\s*steps\.([a-z0-9_]+)/gi)].map((m) => m[1]!);
}

/**
 * What is wrong with a template before it runs: references that will stay as written. Each problem names the
 * reference and says why, in words for the editor.
 */
export function templateProblems(template: string): { ref: string; problem: string }[] {
  const out: { ref: string; problem: string }[] = [];
  for (const m of template.matchAll(BRACES)) {
    const ref = m[0];
    const inner = m[1]!;
    if (!inner.trim()) continue;
    const parsed = parse(inner);
    if (!parsed) {
      out.push({ ref, problem: "This cannot be read. Write a path such as steps.plan.output.title, then filters after a bar" });
      continue;
    }
    if ("path" in parsed.expr) {
      const { head, segments } = parsed.expr.path;
      const h = head.toLowerCase();
      if (!SCOPES.has(h)) {
        out.push({ ref, problem: `"${head}" is not something a template can read. Use input, steps, loop, vars, today or now` });
        continue;
      }
      if ((h === "today" || h === "now") && segments.length) out.push({ ref, problem: `${h} has no fields. Format it with a filter, such as ${h} | date:"d MMM"` });
      if (h === "steps" && segments[1] && "name" in segments[1] && !["output", "files", "links"].includes(segments[1].name.toLowerCase()))
        out.push({ ref, problem: `A step gives output, files or links, not "${segments[1].name}"` });
    }
    for (const f of parsed.filters) {
      if (!FILTERS[f.name]) out.push({ ref, problem: `There is no filter "${f.name}". Filters: ${Object.keys(FILTERS).join(", ")}` });
      else if (f.name === "tz" && (typeof f.args[0] !== "string" || !knownTimeZone(f.args[0])))
        out.push({ ref, problem: `"${String(f.args[0] ?? "")}" is not a time zone. Use a name such as Asia/Kolkata or Europe/London` });
    }
  }
  return out;
}

/** Turn a rendered list into items: a JSON array, or one item per non-empty line. */
export function listItems(rendered: string): unknown[] {
  const trimmed = rendered.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // not JSON: fall through to lines
    }
  }
  return trimmed
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
    .filter(Boolean);
}

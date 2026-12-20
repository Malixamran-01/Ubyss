import type { CatalogModelDto, CatalogStatusDto, ModelInfo, Pricing } from "@ubyss/contract";
import type { Db } from "@ubyss/db";

/**
 * The model catalog (COST-008): prices, limits and abilities of text models from two public lists,
 * LiteLLM's model price map and OpenRouter's model list. It fills in what a connection's module does
 * not say: a price for a model the module has no list for, exact prompt-cache prices, context and
 * output limits. A price the module or the connection states always wins over the catalog.
 *
 * Each list is fetched at most once a day and kept in the database, so a server that cannot reach
 * the internet keeps the last good copy; one that never could simply has no catalog.
 */

export type CatalogSource = "litellm" | "openrouter";

export const CATALOG_URLS: Record<CatalogSource, string> = {
  litellm: "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
  openrouter: "https://openrouter.ai/api/v1/models",
};

export type CatalogEntry = CatalogModelDto;

const DAY = 24 * 60 * 60_000;
const perM = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000 * 1e6) / 1e6 : null;
};
const int = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : null);
const TEXT_MODES = new Set(["chat", "completion", "responses"]);

/** LiteLLM's price map: one entry per provider route, prices per token. Text models only. */
export function parseLiteLlm(body: unknown): CatalogEntry[] {
  if (!body || typeof body !== "object") throw new Error("LiteLLM's price map is not a JSON object.");
  const out: CatalogEntry[] = [];
  for (const [key, raw] of Object.entries(body as Record<string, Record<string, unknown>>)) {
    if (key === "sample_spec" || !raw || typeof raw !== "object") continue;
    const mode = String(raw.mode ?? "");
    if (!TEXT_MODES.has(mode)) continue;
    const provider = String(raw.litellm_provider ?? "");
    const input = perM(raw.input_cost_per_token);
    const output = perM(raw.output_cost_per_token);
    if (input === null && output === null) continue;
    out.push({
      source: "litellm",
      provider,
      model: key,
      mode,
      inputPerMTok: input,
      outputPerMTok: output,
      cacheReadPerMTok: perM(raw.cache_read_input_token_cost),
      cacheWritePerMTok: perM(raw.cache_creation_input_token_cost),
      perImageUsd: null,
      contextTokens: int(raw.max_input_tokens) ?? int(raw.max_tokens),
      maxOutputTokens: int(raw.max_output_tokens),
      supports: {
        ...(raw.supports_function_calling !== undefined ? { tools: raw.supports_function_calling === true } : {}),
        ...(raw.supports_vision !== undefined ? { vision: raw.supports_vision === true } : {}),
        ...(raw.supports_pdf_input !== undefined ? { pdf: raw.supports_pdf_input === true } : {}),
        ...(raw.supports_response_schema !== undefined ? { json: raw.supports_response_schema === true } : {}),
        ...(raw.supports_reasoning !== undefined ? { reasoning: raw.supports_reasoning === true } : {}),
      },
    });
  }
  return out;
}

/** OpenRouter's model list: one entry per model it routes, prices per token as strings. */
export function parseOpenRouter(body: unknown): CatalogEntry[] {
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) throw new Error("OpenRouter's model list has no data array.");
  const out: CatalogEntry[] = [];
  for (const m of data as Record<string, any>[]) {
    if (typeof m?.id !== "string") continue;
    const outputs: string[] = m.architecture?.output_modalities ?? ["text"];
    if (!outputs.includes("text")) continue;
    const input = perM(m.pricing?.prompt);
    const output = perM(m.pricing?.completion);
    // OpenRouter marks a variable price (its auto router) with -1, which perM refuses.
    if (input === null && output === null) continue;
    const params: string[] = Array.isArray(m.supported_parameters) ? m.supported_parameters : [];
    const inputs: string[] = m.architecture?.input_modalities ?? [];
    out.push({
      source: "openrouter",
      provider: "openrouter",
      model: m.id,
      mode: "chat",
      inputPerMTok: input,
      outputPerMTok: output,
      cacheReadPerMTok: perM(m.pricing?.input_cache_read),
      cacheWritePerMTok: perM(m.pricing?.input_cache_write),
      perImageUsd: null,
      contextTokens: int(m.context_length),
      maxOutputTokens: int(m.top_provider?.max_completion_tokens),
      supports: {
        tools: params.includes("tools"),
        vision: inputs.includes("image"),
        pdf: inputs.includes("file"),
        json: params.includes("response_format") || params.includes("structured_outputs"),
        reasoning: params.includes("reasoning"),
      },
    });
  }
  return out;
}

/** Providers that sell their own models: their list price is the one to prefer for a bare model name. */
const FIRST_PARTY = new Set(["openai", "anthropic", "gemini", "mistral", "deepseek", "xai", "cohere", "groq", "perplexity", "moonshot", "zai", "minimax", "dashscope"]);

/** Host of an OpenAI-compatible base URL → LiteLLM's provider name. */
const HOST_PROVIDERS: [RegExp, string][] = [
  [/(^|\.)openai\.com$/, "openai"],
  [/(^|\.)openrouter\.ai$/, "openrouter"],
  [/(^|\.)groq\.com$/, "groq"],
  [/(^|\.)together\.(xyz|ai)$/, "together_ai"],
  [/(^|\.)deepseek\.com$/, "deepseek"],
  [/(^|\.)mistral\.ai$/, "mistral"],
  [/(^|\.)x\.ai$/, "xai"],
  [/generativelanguage\.googleapis\.com$/, "gemini"],
  [/(^|\.)fireworks\.ai$/, "fireworks_ai"],
  [/(^|\.)perplexity\.ai$/, "perplexity"],
  [/(^|\.)cerebras\.ai$/, "cerebras"],
  [/(^|\.)deepinfra\.com$/, "deepinfra"],
  [/(^|\.)anthropic\.com$/, "anthropic"],
];

/** A host on this machine or a private network: a model served there costs nothing per token. */
export function isLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "::1" ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^(fc|fd)[0-9a-f]{2}:/.test(h) ||
    !h.includes(".")
  );
}

/** Modules whose models cost nothing per token: they run here, or on a person's own plan. */
const FREE_MODULES = new Set(["ubyss/ollama", "ubyss/local-models", "ubyss/chatgpt-plan"]);

/** What the catalog needs to know about a connection to price its models. */
export interface ConnectionHint {
  moduleId: string;
  config: Record<string, unknown>;
}

/** How a connection's models are priced: free, from the catalog for one provider, or left alone. */
export function pricingMode(hint: ConnectionHint): { kind: "free" } | { kind: "catalog"; provider: string | null } | { kind: "none" } {
  if (FREE_MODULES.has(hint.moduleId)) return { kind: "free" };
  if (hint.moduleId === "ubyss/bridge" && (hint.config.plan === "yes" || hint.config.plan === true)) return { kind: "free" };
  if (hint.moduleId === "ubyss/anthropic") return { kind: "catalog", provider: "anthropic" };
  if (hint.moduleId === "ubyss/openai-compatible") {
    let host = "";
    try {
      host = new URL(String(hint.config.baseUrl ?? "")).hostname;
    } catch {
      return { kind: "none" };
    }
    if (isLocalHost(host)) return { kind: "free" };
    return { kind: "catalog", provider: HOST_PROVIDERS.find(([re]) => re.test(host))?.[1] ?? null };
  }
  return { kind: "none" };
}

const norm = (s: string) => s.trim().toLowerCase();

/** The names a catalog entry answers to: its key, the key without its provider prefix, its last segment. */
function aliases(e: CatalogEntry): string[] {
  const key = norm(e.model);
  const out = new Set([key]);
  const p = norm(e.provider);
  if (p && key.startsWith(`${p}/`)) out.add(key.slice(p.length + 1));
  const last = key.split("/").pop()!;
  out.add(last);
  // Bedrock and Vertex names: "anthropic.claude-x-v1:0" → "claude-x".
  const bare = last.replace(/^[a-z]+\./, "").replace(/-v\d+(:\d+)?$/, "").replace(/@\d+$/, "");
  out.add(bare);
  return [...out];
}

export class ModelCatalog {
  private entries: CatalogEntry[] = [];
  private index = new Map<string, CatalogEntry[]>();
  private checked: Partial<Record<CatalogSource, { at: string | null; error: string | null; url: string | null }>> = {};
  private timer: NodeJS.Timeout | undefined;
  private syncing: Promise<void> | null = null;

  constructor(
    private readonly db: Db,
    private readonly opts: { fetch?: typeof fetch; urls?: Partial<Record<CatalogSource, string | null>> } = {},
  ) {}

  /** Replace what the catalog knows; used by sync and by tests. */
  use(entries: CatalogEntry[], checkedAt: string | null = new Date().toISOString()): void {
    this.entries = entries;
    this.index = new Map();
    for (const e of entries) {
      for (const a of aliases(e)) {
        const list = this.index.get(a) ?? [];
        list.push(e);
        this.index.set(a, list);
      }
    }
    for (const s of new Set(entries.map((e) => e.source))) this.checked[s] = { at: checkedAt, error: null, url: this.checked[s]?.url ?? null };
  }

  get size(): number {
    return this.entries.length;
  }

  /** The latest refresh of any list, for "prices checked …". */
  get checkedAt(): string | null {
    const times = Object.values(this.checked).map((c) => c?.at).filter((t): t is string => !!t);
    return times.length ? times.sort().at(-1)! : null;
  }

  /** The best entry for a model a connection lists: the connection's own provider first, then the maker's list price. */
  lookup(model: string, provider: string | null): CatalogEntry | null {
    const id = norm(model);
    const keys = [id, id.split("/").pop()!, id.replace(/:free$/, "")];
    let best: CatalogEntry | null = null;
    let bestScore = -1;
    for (const k of keys) {
      for (const e of this.index.get(k) ?? []) {
        const exact = norm(e.model) === id || norm(e.model) === `${norm(e.provider)}/${id}` ? 2 : 0;
        const score =
          (provider && e.provider === provider ? 8 : 0) + (FIRST_PARTY.has(e.provider) ? 4 : 0) + (e.source === "openrouter" ? 1 : 0) + exact;
        if (score > bestScore) {
          best = e;
          bestScore = score;
        }
      }
      if (best) break;
    }
    return best;
  }

  search(q: string, limit = 50): CatalogEntry[] {
    const words = norm(q).split(/\s+/).filter(Boolean);
    return this.entries.filter((e) => words.every((w) => `${norm(e.provider)} ${norm(e.model)}`.includes(w))).slice(0, limit);
  }

  status(): CatalogStatusDto {
    return {
      sources: (Object.keys(CATALOG_URLS) as CatalogSource[]).map((source) => ({
        source,
        url: this.urlOf(source),
        fetchedAt: this.checked[source]?.at ?? null,
        models: this.entries.filter((e) => e.source === source).length,
        error: this.checked[source]?.error ?? null,
      })),
    };
  }

  private urlOf(source: CatalogSource): string | null {
    const set = this.opts.urls?.[source];
    return set === undefined ? CATALOG_URLS[source] : set;
  }

  /** Read the last good lists from the database. */
  async load(): Promise<void> {
    const rows = await this.db.query<{ source: CatalogSource; url: string | null; fetched_at: Date | null; entries: CatalogEntry[]; error: string | null }>(
      `select source, url, fetched_at, entries, error from model_catalog`,
    );
    this.use(rows.flatMap((r) => r.entries ?? []), null);
    for (const r of rows) this.checked[r.source] = { at: r.fetched_at ? new Date(r.fetched_at).toISOString() : null, error: r.error, url: r.url };
  }

  /** Fetch every list that is older than a day (or all of them, with force). One sync at a time. */
  sync(force = false): Promise<void> {
    this.syncing ??= this.doSync(force).finally(() => (this.syncing = null));
    return this.syncing;
  }

  private async doSync(force: boolean): Promise<void> {
    const f = this.opts.fetch ?? fetch;
    let changed = false;
    for (const source of Object.keys(CATALOG_URLS) as CatalogSource[]) {
      const url = this.urlOf(source);
      if (!url) continue;
      const at = this.checked[source]?.at;
      if (!force && at && Date.now() - new Date(at).getTime() < DAY) continue;
      try {
        const res = await f(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`${url} answered ${res.status}.`);
        const entries = source === "litellm" ? parseLiteLlm(await res.json()) : parseOpenRouter(await res.json());
        if (entries.length === 0) throw new Error(`${url} listed no priced text models.`);
        await this.db.query(
          `insert into model_catalog (source, url, fetched_at, entries, error) values ($1, $2, now(), $3::jsonb, null)
           on conflict (source) do update set url = excluded.url, fetched_at = excluded.fetched_at, entries = excluded.entries, error = null`,
          [source, url, JSON.stringify(entries)],
        );
        changed = true;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await this.db
          .query(
            `insert into model_catalog (source, url, error) values ($1, $2, $3)
             on conflict (source) do update set url = excluded.url, error = excluded.error`,
            [source, url, message.slice(0, 500)],
          )
          .catch(() => {});
        this.checked[source] = { at: this.checked[source]?.at ?? null, error: message, url };
      }
    }
    if (changed) await this.load();
  }

  /** Load what is stored, refresh what is stale, then check again every day. */
  start(): void {
    const run = () => void this.sync().catch(() => {});
    void this.load()
      .catch(() => {})
      .then(run);
    this.timer = setInterval(run, DAY / 4);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /**
   * Fill in what a connection's models leave out. A price the module states stays; the catalog adds
   * cache prices and limits to it only when its list price is the same, so they belong together.
   */
  enrich(models: ModelInfo[], hint: ConnectionHint | undefined): ModelInfo[] {
    if (!hint) return models;
    const mode = pricingMode(hint);
    if (mode.kind === "none") return models;
    return models.map((m) => {
      if (m.makes && !m.makes.includes("text")) return m;
      if (mode.kind === "free") return m.pricing ? { ...m, priceSource: m.priceSource ?? "free" } : { ...m, pricing: { inputPerMTok: 0, outputPerMTok: 0 }, priceSource: "free" };
      const e = this.lookup(m.id, mode.provider);
      const limits: Partial<ModelInfo> = e
        ? {
            ...(m.contextTokens === undefined && e.contextTokens ? { contextTokens: e.contextTokens } : {}),
            ...(m.maxOutputTokens === undefined && e.maxOutputTokens ? { maxOutputTokens: e.maxOutputTokens } : {}),
            ...(m.supports === undefined && Object.keys(e.supports).length ? { supports: e.supports } : {}),
          }
        : {};
      if (m.pricing) {
        const same = e && e.inputPerMTok === m.pricing.inputPerMTok && e.outputPerMTok === m.pricing.outputPerMTok;
        return { ...m, ...limits, priceSource: m.priceSource ?? "module", ...(same ? { pricing: withCache(m.pricing, e) } : {}) };
      }
      if (!e) return m;
      const pricing = withCache({ inputPerMTok: e.inputPerMTok ?? 0, outputPerMTok: e.outputPerMTok ?? 0 }, e);
      const checked = this.checked[e.source]?.at;
      return { ...m, ...limits, pricing, priceSource: "catalog", ...(checked ? { priceCheckedAt: checked } : {}) };
    });
  }
}

function withCache(p: Pricing, e: CatalogEntry): Pricing {
  return {
    ...p,
    ...(p.cacheReadPerMTok === undefined && e.cacheReadPerMTok !== null ? { cacheReadPerMTok: e.cacheReadPerMTok } : {}),
    ...(p.cacheWritePerMTok === undefined && e.cacheWritePerMTok !== null ? { cacheWritePerMTok: e.cacheWritePerMTok } : {}),
  };
}

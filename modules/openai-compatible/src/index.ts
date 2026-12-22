import { NodeCallError, type CallContext, type EmbedRequest, type EmbedResult, type GenerateRequest, type GenerateResult, type ModelInfo } from "@ubyss/contract";
import { defineModule, httpError, requireString, statusForError, type ModuleContext } from "@ubyss/module-sdk";
export { modelStudioMedia } from "./model-studio";
import { describeModel, generateMedia } from "./media";

/**
 * Protocol dock (MOD-004): any endpoint that speaks the OpenAI chat
 * completions API becomes a Model-port node with no module code.
 */
export default defineModule({
  manifest: {
    id: "ubyss/openai-compatible",
    version: "0.1.0",
    name: "OpenAI-compatible endpoint",
    description:
      "Any server that speaks the OpenAI chat completions API: OpenAI, Ollama, vLLM, LM Studio, OpenRouter, Groq, Together and others. On OpenAI it also makes images, video and speech.",
    ports: ["model@1"],
    docks: ["protocol"],
    config: [
      { key: "baseUrl", label: "Base URL", type: "url", required: true, placeholder: "https://api.openai.com/v1", help: "The URL that /chat/completions hangs off." },
      { key: "apiKey", label: "API key", type: "secret", required: false, help: "Leave empty for local servers that need no key." },
      { key: "models", label: "Models", type: "string", required: false, placeholder: "gpt-5.1, gpt-image-2, sora-2", help: "Comma-separated. Leave empty to list them from the server. Image, video and speech models (gpt-image-2, sora-2, gpt-4o-mini-tts) make files." },
      { key: "inputPricePerMTok", label: "Input price (USD per 1M tokens)", type: "number", required: false, default: 0, help: "Leave both prices at 0 to use the model catalog's price for a hosted model. A model on this machine or your network costs nothing." },
      { key: "outputPricePerMTok", label: "Output price (USD per 1M tokens)", type: "number", required: false, default: 0 },
    ],
    permissions: { egress: ["{config.baseUrl}"], secrets: ["apiKey"] },
    reference: true,
  },
  create(ctx) {
    const client = new OpenAICompatibleClient(ctx);
    return {
      ports: {
        model: {
          listModels: () => client.listModels(),
          generate: (req, call) => client.generate(req, call),
          toolCalling: true,
          embed: (req, call) => client.embed(req, call),
          // Images as data URIs work on OpenAI, OpenRouter, Ollama and LM Studio; PDFs only on hosted APIs.
          reads: { image: true, pdf: !ctx.config.localPreset },
          generateMedia: (req, call) =>
            generateMedia({ baseUrl: client.base, headers: (json = true) => client.authHeaders(json), request: (url, init) => client.send(url, init) }, req, call),
        },
      },
      async health(signal) {
        try {
          // A pinned model skips discovery, so validate the personal key separately.
          if (client.base === "https://openrouter.ai/api/v1" && ctx.config.models === "openrouter/free") {
            const response = await client.send(client.base + "/key", {
              method: "GET", headers: client.authHeaders(false), ...(signal ? { signal } : {}),
            });
            await response.body?.cancel();
          }
          const models = await client.listModels(signal);
          return { status: "working", detail: `${models.length} model(s) available.` };
        } catch (err) {
          return statusForError(err);
        }
      },
      async discover(signal) {
        const models = await client.listModels(signal);
        return { models: models.map((m) => ({ id: m.id, ...(m.makes ? { makes: m.makes } : {}) })) };
      },
    };
  },
});

class OpenAICompatibleClient {
  private readonly ctx: ModuleContext;

  constructor(ctx: ModuleContext) {
    this.ctx = ctx;
  }

  get base(): string {
    return this.baseUrl;
  }

  authHeaders(json = true): Record<string, string> {
    const headers = this.headers();
    if (!json) delete headers["content-type"];
    return headers;
  }

  send(url: string, init: RequestInit): Promise<Response> {
    return this.request(url, init);
  }

  private get baseUrl(): string {
    return requireString(this.ctx.config.baseUrl, "Base URL").replace(/\/+$/, "");
  }

  /** The prices typed in for this endpoint. None typed in means unknown, so Ubyss looks the model up in its catalog. */
  private get pricing() {
    const inputPerMTok = Number(this.ctx.config.inputPricePerMTok ?? 0) || 0;
    const outputPerMTok = Number(this.ctx.config.outputPricePerMTok ?? 0) || 0;
    return this.ctx.config.localPreset === "ollama" || inputPerMTok || outputPerMTok ? { inputPerMTok, outputPerMTok } : undefined;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.ctx.secrets.apiKey) headers.authorization = `Bearer ${this.ctx.secrets.apiKey}`;
    return headers;
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    const configured = String(this.ctx.config.models ?? "")
      .split(",")
      .map((m) => m.trim())
      .filter(Boolean);
    if (configured.length > 0) return configured.map((id) => describeModel(id, this.pricing));

    const res = await this.request(`${this.baseUrl}/models`, { method: "GET", headers: this.headers(), ...(signal ? { signal } : {}) });
    const body = (await res.json()) as { data?: { id: string }[] };
    return (body.data ?? []).map((m) => describeModel(m.id, this.pricing));
  }

  async generate(req: GenerateRequest, call: CallContext): Promise<GenerateResult> {
    if (call.signal.aborted) throw new NodeCallError("cancelled", "The call was cancelled.", false);
    if (!req.model || req.messages.length === 0) {
      throw new NodeCallError("invalid_request", "A model and at least one message are required.", false);
    }

    type Wire = { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: string };
    const messages: Wire[] = [
      ...(req.system ? [{ role: "system", content: req.system }] : []),
      ...req.messages.flatMap((m): Wire[] =>
        // A turn that called tools, and one "tool" message per result (MVP item 37).
        m.toolCalls?.length
          ? [{ role: "assistant", content: m.content || null, tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) }]
          : m.toolResults?.length
            ? m.toolResults.map((r) => ({ role: "tool", tool_call_id: r.id, content: r.content }))
            : [m.attachments?.length
          ? {
              role: m.role,
              content: [
                ...m.attachments.map((f) =>
                  f.mimeType === "application/pdf"
                    ? { type: "file", file: { filename: f.name ?? "file.pdf", file_data: `data:application/pdf;base64,${Buffer.from(f.data).toString("base64")}` } }
                    : { type: "image_url", image_url: { url: `data:${f.mimeType};base64,${Buffer.from(f.data).toString("base64")}` } },
                ),
                { type: "text", text: m.content },
              ],
            }
          : { role: m.role, content: m.content }],
      ),
    ];
    const body: Record<string, unknown> = {
      model: req.model,
      messages,
      max_tokens: req.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (req.responseFormat === "json") body.response_format = { type: "json_object" };
    if (req.tools?.length) body.tools = req.tools.map((t) => ({ type: "function", function: { name: t.name, ...(t.description ? { description: t.description } : {}), parameters: { type: "object", ...t.inputSchema } } }));

    const res = await this.request(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: call.signal,
    });

    let text = "";
    let stopReason = "unknown";
    let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
    // Streamed tool calls arrive in pieces, keyed by their index.
    const calls = new Map<number, { id: string; name: string; args: string }>();
    for await (const data of readSse(res, call.signal)) {
      if (data === "[DONE]") break;
      let chunk: {
        choices?: { delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
      };
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      const choice = chunk.choices?.[0];
      const delta = choice?.delta?.content;
      if (delta) {
        text += delta;
        call.emit({ type: "text_delta", data: delta });
      }
      for (const piece of choice?.delta?.tool_calls ?? []) {
        const at = piece.index ?? 0;
        const call = calls.get(at) ?? { id: "", name: "", args: "" };
        if (piece.id) call.id = piece.id;
        if (piece.function?.name) call.name += piece.function.name;
        if (piece.function?.arguments) call.args += piece.function.arguments;
        calls.set(at, call);
      }
      if (choice?.finish_reason) stopReason = choice.finish_reason;
      if (chunk.usage) usage = chunk.usage;
    }

    if (stopReason === "content_filter") throw new NodeCallError("refused", "The provider's content filter declined this request.", false);
    text = answerOf(text);
    const toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([at, c]) => {
      let args: Record<string, unknown> = {};
      try {
        const parsed: unknown = c.args ? JSON.parse(c.args) : {};
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
      } catch {
        args = { _unparsed: c.args.slice(0, 2_000) };
      }
      return { id: c.id || `call_${at}`, name: c.name, args };
    });
    const called = toolCalls.length ? { toolCalls } : {};

    if (usage && Number.isInteger(usage.prompt_tokens) && Number.isInteger(usage.completion_tokens)) {
      return {
        text,
        model: req.model,
        usage: { inputTokens: usage.prompt_tokens!, outputTokens: usage.completion_tokens! },
        usageSource: "reported",
        stopReason,
        ...called,
      };
    }
    // Some servers send no usage. Count characters and say so (COST-006).
    const promptChars = messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : JSON.stringify(m.content).length / 40), 0);
    return {
      text,
      model: req.model,
      usage: { inputTokens: Math.ceil(promptChars / 4), outputTokens: Math.ceil(text.length / 4) },
      usageSource: "estimated",
      stopReason,
      ...called,
    };
  }

  /** Vectors from /embeddings (MVP item 38): OpenAI, OpenRouter, Ollama, LM Studio and most others answer it. */
  async embed(req: EmbedRequest, call: CallContext): Promise<EmbedResult> {
    if (call.signal.aborted) throw new NodeCallError("cancelled", "The call was cancelled.", false);
    if (!req.model || req.input.length === 0) throw new NodeCallError("invalid_request", "A model and at least one text are required.", false);
    const res = await this.request(`${this.baseUrl}/embeddings`, { method: "POST", headers: this.headers(), body: JSON.stringify({ model: req.model, input: req.input }), signal: call.signal });
    const body = (await res.json().catch(() => ({}))) as { data?: { index?: number; embedding?: number[] }[]; model?: string; usage?: { prompt_tokens?: number } };
    const rows = [...(body.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    if (rows.length !== req.input.length || rows.some((r) => !Array.isArray(r.embedding) || !r.embedding.length)) {
      throw new NodeCallError("internal", `${new URL(this.baseUrl).host} did not return a vector for each text. Choose an embedding model, such as text-embedding-3-small or nomic-embed-text.`, false);
    }
    const tokens = body.usage?.prompt_tokens;
    return { vectors: rows.map((r) => r.embedding!), model: body.model ?? req.model, usage: { inputTokens: Number.isInteger(tokens) ? tokens! : Math.ceil(req.input.join(" ").length / 4) } };
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await this.ctx.fetch(url, init);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") throw new NodeCallError("cancelled", "The call was cancelled.", false);
      throw new NodeCallError("unavailable", `Could not reach ${new URL(url).host}: ${err instanceof Error ? err.message : String(err)}`, true);
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw httpError(res.status, `${new URL(url).host} answered ${res.status}: ${detail.slice(0, 300)}`);
    }
    return res;
  }
}

/** Yields the data field of each server-sent event. */
async function* readSse(res: Response, signal: AbortSignal): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      if (signal.aborted) throw new NodeCallError("cancelled", "The call was cancelled.", false);
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index: number;
      while ((index = buffer.indexOf("\n\n")) !== -1) {
        const event = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const data = event
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (data) yield data;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * The answer without a reasoning model's thinking. Ollama and most servers send
 * the thinking apart, but some put it first as <think>…</think>; either way the
 * answer starts with blank lines, which are dropped.
 */
export function answerOf(text: string): string {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>/, "").trim();
}

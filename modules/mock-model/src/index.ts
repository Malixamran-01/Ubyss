import { NodeCallError, type GenerateRequest } from "@ubyss/contract";
import { defineModule } from "@ubyss/module-sdk";

/**
 * A deterministic model for tests and for trying Ubyss without keys.
 *
 * Control markers in the prompt, for tests:
 *   [[fail:N]]   the first N attempts of a step fail with a retryable error
 *   [[refuse]]   the call is refused
 *   [[slow:MS]]  the call takes MS milliseconds (honours cancellation)
 *   [[stream]]   pace the first few chunks so tests can observe partial text
 */

const PRICING = {
  "mock-small": { inputPerMTok: 1, outputPerMTok: 2 },
  "mock-large": { inputPerMTok: 10, outputPerMTok: 30 },
} as const;

/** A 1×1 grey PNG: what "mock-image" makes, with its price per picture. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==";
const IMAGE_PRICE_USD = 0.01;

export const estimateTokens = (text: string): number => Math.max(1, Math.ceil(text.length / 4));

export default defineModule({
  manifest: {
    id: "ubyss/mock-model",
    version: "0.1.0",
    name: "Mock model",
    description: "Deterministic model that echoes a summary of its prompt. Free, offline, for tests and demos.",
    ports: ["model@1"],
    docks: ["built-in"],
    config: [
      { key: "latencyMs", label: "Simulated latency (ms)", type: "number", default: 0 },
    ],
    reference: true,
  },
  create(ctx) {
    const latency = Number(ctx.config.latencyMs ?? 0);
    return {
      ports: {
        model: {
          async listModels() {
            return [
              ...Object.entries(PRICING).map(([id, pricing]) => ({ id, displayName: id, pricing })),
              { id: "mock-image", displayName: "mock-image", makes: ["image" as const], mediaPricing: { perImageUsd: IMAGE_PRICE_USD } },
              { id: "mock-embed", displayName: "mock-embed", makes: ["embedding" as const], pricing: { inputPerMTok: 0.02, outputPerMTok: 0 } },
            ];
          },
          // Vectors without a model (MVP item 38): each word adds to one of 384 slots, so texts sharing words are near.
          async embed(req, call) {
            if (call.signal.aborted) throw new NodeCallError("cancelled", "The call was cancelled.", false);
            const vectors = req.input.map((text) => {
              const v = new Array<number>(384).fill(0);
              for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
                let h = 2166136261;
                for (const ch of word) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
                v[(h >>> 0) % 384]! += 1;
              }
              const norm = Math.hypot(...v) || 1;
              return v.map((x) => x / norm);
            });
            return { vectors, model: "mock-embed", usage: { inputTokens: Math.ceil(req.input.join(" ").length / 4) } };
          },
          async generateMedia(req, call) {
            if (call.signal.aborted) throw new NodeCallError("cancelled", "The call was cancelled.", false);
            if (req.model !== "mock-image" || req.kind !== "image") throw new NodeCallError("invalid_request", `Mock model "${req.model}" makes no ${req.kind}.`, false);
            if (req.prompt.includes("[[refuse]]")) throw new NodeCallError("refused", "Simulated refusal.", false);
            await sleep(latency, call.signal);
            return {
              files: [{ mimeType: "image/png", data: new Uint8Array(Buffer.from(PIXEL, "base64")), width: 1, height: 1 }],
              text: `Drew: ${req.prompt.split("\n").find((l) => l.trim())?.slice(0, 120) ?? ""}${req.inputs?.length ? ` (from ${req.inputs.length} picture${req.inputs.length === 1 ? "" : "s"})` : ""}`,
              model: req.model,
              usage: { inputTokens: estimateTokens(req.prompt), outputTokens: 0 },
              usageSource: "reported",
              costUsd: IMAGE_PRICE_USD,
            };
          },
          reads: { image: true, pdf: true },
          async generate(req: GenerateRequest, call) {
            if (call.signal.aborted) throw new NodeCallError("cancelled", "The call was cancelled.", false);
            if (!req.model || req.messages.length === 0) {
              throw new NodeCallError("invalid_request", "A model and at least one message are required.", false);
            }
            if (!(req.model in PRICING)) throw new NodeCallError("not_found", `Unknown mock model "${req.model}".`, false);

            const prompt = req.messages.map((m) => m.content).join("\n");
            const attempt = Number(call.call.idempotencyKey.split(":").at(-1) ?? 1);
            const fail = /\[\[fail:(\d+)\]\]/.exec(prompt);
            if (fail && attempt <= Number(fail[1])) {
              throw new NodeCallError("unavailable", `Simulated outage on attempt ${attempt}.`, true);
            }
            if (prompt.includes("[[refuse]]")) throw new NodeCallError("refused", "Simulated refusal.", false);
            const slow = /\[\[slow:(\d+)\]\]/.exec(prompt);
            await sleep(Number(slow?.[1] ?? latency), call.signal);

            const last = req.messages.at(-1)?.content ?? "";
            const firstLine = last.split("\n").find((l) => l.trim()) ?? "";
            // Tests script an approval decider's answer: [[decide:approve]], reject, changes or unsure.
            const decide = /\[\[decide:(approve|reject|changes|unsure)\]\]/.exec(prompt);
            const read = req.messages.flatMap((m) => m.attachments ?? []).map((f) => `${f.name ?? "file"} ${f.mimeType}`);
            // Tests script a whole answer: [[json:<base64>]]; the last one in the conversation wins.
            const scripted = [...prompt.matchAll(/\[\[json:([A-Za-z0-9+/=]+)\]\]/g)].at(-1)?.[1];
            const text = scripted
              ? Buffer.from(scripted, "base64").toString("utf8")
              : decide
              ? JSON.stringify({ decision: decide[1], reason: `The mock checked the criteria and chose ${decide[1]}.`, changes: decide[1] === "changes" ? "Add the sources." : "" })
              : req.responseFormat === "json"
                ? JSON.stringify({ model: req.model, summary: firstLine.slice(0, 120) })
                : `[${req.model}] ${firstLine.slice(0, 200)}${read.length ? ` (read ${read.join(", ")})` : ""}`.trim();

            let paced = prompt.includes("[[stream]]") ? 3 : 0;
            for (const chunk of text.match(/.{1,24}/gs) ?? []) {
              call.emit({ type: "text_delta", data: chunk });
              if (paced-- > 0) await sleep(400, call.signal);
            }

            const input = estimateTokens((req.system ?? "") + prompt);
            const output = Math.min(req.maxTokens, estimateTokens(text));
            return { text, model: req.model, usage: { inputTokens: input, outputTokens: output }, usageSource: "reported", stopReason: "end_turn" };
          },
        },
      },
      async health() {
        return { status: "working", detail: "Mock model is always available." };
      },
      async discover() {
        return { models: Object.keys(PRICING).map((id) => ({ id })) };
      },
    };
  },
});

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new NodeCallError("cancelled", "The call was cancelled.", false));
      },
      { once: true },
    );
  });
}

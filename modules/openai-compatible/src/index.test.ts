import { NodeCallError } from "@ubyss/contract";
import { runConformance, testCallContext } from "@ubyss/module-sdk/conformance";
import { describe, expect, it } from "vitest";
import openaiCompatible, { answerOf } from "./index";

/** A recorded OpenAI-compatible server. */
function fakeServer(opts: { usage?: boolean; status?: number } = {}) {
  const requests: { url: string; body: unknown; headers: Headers }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init?.headers);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url: url.href, body, headers });
    if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
    if (opts.status) return new Response("nope", { status: opts.status });
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "llama-test" }] });
    if (url.pathname.endsWith("/chat/completions")) {
      const events = [
        { choices: [{ delta: { content: "o" } }] },
        { choices: [{ delta: { content: "k" }, finish_reason: "stop" }] },
        ...(opts.usage === false ? [] : [{ choices: [], usage: { prompt_tokens: 9, completion_tokens: 2 } }]),
      ];
      const sse = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
      return new Response(sse, { headers: { "content-type": "text/event-stream" } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, requests };
}

const config = { baseUrl: "http://localhost:11434/v1", inputPricePerMTok: 1, outputPricePerMTok: 2 };

describe("OpenAI-compatible protocol dock", () => {
  it("passes the conformance kit against a recorded server", async () => {
    const { fetchImpl } = fakeServer();
    const report = await runConformance(openaiCompatible, { config, secrets: { apiKey: "k" }, fetch: fetchImpl });
    expect(report.checks.filter((c) => !c.passed)).toEqual([]);
  });

  it("streams deltas, reads reported usage and sends the key", async () => {
    const { fetchImpl, requests } = fakeServer();
    const instance = openaiCompatible.create({ config, secrets: { apiKey: "sk-test" }, fetch: fetchImpl, log: { info() {}, warn() {} } });
    const deltas: string[] = [];
    const ctx = testCallContext();
    const result = await instance.ports.model!.generate(
      { model: "llama-test", system: "Be brief.", messages: [{ role: "user", content: "hi" }], maxTokens: 10 },
      { ...ctx, emit: (e) => deltas.push(String(e.data)) },
    );
    expect(result).toMatchObject({ text: "ok", usage: { inputTokens: 9, outputTokens: 2 }, usageSource: "reported", stopReason: "stop" });
    expect(deltas.join("")).toBe("ok");
    const call = requests.find((r) => r.url.endsWith("/chat/completions"))!;
    expect(call.headers.get("authorization")).toBe("Bearer sk-test");
    expect(call.body).toMatchObject({ model: "llama-test", stream: true, messages: [{ role: "system", content: "Be brief." }, { role: "user", content: "hi" }] });
  });

  it("sends attached images and PDFs as content parts", async () => {
    const { fetchImpl, requests } = fakeServer();
    const instance = openaiCompatible.create({ config: { ...config, baseUrl: "https://api.example.com/v1" }, secrets: { apiKey: "k" }, fetch: fetchImpl, log: { info() {}, warn() {} } });
    expect(instance.ports.model!.reads).toEqual({ image: true, pdf: true });
    const attachments = [
      { mimeType: "image/png", name: "a.png", data: Uint8Array.from([1, 2, 3]) },
      { mimeType: "application/pdf", name: "b.pdf", data: Uint8Array.from([4]) },
    ];
    await instance.ports.model!.generate({ model: "llama-test", messages: [{ role: "user", content: "look", attachments }], maxTokens: 10 }, testCallContext());
    const call = requests.find((r) => r.url.endsWith("/chat/completions"))!;
    expect((call.body as { messages: unknown[] }).messages[0]).toEqual({
      role: "user",
      content: [
        { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
        { type: "file", file: { filename: "b.pdf", file_data: "data:application/pdf;base64,BA==" } },
        { type: "text", text: "look" },
      ],
    });
  });

  it("labels usage as estimated when the server sends none", async () => {
    const { fetchImpl } = fakeServer({ usage: false });
    const instance = openaiCompatible.create({ config, secrets: {}, fetch: fetchImpl, log: { info() {}, warn() {} } });
    const result = await instance.ports.model!.generate({ model: "llama-test", messages: [{ role: "user", content: "hello there" }], maxTokens: 10 }, testCallContext());
    expect(result.usageSource).toBe("estimated");
    expect(result.usage.inputTokens).toBeGreaterThan(0);
  });

  it("maps HTTP failures to contract errors", async () => {
    for (const [status, code] of [
      [401, "auth"],
      [429, "rate_limited"],
      [503, "unavailable"],
    ] as const) {
      const { fetchImpl } = fakeServer({ status });
      const instance = openaiCompatible.create({ config, secrets: {}, fetch: fetchImpl, log: { info() {}, warn() {} } });
      const err = await instance.ports.model!.generate({ model: "x", messages: [{ role: "user", content: "hi" }], maxTokens: 5 }, testCallContext()).catch((e) => e);
      expect(err).toBeInstanceOf(NodeCallError);
      expect(err.code).toBe(code);
    }
  });
});

describe("answers from reasoning models", () => {
  it("drops a leading think block and blank lines", () => {
    expect(answerOf("<think>\nweighing it up\n</think>\n\n## Brief\nText")).toBe("## Brief\nText");
    expect(answerOf("\n\nOkay, here it is.\n")).toBe("Okay, here it is.");
    expect(answerOf("Keeps <think> in the middle")).toBe("Keeps <think> in the middle");
  });
});

describe("media models", () => {
  it("reads what a model makes from its name", async () => {
    const { mediaKindOf, describeModel } = await import("./media");
    expect(["gpt-image-2", "dall-e-3", "sora-2", "gpt-4o-mini-tts", "tts-1", "gpt-5.1", "llama3.3"].map(mediaKindOf)).toEqual(["image", "image", "video", "audio", "audio", undefined, undefined]);
    expect(describeModel("Wan-AI/Wan2.2-T2V-A14B-Diffusers", undefined).makes).toEqual(["video"]);
    expect(describeModel("Tongyi-MAI/Z-Image-Turbo", undefined).makes).toEqual(["image"]);
    expect(describeModel("wan2.1-t2v-1.3B", undefined).makes).toEqual(["video"]);
    expect(describeModel("sora-2", { inputPerMTok: 1, outputPerMTok: 2 })).toMatchObject({ makes: ["video"], mediaPricing: { perSecondUsd: 0.1 } });
    expect(describeModel("gpt-5.1", { inputPerMTok: 1, outputPerMTok: 2 })).toEqual({ id: "gpt-5.1", pricing: { inputPerMTok: 1, outputPerMTok: 2 } });
  });
});

it("sends Z-Image and Wan text prompts to a user-provided vLLM-Omni endpoint", async () => {
  const { generateMedia } = await import("./media");
  const { vi } = await import("vitest");
  const paths:string[]=[];
  const client = {
    baseUrl:"http://localhost:8091/v1", headers:()=>({}),
    request: async (url:string, init: RequestInit) => {
      paths.push(new URL(url).pathname);
      if (url.endsWith("/images/generations")) {
        expect(JSON.parse(String(init.body))).toMatchObject({response_format:"b64_json",prompt:"Sky"});
        return Response.json({data:[{b64_json:"AQID"}]});
      }
      if (url.endsWith("/videos")) {
        expect((init.body as FormData).get("prompt")).toBe("Sky");
        return Response.json({id:"job"});
      }
      if (url.endsWith("/content")) return new Response(new Uint8Array([1,2,3]),{headers:{"content-type":"video/mp4"}});
      return Response.json({status:"completed"});
    }
  };
  const picture=await generateMedia(client,{kind:"image",prompt:"Sky",model:"Tongyi-MAI/Z-Image-Turbo"},testCallContext());
  expect(picture.files[0]?.mimeType).toBe("image/png");
  vi.useFakeTimers();
  try {
    const video=generateMedia(client,{kind:"video",prompt:"Sky",model:"Wan-AI/Wan2.2-T2V-A14B-Diffusers"},testCallContext());
    await vi.advanceTimersByTimeAsync(5000);
    expect((await video).files[0]?.mimeType).toBe("video/mp4");
    expect(paths).toEqual(["/v1/images/generations","/v1/videos","/v1/videos/job","/v1/videos/job/content"]);
  } finally {vi.useRealTimers();}
});

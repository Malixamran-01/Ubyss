import { NodeCallError, speechProviders, speechSeconds, type SpeechModel } from "@ubyss/contract";
import { defineModule } from "@ubyss/module-sdk";

type Provider = typeof speechProviders[number]["id"];
function model(id: string, name: string, languages?: string, maxSeconds = speechSeconds): SpeechModel {
  return { id, name, maxSeconds, languages: languages?.split(" ") };
}

export function speechModules(selfUrl = "", selfModel = "") {
  const endpoints: Record<Provider, string> = {
    openai: "https://api.openai.com/v1/audio/transcriptions",
    elevenlabs: "https://api.elevenlabs.io/v1/speech-to-text",
    deepgram: "https://api.deepgram.com/v1/listen",
    sarvam: "https://api.sarvam.ai/speech-to-text",
    "self-hosted": selfUrl,
  };
  const models: Record<Provider, SpeechModel[]> = {
    openai: [model("gpt-transcribe", "GPT-Transcribe")],
    elevenlabs: [model("scribe_v3", "Scribe v3"), model("scribe_v2", "Scribe v2")],
    deepgram: [model("nova-3", "Nova-3", "af ar be bn bs bg ca zh hr cs da nl en et fi fr gl de el gu he hi hu id it ja kn ko lv lt mk ms mr no fa pl pt ro ru sr sk sl es sv tl ta te th tr uk vi xh zu")],
    sarvam: [model("saaras:v4", "Saaras v4", "as bn brx doi en gu hi kn ks kok mai ml mni mr ne or pa sa sat sd ta te ur", 30)],
    "self-hosted": selfUrl && selfModel ? [model(selfModel, selfModel)] : [],
  };
  return speechProviders.map(({ id, name, description }) => {
    const endpoint = endpoints[id] && models[id].length ? new URL(endpoints[id]) : null;
    if (endpoint && (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash))
      throw Error("UBYSS_SPEECH_URL must be a transcription URL without credentials, query or fragment.");
    return defineModule({
      manifest: {
        id: "ubyss/speech-" + id, version: "1.0.0", name: name + " dictation", description,
        ports: ["speech@1"], docks: ["protocol"],
        permissions: { egress: endpoint ? [endpoint.host] : [], secrets: ["apiKey"] },
        config: [{ key: "apiKey", label: "API key", type: "secret", required: id !== "self-hosted" }],
      },
      create(ctx) {
        const key = ctx.secrets.apiKey?.trim();
        const ready = endpoint && models[id].length && (key || id === "self-hosted");
        return {
          async health() {
            if (!ready) return { status: "unreachable", detail: "Configure the speech endpoint and model on the Ubyss server." };
            return { status: "unknown", detail: "Configured for " + endpoint!.host + ". Credentials are verified on first transcription." };
          },
          ports: {
            speech: {
              destination: endpoint?.host ?? "",
              models: ready ? models[id] : [],
              async transcribe({ model, language, wav, signal }) {
                if (!ready || !endpoint || !models[id].some(m => m.id === model))
                  throw new NodeCallError("invalid_request", "Speech model unavailable.", false);
                const url = new URL(endpoint);
                const headers = new Headers();
                const audio = new Blob([new Uint8Array(wav)], { type: "audio/wav" });
                let body: FormData | Blob;
                if (id === "deepgram") {
                  headers.set("Authorization", "Token " + key);
                  url.search = new URLSearchParams({ model, language: language || "multi", smart_format: "true" }).toString();
                  body = audio;
                } else {
                  body = new FormData();
                  body.set("file", audio, "dictation.wav");
                  body.set(id === "elevenlabs" ? "model_id" : "model", model);
                  if (id === "elevenlabs") {
                    headers.set("xi-api-key", key!);
                    if (language) body.set("language_code", language);
                  } else if (id === "sarvam") {
                    headers.set("api-subscription-key", key!);
                    if (language) body.set("language_code", language + "-IN");
                  } else {
                    if (key) headers.set("Authorization", "Bearer " + key);
                    if (language) body.set("language", language);
                  }
                }
                try {
                  const response = await ctx.fetch(url.href, { method: "POST", body, headers, signal, redirect: "error" });
                  if (!response.ok) {
                    await response.body?.cancel();
                    const reason = [401,403].includes(response.status) ? "Check your API key in Connections."
                      : response.status === 429 ? "Check your quota or try again later."
                      : "Check the selected language and model.";
                    throw new NodeCallError([401, 403].includes(response.status) ? "auth" : response.status === 429 ? "rate_limited" : "unavailable", name + " rejected the recording. " + reason, false);
                  }
                  const result = await response.json() as {
                    text?: string; transcript?: string; results?: { channels?: { alternatives?: { transcript?: string }[] }[] };
                  };
                  const text = id === "deepgram" ? result.results?.channels?.[0]?.alternatives?.[0]?.transcript
                    : id === "sarvam" ? result.transcript : result.text;
                  if (typeof text !== "string") throw Error("Invalid speech response");
                  return text.trim();
                } catch (error) {
                  if (error instanceof NodeCallError) throw error;
                  throw new NodeCallError("unavailable", name + " transcription failed. Check the connection.", false);
                }
              },
            },
          },
        };
      },
    });
  });
}

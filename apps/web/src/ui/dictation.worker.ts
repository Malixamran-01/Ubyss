import { env, pipeline, Tensor, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
import wasm from "../../../../node_modules/@huggingface/transformers/dist/ort-wasm-simd-threaded.jsep.wasm?url";

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = "/speech/";
env.backends.onnx.wasm!.numThreads = 1;
env.backends.onnx.wasm!.wasmPaths = { wasm: new URL(wasm, self.location.href).href };

let loading: Promise<AutomaticSpeechRecognitionPipeline> | undefined;
function prepare() {
  return loading ??= pipeline<"automatic-speech-recognition">("automatic-speech-recognition", "whisper-small", {
    dtype: "q8", device: "wasm",
  }).catch(error => {
    loading = undefined;
    throw error;
  });
}

// Transformers.js 3 defaults to English if language is omitted. Score Whisper's
// language tokens on the first window, then use that language for every chunk.
async function detectLanguage(asr: AutomaticSpeechRecognitionPipeline, audio: Float32Array) {
  const config = asr.model.configs.generation_config;
  const { input_features } = await asr.processor(audio.subarray(0, 16000 * 30));
  const { logits } = await asr.model.forward({
    input_features,
    decoder_input_ids: new Tensor("int64", [BigInt(config.decoder_start_token_id)], [1, 1]),
  });
  const tokens = Object.entries(config.lang_to_id as Record<string, number>);
  const [best] = tokens.reduce((a, b) => logits.data[a[1]] >= logits.data[b[1]] ? a : b);
  return best.slice(2, -2);
}
self.onmessage = async ({ data }: MessageEvent<{ audio: Float32Array; language: string }>) => {
  try {
    if (!data.audio) { await prepare(); return; }
    self.postMessage({ status: "Loading speech model…" });
    const recognizer = await prepare();
    self.postMessage({ status: "Transcribing…" });
    const language = data.language || await detectLanguage(recognizer, data.audio);
    const output = await recognizer(data.audio, {
      chunk_length_s: 28, stride_length_s: 4,
      language,
      task: "transcribe",
    });
    self.postMessage({ language, text: (Array.isArray(output) ? output[0] : output)?.text.trim() ?? "" });
  } catch (error) {
    console.warn("Speech recognition unavailable", error);
    if (data.audio) self.postMessage({ error: loading ? "Transcription failed. Try a shorter recording." :
      "On-device speech isn’t installed on this server. An owner can download it in Settings, Dictation, or choose another voice model in dictation settings" });
  }
};

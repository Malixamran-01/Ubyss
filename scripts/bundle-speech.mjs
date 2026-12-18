import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

const revision = "36050c46d777d46dc4b5f43f6d90574fc38f8732";
const root = new URL("../apps/web/public/speech/whisper-small/", import.meta.url);
await mkdir(new URL("onnx/", root), { recursive: true });
const files = {
  "config.json": "457854d452f17661e197d74aee12b8e74fb75ba30ebfaa7426d0d61ea1e08a18",
  "generation_config.json": "f538b28220c6a6d6f1af1458d4141cacb4ef4963df3de98a19490440c412ddf0",
  "preprocessor_config.json": "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
  "tokenizer.json": "27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566",
  "tokenizer_config.json": "2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce",
  "onnx/encoder_model_quantized.onnx": "a43a83f3c5361cd591cfa7c36f14b43cf7cb22f47a415cc14a8d557be800fa92",
  "onnx/decoder_model_merged_quantized.onnx": "ec07c3cbb64172c39791e26ee870a65ac22b458c36722bfe2776b3dbf741e0c9",
};
async function valid(path, expected) {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(path)) hash.update(chunk);
  } catch { return false; }
  return hash.digest("hex") === expected;
}
for (const [name, expected] of Object.entries(files)) {
  const dest = new URL(name, root);
  if (await valid(dest, expected)) continue;
  console.log("Bundling Whisper Small", name);
  const tmp = new URL(name + "." + process.pid + ".tmp", root);
  try {
    const response = await fetch("https://huggingface.co/onnx-community/whisper-small/resolve/" + revision + "/" + name);
    if (!response.ok) throw Error(name + " HTTP " + response.status);
    await pipeline(response.body, createWriteStream(tmp));
    if (!await valid(tmp, expected)) throw Error("Invalid speech file " + name);
    await rename(tmp, dest);
  } finally { await rm(tmp, { force: true }); }
}

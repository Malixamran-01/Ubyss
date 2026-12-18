// Fetches Whisper Small into apps/web/public/speech/ for development. An installed server downloads it
// from Settings > Dictation instead, into its data folder. The pinned files live in apps/server/speech-model.json.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, readFileSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { pipeline } from "node:stream/promises";

const model = JSON.parse(readFileSync(new URL("../apps/server/speech-model.json", import.meta.url), "utf8"));
const root = new URL(`../apps/web/public/speech/${model.id}/`, import.meta.url);
await mkdir(new URL("onnx/", root), { recursive: true });
async function valid(path, expected) {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(path)) hash.update(chunk);
  } catch { return false; }
  return hash.digest("hex") === expected;
}
for (const [name, { sha256 }] of Object.entries(model.files)) {
  const dest = new URL(name, root);
  if (await valid(dest, sha256)) continue;
  console.log(`Fetching ${model.name}`, name);
  const tmp = new URL(name + "." + process.pid + ".tmp", root);
  try {
    const response = await fetch(model.source + model.revision + "/" + name);
    if (!response.ok) throw Error(name + " HTTP " + response.status);
    await pipeline(response.body, createWriteStream(tmp));
    if (!await valid(tmp, sha256)) throw Error("Invalid speech file " + name);
    await rename(tmp, dest);
  } finally { await rm(tmp, { force: true }); }
}

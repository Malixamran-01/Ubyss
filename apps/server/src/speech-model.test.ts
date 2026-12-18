import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalSpeech, WHISPER, type SpeechManifest } from "./speech-model";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const content: Record<string, string> = { "config.json": '{"a":1}', "onnx/model.onnx": "weights".repeat(1000) };
const manifest: SpeechManifest = {
  id: "tiny",
  name: "Tiny",
  source: "https://example.test/",
  revision: "r1",
  files: Object.fromEntries(Object.entries(content).map(([k, v]) => [k, { sha256: sha(v), bytes: v.length }])),
};
const fakeFetch = (overrides: Record<string, string> = {}): typeof fetch =>
  (async (url: string | URL) => {
    const name = String(url).replace("https://example.test/r1/", "");
    const body = overrides[name] ?? content[name];
    return body === undefined ? new Response("missing", { status: 404 }) : new Response(body);
  }) as typeof fetch;

describe("on-device speech download", () => {
  it("pins Whisper Small by hash and size", () => {
    expect(Object.keys(WHISPER.files)).toContain("onnx/encoder_model_quantized.onnx");
    expect(Object.values(WHISPER.files).every((f) => /^[0-9a-f]{64}$/.test(f.sha256) && f.bytes > 0)).toBe(true);
  });

  it("downloads, checks each hash, serves only pinned files, and removes", async () => {
    const data = mkdtempSync(join(tmpdir(), "speech-"));
    const speech = new LocalSpeech(data, [], fakeFetch(), manifest);
    expect(speech.status()).toMatchObject({ installed: null, downloading: null, sizeBytes: 7 + 7000 });
    expect(speech.install().downloading).not.toBeNull();
    await speech.settled();
    expect(speech.status()).toMatchObject({ installed: "downloaded", error: null });
    expect((await speech.read("tiny/config.json"))?.toString()).toBe('{"a":1}');
    expect(speech.resolveFile("tiny/installed.json")).toBeNull();
    expect(speech.resolveFile("../tiny/config.json")).toBeNull();
    expect((await speech.remove()).installed).toBeNull();
    expect(speech.resolveFile("tiny/config.json")).toBeNull();
  });

  it("keeps nothing that fails its hash and says why", async () => {
    const data = mkdtempSync(join(tmpdir(), "speech-"));
    const speech = new LocalSpeech(data, [], fakeFetch({ "onnx/model.onnx": "tampered" }), manifest);
    speech.install();
    await speech.settled();
    const s = speech.status();
    expect(s.installed).toBeNull();
    expect(s.error).toMatch(/did not match its pinned hash/);
    expect(speech.resolveFile("tiny/onnx/model.onnx")).toBeNull();
  });

  it("serves a development copy as bundled", () => {
    const web = mkdtempSync(join(tmpdir(), "web-"));
    for (const [name, body] of Object.entries(content)) {
      const path = join(web, "speech", "tiny", ...name.split("/"));
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, body);
    }
    const speech = new LocalSpeech(mkdtempSync(join(tmpdir(), "speech-")), [web], fakeFetch(), manifest);
    expect(speech.status().installed).toBe("bundled");
    expect(speech.resolveFile("tiny/config.json")).toContain(web);
  });
});

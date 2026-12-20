import { mediaStepSchema, type InputField, type MediaStep, type WorkflowDefinition } from "@ubyss/contract";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { saveUpload } from "./files";
import { findFfmpeg, mediaNames, runMedia, type MediaIn } from "./media-step";
import { harness, type Harness } from "./test-helpers";

/** The media step (MVP item 8): one ffmpeg action on task files. Needs ffmpeg on the PATH (the Docker image has it). */

const tools = findFfmpeg();

/** Makes a sample file with ffmpeg's own test sources. */
function sample(name: string, mimeType: string, args: string[]): MediaIn {
  const dir = mkdtempSync(join(tmpdir(), "ubyss-media-test-"));
  try {
    const out = join(dir, name);
    const r = spawnSync(tools!.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...args, out], { windowsHide: true });
    if (r.status !== 0) throw new Error(String(r.stderr));
    return { name, mimeType, data: readFileSync(out) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const clip = (name: string, seconds: number, size = "640x360") =>
  sample(name, "video/mp4", ["-f", "lavfi", "-i", `testsrc=size=${size}:rate=30:duration=${seconds}`, "-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest"]);
const tone = (seconds: number) => sample("tone.mp3", "audio/mpeg", ["-f", "lavfi", "-i", `sine=frequency=330:duration=${seconds}`, "-c:a", "libmp3lame"]);
const still = (name: string, colour: string) => sample(name, "image/png", ["-f", "lavfi", "-i", `color=c=${colour}:size=800x600`, "-frames:v", "1"]);

const step = (action: unknown, extra: Record<string, unknown> = {}): MediaStep => mediaStepSchema.parse({ kind: "media", key: "clip", from: "{{input.video}}", action, ...extra });
const ctx = { render: (t: string) => t.replace("{{input.request}}", "Spring sale") };

function probe(data: Uint8Array, ext: string): { seconds: number; width?: number; height?: number; audio: boolean } {
  const dir = mkdtempSync(join(tmpdir(), "ubyss-media-probe-"));
  try {
    const p = join(dir, `x.${ext}`);
    require("node:fs").writeFileSync(p, data);
    const r = spawnSync(tools!.ffprobe, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", p], { encoding: "utf8" });
    const j = JSON.parse(r.stdout) as { format: { duration?: string }; streams: { codec_type: string; width?: number; height?: number }[] };
    const v = j.streams.find((s) => s.codec_type === "video");
    return { seconds: Number(j.format.duration ?? 0), width: v?.width, height: v?.height, audio: j.streams.some((s) => s.codec_type === "audio") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the media step's schema", () => {
  it("checks actions and names files", () => {
    expect(mediaStepSchema.safeParse({ kind: "media", key: "x", from: "{{input.video}}", action: { do: "trim", start: 5, end: 2 } }).success).toBe(false);
    expect(mediaStepSchema.safeParse({ kind: "media", key: "x", from: "{{input.video}}", action: { do: "convert" } }).success).toBe(false);
    expect(mediaStepSchema.safeParse({ kind: "media", key: "x", action: { do: "join" } }).success).toBe(false);
    expect(step({ do: "frame" }).action).toMatchObject({ count: 1, type: "jpeg" });
    expect(mediaNames("thumb", 2, "jpeg")).toEqual(["thumb-1.jpg", "thumb-2.jpg"]);
  });
});

describe.skipIf(!tools)("the media step with ffmpeg", () => {
  let h: Harness;
  afterEach(async () => {
    await h?.close();
    h = undefined as unknown as Harness;
  });

  it("takes frames spread through a video, at a width", async () => {
    const lines: string[] = [];
    const out = await runMedia(step({ do: "frame", count: 3, width: 320 }), [clip("a.mp4", 4)], { ...ctx, onProgress: (_d, l) => lines.push(l) });
    if (typeof out === "string") throw new Error(out);
    expect(out.map((o) => o.name)).toEqual(["clip-1.jpg", "clip-2.jpg", "clip-3.jpg"]);
    expect(out.every((o) => o.mimeType === "image/jpeg" && o.width === 320 && o.height === 180)).toBe(true);
    expect(lines.at(-1)).toBe("Done");
  });

  it("trims a part, keeping the sound, and reports progress", async () => {
    const lines: string[] = [];
    const out = await runMedia(step({ do: "trim", start: 1, end: 2.5 }), [clip("a.mp4", 4)], { ...ctx, onProgress: (_d, l) => lines.push(l) });
    if (typeof out === "string") throw new Error(out);
    const p = probe(out[0]!.data, "mp4");
    expect(p.seconds).toBeGreaterThan(1.3);
    expect(p.seconds).toBeLessThan(1.8);
    expect(p.audio).toBe(true);
    expect(out[0]).toMatchObject({ name: "clip.mp4", mimeType: "video/mp4" });
  });

  it("joins videos of different sizes into the first one's size", async () => {
    const out = await runMedia(step({ do: "join" }), [clip("a.mp4", 1.5), clip("b.mp4", 1, "320x240")], ctx);
    if (typeof out === "string") throw new Error(out);
    const p = probe(out[0]!.data, "mp4");
    expect(p).toMatchObject({ width: 640, height: 360, audio: true });
    expect(p.seconds).toBeGreaterThan(2.2);
  });

  it("makes a slideshow from images over a sound, sharing its length out", async () => {
    const out = await runMedia(step({ do: "slideshow", width: 640 }), [still("one.png", "red"), still("two.png", "blue"), tone(2)], ctx);
    if (typeof out === "string") throw new Error(out);
    const p = probe(out[0]!.data, "mp4");
    expect(p).toMatchObject({ width: 640, height: 480, audio: true });
    expect(p.seconds).toBeGreaterThan(1.8);
    expect(p.seconds).toBeLessThan(2.4);
  });

  it("burns in a caption from a template, and converts to GIF and MP3", async () => {
    const cap = await runMedia(step({ do: "caption", text: "{{input.request}}: 'quotes', colons: and 50%", background: "#000000a0" }), [clip("a.mp4", 1)], ctx);
    if (typeof cap === "string") throw new Error(cap);
    expect(probe(cap[0]!.data, "mp4")).toMatchObject({ width: 640, audio: true });
    const gif = await runMedia(step({ do: "convert", format: "gif", width: 240 }), [clip("a.mp4", 1)], ctx);
    if (typeof gif === "string") throw new Error(gif);
    expect(gif[0]).toMatchObject({ name: "clip.gif", mimeType: "image/gif", width: 240 });
    const mp3 = await runMedia(step({ do: "convert", format: "mp3" }), [clip("a.mp4", 1)], ctx);
    if (typeof mp3 === "string") throw new Error(mp3);
    expect(probe(mp3[0]!.data, "mp3")).toMatchObject({ audio: true, width: undefined });
  });

  it("refuses playlists, parts past the end and frames from sound", async () => {
    const playlist: MediaIn = { name: "list.m3u8", mimeType: "text/plain", data: Buffer.from("#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n") };
    expect(await runMedia(step({ do: "convert", format: "mp4" }), [playlist], ctx)).toMatch(/list\.m3u8 (is hls|isn't a video)/);
    expect(await runMedia(step({ do: "trim", start: 9 }), [clip("a.mp4", 2)], ctx)).toMatch(/0:02 long; the trim starts after its end/);
    expect(await runMedia(step({ do: "frame" }), [tone(1)], ctx)).toMatch(/has no video/);
    expect(await runMedia(step({ do: "join" }), [clip("a.mp4", 1)], ctx)).toMatch(/at least two/);
  });

  it("stops when the task is cancelled", async () => {
    const stop = new AbortController();
    stop.abort();
    expect(await runMedia(step({ do: "convert", format: "webm" }), [clip("a.mp4", 2)], { ...ctx, signal: stop.signal })).toMatch(/cancelled/);
  });

  it("runs as a workflow step: a thumbnail from an uploaded video, kept as the step's file", async () => {
    h = await harness();
    const fields: InputField[] = [
      { key: "request", label: "Request", type: "text", required: true },
      { key: "video", label: "Video", type: "file", required: true },
    ];
    const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Media", defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
    const steps = [
      { kind: "media", key: "thumb", from: "{{input.video}}", name: "cover", action: { do: "frame", at: 1, width: 320, type: "webp" } },
      { kind: "media", key: "short", needs: ["thumb"], from: "{{input.video}}", action: { do: "trim", start: 5 } },
    ];
    const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, null, { key: "job", name: "Job", inputFields: fields, workflow: { version: 1, steps } as WorkflowDefinition });
    const video = clip("demo.mp4", 2);
    const up = await saveUpload(h.ubyss.db, { orgId: h.actor.orgId, workspaceId: ws.id }, { name: "demo.mp4", mimeType: "video/mp4", data: video.data });
    const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId: saved.taskTypes.find((t) => t.key === "job")!.id, brief: { request: "Cover", video: up.url } });
    await h.settle();
    const r = await h.ubyss.orchestrator.get(h.actor, started.id);
    const thumb = r.steps.find((s) => s.key === "thumb")!;
    expect(thumb.status).toBe("succeeded");
    expect(thumb.output).toBe("Made cover.webp, 320 × 180.");
    expect(thumb.files?.[0]).toMatchObject({ name: "cover.webp", kind: "image", mimeType: "image/webp" });
    const [row] = await h.ubyss.db.query<{ input: { from: string[]; action: string } }>(`select input from run_steps where run_id = $1 and step_key = 'thumb'`, [started.id]);
    expect(row!.input).toEqual({ from: [expect.stringMatching(/^\[file demo\.mp4, video\/mp4, \d+ bytes\]$/)], action: "a frame" });
    // A trim past the end fails at once, with the video's length, and is not retried.
    const short = r.steps.filter((s) => s.key === "short");
    expect(short).toHaveLength(1);
    expect(short[0]).toMatchObject({ status: "failed" });
    expect(short[0]!.error).toMatch(/0:02 long; the trim starts after its end/);
  });
});

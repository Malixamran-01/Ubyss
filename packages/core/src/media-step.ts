import type { MediaAction, MediaStep } from "@ubyss/contract";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * The media step (MVP item 8): one ffmpeg action on video, sound or images, in a folder of its own.
 *
 * ffmpeg runs as its own process with an argument list (never a shell), reads only the files written for it
 * (every input is probed first and must be a container on the list below, so playlists and concat lists that
 * point elsewhere are refused), may use only the file protocol, and is stopped at the step's timeout or when the
 * task is cancelled. Its progress (-progress pipe:1) is reported as a share of the expected length.
 */

export type MediaIn = { name: string; mimeType: string; data: Buffer };
export type MediaOut = { name: string; mimeType: string; data: Uint8Array; width?: number; height?: number; seconds?: number };
export type MediaCtx = {
  render: (template: string) => string;
  /** Called as ffmpeg works: done from 0 to 1, and a short line for the task. */
  onProgress?: (done: number, line: string) => void;
  signal?: AbortSignal;
};

/** The most one made file may be: the same as any step's file. */
export const MAX_MEDIA_OUT_BYTES = 50 * 1024 * 1024;
/** The most all of a step's inputs may come to. */
export const MAX_MEDIA_IN_BYTES = 200 * 1024 * 1024;
/** At most this many inputs (a join or a slideshow). */
export const MAX_MEDIA_INPUTS = 50;

/** Containers ffmpeg may open: video, sound and still images. Not playlists, concat lists or anything that names other files. */
const SAFE_FORMATS = new Set([
  "mov", "mp4", "m4a", "3gp", "3g2", "mj2", "matroska", "webm", "mp3", "wav", "ogg", "flac", "aac", "avi",
  "png_pipe", "jpeg_pipe", "webp_pipe", "gif", "gif_pipe", "bmp_pipe", "tiff_pipe",
]);

type Tools = { ffmpeg: string; ffprobe: string };
let found: Tools | null | undefined;

/** ffmpeg and ffprobe: UBYSS_FFMPEG and UBYSS_FFPROBE, or the ones on the PATH. Null when there are none. */
export function findFfmpeg(): Tools | null {
  if (found !== undefined) return found;
  const ffmpeg = process.env.UBYSS_FFMPEG || "ffmpeg";
  const ffprobe = process.env.UBYSS_FFPROBE || (process.env.UBYSS_FFMPEG ? process.env.UBYSS_FFMPEG.replace(/ffmpeg(\.exe)?$/i, "ffprobe$1") : "ffprobe");
  const works = (bin: string) => spawnSync(bin, ["-version"], { stdio: "ignore", timeout: 10_000, windowsHide: true }).status === 0;
  found = works(ffmpeg) && works(ffprobe) ? { ffmpeg, ffprobe } : null;
  return found;
}

const MIME: Record<string, string> = {
  mp4: "video/mp4", webm: "video/webm", gif: "image/gif", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg",
  jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
};
const EXT: Record<string, string> = { jpeg: "jpg" };
const AUDIO_ONLY = new Set(["mp3", "m4a", "wav", "ogg"]);

type Probe = { format: string; seconds: number; video?: { width: number; height: number }; audio: boolean; still: boolean };

function run(bin: string, args: string[], opts: { signal?: AbortSignal; timeoutMs: number; cwd?: string; onStdout?: (chunk: string) => void }): Promise<{ code: number | null; stdout: string; stderr: string; why?: "timeout" | "cancelled" }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, ...(opts.cwd ? { cwd: opts.cwd } : {}) });
    let stdout = "";
    let stderr = "";
    let why: "timeout" | "cancelled" | undefined;
    const stop = (w: "timeout" | "cancelled") => {
      why = w;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop("timeout"), opts.timeoutMs);
    const onAbort = () => stop("cancelled");
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.setEncoding("utf8").on("data", (c: string) => {
      if (opts.onStdout) opts.onStdout(c);
      else if (stdout.length < 1_000_000) stdout += c;
    });
    child.stderr.setEncoding("utf8").on("data", (c: string) => {
      if (stderr.length < 20_000) stderr += c;
    });
    const done = (code: number | null) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderr, ...(why ? { why } : {}) });
    };
    child.on("error", () => done(-1));
    child.on("close", done);
  });
}

/** Reads a file's streams. An input must be a container on the list; `own` is for what ffmpeg just made here. */
async function probe(tools: Tools, path: string, signal?: AbortSignal, own = false): Promise<Probe | string> {
  const r = await run(tools.ffprobe, ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", path], { signal, timeoutMs: 30_000 });
  if (r.code !== 0) return "isn't a video, sound or image ffmpeg can read";
  try {
    const j = JSON.parse(r.stdout) as {
      format?: { format_name?: string; duration?: string };
      streams?: { codec_type?: string; width?: number; height?: number; duration?: string; disposition?: { attached_pic?: number } }[];
    };
    const names = (j.format?.format_name ?? "").split(",");
    const format = names.find((n) => SAFE_FORMATS.has(n)) ?? (own ? names[0] : undefined);
    if (!format) return `is ${j.format?.format_name || "an unknown format"}, which this step doesn't open`;
    const v = j.streams?.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
    const still = /_pipe$|^image2$/.test(format) || (format === "gif" && !Number(j.format?.duration));
    const seconds = Number(j.format?.duration ?? v?.duration ?? 0) || 0;
    return {
      format,
      seconds,
      ...(v?.width && v.height ? { video: { width: v.width, height: v.height } } : {}),
      audio: !!j.streams?.some((s) => s.codec_type === "audio"),
      still,
    };
  } catch {
    return "isn't a video, sound or image ffmpeg can read";
  }
}

/** A sans-serif font for captions: UBYSS_FONT, DejaVu Sans (the Docker image), or the system's Arial. */
function findFont(): string | null {
  const candidates = [
    process.env.UBYSS_FONT,
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/TTF/DejaVuSans.ttf",
    "C:/Windows/Fonts/arial.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/Library/Fonts/Arial.ttf",
  ];
  return candidates.find((c): c is string => !!c && existsSync(c)) ?? null;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Encoder settings for a format. */
function encode(format: string, hasAudio: boolean, mute = false): string[] {
  const a = mute || !hasAudio ? ["-an"] : [];
  switch (format) {
    case "mp4":
      return ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-movflags", "+faststart", ...(a.length ? a : ["-c:a", "aac", "-b:a", "160k"])];
    case "webm":
      return ["-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1", "-crf", "32", "-b:v", "0", ...(a.length ? a : ["-c:a", "libopus", "-b:a", "128k"])];
    case "gif":
      return ["-an", "-loop", "0"];
    case "mp3":
      return ["-vn", "-c:a", "libmp3lame", "-q:a", "2"];
    case "m4a":
      return ["-vn", "-c:a", "aac", "-b:a", "192k"];
    case "wav":
      return ["-vn", "-c:a", "pcm_s16le"];
    case "ogg":
      return ["-vn", "-c:a", "libopus", "-b:a", "128k"];
    default:
      return [];
  }
}

/** The GIF palette filter, appended to a video filter chain. */
const gifChain = (chain: string) => `${chain ? `${chain},` : ""}split[g1][g2];[g1]palettegen=stats_mode=diff[p];[g2][p]paletteuse=dither=bayer:bayer_scale=4`;

function formatOf(p: Probe, wanted: string | undefined): string {
  if (wanted) return wanted;
  if (!p.video) return p.format === "mp3" ? "mp3" : p.format === "wav" ? "wav" : p.format === "ogg" ? "ogg" : "m4a";
  return p.format === "matroska" || p.format === "webm" ? "webm" : "mp4";
}

/** File names for what a step made: the base, numbered when there are several. */
export function mediaNames(base: string, count: number, type: string): string[] {
  const clean = base.replace(/[\\/:*?"<>|]+/g, "-").trim().slice(0, 100) || "media";
  const ext = EXT[type] ?? type;
  return count === 1 ? [`${clean}.${ext}`] : Array.from({ length: count }, (_, i) => `${clean}-${i + 1}.${ext}`);
}

export const mediaMime = (type: string) => MIME[type] ?? "application/octet-stream";

/** What a step's action is, in a few words, for its output. */
export function describeMedia(a: MediaAction): string {
  switch (a.do) {
    case "frame":
      return a.count > 1 ? `${a.count} frames` : "a frame";
    case "trim":
      return `a trim from ${clock(a.start)}${a.end !== undefined ? ` to ${clock(a.end)}` : ""}`;
    case "join":
      return "a join";
    case "slideshow":
      return "a slideshow";
    case "caption":
      return "a caption";
    case "convert":
      return `a ${a.format.toUpperCase()}`;
  }
}

/**
 * Does the step's action on its inputs. Gives the files made, or a reason it could not, in words for the task.
 */
export async function runMedia(step: MediaStep, inputs: MediaIn[], ctx: MediaCtx): Promise<MediaOut[] | string> {
  const tools = findFfmpeg();
  if (!tools) return "ffmpeg isn't installed on this server, so media steps can't run. Install it, or set UBYSS_FFMPEG to where it is.";
  if (ctx.signal?.aborted) return "Stopped: the task was cancelled.";
  if (!inputs.length) return "It was given no files.";
  if (inputs.length > MAX_MEDIA_INPUTS) return `It was given ${inputs.length} files; it takes at most ${MAX_MEDIA_INPUTS}.`;
  const total = inputs.reduce((n, f) => n + f.data.byteLength, 0);
  if (total > MAX_MEDIA_IN_BYTES) return `Its files come to ${Math.round(total / 1024 / 1024)} MB; it takes at most ${MAX_MEDIA_IN_BYTES / 1024 / 1024} MB.`;

  const dir = join(tmpdir(), `ubyss-media-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const deadline = Date.now() + step.timeoutSec * 1000;
  try {
    const paths: string[] = [];
    const probes: Probe[] = [];
    for (const [i, f] of inputs.entries()) {
      // Stills keep their extension: ffmpeg's single-image reader picks the decoder by it.
      const path = join(dir, `in-${i}.${STILL_EXT[f.mimeType] ?? "bin"}`);
      await writeFile(path, f.data);
      const p = await probe(tools, path, ctx.signal);
      if (typeof p === "string") return `${f.name} ${p}.`;
      paths.push(path);
      probes.push(p);
    }
    const plan = planArgs(step.action, paths, probes, inputs, dir, ctx.render);
    if (typeof plan === "string") return plan;
    if (plan.textFile) {
      await writeFile(join(dir, plan.textFile.name), plan.textFile.text, "utf8");
      // A font file beside the text, so captions draw the same with or without fontconfig.
      const font = findFont();
      if (font) await copyFile(font, join(dir, "font.ttf"));
      plan.args = plan.args.map((a) => (font ? a.replace(":font=Sans:", ":fontfile=font.ttf:") : a));
    }

    const progress = new ProgressReader(plan.seconds, ctx.onProgress);
    const args = ["-hide_banner", "-nostdin", "-y", "-loglevel", "error", "-progress", "pipe:1", "-nostats", ...plan.args];
    const r = await run(tools.ffmpeg, args, { signal: ctx.signal, cwd: dir, timeoutMs: Math.max(1_000, deadline - Date.now()), onStdout: (c) => progress.feed(c) });
    if (r.why === "cancelled") return "Stopped: the task was cancelled.";
    if (r.why === "timeout") return `It took longer than its ${step.timeoutSec} s limit. Raise the limit, or give it a shorter file.`;
    if (r.code !== 0) return `ffmpeg couldn't do it: ${lastLines(r.stderr) || `it stopped with code ${r.code}`}`;

    const made: MediaOut[] = [];
    const names = mediaNames(step.name ? ctx.render(step.name) : step.key, plan.outputs.length, plan.type);
    for (const [i, out] of plan.outputs.entries()) {
      const size = await stat(out).then((s) => s.size).catch(() => -1);
      if (size <= 0) return "ffmpeg made nothing. The file may have no video or sound in the part asked for.";
      if (size > MAX_MEDIA_OUT_BYTES) return `What it made comes to ${Math.round(size / 1024 / 1024)} MB; a step may keep at most ${MAX_MEDIA_OUT_BYTES / 1024 / 1024} MB. Trim it, make it smaller or use a lighter format.`;
      const data = await readFile(out);
      const p = await probe(tools, out, undefined, true);
      made.push({
        name: names[i]!,
        mimeType: mediaMime(plan.type),
        data: new Uint8Array(data),
        ...(typeof p !== "string" && p.video ? { width: p.video.width, height: p.video.height } : {}),
        ...(typeof p !== "string" && p.seconds && !p.still ? { seconds: Math.round(p.seconds * 10) / 10 } : {}),
      });
    }
    ctx.onProgress?.(1, "Done");
    return made;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function lastLines(stderr: string): string {
  return stderr.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(" ").replace(/\s+/g, " ").slice(0, 300);
}

/** Reads ffmpeg's -progress lines and reports a share of the expected length, at most every half second. */
class ProgressReader {
  private buf = "";
  private last = 0;
  constructor(
    private seconds: number,
    private report?: (done: number, line: string) => void,
  ) {}
  feed(chunk: string) {
    if (!this.report) return;
    this.buf += chunk;
    const lines = this.buf.split("\n");
    this.buf = lines.pop() ?? "";
    for (const l of lines) {
      const m = /^out_time_(?:us|ms)=(\d+)/.exec(l.trim());
      if (!m || !this.seconds) continue;
      const at = Number(m[1]) / 1e6;
      if (Date.now() - this.last < 500) continue;
      this.last = Date.now();
      const done = Math.max(0, Math.min(0.99, at / this.seconds));
      this.report(done, `${Math.round(done * 100)}% · ${clock(at)} of ${clock(this.seconds)}`);
    }
  }
}

type Plan = { args: string[]; outputs: string[]; type: string; seconds: number; textFile?: { name: string; text: string } };

const STILL_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/bmp": "bmp", "image/tiff": "tif" };

/** The ffmpeg arguments for one action. Every input is opened with its probed format and the file protocol only. */
function planArgs(a: MediaAction, paths: string[], probes: Probe[], inputs: MediaIn[], dir: string, render: (t: string) => string): Plan | string {
  // A still is read by the single-image reader (no patterns), so it can be held on screen with -loop.
  const open = (i: number, extra: string[] = []) =>
    probes[i]!.still
      ? [...extra, "-protocol_whitelist", "file", "-f", "image2", "-pattern_type", "none", "-i", paths[i]!]
      : [...extra, "-protocol_whitelist", "file", "-f", probes[i]!.format, "-i", paths[i]!];
  const first = probes[0]!;
  const name0 = inputs[0]!.name;
  const out = (type: string, n = 0) => join(dir, `out-${n}.${EXT[type] ?? type}`);
  const needVideo = () => (!first.video || first.still ? `${name0} has no video, so ${a.do === "frame" ? "there is no frame to take" : "there is nothing to put text on"}.` : null);

  switch (a.do) {
    case "frame": {
      const no = needVideo();
      if (no) return no;
      const scale = a.width ? [`scale=${even(a.width)}:-2`] : [];
      const times = a.count === 1 ? [a.at ?? first.seconds / 2] : Array.from({ length: a.count }, (_, i) => ((i + 0.5) * first.seconds) / a.count);
      if (first.seconds && times.some((t) => t > first.seconds)) return `${name0} is ${clock(first.seconds)} long; ${clock(Math.max(...times))} is past its end.`;
      // One input per frame, each sought fast to its time.
      const args: string[] = [];
      for (const t of times) args.push(...open(0, ["-ss", t.toFixed(3)]));
      const outputs = times.map((_, i) => out(a.type, i));
      times.forEach((_, i) => args.push("-map", `${i}:v:0`, "-frames:v", "1", ...(scale.length ? ["-vf", scale[0]!] : []), ...(a.type === "jpeg" ? ["-q:v", "3"] : []), outputs[i]!));
      return { args, outputs, type: a.type, seconds: 0 };
    }
    case "trim": {
      if (first.seconds && a.start >= first.seconds) return `${name0} is ${clock(first.seconds)} long; the trim starts after its end.`;
      const end = a.end !== undefined && first.seconds ? Math.min(a.end, first.seconds) : (a.end ?? first.seconds);
      const type = formatOf(first, a.format);
      if (!AUDIO_ONLY.has(type) && (!first.video || first.still)) return `${name0} has no video; trim it to ${formatOf(first, undefined).toUpperCase()} or another sound format.`;
      const length = Math.max(0, (end || 0) - a.start);
      const vf = type === "gif" ? ["-filter_complex", `[0:v:0]${gifChain("fps=12,scale=480:-1:flags=lanczos")}`] : [];
      return {
        args: [...open(0, ["-ss", a.start.toFixed(3)]), ...(a.end !== undefined ? ["-t", length.toFixed(3)] : []), ...vf, ...encode(type, first.audio), out(type)],
        outputs: [out(type)],
        type,
        seconds: length,
      };
    }
    case "join": {
      if (paths.length < 2) return "A join needs at least two files.";
      const type = formatOf(first, a.format);
      const video = !AUDIO_ONLY.has(type);
      if (video && probes.some((p) => !p.video || p.still)) return `A video join needs videos; ${inputs[probes.findIndex((p) => !p.video || p.still)]!.name} has none. Join sounds as MP3, M4A, WAV or OGG.`;
      const args: string[] = [];
      paths.forEach((_, i) => args.push(...open(i)));
      const parts: string[] = [];
      const labels: string[] = [];
      const anyAudio = probes.some((p) => p.audio);
      if (video) {
        const w = even(first.video!.width);
        const h = even(first.video!.height);
        probes.forEach((p, i) => {
          parts.push(`[${i}:v:0]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v${i}]`);
          if (anyAudio) parts.push(p.audio ? `[${i}:a:0]aresample=48000,aformat=channel_layouts=stereo[a${i}]` : `anullsrc=r=48000:cl=stereo,atrim=duration=${p.seconds || 1}[a${i}]`);
          labels.push(`[v${i}]${anyAudio ? `[a${i}]` : ""}`);
        });
        parts.push(`${labels.join("")}concat=n=${paths.length}:v=1:a=${anyAudio ? 1 : 0}${type === "gif" ? "[cv]" : `[v]${anyAudio ? "[a]" : ""}`}`);
        if (type === "gif") parts.push(`[cv]${gifChain("fps=12,scale=480:-1:flags=lanczos")}[v]`);
      } else {
        if (probes.some((p) => !p.audio)) return `${inputs[probes.findIndex((p) => !p.audio)]!.name} has no sound to join.`;
        probes.forEach((_, i) => parts.push(`[${i}:a:0]aresample=48000,aformat=channel_layouts=stereo[a${i}]`));
        parts.push(`${probes.map((_, i) => `[a${i}]`).join("")}concat=n=${paths.length}:v=0:a=1[a]`);
      }
      const maps = video ? ["-map", "[v]", ...(anyAudio && type !== "gif" ? ["-map", "[a]"] : [])] : ["-map", "[a]"];
      return {
        args: [...args, "-filter_complex", parts.join(";"), ...maps, ...encode(type, anyAudio), out(type)],
        outputs: [out(type)],
        type,
        seconds: probes.reduce((n, p) => n + p.seconds, 0),
      };
    }
    case "slideshow": {
      const images = probes.map((p, i) => ({ p, i })).filter(({ p }) => p.still);
      const sound = probes.map((p, i) => ({ p, i })).find(({ p }) => !p.still && p.audio);
      if (!images.length) return "A slideshow needs at least one image.";
      if (images.length + (sound ? 1 : 0) < probes.length) return "A slideshow takes images and at most one sound; it was also given a video. Join videos instead.";
      const each = a.seconds ?? (sound && sound.p.seconds ? sound.p.seconds / images.length : 3);
      const total = each * images.length;
      const w = even(a.width ?? Math.min(1920, images[0]!.p.video?.width ?? 1280));
      const h = even(a.height ?? (a.width ? (w * (images[0]!.p.video?.height ?? 720)) / (images[0]!.p.video?.width ?? 1280) : Math.min(1080, images[0]!.p.video?.height ?? 720)));
      const args: string[] = [];
      images.forEach(({ i }) => args.push(...open(i, ["-loop", "1", "-framerate", "30", "-t", each.toFixed(3)])));
      if (sound) args.push(...open(sound.i));
      const parts = images.map((_, k) => `[${k}:v:0]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30,format=yuv420p[v${k}]`);
      parts.push(`${images.map((_, k) => `[v${k}]`).join("")}concat=n=${images.length}:v=1:a=0${a.format === "gif" ? "[cv]" : "[v]"}`);
      if (a.format === "gif") parts.push(`[cv]${gifChain(`fps=12,scale=${Math.min(w, 640)}:-1:flags=lanczos`)}[v]`);
      const withSound = !!sound && a.format !== "gif";
      return {
        args: [...args, "-filter_complex", parts.join(";"), "-map", "[v]", ...(withSound ? ["-map", `${images.length}:a:0`, "-t", total.toFixed(3)] : []), ...encode(a.format, withSound), out(a.format)],
        outputs: [out(a.format)],
        type: a.format,
        seconds: total,
      };
    }
    case "caption": {
      const no = needVideo();
      if (no) return no;
      const text = render(a.text).trim();
      if (!text) return "The caption is empty once its template is filled in.";
      const type = formatOf(first, a.format);
      if (AUDIO_ONLY.has(type)) return "A caption needs a video format: MP4, WebM or GIF.";
      // The text goes in a file beside ffmpeg (it runs in the step's folder), so nothing in it needs escaping.
      const y = a.position === "top" ? "h*0.06" : a.position === "middle" ? "(h-text_h)/2" : "h-text_h-h*0.06";
      const colour = (c: string) => (c === "transparent" ? "black@0" : c.length === 9 ? `${c.slice(0, 7)}@${(parseInt(c.slice(7), 16) / 255).toFixed(2)}` : c.length === 4 ? `#${[...c.slice(1)].map((x) => x + x).join("")}` : c);
      const when = a.from !== undefined || a.until !== undefined ? `:enable='between(t,${a.from ?? 0},${a.until ?? 1e9})'` : "";
      const draw =
        `drawtext=textfile=caption.txt:expansion=none:font=Sans:fontsize=${a.size}:fontcolor=${colour(a.colour)}` +
        `:x=(w-text_w)/2:y=${y}:line_spacing=${Math.round(a.size * 0.25)}` +
        (a.background ? `:box=1:boxcolor=${colour(a.background)}:boxborderw=${Math.round(a.size * 0.4)}` : `:shadowcolor=black@0.6:shadowx=2:shadowy=2`) +
        when;
      const chain = type === "gif" ? gifChain(`${draw},fps=12,scale=480:-1:flags=lanczos`) : draw;
      return {
        args: [...open(0), "-filter_complex", `[0:v:0]${chain}[v]`, "-map", "[v]", ...(first.audio && type !== "gif" ? ["-map", "0:a:0"] : []), ...encode(type, first.audio), out(type)],
        outputs: [out(type)],
        type,
        seconds: first.seconds,
        textFile: { name: "caption.txt", text },
      };
    }
    case "convert": {
      const type = a.format;
      const audioOut = AUDIO_ONLY.has(type);
      if (audioOut && !first.audio) return `${name0} has no sound to save as ${type.toUpperCase()}.`;
      if (!audioOut && (!first.video || first.still)) return `${name0} has no video to save as ${type.toUpperCase()}.`;
      const filters = [...(a.fps ? [`fps=${a.fps}`] : type === "gif" ? ["fps=12"] : []), ...(a.width ? [`scale=${even(a.width)}:-2:flags=lanczos`] : type === "gif" ? ["scale=480:-1:flags=lanczos"] : [])];
      const vf = audioOut ? [] : type === "gif" ? ["-filter_complex", `[0:v:0]${gifChain(filters.join(","))}`] : filters.length ? ["-vf", filters.join(",")] : [];
      return {
        args: [...open(0), ...vf, ...encode(type, first.audio, a.mute), out(type)],
        outputs: [out(type)],
        type,
        seconds: first.seconds,
      };
    }
  }
}

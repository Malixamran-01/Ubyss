import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, normalize, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { LocalSpeechDto } from "@ubyss/contract";

interface SpeechFile {
  sha256: string;
  bytes: number;
}
export interface SpeechManifest {
  id: string;
  name: string;
  source: string;
  revision: string;
  files: Record<string, SpeechFile>;
}

/** Whisper Small, pinned to one revision and checked by hash: the only on-device speech model. */
export const WHISPER: SpeechManifest = JSON.parse(readFileSync(new URL("../speech-model.json", import.meta.url), "utf8"));

const MARKER = "installed.json";

async function sha256Of(path: string): Promise<string | null> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  } catch {
    return null;
  }
  return hash.digest("hex");
}

/**
 * On-device speech that an owner downloads from Settings, never part of a build or an image. The server
 * fetches the pinned files into its data folder (`<data>/speech/whisper-small`), checks every hash, and
 * serves them under /speech/ for the browser's dictation worker. A copy fetched for development into the
 * web app's public folder (npm run speech:download) is served too, as "bundled".
 */
export class LocalSpeech {
  /** Where downloads go: `<data>/speech`. */
  readonly root: string;
  private job: { done: number; abort: AbortController; started: string } | null = null;
  private error: string | null = null;

  constructor(
    dataDir: string,
    /** Other folders holding a `speech/` copy, looked in after the data folder (the web build, public/). */
    private readonly fallbacks: string[] = [],
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly manifest: SpeechManifest = WHISPER,
  ) {
    this.root = join(dataDir, "speech");
  }

  private get modelDir() {
    return join(this.root, this.manifest.id);
  }

  get sizeBytes() {
    return Object.values(this.manifest.files).reduce((n, f) => n + f.bytes, 0);
  }

  private installedHere(): boolean {
    try {
      const marker = JSON.parse(readFileSync(join(this.modelDir, MARKER), "utf8")) as { revision?: string };
      return marker.revision === this.manifest.revision;
    } catch {
      return false;
    }
  }

  private bundled(): boolean {
    return this.fallbacks.some((dir) =>
      Object.keys(this.manifest.files).every((name) => existsSync(join(dir, "speech", this.manifest.id, name))),
    );
  }

  status(): LocalSpeechDto {
    const here = this.installedHere();
    return {
      model: this.manifest.name,
      sizeBytes: this.sizeBytes,
      installed: here ? "downloaded" : this.bundled() ? "bundled" : null,
      downloading: this.job ? { doneBytes: this.job.done, totalBytes: this.sizeBytes, startedAt: this.job.started } : null,
      error: this.job ? null : this.error,
    };
  }

  /** Start the download in the background; a second call while one runs changes nothing. */
  install(): LocalSpeechDto {
    if (!this.job && !this.installedHere()) {
      const job = { done: 0, abort: new AbortController(), started: new Date().toISOString() };
      this.job = job;
      this.error = null;
      void this.download(job).then(
        () => {
          if (this.job === job) this.job = null;
        },
        (err: unknown) => {
          if (this.job !== job) return;
          this.job = null;
          this.error = job.abort.signal.aborted ? null : err instanceof Error ? err.message : String(err);
        },
      );
    }
    return this.status();
  }

  /** Stop a download and delete the downloaded copy. A bundled copy (development) is left alone. */
  async remove(): Promise<LocalSpeechDto> {
    const job = this.job;
    this.job = null;
    job?.abort.abort();
    this.error = null;
    await rm(this.modelDir, { recursive: true, force: true });
    return this.status();
  }

  /** Wait for the running download (tests). */
  async settled(): Promise<void> {
    while (this.job) await new Promise((r) => setTimeout(r, 10));
  }

  private async download(job: { done: number; abort: AbortController }) {
    const dir = this.modelDir;
    await rm(join(dir, MARKER), { force: true });
    for (const [name, file] of Object.entries(this.manifest.files)) {
      const dest = join(dir, ...name.split("/"));
      await mkdir(dirname(dest), { recursive: true });
      // A file already here and right (an earlier, stopped download) is kept.
      if (existsSync(dest) && statSync(dest).size === file.bytes && (await sha256Of(dest)) === file.sha256) {
        job.done += file.bytes;
        continue;
      }
      const tmp = `${dest}.${process.pid}.part`;
      try {
        const res = await this.fetchImpl(`${this.manifest.source}${this.manifest.revision}/${name}`, { signal: job.abort.signal });
        if (!res.ok || !res.body) throw new Error(`Hugging Face answered ${res.status} for ${name}. Try again later`);
        const count = new Transform({
          transform(chunk: Buffer, _enc, done) {
            job.done += chunk.length;
            done(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(res.body as never), count, createWriteStream(tmp), { signal: job.abort.signal });
        if ((await sha256Of(tmp)) !== file.sha256) throw new Error(`${name} did not match its pinned hash, so it was not kept. Try again`);
        await rename(tmp, dest);
      } finally {
        await rm(tmp, { force: true });
      }
    }
    await writeFile(join(dir, MARKER), JSON.stringify({ revision: this.manifest.revision, at: new Date().toISOString() }));
  }

  /** The file to serve for a path under /speech/, or null: the data folder first, then the fallbacks. */
  resolveFile(rel: string): string | null {
    const clean = normalize(rel).replace(/^([/\\])+/, "");
    if (clean.startsWith("..") || clean.includes(`${sep}..`)) return null;
    // Only the pinned files, never a .part or the marker.
    const name = clean.split(sep).join("/");
    if (!name.startsWith(`${this.manifest.id}/`) || !this.manifest.files[name.slice(this.manifest.id.length + 1)]) return null;
    const roots = [...(this.installedHere() ? [this.root] : []), ...this.fallbacks.map((d) => join(d, "speech"))];
    for (const base of roots) {
      const path = resolve(base, clean);
      if (path.startsWith(resolve(base) + sep) && existsSync(path)) return path;
    }
    return null;
  }

  /** Read a whole small file (tests). */
  async read(rel: string) {
    const path = this.resolveFile(rel);
    return path ? readFile(path) : null;
  }
}

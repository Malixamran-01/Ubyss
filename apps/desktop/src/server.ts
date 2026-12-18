import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { join } from "node:path";

/** Where the Ubyss this window shows is, and whether this app started it. */
export type ServerState =
  | { kind: "starting"; url: string }
  | { kind: "ready"; url: string; own: boolean }
  | { kind: "unreachable"; url: string; detail: string };

export const LOCAL_URL = "http://localhost:8787";

/** True when a Ubyss answers its health check at this address. */
export async function healthy(url: string, timeoutMs = 2_000): Promise<boolean> {
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/v1/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    const body = (await res.json()) as { ok?: boolean };
    return body.ok === true;
  } catch {
    return false;
  }
}

/**
 * Ubyss on this computer. If one already answers on port 8787 (Docker, or `npm start` in a terminal), the
 * tray uses it and leaves it alone. Otherwise it starts the server from this copy of the project, with the
 * same data folder `npm start` uses, and stops it on quit.
 */
export class LocalServer {
  private child: ChildProcess | null = null;

  constructor(
    private readonly repoRoot: string,
    private readonly logFile: string,
    /** Node to run the server with; Electron's own (as plain Node) when there is no `node` on the PATH. */
    private readonly electronNode: string,
  ) {}

  /** This copy of Ubyss can run a server: the project is here and its web app is built. */
  get available(): boolean {
    return existsSync(join(this.repoRoot, "apps/server/src/main.ts")) && existsSync(join(this.repoRoot, "apps/web/dist/index.html"));
  }

  get running(): boolean {
    return !!this.child && this.child.exitCode === null;
  }

  async ensure(onState: (s: ServerState) => void): Promise<void> {
    if (await healthy(LOCAL_URL)) return onState({ kind: "ready", url: LOCAL_URL, own: this.running });
    if (!this.available) {
      return onState({ kind: "unreachable", url: LOCAL_URL, detail: "Nothing answers on this computer, and this copy of Ubyss has no server to start. Choose a server" });
    }
    onState({ kind: "starting", url: LOCAL_URL });
    if (!this.running) this.start(true);
    const until = Date.now() + 120_000;
    while (Date.now() < until) {
      if (await healthy(LOCAL_URL)) return onState({ kind: "ready", url: LOCAL_URL, own: true });
      if (!this.running) break;
      await new Promise((r) => setTimeout(r, 750));
    }
    onState({ kind: "unreachable", url: LOCAL_URL, detail: `Ubyss did not start. Its log is in ${this.logFile}` });
  }

  private start(systemNode: boolean) {
    const log = createWriteStream(this.logFile, { flags: "a" });
    log.write(`\n--- ${new Date().toISOString()} starting Ubyss\n`);
    const args = ["--import", "tsx", "apps/server/src/main.ts"];
    const child = spawn(systemNode ? "node" : this.electronNode, args, {
      cwd: this.repoRoot,
      env: { ...process.env, ...(systemNode ? {} : { ELECTRON_RUN_AS_NODE: "1" }) },
      // The IPC channel carries "shutdown", so the database closes cleanly on Windows too.
      stdio: ["ignore", "pipe", "pipe", "ipc"],
      windowsHide: true,
    });
    child.stdout?.pipe(log, { end: false });
    child.stderr?.pipe(log, { end: false });
    // No `node` on this computer: run the server with Electron's own Node instead.
    child.once("error", (err: NodeJS.ErrnoException) => {
      if (systemNode && err.code === "ENOENT") this.start(false);
      else log.write(`Could not start: ${err.message}\n`);
    });
    child.once("exit", (code) => log.write(`--- Ubyss stopped (${code ?? "signal"})\n`));
    this.child = child;
  }

  /** Stop the server this app started; one it found running is left alone. */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve();
      }, 8_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      if (child.connected) child.send("shutdown");
      else child.kill("SIGTERM");
    });
    this.child = null;
  }
}

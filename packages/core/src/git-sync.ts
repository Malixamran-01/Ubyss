import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import type { GitChangeDto, GitSettingsDto, GitStatusDto, TaskTypeFile, WorkspaceDetailDto } from "@ubyss/contract";
import { iso, json, type Db } from "@ubyss/db";
import { z } from "zod";
import { audit } from "./connections";
import { conflict, invalid, UbyssError, type Actor } from "./errors";
import { Lease } from "./production";
import { randomUUID } from "node:crypto";
import type { SecretVault } from "./secrets";
import type { Workspaces } from "./workspaces";

/**
 * Git environments (MVP item 48). An organisation's workspaces and task types are kept in a Git repository as files,
 * one folder per workspace. A development instance pushes; production pulls, and can be set read-only so its task
 * types change only through Git. Which side changed is told by each file's hash as last pushed or pulled, so a pull
 * or push touches only real changes and refuses to overwrite both-sided edits unless forced. Secrets, connections
 * and node choices are never written: a pulled workspace keeps the connections its roles already use.
 *
 * It runs the git command over HTTPS with a token, which works with GitHub, GitLab, Bitbucket, Gitea and Azure DevOps.
 * The token reaches git through its environment, never its command line.
 */

const ROOT = "workspaces";
const TIMEOUT_MS = 60_000;

export const gitSettingsSchema = z.object({
  repoUrl: z.string().trim().max(500).nullable().optional(),
  branch: z.string().trim().regex(/^[A-Za-z0-9._/-]{1,100}$/, "Letters, digits, dots, dashes and slashes").optional(),
  authorName: z.string().trim().min(1).max(100).optional(),
  authorEmail: z.string().trim().regex(/^[^@\s]+@[^@\s]+$/, "An email address").max(200).optional(),
  username: z.string().trim().max(100).nullable().optional(),
  token: z.string().max(4000).optional(),
  readOnly: z.boolean().optional(),
});

interface Row {
  org_id: string;
  repo_url: string | null;
  branch: string;
  author_name: string;
  author_email: string;
  username: string | null;
  secret_id: string | null;
  read_only: boolean;
  last_push_at: Date | null;
  last_pull_at: Date | null;
  last_commit: string | null;
  /** Each file as last pushed or pulled: its hash here (l) and in Git (r). They differ when saving tidied it. */
  synced: Record<string, Synced>;
}
type Synced = { l: string; r: string };

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "workspace";
const pretty = (o: unknown) => `${JSON.stringify(o, null, 2)}\n`;

/** What a workspace folder's workspace.json holds. */
interface WorkspaceFile {
  ubyss: "workspace@1";
  name: string;
  description: string;
  budget: { taskUsd: number; monthUsd: number };
  roles: { key: string; name: string; description: string; instructions: string; port: string; effort?: string }[];
}

type Files = Map<string, string>;

/** A task type file with its key set from its file name. */
const keyed = (f: TaskTypeFile, path: string): TaskTypeFile => ({ ...f, taskType: { ...f.taskType, key: path.split("/").at(-1)!.replace(/\.json$/, "") } });

export class GitSync {
  private available: Promise<string | null> | null = null;

  constructor(
    private readonly db: Db,
    private readonly vault: SecretVault,
    private readonly workspaces: Workspaces,
    private readonly opts: { dir: string; allowFileRemotes?: boolean },
  ) {}

  /** Null when git runs here; otherwise why it doesn't. */
  private gitMissing(): Promise<string | null> {
    this.available ??= new Promise((resolve) =>
      execFile("git", ["--version"], { timeout: 10_000 }, (err) => resolve(err ? "This server has no git command. Install git to use Git environments." : null)),
    );
    return this.available;
  }

  private async row(orgId: string): Promise<Row> {
    const [r] = await this.db.query<Row>(`select * from org_git where org_id = $1`, [orgId]);
    return r ?? { org_id: orgId, repo_url: null, branch: "main", author_name: "Ubyss", author_email: "ubyss@localhost", username: null, secret_id: null, read_only: false, last_push_at: null, last_pull_at: null, last_commit: null, synced: {} };
  }

  async settings(actor: Actor): Promise<GitSettingsDto> {
    const r = await this.row(actor.orgId);
    return {
      repoUrl: r.repo_url,
      branch: r.branch,
      authorName: r.author_name,
      authorEmail: r.author_email,
      hasToken: !!r.secret_id,
      readOnly: r.read_only,
      lastPushAt: iso(r.last_push_at),
      lastPullAt: iso(r.last_pull_at),
      lastCommit: r.last_commit,
      unavailable: await this.gitMissing(),
    };
  }

  async setSettings(actor: Actor, input: z.input<typeof gitSettingsSchema>): Promise<GitSettingsDto> {
    const p = gitSettingsSchema.parse(input);
    if (p.repoUrl) {
      let u: URL;
      try {
        u = new URL(p.repoUrl);
      } catch {
        throw invalid(["The repository address must be an https address, such as https://github.com/acme/ubyss-config.git."]);
      }
      // https only: the token travels with every request, so never in the clear.
      if (!(u.protocol === "https:" || (this.opts.allowFileRemotes && u.protocol === "file:"))) throw invalid(["The repository address must be an https address."]);
      if (u.username || u.password) throw invalid(["Leave the user name and token out of the address: give the token below."]);
    }
    const cur = await this.row(actor.orgId);
    await this.db.tx(async (q) => {
      let secretId = cur.secret_id;
      if (p.token !== undefined) {
        if (p.token.trim()) {
          if (secretId) await this.vault.replace(q, secretId, { token: p.token.trim() });
          else secretId = await this.vault.store(q, actor.orgId, { token: p.token.trim() });
        } else secretId = null;
      }
      const repoChanged = p.repoUrl !== undefined && p.repoUrl !== cur.repo_url;
      const branchChanged = p.branch !== undefined && p.branch !== cur.branch;
      await q.query(
        `insert into org_git (org_id, repo_url, branch, author_name, author_email, username, secret_id, read_only, synced)
         values ($1, $2, $3, $4, $5, $6, $7, $8, '{}'::jsonb)
         on conflict (org_id) do update set repo_url = $2, branch = $3, author_name = $4, author_email = $5, username = $6, secret_id = $7, read_only = $8,
           synced = case when $9 then '{}'::jsonb else org_git.synced end, last_commit = case when $9 then null else org_git.last_commit end`,
        [
          actor.orgId,
          p.repoUrl !== undefined ? p.repoUrl || null : cur.repo_url,
          p.branch ?? cur.branch,
          p.authorName ?? cur.author_name,
          p.authorEmail ?? cur.author_email,
          p.username !== undefined ? p.username || null : cur.username,
          secretId,
          p.readOnly ?? cur.read_only,
          repoChanged || branchChanged,
        ],
      );
      await audit(q, actor, "git.settings", actor.orgId, { repo: repoChanged, branch: branchChanged, token: p.token !== undefined, readOnly: p.readOnly ?? null });
    });
    if (p.repoUrl !== undefined || p.branch !== undefined) await rm(this.dir(actor.orgId), { recursive: true, force: true });
    return this.settings(actor);
  }

  /** Whether task types in this organisation change only through Git. */
  async readOnly(orgId: string): Promise<boolean> {
    const [r] = await this.db.query<{ read_only: boolean }>(`select read_only from org_git where org_id = $1`, [orgId]);
    return !!r?.read_only;
  }

  private dir(orgId: string) {
    return join(this.opts.dir, orgId);
  }

  private async git(row: Row, args: string[], cwd: string): Promise<string> {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "echo", LC_ALL: "C" };
    if (row.secret_id) {
      const token = (await this.vault.reveal(this.db, row.secret_id)).token ?? "";
      const basic = Buffer.from(`${row.username || "x-access-token"}:${token}`).toString("base64");
      // Passed in the environment (git 2.31+), so the token never shows in the process list, and set for the
      // repository's address only, so a redirect to another host never receives it.
      Object.assign(env, { GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: `http.${row.repo_url}.extraHeader`, GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`, GIT_CONFIG_KEY_1: "http.followRedirects", GIT_CONFIG_VALUE_1: "false" });
    }
    if (process.env.UBYSS_GIT_DEBUG) console.log("[git]", args.join(" "));
    return new Promise((resolve, reject) =>
      execFile("git", args, { cwd, env, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        const said = String(stderr || err.message)
          .replace(/Authorization: Basic \S+/g, "Authorization: …")
          .split("\n")
          .filter((l) => l.trim() && !l.startsWith("hint:"))
          .slice(-3)
          .join(" ");
        reject(new UbyssError(502, "Git refused", said.slice(0, 400)));
      }),
    );
  }

  /** Fetch the branch into this organisation's working copy. False when the branch doesn't exist yet. */
  private async fetch(row: Row): Promise<boolean> {
    const missing = await this.gitMissing();
    if (missing) throw new UbyssError(501, "Git is not installed", missing);
    if (!row.repo_url) throw invalid(["Set the repository first."]);
    const dir = this.dir(row.org_id);
    await mkdir(dir, { recursive: true });
    const isRepo = await readdir(join(dir, ".git")).then(() => true, () => false);
    if (!isRepo) {
      await this.git(row, ["init", "-q"], dir);
      await this.git(row, ["remote", "add", "origin", row.repo_url], dir);
    } else await this.git(row, ["remote", "set-url", "origin", row.repo_url], dir);
    const heads = await this.git(row, ["ls-remote", "--heads", "origin", row.branch], dir);
    if (!heads.trim()) {
      await this.git(row, ["checkout", "-q", "--orphan", `ubyss-${Date.now()}`], dir).catch(() => {});
      await rm(join(dir, ROOT), { recursive: true, force: true });
      return false;
    }
    await this.git(row, ["fetch", "-q", "--depth", "50", "origin", row.branch], dir);
    await this.git(row, ["checkout", "-q", "-f", "-B", row.branch, "FETCH_HEAD"], dir);
    await this.git(row, ["clean", "-q", "-fdx"], dir);
    return true;
  }

  private async readTree(orgId: string): Promise<Files> {
    const out: Files = new Map();
    const base = this.dir(orgId);
    const walk = async (d: string) => {
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        const p = join(d, e.name);
        if (e.isDirectory()) await walk(p);
        else if (e.name.endsWith(".json")) out.set(relative(base, p).split(sep).join("/"), await readFile(p, "utf8"));
      }
    };
    await walk(join(base, ROOT));
    return out;
  }

  /** This organisation's shared workspaces as files. Each workspace gets a lasting folder name the first time. */
  private async localFiles(actor: Actor): Promise<Files> {
    const out: Files = new Map();
    const rows = await this.db.query<{ id: string; name: string; git_key: string | null }>(
      `select id, name, git_key from workspaces where org_id = $1 and archived_at is null and not private order by created_at`,
      [actor.orgId],
    );
    const taken = new Set(rows.map((r) => r.git_key).filter(Boolean));
    for (const r of rows) {
      let key = r.git_key;
      if (!key) {
        key = slug(r.name);
        for (let n = 2; taken.has(key); n++) key = `${slug(r.name)}-${n}`;
        taken.add(key);
        await this.db.query(`update workspaces set git_key = $2 where id = $1`, [r.id, key]);
      }
      const ws = await this.workspaces.get(actor, r.id);
      const file: WorkspaceFile = {
        ubyss: "workspace@1",
        name: ws.name,
        description: ws.description,
        budget: { taskUsd: ws.budgetTaskUsd, monthUsd: ws.budgetMonthUsd },
        roles: ws.roles.map((x) => ({ key: x.key, name: x.name, description: x.description, instructions: x.instructions, port: x.port, ...(x.effort ? { effort: x.effort } : {}) })),
      };
      out.set(`${ROOT}/${key}/workspace.json`, pretty(file));
      for (const tt of ws.taskTypes) {
        const f = await this.workspaces.exportTaskType(actor, r.id, tt.key);
        out.set(`${ROOT}/${key}/task-types/${tt.key}.json`, pretty({ ubyss: f.ubyss, taskType: f.taskType }));
      }
    }
    return out;
  }

  private compare(local: Files, remote: Files, synced: Record<string, Synced>): GitStatusDto & { conflicts: string[] } {
    const outgoing: GitChangeDto[] = [];
    const incoming: GitChangeDto[] = [];
    const paths = [...new Set([...local.keys(), ...remote.keys(), ...Object.keys(synced)])].sort();
    for (const p of paths) {
      const l = local.get(p);
      const r = remote.get(p);
      if (l !== undefined && r !== undefined && hash(l) === hash(r)) continue;
      const was = synced[p];
      const localChanged = l === undefined ? was !== undefined : hash(l) !== was?.l;
      const remoteChanged = r === undefined ? was !== undefined : hash(r) !== was?.r;
      if (localChanged && !(l === undefined && r === undefined)) outgoing.push({ path: p, change: l === undefined ? "deleted" : r === undefined ? "added" : "changed" });
      if (remoteChanged && !(l === undefined && r === undefined)) incoming.push({ path: p, change: r === undefined ? "deleted" : l === undefined ? "added" : "changed" });
    }
    const conflicts = outgoing.filter((o) => incoming.some((i) => i.path === o.path)).map((o) => o.path);
    return { outgoing, incoming, conflicts, commit: null };
  }

  /**
   * One Git job at a time per organisation, across every process: status, push and pull share one working copy, and
   * a checkout in one would pull the files out from under another.
   */
  private async locked<T>(orgId: string, job: () => Promise<T>): Promise<T> {
    const lease = new Lease(this.db, `git:${orgId}`, randomUUID(), 10 * 60_000);
    if (!(await lease.acquire())) throw new UbyssError(409, "Git is busy", "Someone else is pushing, pulling or checking right now. Try again in a moment.");
    try {
      return await job();
    } finally {
      await lease.release().catch(() => {});
    }
  }

  async status(actor: Actor): Promise<GitStatusDto & { conflicts: string[] }> {
    return this.locked(actor.orgId, () => this.statusNow(actor));
  }

  private async statusNow(actor: Actor): Promise<GitStatusDto & { conflicts: string[] }> {
    const row = await this.row(actor.orgId);
    const exists = await this.fetch(row);
    const s = this.compare(await this.localFiles(actor), exists ? await this.readTree(actor.orgId) : new Map(), row.synced);
    return { ...s, commit: exists ? (await this.git(row, ["rev-parse", "--short", "HEAD"], this.dir(actor.orgId))).trim() : null };
  }

  /** Commit this instance's changes and push them to the branch. */
  async push(actor: Actor, input: { message?: string; paths?: string[]; force?: boolean }): Promise<GitStatusDto & { conflicts: string[]; pushed: number }> {
    return this.locked(actor.orgId, () => this.pushNow(actor, input));
  }

  private async pushNow(actor: Actor, input: { message?: string; paths?: string[]; force?: boolean }): Promise<GitStatusDto & { conflicts: string[]; pushed: number }> {
    const row = await this.row(actor.orgId);
    if (row.read_only) throw new UbyssError(403, "This instance is read-only", "It takes changes from Git only. Push from your development instance.");
    const exists = await this.fetch(row);
    const local = await this.localFiles(actor);
    const st = this.compare(local, exists ? await this.readTree(actor.orgId) : new Map(), row.synced);
    const chosen = st.outgoing.filter((o) => !input.paths || input.paths.includes(o.path));
    if (!chosen.length) throw invalid(["Nothing to push."]);
    const clash = chosen.filter((c) => st.conflicts.includes(c.path));
    if (clash.length && !input.force) throw conflict(`Changed in Git too: ${clash.map((c) => c.path).join(", ")}. Pull first, or push anyway to overwrite them.`);
    const dir = this.dir(actor.orgId);
    for (const c of chosen) {
      const target = join(dir, ...c.path.split("/"));
      if (c.change === "deleted") await rm(target, { force: true });
      else {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, local.get(c.path)!);
      }
    }
    await this.git(row, ["add", "-A", "--", ROOT], dir);
    const message = (input.message?.trim() || `Update ${chosen.length} file${chosen.length === 1 ? "" : "s"} from Ubyss`).slice(0, 500);
    await this.git(row, ["-c", `user.name=${row.author_name}`, "-c", `user.email=${row.author_email}`, "commit", "-q", "-m", message], dir);
    await this.git(row, ["push", "-q", "origin", `HEAD:refs/heads/${row.branch}`], dir);
    const commit = (await this.git(row, ["rev-parse", "--short", "HEAD"], dir)).trim();
    const synced = { ...row.synced };
    for (const c of chosen) {
      if (c.change === "deleted") delete synced[c.path];
      else synced[c.path] = { l: hash(local.get(c.path)!), r: hash(local.get(c.path)!) };
    }
    await this.db.query(`update org_git set synced = $2::jsonb, last_push_at = now(), last_commit = $3 where org_id = $1`, [actor.orgId, json(synced), commit]);
    await audit(this.db, actor, "git.pushed", actor.orgId, { files: chosen.length, commit });
    return { ...(await this.statusNow(actor)), pushed: chosen.length };
  }

  /** Bring the branch's changes into this instance. */
  async pull(actor: Actor, input: { force?: boolean } = {}): Promise<GitStatusDto & { conflicts: string[]; pulled: number; problems: string[] }> {
    return this.locked(actor.orgId, () => this.pullNow(actor, input));
  }

  private async pullNow(actor: Actor, input: { force?: boolean } = {}): Promise<GitStatusDto & { conflicts: string[]; pulled: number; problems: string[] }> {
    const row = await this.row(actor.orgId);
    if (!(await this.fetch(row))) throw invalid([`The branch ${row.branch} doesn't exist yet. Push to it first.`]);
    const remote = await this.readTree(actor.orgId);
    const local = await this.localFiles(actor);
    const st = this.compare(local, remote, row.synced);
    if (st.conflicts.length && !input.force) throw conflict(`Changed here too: ${st.conflicts.join(", ")}. Push first, or pull anyway to replace them.`);
    const as = { ...actor, gitPull: true } as Actor;
    const problems: string[] = [];
    const synced = { ...row.synced };
    const byWs = new Map<string, GitChangeDto[]>();
    for (const c of st.incoming) {
      const key = c.path.split("/")[1]!;
      byWs.set(key, [...(byWs.get(key) ?? []), c]);
    }
    let pulled = 0;
    const applied: string[] = [];
    for (const [key, changes] of byWs) {
      const base = `${ROOT}/${key}`;
      try {
        const [existing] = await this.db.query<{ id: string }>(`select id from workspaces where org_id = $1 and git_key = $2 and archived_at is null`, [actor.orgId, key]);
        const wsText = remote.get(`${base}/workspace.json`);
        const wsFile = wsText ? (JSON.parse(wsText) as WorkspaceFile) : null;
        // A task type's key is its file name, whatever the file says, so the two never drift apart.
        const typeFiles = [...remote.entries()].filter(([p]) => p.startsWith(`${base}/task-types/`)).map(([p, t]) => keyed(JSON.parse(t) as TaskTypeFile, p));
        let wsId = existing?.id;
        if (!wsId) {
          if (!wsFile) throw new Error("its workspace.json is missing");
          if (!typeFiles.length) throw new Error("it has no task types");
          const made = await this.workspaces.create(as, {
            package: { key: "custom", name: wsFile.name, description: wsFile.description, budget: wsFile.budget, roles: wsFile.roles, taskTypes: typeFiles.map((f) => f.taskType) },
            name: wsFile.name,
          });
          wsId = made.id;
          await this.db.query(`update workspaces set git_key = $2 where id = $1`, [wsId, key]);
        } else {
          let ws: WorkspaceDetailDto = await this.workspaces.get(as, wsId);
          if (wsFile && changes.some((c) => c.path.endsWith("/workspace.json"))) {
            await this.workspaces.rename(as, wsId, { name: wsFile.name, description: wsFile.description });
            await this.workspaces.updateBudget(as, wsId, wsFile.budget);
            for (const r of wsFile.roles) {
              const have = ws.roles.find((x) => x.key === r.key);
              if (!have) await this.workspaces.createRole(as, wsId, { key: r.key, name: r.name, description: r.description, instructions: r.instructions, port: r.port } as Parameters<Workspaces["createRole"]>[2]);
              else if (have.name !== r.name || have.description !== r.description || have.instructions !== r.instructions)
                await this.workspaces.updateRole(as, wsId, r.key, { name: r.name, description: r.description, instructions: r.instructions });
            }
            ws = await this.workspaces.get(as, wsId);
          }
          for (const c of changes.filter((x) => x.path.includes("/task-types/"))) {
            const ttKey = c.path.split("/").at(-1)!.replace(/\.json$/, "");
            if (c.change === "deleted") {
              if (ws.taskTypes.some((t) => t.key === ttKey)) ws = await this.workspaces.deleteTaskType(as, wsId, ttKey);
            } else {
              const f = keyed(JSON.parse(remote.get(c.path)!) as TaskTypeFile, c.path);
              ws = await this.workspaces.saveTaskType(as, wsId, ws.taskTypes.some((t) => t.key === ttKey) ? ttKey : null, f.taskType, "Pulled from Git");
            }
          }
        }
        for (const c of changes) {
          if (c.change === "deleted") delete synced[c.path];
          else applied.push(c.path);
          pulled++;
        }
      } catch (e) {
        problems.push(`${key}: ${(e as Error & { detail?: string }).detail ?? (e as Error).message}`);
      }
    }
    // What each applied file looks like here now, saved, against how it looks in Git.
    const after = await this.localFiles(actor);
    for (const p of applied) synced[p] = { l: hash(after.get(p) ?? ""), r: hash(remote.get(p)!) };
    // Files the same on both sides count as in step.
    for (const [p, t] of remote) if (after.get(p) === t) synced[p] = { l: hash(t), r: hash(t) };
    const commit = (await this.git(row, ["rev-parse", "--short", "HEAD"], this.dir(actor.orgId))).trim();
    await this.db.query(`update org_git set synced = $2::jsonb, last_pull_at = now(), last_commit = $3 where org_id = $1`, [actor.orgId, json(synced), commit]);
    await audit(this.db, actor, "git.pulled", actor.orgId, { files: pulled, commit, problems: problems.length });
    return { ...(await this.statusNow(actor)), pulled, problems };
  }
}

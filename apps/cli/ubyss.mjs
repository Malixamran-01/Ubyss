#!/usr/bin/env node
// The ubyss command (MVP item 51): export and import workspaces, run a task, the security check and Git environments.
// It talks to a Ubyss server's API with an access token, so it works from anywhere and keeps the token's permissions.
//
// The address: --url, else UBYSS_URL, else the one `ubyss login` saved, else http://localhost:8787.
// The token: --token, else UBYSS_TOKEN, else the one `ubyss login` saved. Make one in Settings, Access tokens.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";

const VERSION = "0.1.0";
const CONFIG = process.env.UBYSS_CLI_CONFIG || join(homedir(), ".ubyss", "cli.json");

const HELP = `ubyss ${VERSION}

Usage: ubyss <command> [options]

  login --url <address> --token <token>   Save the server and an access token
  whoami                                  Who the token signs in as
  workspaces                              List workspaces
  export <workspace> [--out <file>]       Save a workspace as a package file (no secrets)
  import <file> [--name <name>]           Make a workspace from a package file
  run <workspace> <task-type> [--brief key=value ...] [--brief-file <file>] [--wait]
                                          Start a task; --wait follows it to the end
  task <task-id>                          A task's status, cost and result
  check [--fail-on high|medium|low]       The security check; exits 1 at or above the level
  git status | push [-m <message>] [--force] | pull [--force]
                                          Git environments

Options: --url, --token, --json (print the server's answer as JSON), --help, --version
A workspace is its id or its name.`;

class Fail extends Error {}

function readConfig() {
  try {
    return JSON.parse(readFileSync(CONFIG, "utf8"));
  } catch {
    return {};
  }
}

function settings(values) {
  const saved = readConfig();
  const url = (values.url || process.env.UBYSS_URL || saved.url || "http://localhost:8787").replace(/\/+$/, "");
  const token = values.token || process.env.UBYSS_TOKEN || (saved.url === url ? saved.token : "") || "";
  return { url, token };
}

async function call(cfg, method, path, body) {
  if (!cfg.token) throw new Fail("No access token. Run: ubyss login --url <address> --token <token> (make one in Settings, Access tokens).");
  let res;
  try {
    res = await fetch(cfg.url + path, {
      method,
      headers: { authorization: `Bearer ${cfg.token}`, "x-requested-with": "ubyss", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    throw new Fail(`Can't reach ${cfg.url}: ${e.cause?.code ?? e.message}`);
  }
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw new Fail(`${res.status} ${data?.title ?? res.statusText}${data?.detail ? `: ${data.detail}` : ""}`);
  return data;
}

async function workspaceId(cfg, ref) {
  if (!ref) throw new Fail("Name a workspace: its id or its name.");
  if (/^[0-9a-f-]{36}$/i.test(ref)) return ref;
  const list = await call(cfg, "GET", "/v1/workspaces");
  const found = list.filter((w) => w.name.toLowerCase() === ref.toLowerCase());
  if (found.length === 1) return found[0].id;
  if (found.length > 1) throw new Fail(`Several workspaces are called ${ref}: use the id (ubyss workspaces).`);
  throw new Fail(`No workspace called ${ref}.`);
}

const money = (n) => `$${Number(n ?? 0).toFixed(n && n < 0.01 ? 4 : 2)}`;
const print = (json, value, text) => console.log(json ? JSON.stringify(value, null, 2) : text());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      url: { type: "string" },
      token: { type: "string" },
      json: { type: "boolean" },
      out: { type: "string" },
      name: { type: "string" },
      brief: { type: "string", multiple: true },
      "brief-file": { type: "string" },
      wait: { type: "boolean" },
      "fail-on": { type: "string" },
      message: { type: "string", short: "m" },
      force: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  const [cmd, ...args] = positionals;
  if (values.version) return console.log(VERSION);
  if (values.help || !cmd || cmd === "help") return console.log(HELP);
  const cfg = settings(values);
  const json = !!values.json;

  switch (cmd) {
    case "login": {
      if (!values.token) throw new Fail("Give the token: ubyss login --url <address> --token <token>.");
      const me = await call(cfg, "GET", "/v1/me");
      mkdirSync(dirname(CONFIG), { recursive: true });
      writeFileSync(CONFIG, JSON.stringify({ url: cfg.url, token: cfg.token }, null, 2));
      try {
        chmodSync(CONFIG, 0o600);
      } catch {
        // Windows keeps its own permissions.
      }
      return console.log(`Signed in to ${cfg.url} as ${me.user.name} (${me.role}, ${me.org.name}). Saved in ${CONFIG}`);
    }
    case "whoami": {
      const me = await call(cfg, "GET", "/v1/me");
      return print(json, me, () => `${me.user.name} <${me.user.email}> · ${me.role} · ${me.org.name} · ${cfg.url}`);
    }
    case "workspaces": {
      const list = await call(cfg, "GET", "/v1/workspaces");
      return print(json, list, () => list.map((w) => `${w.id}  ${w.name}`).join("\n") || "No workspaces");
    }
    case "export": {
      const id = await workspaceId(cfg, args[0]);
      const pkg = await call(cfg, "GET", `/v1/workspaces/${id}/export`);
      const text = `${JSON.stringify(pkg, null, 2)}\n`;
      if (!values.out) return process.stdout.write(text);
      writeFileSync(values.out, text);
      return console.log(`Saved ${pkg.name}: ${pkg.taskTypes.length} task type${pkg.taskTypes.length === 1 ? "" : "s"}, ${pkg.roles.length} role${pkg.roles.length === 1 ? "" : "s"} → ${values.out}`);
    }
    case "import": {
      if (!args[0] || !existsSync(args[0])) throw new Fail("Name a package file: ubyss import <file>.");
      const pkg = JSON.parse(readFileSync(args[0], "utf8"));
      const ws = await call(cfg, "POST", "/v1/workspaces", { package: pkg, ...(values.name ? { name: values.name } : {}) });
      return print(json, ws, () => `Made ${ws.name} (${ws.id}). Fill its roles in Team before running tasks.`);
    }
    case "run": {
      const id = await workspaceId(cfg, args[0]);
      const ws = await call(cfg, "GET", `/v1/workspaces/${id}`);
      const tt = ws.taskTypes.find((t) => t.key === args[1] || t.name.toLowerCase() === String(args[1] ?? "").toLowerCase());
      if (!tt) throw new Fail(`No task type ${args[1] ?? ""} in ${ws.name}. It has: ${ws.taskTypes.map((t) => t.key).join(", ")}.`);
      const brief = values["brief-file"] ? JSON.parse(readFileSync(values["brief-file"], "utf8")) : {};
      for (const pair of values.brief ?? []) {
        const at = pair.indexOf("=");
        if (at < 1) throw new Fail(`--brief takes key=value, not ${pair}.`);
        brief[pair.slice(0, at)] = pair.slice(at + 1);
      }
      let task = await call(cfg, "POST", `/v1/workspaces/${id}/tasks`, { taskTypeId: tt.id, brief });
      if (!values.wait) return print(json, task, () => `Started ${task.id} (${task.status})`);
      if (!json) console.error(`Started ${task.id}`);
      let last = "";
      while (["queued", "running"].includes(task.status)) {
        await sleep(2000);
        task = await call(cfg, "GET", `/v1/tasks/${task.id}`);
        const now = `${task.status}${task.held ? " · waiting for a place" : ""}`;
        if (now !== last && !json) console.error(now);
        last = now;
      }
      print(json, task, () => taskText(task));
      if (task.status === "failed" || task.status === "cancelled") process.exitCode = 1;
      return;
    }
    case "task": {
      if (!args[0]) throw new Fail("Name a task: ubyss task <task-id>.");
      const task = await call(cfg, "GET", `/v1/tasks/${args[0]}`);
      return print(json, task, () => taskText(task));
    }
    case "check": {
      const r = await call(cfg, "GET", "/v1/security/check");
      print(json, r, () =>
        r.findings.length
          ? [`${r.counts.high} high · ${r.counts.medium} medium · ${r.counts.low} low`, ...r.findings.map((f) => `\n${f.severity.padEnd(6)} ${f.title} · ${f.subject}\n       ${f.detail}`)].join("\n")
          : "Nothing found",
      );
      const level = values["fail-on"];
      if (level) {
        const rank = { high: 0, medium: 1, low: 2 }[level];
        if (rank === undefined) throw new Fail("--fail-on takes high, medium or low.");
        if (r.findings.some((f) => ({ high: 0, medium: 1, low: 2 })[f.severity] <= rank)) process.exitCode = 1;
      }
      return;
    }
    case "git": {
      const sub = args[0];
      const show = (s) => [
        s.outgoing.length ? `To push:\n${s.outgoing.map((c) => `  ${c.change.padEnd(8)} ${c.path}`).join("\n")}` : "Nothing to push",
        s.incoming.length ? `To pull:\n${s.incoming.map((c) => `  ${c.change.padEnd(8)} ${c.path}`).join("\n")}` : "Nothing to pull",
        ...(s.conflicts?.length ? [`Changed on both sides:\n${s.conflicts.map((p) => `  ${p}`).join("\n")}`] : []),
      ].join("\n");
      if (sub === "status") {
        const s = await call(cfg, "GET", "/v1/git/status");
        return print(json, s, () => show(s));
      }
      if (sub === "push") {
        const s = await call(cfg, "POST", "/v1/git/push", { ...(values.message ? { message: values.message } : {}), ...(values.force ? { force: true } : {}) });
        return print(json, s, () => `Pushed ${s.pushed} file${s.pushed === 1 ? "" : "s"} (${s.commit})`);
      }
      if (sub === "pull") {
        const s = await call(cfg, "POST", "/v1/git/pull", values.force ? { force: true } : {});
        print(json, s, () => [`Pulled ${s.pulled} file${s.pulled === 1 ? "" : "s"} (${s.commit})`, ...s.problems.map((p) => `Not applied: ${p}`)].join("\n"));
        if (s.problems.length) process.exitCode = 1;
        return;
      }
      throw new Fail("ubyss git status, push or pull.");
    }
    default:
      throw new Fail(`Unknown command ${cmd}. ubyss --help lists them.`);
  }
}

function taskText(t) {
  const lines = [`${t.title}`, `${t.status}${t.status === "waiting" && t.currentStep ? ` at ${t.currentStep}` : ""} · ${money(t.costUsd)} · ${t.id}`];
  if (t.error) lines.push(`Failed: ${t.error}`);
  if (t.output !== undefined && t.output !== null) lines.push("", typeof t.output === "string" ? t.output : JSON.stringify(t.output, null, 2));
  return lines.join("\n");
}

main(process.argv.slice(2)).catch((e) => {
  console.error(e instanceof Fail ? e.message : e?.message ?? String(e));
  process.exit(e instanceof Fail ? 2 : 1);
});

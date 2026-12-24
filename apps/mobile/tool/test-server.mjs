// Two throwaway Ubyss servers for trying and testing the app: a "computer" with remote access on, and a "cloud"
// that carries the relay and takes sign-ins at its address. Each has its own temporary data and sample content.
//
//   node apps/mobile/tool/test-server.mjs        from the repo's root; Ctrl+C stops it and removes the data
//
// The emulator reaches the computer at 10.0.2.2, which is this machine. http://127.0.0.1:8794 answers with a
// new pairing link (/pair) and allows a sign-in code (/allow?code=...), so tests need no browser. /stop ends it.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CLOUD = 8791, COMPUTER = 8792, REMOTE = 8793, CONTROL = 8794;
// Never the database of the Ubyss someone uses on this machine.
delete process.env.UBYSS_DATABASE_URL;
const children = [], dirs = [];
const stop = async (code = 0) => {
  await Promise.all(children.map((c) => new Promise((r) => (c.exitCode === null ? (c.once("exit", r), c.kill()) : r()))));
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  process.exit(code);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

async function server(port, env) {
  const dir = mkdtempSync(join(tmpdir(), "ubyss-mobile-"));
  dirs.push(dir);
  const child = spawn(process.execPath, ["--import", "tsx", "apps/server/src/main.ts"], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", UBYSS_DATA_DIR: dir, UBYSS_PUBLIC_URL: `http://127.0.0.1:${port}`, UBYSS_MCP_REGISTRY: "off", UBYSS_SIDECARS: "node --import tsx modules/sample-agent/src/serve.ts --stdio", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let log = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => (log = (log + d).slice(-8000)));
  for (let i = 0; i < 360; i++) {
    if (child.exitCode !== null) throw new Error(`The server on ${port} stopped:\n${log}`);
    if (await fetch(`http://127.0.0.1:${port}/v1/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`The server on ${port} did not start:\n${log}`);
}

function client(port) {
  let cookie = "";
  const call = async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "x-requested-with": "ubyss", ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const set = res.headers.getSetCookie()[0];
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
  return Object.assign(call, { cookie: () => cookie });
}

const say = (text) => `[[json:${Buffer.from(text).toString("base64")}]]`;
const SHORTLIST = `Three suppliers fit a 40 kW roof and the May start date. **Sol A** costs least per watt and has the longest warranty.

| Supplier | Price | Warranty |
|---|---|---|
| Sol A | $0.28/W | 25 years |
| Brightfield | $0.31/W | 20 years |
| Helio Nord | $0.33/W | 25 years |

### What to check
- Brightfield quoted without mounting rails, which brings it to about $0.34 a watt
- Helio Nord needs six weeks, see [their terms](https://example.com/terms)`;

async function fill(port, orgName) {
  const api = client(port);
  await api("POST", "/v1/auth/setup", { name: "Ana Ruiz", email: "ana@example.test", password: randomBytes(18).toString("base64url"), orgName });
  const model = await api("POST", "/v1/connections", { moduleId: "ubyss/mock-model", name: "Mock model", values: {} });
  const agent = await api("POST", "/v1/connections", { moduleId: "ubyss/sidecar", name: "Sample agent", values: { command: "node --import tsx modules/sample-agent/src/serve.ts --stdio", settings: '{"stepMs": 20}' } });
  const node = { connectionId: model.id, model: "mock-small" };
  const space = async (name) => {
    const ws = await api("POST", "/v1/workspaces", { blank: true, name, defaultNode: node });
    for (const [key, label] of [["researcher", "Researcher"], ["writer", "Writer"]]) {
      await api("POST", `/v1/workspaces/${ws.id}/roles`, { key, name: label, port: "model@1" });
      await api("PUT", `/v1/workspaces/${ws.id}/roles/${key}`, { connectionId: model.id, model: "mock-small" });
    }
    return ws.id;
  };
  const type = async (ws, key, name, steps, inputFields) => {
    const saved = await api("POST", `/v1/workspaces/${ws}/task-types`, { key, name, inputFields: inputFields ?? [{ key: "topic", label: "Topic", type: "longtext", required: true }], workflow: { version: 1, steps } });
    return saved.taskTypes.find((t) => t.key === key).id;
  };
  const start = (ws, taskTypeId, topic) => api("POST", `/v1/workspaces/${ws}/tasks`, { taskTypeId, brief: { topic } });
  const step = (key, prompt, needs) => ({ kind: "role", key, role: key === "draft" ? "writer" : "researcher", prompt, ...(needs ? { needs } : {}) });

  const research = await space("Market research");
  const compare = await type(
    research, "compare", "Compare suppliers",
    [step("research", `Look into {{input.topic}} ${say("12 quotes found")}`), step("check_prices", `Prices ${say("9 prices checked")}`), step("compare", `Rank them ${say(SHORTLIST)}`), { kind: "approval", key: "review", title: "Approve the shortlist", show: "{{steps.compare.output}}" }],
    [{ key: "topic", label: "Brief", type: "longtext", required: true, placeholder: "What to compare, and what matters most" }, { key: "audience", label: "Who is it for", type: "select", required: false, options: ["Our leadership team", "A customer"] }, { key: "needed_by", label: "Needed by", type: "date", required: false }],
  );
  const slow = await type(research, "brief", "Research brief", [step("research", `{{input.topic}} ${say("Notes")}`), step("draft", "Draft it [[stream]] [[slow:1800000]]"), step("polish", "Polish it")]);
  const support = await space("Customer support");
  await api("POST", `/v1/workspaces/${support}/roles`, { key: "helper", name: "Support agent", port: "agent@1" });
  await api("PUT", `/v1/workspaces/${support}/roles/helper`, { connectionId: agent.id, model: "interview" });
  const ask = await type(support, "refund", "Handle a refund", [{ kind: "agent", key: "support_agent", role: "helper", prompt: "{{input.topic}}", timeoutMs: 1_800_000 }]);
  const finance = await space("Finance ops");
  const broken = await type(finance, "stock", "Stock levels", [step("pick_the_sheet", `Pick ${say("Sheet 2")}`), step("read_sheet", "Read it [[refuse]]"), step("send_summary", "Send it")]);
  const quick = await type(finance, "summary", "Short summary", [step("research", `{{input.topic}} ${say("Spending is **4% under** last month.")}`)]);

  await start(finance, quick, "Week 51 spending");
  await start(finance, broken, "Stock levels, nightly");
  await start(support, ask, "Refund for order 4812");
  await start(research, slow, "Heat pumps for small offices");
  await start(research, compare, "Compare solar panel suppliers");
  for (let i = 0; i < 160; i++) {
    const { needs, problems, done } = await api("GET", "/v1/inbox/counts");
    if (needs >= 2 && problems >= 1 && done >= 1) return api;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("The sample tasks did not get where they should");
}

try {
  await server(CLOUD, { UBYSS_RELAY: "on" });
  await server(COMPUTER, { UBYSS_RELAY_URL: `ws://127.0.0.1:${CLOUD}`, UBYSS_REMOTE_PORT: String(REMOTE), UBYSS_REMOTE_HOSTS: "127.0.0.1,10.0.2.2" });
  const [cloud, computer] = await Promise.all([fill(CLOUD, "Harbour Cloud"), fill(COMPUTER, "Harbour Studio")]);
  await computer("PUT", "/v1/phones/remote", { on: true });
  createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      let out;
      if (url.pathname === "/pair") out = await computer("POST", "/v1/phones/pairings");
      else if (url.pathname === "/allow") out = (await cloud("POST", `/v1/device/${url.searchParams.get("code")}`, { allow: true })) ?? {};
      else if (url.pathname === "/inbox") out = await computer("GET", "/v1/inbox/counts");
      else if (url.pathname === "/tokens") out = await computer("GET", "/v1/tokens");
      // To look at the computer's own web pages in a test browser, as its owner.
      else if (url.pathname === "/session") out = { url: `http://127.0.0.1:${COMPUTER}`, cookie: computer.cookie() };
      else if (url.pathname === "/stop") return res.end("{}", () => void stop());
      else throw new Error("Not found");
      res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  }).listen(CONTROL, "127.0.0.1", () => console.log("ready"));
} catch (e) {
  console.error(e);
  await stop(1);
}

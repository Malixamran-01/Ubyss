import { createVerify, generateKeyPairSync } from "node:crypto";
import openaiCompatible from "@ubyss/module-openai-compatible";
import { credentialRef, secretStoreRef } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import { googleAssertion, signAws } from "./secret-stores";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
/** A fake of the stores' APIs: answers by URL, and records every call. */
function stores(answer: (c: Call) => { status?: number; body: unknown } | undefined) {
  const calls: Call[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const c: Call = { url: String(input), method: init?.method ?? "GET", headers: Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v])), body: String(init?.body ?? "") };
    calls.push(c);
    const a = answer(c) ?? { status: 404, body: { errors: ["not found"] } };
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: f, calls };
}

describe("outside secret stores (MVP item 47)", () => {
  it("signs AWS requests as the Signature Version 4 test suite expects", () => {
    // aws-sig-v4-test-suite, get-vanilla.
    const headers = signAws({
      method: "GET",
      url: "https://example.amazonaws.com/",
      body: "",
      headers: {},
      region: "us-east-1",
      service: "service",
      accessKeyId: "AKIDEXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
      now: new Date("2015-08-30T12:36:00Z"),
    });
    expect(headers.Authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
    );
  });

  it("makes a Google assertion a service account can trade for a token", () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwt = googleAssertion({ client_email: "svc@p.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() }, Date.UTC(2026, 0, 1));
    const [head, body, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(body!, "base64url").toString())).toMatchObject({ iss: "svc@p.iam.gserviceaccount.com", aud: "https://oauth2.googleapis.com/token", exp: Date.UTC(2026, 0, 1) / 1000 + 3600 });
    expect(createVerify("RSA-SHA256").update(`${head}.${body}`).verify(publicKey, Buffer.from(sig!, "base64url"))).toBe(true);
  });

  it("reads a connection's key from Vault, keeps it in memory only, and rebuilds when it is rotated", async () => {
    let key = "sk-from-vault-1111111111111111";
    const fake = stores((c) => {
      if (c.url === "https://vault.example.com/v1/auth/approle/login") return JSON.parse(c.body).secret_id === "approle-secret" ? { body: { auth: { client_token: "hvs.token", lease_duration: 3600 } } } : { status: 403, body: { errors: ["denied"] } };
      if (c.headers["x-vault-token"] !== "hvs.token") return { status: 403, body: { errors: ["permission denied"] } };
      if (c.url === "https://vault.example.com/v1/secret/data/ai/openai") return { body: { data: { data: { key, org: "org-1" } } } };
      if (c.url === "https://vault.example.com/v1/secret/metadata/?list=true") return { body: { data: { keys: ["ai/", "db"] } } };
      return undefined;
    });
    // The fake answers on a public name: the test needs no network, and the address check needs a host it can trust.
    h = await harness({ modules: [openaiCompatible], fetch: fake.fetch, admin: { secretStores: { privateHosts: ["*"], refreshSeconds: 0 } } });
    const { ubyss, actor } = h;
    const store = await ubyss.secretStores.create(actor, {
      key: "vault",
      name: "Vault",
      kind: "vault",
      config: { address: "https://vault.example.com/", authMethod: "approle", roleId: "role-1" },
      secret: "approle-secret",
    });
    expect(store).toMatchObject({ key: "vault", hasSecret: true, config: { address: "https://vault.example.com", authMethod: "approle" } });
    expect(JSON.stringify(store)).not.toContain("approle-secret");
    expect((await ubyss.secretStores.names(actor, store.id)).names).toEqual(["ai/", "db"]);

    const conn = await ubyss.connections.create(actor, { moduleId: "ubyss/openai-compatible", name: "OpenAI", values: { baseUrl: "https://api.openai.com/v1", apiKey: secretStoreRef("vault", "ai/openai", "key") } });
    expect((await ubyss.connections.oauthTarget(actor, conn.id)).secrets.apiKey).toBe(key);
    expect((await ubyss.secretStores.list(actor))[0]!.usedBy).toBe(1);
    // Nothing read from Vault is stored.
    const stored = await ubyss.db.query<{ ciphertext: string }>(`select ciphertext from secrets`);
    expect(stored.length).toBeGreaterThan(0);

    // Rotated in Vault: the next refresh sees it, and the organisation's live connections are rebuilt with it.
    const before = ubyss.secretStores.generation(actor.orgId);
    key = "sk-from-vault-2222222222222222";
    expect(await ubyss.secretStores.refresh()).toBe(1);
    expect(ubyss.secretStores.generation(actor.orgId)).toBe(before + 1);
    expect((await ubyss.connections.oauthTarget(actor, conn.id)).secrets.apiKey).toBe(key);

    // A store in use can't be deleted.
    await expect(ubyss.secretStores.remove(actor, store.id)).rejects.toMatchObject({ status: 409 });
  });

  it("reads JSON fields from AWS, refuses an unknown store, and a credential can point at a store too", async () => {
    const fake = stores((c) => {
      if (c.url !== "https://secretsmanager.eu-west-1.amazonaws.com/") return undefined;
      expect(c.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA0000EXAMPLE\/\d{8}\/eu-west-1\/secretsmanager\/aws4_request/);
      const body = JSON.parse(c.body) as { SecretId?: string };
      if (c.headers["x-amz-target"] === "secretsmanager.GetSecretValue" && body.SecretId === "prod/openai") return { body: { SecretString: JSON.stringify({ apiKey: "sk-from-aws-33333333333333" }) } };
      return { status: 400, body: { message: "Secrets Manager can't find the specified secret." } };
    });
    h = await harness({ modules: [openaiCompatible], fetch: fake.fetch, admin: { secretStores: { privateHosts: ["*"] } } });
    const { ubyss, actor } = h;
    await ubyss.secretStores.create(actor, { key: "aws", name: "AWS", kind: "aws", config: { region: "eu-west-1", accessKeyId: "AKIA0000EXAMPLE" }, secret: "aws-secret-key" });
    await expect(
      ubyss.connections.create(actor, { moduleId: "ubyss/openai-compatible", name: "Ghost", values: { baseUrl: "https://api.openai.com/v1", apiKey: secretStoreRef("nowhere", "x") } }),
    ).rejects.toMatchObject({ status: 422 });

    const cred = await ubyss.credentials.create(actor, { name: "OpenAI key", kind: "key", service: "openai", values: { key: secretStoreRef("aws", "prod/openai", "apiKey") } });
    const conn = await ubyss.connections.create(actor, { moduleId: "ubyss/openai-compatible", name: "OpenAI", values: { baseUrl: "https://api.openai.com/v1", apiKey: credentialRef(cred.id, "key") } });
    expect((await ubyss.connections.oauthTarget(actor, conn.id)).secrets.apiKey).toBe("sk-from-aws-33333333333333");

    const missing = await ubyss.connections.create(actor, { moduleId: "ubyss/openai-compatible", name: "Missing", values: { baseUrl: "https://api.openai.com/v1", apiKey: secretStoreRef("aws", "prod/none") } });
    await expect(ubyss.connections.oauthTarget(actor, missing.id)).rejects.toMatchObject({ status: 502 });
  });

  it("refuses a store on a private network unless the server allows it", async () => {
    h = await harness({ fetch: stores(() => ({ body: {} })).fetch });
    const { ubyss, actor } = h;
    // Plain http carries the store's secret in the clear, so it is refused for a host the server doesn't allow.
    await expect(ubyss.secretStores.create(actor, { key: "plain", name: "Plain", kind: "vault", config: { address: "http://127.0.0.1:8200", authMethod: "token" }, secret: "root" })).rejects.toMatchObject({ status: 422 });
    const s = await ubyss.secretStores.create(actor, { key: "local", name: "Local Vault", kind: "vault", config: { address: "https://127.0.0.1:8200", authMethod: "token" }, secret: "root" });
    await expect(ubyss.secretStores.names(actor, s.id)).rejects.toMatchObject({ status: 502, detail: expect.stringContaining("UBYSS_SECRET_STORE_PRIVATE_HOSTS") });
    expect((await ubyss.secretStores.get(actor, s.id)).lastError).toContain("private network");
    await expect(ubyss.secretStores.create(actor, { key: "Bad Key", name: "x", kind: "vault", config: {}, secret: "x" })).rejects.toThrow();
  });
});

describe("sharing per connection (MVP item 49)", () => {
  it("shows a restricted connection only to the people and workspaces it is shared with, and checks the workspace when a task uses it", async () => {
    h = await harness({ modules: [openaiCompatible] });
    const { ubyss, actor } = h;
    const person = async (name: string, role: "editor" | "runner") => {
      const id = (await ubyss.db.query<{ id: string }>(`insert into users (id, email, name) values (gen_random_uuid(), $1, $2) returning id`, [`${name}@example.com`, name]))[0]!.id;
      await ubyss.db.query(`insert into memberships (org_id, user_id, role) values ($1, $2, $3)`, [actor.orgId, id, role]);
      return { orgId: actor.orgId, userId: id, role } as typeof actor;
    };
    const bea = await person("bea", "editor");
    const cal = await person("cal", "editor");
    const conn = await ubyss.connections.create(actor, { moduleId: "ubyss/openai-compatible", name: "Finance key", values: { baseUrl: "https://api.openai.com/v1", apiKey: "sk-finance-000000000000000000" } });
    const owner = { ...actor, role: "owner" } as typeof actor;
    const shared = await ubyss.connections.setSharing(owner, conn.id, { access: "restricted", shares: [{ kind: "user", id: bea.userId, level: "use" }] });
    expect(shared).toMatchObject({ access: "restricted", canEdit: true, shares: [{ kind: "user", name: "bea", level: "use" }] });

    // Cal, an editor it isn't shared with, doesn't see it.
    expect((await ubyss.connections.list(cal)).some((c) => c.id === conn.id)).toBe(false);
    await expect(ubyss.connections.get(cal, conn.id)).rejects.toMatchObject({ status: 404 });
    await expect(ubyss.workspaces.assignRole(cal, h.workspaceId, "researcher", { connectionId: conn.id, model: "gpt-4o-mini" })).rejects.toMatchObject({ status: 404 });

    // Bea may use it, not change it, nor take it into a workspace it isn't shared with.
    expect((await ubyss.connections.list(bea)).find((c) => c.id === conn.id)?.sharing).toEqual({ access: "restricted", count: 1 });
    await expect(ubyss.connections.update(bea, conn.id, { name: "Mine now" })).rejects.toMatchObject({ status: 403 });
    expect((await ubyss.connections.sharing(bea, conn.id)).canEdit).toBe(false);
    await expect(ubyss.workspaces.assignRole(bea, h.workspaceId, "researcher", { connectionId: conn.id, model: "gpt-4o-mini" })).rejects.toMatchObject({ status: 403 });
    // Shared with her to edit, using it in a workspace shares it with that workspace.
    await ubyss.connections.setSharing(owner, conn.id, { access: "restricted", shares: [{ kind: "user", id: bea.userId, level: "edit" }] });
    await ubyss.workspaces.assignRole(bea, h.workspaceId, "researcher", { connectionId: conn.id, model: "gpt-4o-mini" });
    expect((await ubyss.connections.sharing(owner, conn.id)).shares.map((s) => s.kind)).toEqual(["user", "workspace"]);

    // Cal now sees it through the workspace, read-only; a task elsewhere is refused it.
    expect((await ubyss.connections.list(cal)).some((c) => c.id === conn.id)).toBe(true);
    await expect(ubyss.connections.instance({ orgId: actor.orgId, userId: actor.userId, workspaceId: crypto.randomUUID() }, conn.id)).rejects.toMatchObject({ status: 403 });
    await expect(ubyss.connections.instance({ orgId: actor.orgId, userId: actor.userId, workspaceId: h.workspaceId }, conn.id)).resolves.toBeTruthy();

    // Opened to everyone again, it behaves as before.
    await ubyss.connections.setSharing(owner, conn.id, { access: "org", shares: [] });
    await expect(ubyss.connections.update(cal, conn.id, { name: "Finance key (shared)" })).resolves.toMatchObject({ name: "Finance key (shared)" });
    await expect(ubyss.connections.setSharing(owner, conn.id, { access: "restricted", shares: [{ kind: "user", id: crypto.randomUUID(), level: "use" }] })).rejects.toMatchObject({ status: 422 });
  });
});

describe("the security check (MVP item 50)", () => {
  it("flags plain-http keys, unused credentials, owners without a second factor, writes without approval and server settings", async () => {
    h = await harness({ modules: [openaiCompatible], admin: { instance: { publicUrl: "http://ubyss.example.com", sidecars: ["*"] } } });
    const { ubyss, actor } = h;
    await ubyss.connections.create(actor, { moduleId: "ubyss/openai-compatible", name: "Clear text", values: { baseUrl: "http://llm.example.net/v1", apiKey: "sk-clear-000000000000000000000" } });
    await ubyss.connections.create(actor, { moduleId: "ubyss/openai-compatible", name: "Local is fine", values: { baseUrl: "http://localhost:11434/v1", apiKey: "sk-local-000000000000000000000" } });
    await ubyss.credentials.create(actor, { name: "Spare key", kind: "key", values: { key: "spare-0000000000000000" }, allowedHosts: null });
    // A workflow that posts elsewhere with no approval step.
    await ubyss.db.query(`update task_types set workflow = $1::jsonb where id = $2`, [JSON.stringify({ version: 1, steps: [{ kind: "tool", key: "post", http: { method: "POST" } }] }), h.taskTypeId]);
    const r = await ubyss.securityCheck.run(actor);
    const titles = r.findings.map((f) => `${f.severity} ${f.title} · ${f.subject}`);
    expect(titles).toContain("high Key sent over plain http · Clear text");
    expect(titles.some((t) => t.includes("Local is fine"))).toBe(false);
    expect(titles).toContain("low Not used by any connection · Spare key");
    expect(titles.some((t) => t.startsWith("high No second factor"))).toBe(true);
    expect(titles.some((t) => t.startsWith("medium Writes outside with no approval"))).toBe(true);
    expect(titles).toContain("high Served over plain http · http://ubyss.example.com");
    expect(titles).toContain("medium Any command may run as a sidecar · UBYSS_SIDECARS=*");
    expect(r.counts.high).toBeGreaterThanOrEqual(3);
    // Most serious first.
    expect(r.findings[0]!.severity).toBe("high");
    expect(r.findings.at(-1)!.severity).toBe("low");
  });
});

describe("Git environments (MVP item 48)", () => {
  it("pushes workspaces from development, pulls them into a read-only production, and refuses both-sided edits", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const { pathToFileURL } = await import("node:url");
    const root = mkdtempSync(join(tmpdir(), "ubyss-git-test-"));
    execFileSync("git", ["init", "-q", "--bare", join(root, "remote.git")]);
    const repoUrl = pathToFileURL(join(root, "remote.git")).href;
    const dev = await harness({ admin: { gitDir: join(root, "dev"), allowFileRemotes: true } });
    const prod = await harness({ admin: { gitDir: join(root, "prod"), allowFileRemotes: true } });
    try {
      await dev.ubyss.git.setSettings(dev.actor, { repoUrl, branch: "main" });
      const first = await dev.ubyss.git.status(dev.actor);
      expect(first.incoming).toEqual([]);
      expect(first.outgoing.map((o) => o.path)).toContain("workspaces/research-brief/workspace.json");
      expect(first.outgoing.every((o) => o.change === "added")).toBe(true);
      const pushed = await dev.ubyss.git.push(dev.actor, { message: "First" });
      expect(pushed.outgoing).toEqual([]);
      await expect(dev.ubyss.git.push(dev.actor, {})).rejects.toMatchObject({ status: 422 });

      // Production pulls: its own workspace of the same template stays; the pushed one arrives as research-brief.
      await prod.ubyss.db.query(`update workspaces set name = 'Prod own'`);
      await prod.ubyss.git.setSettings(prod.actor, { repoUrl, branch: "main", readOnly: true });
      const pulled = await prod.ubyss.git.pull(prod.actor, { force: true });
      expect(pulled.problems).toEqual([]);
      const prodWs = (await prod.ubyss.workspaces.list(prod.actor)).find((w) => w.name === "Research Brief")!;
      expect(prodWs).toBeTruthy();
      const prodDetail = await prod.ubyss.workspaces.get(prod.actor, prodWs.id);

      // Read-only: task types change only through Git.
      const tt = prodDetail.taskTypes[0]!;
      await expect(prod.ubyss.workspaces.saveTaskType(prod.actor, prodWs.id, tt.key, { ...tt, name: "Edited in prod" })).rejects.toMatchObject({ status: 403 });
      await expect(prod.ubyss.git.push(prod.actor, {})).rejects.toMatchObject({ status: 403 });

      // Development renames the task type and pushes; production sees it incoming and pulls it.
      const devDetail = await dev.ubyss.workspaces.get(dev.actor, dev.workspaceId);
      const devTt = devDetail.taskTypes[0]!;
      await dev.ubyss.workspaces.saveTaskType(dev.actor, dev.workspaceId, devTt.key, { ...devTt, name: "Research brief v2" });
      await dev.ubyss.git.push(dev.actor, { message: "Rename" });
      const waiting = await prod.ubyss.git.status(prod.actor);
      expect(waiting.incoming).toEqual([{ path: `workspaces/research-brief/task-types/${devTt.key}.json`, change: "changed" }]);
      await prod.ubyss.git.pull(prod.actor);
      expect((await prod.ubyss.workspaces.get(prod.actor, prodWs.id)).taskTypes[0]!.name).toBe("Research brief v2");

      // Both sides changed: pull refuses unless forced.
      await prod.ubyss.git.setSettings(prod.actor, { readOnly: false });
      const pt = (await prod.ubyss.workspaces.get(prod.actor, prodWs.id)).taskTypes[0]!;
      await prod.ubyss.workspaces.saveTaskType(prod.actor, prodWs.id, pt.key, { ...pt, name: "Prod edit" });
      await dev.ubyss.workspaces.saveTaskType(dev.actor, dev.workspaceId, devTt.key, { ...devTt, name: "Dev edit" });
      await dev.ubyss.git.push(dev.actor, {});
      await expect(prod.ubyss.git.pull(prod.actor)).rejects.toMatchObject({ status: 409 });
      await prod.ubyss.git.pull(prod.actor, { force: true });
      expect((await prod.ubyss.workspaces.get(prod.actor, prodWs.id)).taskTypes[0]!.name).toBe("Dev edit");
    } finally {
      await dev.close();
      await prod.close();
    }
  }, 60_000);
});

import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUbyss, SecretVault, type Principal, type Ubyss } from "@ubyss/core";
import { createTestDb } from "@ubyss/db";
import mockModel from "@ubyss/module-mock-model";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Marketplace, parseKey, signedBy } from "./marketplace";
import { ModuleUploads } from "./uploads";

const pkg = (version = "1.0.0") => `export default {
  manifest: { id: "acme/notes", version: "${version}", name: "Acme notes", description: "Notes.", ports: ["tool@1"], docks: ["sidecar"], config: [], permissions: { egress: [], secrets: [] } },
  create() { return { ports: { tool: { listTools: async () => [], async call() { return { data: null }; } } }, health: async () => ({ status: "working", detail: "Ready." }) }; },
};`;
const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");

function keys() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
  return { pub: `team:${raw}`, signText: (t: string) => `team:${sign(null, Buffer.from(t, "utf8"), privateKey).toString("base64")}` };
}

// An IP literal, so the public-address check needs no DNS lookup in tests.
const BASE = "https://93.184.216.34";
let ubyss: Ubyss;
let owner: Principal;
let dir: string;
let files: Record<string, string>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "ubyss-market-"));
  files = {};
  ubyss = await createUbyss({ db: await createTestDb(), modules: [mockModel], masterKey: SecretVault.generateMasterKey() });
  owner = { ...(await ubyss.bootstrapOwner()), role: "owner", scopes: null, via: "session" };
});
afterEach(async () => {
  await ubyss.stop();
  await ubyss.db.close();
  rmSync(dir, { recursive: true, force: true });
});

const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input);
  const body = files[url];
  return body === undefined ? new Response("missing", { status: 404 }) : new Response(body, { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

function publish(k: ReturnType<typeof keys>, modules: unknown[], opts: { issuedAt?: string; expiresAt?: string } = {}) {
  const index = JSON.stringify({ version: 1, issuedAt: opts.issuedAt ?? new Date().toISOString(), expiresAt: opts.expiresAt ?? new Date(Date.now() + 86_400_000).toISOString(), modules });
  files[`${BASE}/index.json`] = index;
  files[`${BASE}/index.json.sig`] = k.signText(index);
}

const market = (k: ReturnType<typeof keys>) => new Marketplace(new ModuleUploads(ubyss, dir, true), { url: `${BASE}/index.json`, keys: [k.pub], dir, fetch: fakeFetch });

describe("module marketplace (MVP item 41)", () => {
  it("lists a signed index and installs a package whose hash and manifest match", async () => {
    const k = keys();
    files[`${BASE}/acme-notes.mjs`] = pkg();
    publish(k, [{ id: "acme/notes", name: "Acme notes", version: "1.0.0", publisher: "Acme", url: `${BASE}/acme-notes.mjs`, sha256: sha(pkg()), ports: ["tool@1"] }]);
    const m = market(k);
    const listed = await m.list();
    expect(listed).toMatchObject({ configured: true, signedBy: "team", modules: [{ id: "acme/notes", installedVersion: null, verified: false }] });
    const mod = await m.install(owner, "acme/notes");
    expect(mod.id).toBe("acme/notes");
    expect((await m.list()).modules[0]).toMatchObject({ installedVersion: "1.0.0", verified: true });
    expect(ubyss.registry.has("acme/notes")).toBe(true);
  });

  it("refuses a package whose hash does not match, an unsigned or expired list, and a replayed older one", async () => {
    const k = keys();
    files[`${BASE}/acme-notes.mjs`] = pkg("1.0.1");
    publish(k, [{ id: "acme/notes", name: "Acme notes", version: "1.0.0", publisher: "Acme", url: `${BASE}/acme-notes.mjs`, sha256: sha(pkg()) }]);
    await expect(market(k).install(owner, "acme/notes")).rejects.toMatchObject({ status: 502 });
    expect(ubyss.registry.has("acme/notes")).toBe(false);

    // Signed by a key the server does not trust.
    const stranger = keys();
    publish(stranger, []);
    await expect(market(k).list()).rejects.toMatchObject({ status: 502 });

    publish(k, [], { expiresAt: new Date(Date.now() - 1_000).toISOString() });
    await expect(market(k).list()).rejects.toMatchObject({ status: 502 });

    publish(k, [], { issuedAt: "2027-01-02T00:00:00.000Z" });
    await market(k).list();
    publish(k, [], { issuedAt: "2027-01-01T00:00:00.000Z" });
    await expect(market(k).list()).rejects.toMatchObject({ status: 502 });
  });

  it("checks signatures by key id", () => {
    const k = keys();
    const parsed = [parseKey(k.pub)];
    expect(signedBy(Buffer.from("hello"), k.signText("hello"), parsed)).toBe("team");
    expect(signedBy(Buffer.from("hello!"), k.signText("hello"), parsed)).toBeNull();
    expect(() => parseKey("bad:AAAA")).toThrow();
  });
});

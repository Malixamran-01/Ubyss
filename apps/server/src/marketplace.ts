import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchPublic, UbyssError, type Principal } from "@ubyss/core";
import type { ModuleDto } from "@ubyss/contract";
import { z } from "zod";
import type { ModuleUploads } from "./uploads";

/**
 * The module marketplace (MVP item 41). A list of reviewed modules is published as index.json with a detached
 * Ed25519 signature (index.json.sig). The server trusts only the public keys its admin set, refuses an index that
 * has expired or is older than one it already saw (so an old list cannot be replayed), and pins every package by
 * SHA-256. A package that matches is installed through the same checks as an uploaded file: its manifest read in a
 * separate process, shown before install, run in its own process with egress checked.
 */

const entrySchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1).max(80),
  version: z.string().min(1).max(40),
  description: z.string().max(500).default(""),
  publisher: z.string().min(1).max(80),
  /** The module's single JavaScript file. https only. */
  url: z.string().url().refine((u) => u.startsWith("https://"), "Packages are fetched over https only"),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  ports: z.array(z.string()).max(10).default([]),
  homepage: z.string().url().optional(),
  reviewedAt: z.string().optional(),
});
export type MarketEntry = z.infer<typeof entrySchema>;

const indexSchema = z.object({
  version: z.literal(1),
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  modules: z.array(entrySchema).max(1_000),
});

/** A trusted key: "<key id>:<base64 of the raw 32-byte Ed25519 public key>". */
export function parseKey(raw: string): { id: string; key: ReturnType<typeof createPublicKey> } {
  const at = raw.indexOf(":");
  const id = at > 0 ? raw.slice(0, at).trim() : "key";
  const bytes = Buffer.from(at > 0 ? raw.slice(at + 1).trim() : raw.trim(), "base64");
  if (bytes.length !== 32) throw new Error(`Marketplace key "${id}" is not a 32-byte Ed25519 public key.`);
  // SPKI wrapping for a raw Ed25519 key (RFC 8410).
  const der = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), bytes]);
  return { id, key: createPublicKey({ key: der, format: "der", type: "spki" }) };
}

/** Which trusted key signed these bytes, or null. The signature is base64, optionally as "<key id>:<base64>". */
export function signedBy(bytes: Buffer, sigText: string, keys: ReturnType<typeof parseKey>[]): string | null {
  const raw = sigText.trim();
  const at = raw.indexOf(":");
  const named = at > 0 && !raw.slice(0, at).includes("=") ? raw.slice(0, at) : null;
  const sig = Buffer.from(named ? raw.slice(at + 1) : raw, "base64");
  if (sig.length !== 64) return null;
  for (const k of keys) {
    if (named && k.id !== named) continue;
    if (verify(null, bytes, k.key, sig)) return k.id;
  }
  return null;
}

export interface MarketListDto {
  configured: boolean;
  enabled: boolean;
  signedBy: string | null;
  issuedAt: string | null;
  modules: (MarketEntry & { installedVersion: string | null; verified: boolean })[];
}

interface Seen {
  /** The newest index accepted, so an older one is refused. */
  issuedAt?: string;
  /** Modules installed from the marketplace, by id: the version and hash that were checked. */
  installed: Record<string, { version: string; sha256: string }>;
}

export class Marketplace {
  private readonly keys: ReturnType<typeof parseKey>[];
  private cache: { at: number; index: z.infer<typeof indexSchema>; by: string } | null = null;

  constructor(
    private readonly uploads: ModuleUploads,
    private readonly opts: { url: string | null; keys: string[]; dir: string; fetch?: typeof fetch },
  ) {
    this.keys = opts.keys.map(parseKey);
  }

  get configured(): boolean {
    return !!this.opts.url && this.keys.length > 0;
  }

  private seenFile() {
    return join(this.opts.dir, "marketplace.json");
  }

  private seen(): Seen {
    try {
      const raw = JSON.parse(readFileSync(this.seenFile(), "utf8")) as Partial<Seen>;
      return { installed: raw.installed ?? {}, ...(raw.issuedAt ? { issuedAt: raw.issuedAt } : {}) };
    } catch {
      return { installed: {} };
    }
  }

  private keep(s: Seen): void {
    if (!existsSync(this.opts.dir)) mkdirSync(this.opts.dir, { recursive: true });
    writeFileSync(this.seenFile(), JSON.stringify(s, null, 2), { mode: 0o600 });
  }

  /** The signed index, checked, from a ten-minute cache. */
  private async index(): Promise<{ index: z.infer<typeof indexSchema>; by: string }> {
    if (!this.configured) throw new UbyssError(404, "No marketplace is set", "The server admin sets UBYSS_MARKETPLACE_URL and UBYSS_MARKETPLACE_KEYS.");
    if (this.cache && Date.now() - this.cache.at < 10 * 60_000) return this.cache;
    const url = this.opts.url!;
    const f = this.opts.fetch ? { fetch: this.opts.fetch } : {};
    const [body, sig] = await Promise.all([fetchPublic(url, { maxBytes: 2_000_000, timeoutMs: 15_000, ...f }), fetchPublic(`${url}.sig`, { maxBytes: 4_000, timeoutMs: 15_000, ...f })]);
    const bytes = Buffer.from(body.text, "utf8");
    const by = signedBy(bytes, sig.text, this.keys);
    if (!by) throw new UbyssError(502, "The marketplace list is not signed by a trusted key", "Nothing from it is shown or installed. Check UBYSS_MARKETPLACE_KEYS.");
    const parsed = indexSchema.safeParse(JSON.parse(body.text));
    if (!parsed.success) throw new UbyssError(502, "The marketplace list is not in the expected format");
    const index = parsed.data;
    if (Date.parse(index.expiresAt) < Date.now()) throw new UbyssError(502, "The marketplace list has expired", "Its publisher has not renewed it. Nothing from it is installed until they do.");
    const seen = this.seen();
    if (seen.issuedAt && Date.parse(index.issuedAt) < Date.parse(seen.issuedAt)) throw new UbyssError(502, "The marketplace sent an older list than before", "This can be a replay. Nothing from it is installed.");
    if (seen.issuedAt !== index.issuedAt) this.keep({ ...seen, issuedAt: index.issuedAt });
    this.cache = { at: Date.now(), index, by };
    return this.cache;
  }

  async list(): Promise<MarketListDto> {
    if (!this.configured) return { configured: false, enabled: this.uploads.enabled, signedBy: null, issuedAt: null, modules: [] };
    const { index, by } = await this.index();
    const installed = new Map((await this.uploads.list()).map((u) => [u.module.id, u.module.version]));
    const seen = this.seen().installed;
    return {
      configured: true,
      enabled: this.uploads.enabled,
      signedBy: by,
      issuedAt: index.issuedAt,
      modules: index.modules.map((m) => ({ ...m, installedVersion: installed.get(m.id) ?? null, verified: seen[m.id]?.sha256 === m.sha256 && installed.get(m.id) === m.version })),
    };
  }

  /** Fetch a listed module, check its hash and manifest against the list, and install it like an upload. */
  async install(p: Principal, id: string): Promise<ModuleDto> {
    const { index } = await this.index();
    const entry = index.modules.find((m) => m.id === id);
    if (!entry) throw new UbyssError(404, "Not in the marketplace", `The marketplace lists no module "${id}".`);
    const pkg = await fetchPublic(entry.url, { maxBytes: 600_000, timeoutMs: 30_000, ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}) });
    const hash = createHash("sha256").update(pkg.text, "utf8").digest("hex");
    if (hash !== entry.sha256) throw new UbyssError(502, "The package does not match the list", `Its SHA-256 is ${hash.slice(0, 12)}…, not the ${entry.sha256.slice(0, 12)}… that was reviewed. Nothing was installed.`);
    const looked = await this.uploads.inspect(pkg.text);
    if (looked.module.id !== entry.id || looked.module.version !== entry.version) {
      throw new UbyssError(502, "The package is not what the list says", `It declares ${looked.module.id} ${looked.module.version}. Nothing was installed.`);
    }
    if (looked.blocked) throw new UbyssError(409, "That id is taken", looked.blocked);
    const mod = await this.uploads.install(p, pkg.text);
    const seen = this.seen();
    this.keep({ ...seen, installed: { ...seen.installed, [entry.id]: { version: entry.version, sha256: entry.sha256 } } });
    return mod;
  }

  /** Inspect a listed module without installing it: what it may reach, from its own manifest. */
  async inspect(id: string) {
    const { index } = await this.index();
    const entry = index.modules.find((m) => m.id === id);
    if (!entry) throw new UbyssError(404, "Not in the marketplace", `The marketplace lists no module "${id}".`);
    const pkg = await fetchPublic(entry.url, { maxBytes: 600_000, timeoutMs: 30_000, ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}) });
    const hash = createHash("sha256").update(pkg.text, "utf8").digest("hex");
    if (hash !== entry.sha256) throw new UbyssError(502, "The package does not match the list", "Nothing was installed.");
    return this.uploads.inspect(pkg.text);
  }
}

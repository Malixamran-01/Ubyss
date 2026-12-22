#!/usr/bin/env node
// Builds Ubyss's own credential catalogue (packages/credential-catalogue) from openly licensed sources:
//
//   APIs.guru openapi-directory (CC0 1.0)  each API's hosts and security schemes: an API key in a header or the
//                                         query, HTTP basic or bearer, or an OAuth 2 app with its URLs and scopes.
//   simple-icons (CC0 1.0)                 logos: the slug, the brand's hex colour and the SVG path, vendored only
//                                         for icons that carry no licence of their own.
//
// Only facts are kept: names, hosts, how a secret is sent, OAuth URLs and scope names. No descriptions, docs text or
// spec content is copied. Brands keep their trademarks; logos are for identification only.
//
//   node scripts/credential-catalogue.mjs                     download what is missing into the cache, then build
//   node scripts/credential-catalogue.mjs --offline           build from the cache only, download nothing
//   node scripts/credential-catalogue.mjs --cache dir         where downloads are kept (default dist/credential-catalogue-cache)
//   node scripts/credential-catalogue.mjs --icons dir         an unpacked simple-icons package (has data/ and icons/)
//   node scripts/credential-catalogue.mjs --out dir           where to write (default packages/credential-catalogue)
//
// Downloads, each once: api.apis.guru/v2/list.json (about 9 MB), one OpenAPI file per provider (677 providers), for
// providers whose first API does not fit, up to 30 of their other APIs until one does (each under 5 MB), and the simple-icons
// tarball from the npm registry. Nothing is downloaded with --offline.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const offline = args.includes("--offline");
const cache = resolve(root, opt("cache") ?? "dist/credential-catalogue-cache");
const outDir = resolve(root, opt("out") ?? "packages/credential-catalogue");
const ICONS_VERSION = opt("icons-version") ?? "16.41.0";
mkdirSync(join(cache, "specs"), { recursive: true });

// ------------------------------------------------------------------ downloads (cached)

/** A cached download. With maxBytes, a bigger file is dropped part way, whether or not the server says its size. */
async function cached(file, url, maxBytes) {
  const at = join(cache, file);
  if (existsSync(at)) return at;
  if (offline) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 90_000);
  try {
    const res = await fetch(url, { redirect: "follow", signal: ctl.signal, headers: { "user-agent": "credential-catalogue-builder" } });
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    if (maxBytes && Number(res.headers.get("content-length") ?? 0) > maxBytes) {
      ctl.abort();
      return null;
    }
    const parts = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (maxBytes && size > maxBytes) {
        ctl.abort();
        return null;
      }
      parts.push(chunk);
    }
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, Buffer.concat(parts));
    return at;
  } finally {
    clearTimeout(timer);
  }
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i).catch((e) => ({ error: String(e?.message ?? e) }));
      }
    }),
  );
  return out;
}

// ------------------------------------------------------------------ helpers

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "ne", "or"]);
const NOT_HOSTS = new Set(["example.com", "example.org", "example.net", "apis.guru", "swagger.io", "localhost.com", "test.com", "domain.com", "yourdomain.com", "mydomain.com", "server.com", "company.com"]);

/** The registrable domain of a URL or host, with {template} parts dropped: "https://{region}.api.x.co.uk/v1" -> "x.co.uk". */
function domainOf(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  // Template parts are dropped: "https://{region}.api.x.com{basePath}" -> "https://api.x.com".
  let s = raw.trim().replace(/\{[^}]*\}/g, "");
  if (!/^[a-z]+:\/\//i.test(s)) s = `https://${s}`;
  s = s.replace(/:\/\/[.-]+/, "://");
  let host;
  try {
    host = new URL(s).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!host.includes(".") || /^[\d.]+$/.test(host) || /(^|\.)(localhost|local|test|example|invalid|internal)$/.test(host)) return null;
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const twoPart = SECOND_LEVEL.has(labels.at(-2)) && labels.at(-1).length === 2;
  if (twoPart && labels.length < 3) return null;
  const d = labels.slice(twoPart ? -3 : -2).join(".");
  return NOT_HOSTS.has(d) ? null : d;
}

// Shared hosting and API gateways: a host there says nothing about whose API it is.
const SHARED_HOSTS = new Set(["rapidapi.com", "herokuapp.com", "azurewebsites.net", "azure-api.net", "amazonaws.com", "apigee.net", "swaggerhub.com", "github.io", "appspot.com", "ngrok.io", "cloudfunctions.net", "vercel.app", "netlify.app", "glitch.me", "repl.co", "fly.dev", "onrender.com", "auth0.com", "amazoncognito.com", "b4a.io", "back4app.io", "firebaseapp.com", "web.app", "pythonanywhere.com"]);

const httpsUrl = (u) => (typeof u === "string" && /^https:\/\/[^\s{}]+$/.test(u) ? u : undefined);
const uniq = (xs) => [...new Set(xs.filter(Boolean))];
const norm = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const kebab = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A clean service name from an API title: "Stripe API v1" -> "Stripe". */
function cleanTitle(t) {
  const out = String(t ?? "")
    .replace(/\(.*?\)|\{.*$|\[.*?\]/g, " ")
    .replace(/^(swagger|the)\s+(?=\S+\s+api\b)/i, "")
    .replace(/\s+(platform|developer|developers)\s+api\b/i, " API")
    .replace(/\b(v|version\s*)\d[\w.]*\b/gi, " ")
    .replace(/\b(rest(ful)?|public|open|web|http|json)?\s*api(s)?\b.*$/i, " ")
    .replace(/\s+(reference|documentation|specification|spec|service)\s*$/i, " ")
    .replace(/[\s\-–:|,]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // A title that is only a host or a path says nothing; the caller falls back to the brand.
  return /^[\w.-]+\.[a-z]{2,}(:\d+)?$/i.test(out) || /\.local$/.test(out) ? "" : out;
}

// Domain labels too plain to name a service by: "api.video" stays "api.video".
const GENERIC_LABELS = new Set(["api", "apis", "data", "link", "app", "my", "get", "go", "web", "dev", "open", "the", "use", "try"]);

/** "youneedabudget.com" -> "Youneedabudget". */
const labelName = (provider) => {
  const l = provider.split(".")[0];
  return l.charAt(0).toUpperCase() + l.slice(1);
};

/** The words every title starts with: ["Adyen Fund", "Adyen Checkout"] -> "Adyen". */
function commonPrefix(titles) {
  const split = titles.filter(Boolean).map((t) => t.split(" "));
  if (split.length < 2) return "";
  const out = [];
  for (let i = 0; i < split[0].length && split.every((w) => w[i] && w[i].toLowerCase() === split[0][i].toLowerCase()); i++) out.push(split[0][i]);
  return out.join(" ");
}

// Big providers whose many APIs share one sign-in: one entry under one name.
const PROVIDER_NAMES = {
  "googleapis.com": "Google APIs",
  "azure.com": "Microsoft Azure",
  "amazonaws.com": "Amazon Web Services",
  "microsoft.com": "Microsoft",
  "apisetu.gov.in": "API Setu",
  "windows.net": "Microsoft Azure Storage",
  "hubapi.com": "HubSpot",
  "nexmo.com": "Vonage (Nexmo)",
  "ndhm.gov.in": "NDHM (India health ID)",
  "vtex.local": "VTEX",
  "openbanking.org.uk": "Open Banking UK",
  "whapi.com": "William Hill",
};

// ------------------------------------------------------------------ simple-icons

/** simple-icons' own slug rule (titleToSlug). */
function titleToSlug(title) {
  const map = { "+": "plus", ".": "dot", "&": "and", đ: "d", ħ: "h", ı: "i", ĸ: "k", ŀ: "l", ł: "l", ß: "ss", ŧ: "t" };
  return title
    .toLowerCase()
    .replace(/[+.&đħıĸŀłßŧ]/g, (c) => map[c])
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
}

async function loadIcons() {
  let dir = opt("icons") ? resolve(opt("icons")) : join(cache, "simple-icons", "package");
  if (!existsSync(join(dir, "data", "simple-icons.json"))) {
    const tgz = await cached(`simple-icons-${ICONS_VERSION}.tgz`, `https://registry.npmjs.org/simple-icons/-/simple-icons-${ICONS_VERSION}.tgz`);
    if (!tgz) throw new Error("No simple-icons copy in the cache; run without --offline or pass --icons");
    mkdirSync(join(cache, "simple-icons"), { recursive: true });
    // Unpacked into its own folder; only the JSON data and SVG files are read, nothing is run.
    execFileSync("tar", ["-xzf", tgz.replace(/\\/g, "/"), "-C", join(cache, "simple-icons").replace(/\\/g, "/"), "--force-local"], { stdio: "inherit" });
    dir = join(cache, "simple-icons", "package");
  }
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const raw = JSON.parse(readFileSync(join(dir, "data", "simple-icons.json"), "utf8"));
  const data = Array.isArray(raw) ? raw : raw.icons;
  const files = new Set(readdirSync(join(dir, "icons")));
  const icons = data
    .map((i) => ({ ...i, slug: i.slug ?? titleToSlug(i.title) }))
    .filter((i) => files.has(`${i.slug}.svg`));
  const pathOf = (slug) => /<path d="([^"]+)"/.exec(readFileSync(join(dir, "icons", `${slug}.svg`), "utf8"))?.[1];
  // Lookups: exact title, aliases, and slug.
  const byName = new Map();
  for (const i of icons) {
    for (const n of [i.title, ...(i.aliases?.aka ?? []), ...Object.values(i.aliases?.loc ?? {}), ...(i.aliases?.dup ?? []).map((d) => d.title)]) {
      if (n && !byName.has(norm(n))) byName.set(norm(n), i);
    }
  }
  const bySlug = new Map(icons.map((i) => [i.slug, i]));
  return { version: pkg.version, byName, bySlug, pathOf };
}

// ------------------------------------------------------------------ security schemes -> credential kinds

/** The ways in from one spec's security schemes, OpenAPI 3 or Swagger 2. */
function schemesOf(spec) {
  const out = [];
  const list = spec.components?.securitySchemes ?? spec.securityDefinitions ?? {};
  for (const s of Object.values(list)) {
    if (!s || typeof s !== "object" || s.$ref) continue;
    const t = String(s.type ?? "").toLowerCase();
    if (t === "apikey") {
      const where = String(s.in ?? "").toLowerCase();
      const name = String(s.name ?? "").trim();
      if (!name || (where !== "header" && where !== "query")) continue;
      if (where === "header" && /^authorization$/i.test(name)) out.push({ kind: "key", sentAs: { in: "header", name: "Authorization" } });
      else if (where === "header") out.push({ kind: "header", sentAs: { in: "header", name } });
      else out.push({ kind: "key", sentAs: { in: "query", name } });
    } else if (t === "http") {
      const scheme = String(s.scheme ?? "").toLowerCase();
      if (scheme === "basic") out.push({ kind: "basic" });
      else if (scheme === "bearer") out.push({ kind: "key", sentAs: { in: "header", name: "Authorization", prefix: "Bearer " } });
    } else if (t === "basic") out.push({ kind: "basic" });
    else if (t === "oauth2") {
      // OpenAPI 3: flows.authorizationCode / clientCredentials. Swagger 2: flow accessCode / application.
      const flows = s.flows
        ? [s.flows.authorizationCode && { ...s.flows.authorizationCode, flow: "authorizationCode" }, s.flows.clientCredentials && { ...s.flows.clientCredentials, flow: "clientCredentials" }]
        : [s.flow === "accessCode" && { ...s, flow: "authorizationCode" }, s.flow === "application" && { ...s, flow: "clientCredentials" }];
      for (const f of flows.filter(Boolean)) {
        const tokenUrl = httpsUrl(f.tokenUrl);
        if (!tokenUrl) continue;
        const authorizationUrl = f.flow === "authorizationCode" ? httpsUrl(f.authorizationUrl) : undefined;
        if (f.flow === "authorizationCode" && !authorizationUrl) continue;
        out.push({
          kind: "oauth-app",
          oauth: {
            flow: f.flow,
            ...(authorizationUrl ? { authorizationUrl } : {}),
            tokenUrl,
            // Scope names only; their descriptions stay with the provider.
            scopes: Object.keys(f.scopes ?? {}).filter((k) => k.length <= 200).slice(0, 200),
          },
        });
      }
    }
  }
  return out;
}

function hostsOf(spec) {
  const fromServers = (spec.servers ?? []).map((s) => domainOf(s?.url));
  const fromHost = spec.host ? [domainOf(spec.host)] : [];
  return uniq([...fromServers, ...fromHost]);
}

// ------------------------------------------------------------------ build

const listFile = await cached("list.json", "https://api.apis.guru/v2/list.json");
if (!listFile) throw new Error("No list.json in the cache; run without --offline");
const list = JSON.parse(readFileSync(listFile, "utf8"));

// One API per provider: the one without a service name, else the one with the shortest title.
const providers = new Map();
for (const [key, api] of Object.entries(list)) {
  const v = api.versions?.[api.preferred];
  if (!v) continue;
  const [provider, service] = key.split(":");
  const entry = { key, provider, service: service ?? "", title: v.info?.title ?? provider, url: v.swaggerUrl, origin: v.info?.["x-origin"]?.[0]?.url, logo: v.info?.["x-logo"]?.url, unofficial: !!v.info?.["x-unofficialSpec"] };
  const all = providers.get(provider) ?? [];
  all.push(entry);
  providers.set(provider, all);
}
const icons = await loadIcons();

/** The brand behind a provider's domain, when simple-icons has it: "1password.com" -> 1Password. */
function brandOf(provider) {
  const label = norm(provider.split(".")[0]);
  if (label.length < 3) return undefined;
  return icons.bySlug.get(label) ?? icons.byName.get(label);
}

const picks = [...providers.entries()].map(([provider, apis]) => {
  apis.sort((a, b) => (a.service ? 1 : 0) - (b.service ? 1 : 0) || cleanTitle(a.title).length - cleanTitle(b.title).length || a.key.localeCompare(b.key));
  const titles = uniq(apis.map((a) => cleanTitle(a.title)));
  const prefix = commonPrefix(titles);
  const label = provider.split(".")[0];
  const fallback = (titles.length === 1 ? titles[0] : prefix.length >= 3 ? prefix : "") || (GENERIC_LABELS.has(label) ? provider : labelName(provider));
  const brand = brandOf(provider);
  // "twitter.com" finds X by its alias: "X (Twitter)".
  const brandName = brand && (norm(brand.title) === norm(label) ? brand.title : `${brand.title} (${labelName(provider)})`);
  return { ...apis[0], provider, apiCount: apis.length, alternates: apis.slice(1), name: PROVIDER_NAMES[provider] ?? brandName ?? fallback, fallback, fromBrand: !PROVIDER_NAMES[provider] && !!brand };
});

let downloaded = 0;
const specFile = (api) => join("specs", `${api.key.replace(/[^A-Za-z0-9._-]+/g, "_")}.json`);
async function specOf(api, maxBytes) {
  const file = specFile(api);
  const had = existsSync(join(cache, file));
  // Very large definitions (GitHub's are about 10 MB each) are dropped when only tried as an alternate.
  const at = await cached(file, api.url, maxBytes);
  if (!at) return { error: offline ? "not in the cache" : `skipped: over ${maxBytes} bytes` };
  if (!had) downloaded++;
  return JSON.parse(readFileSync(at, "utf8"));
}
const usable = (spec, p) => spec && !spec.error && schemesOf(spec).length > 0 && hostsOf(spec).some((h) => h === p.provider || !SHARED_HOSTS.has(h));

const specs = await pool(picks, 8, (p) => specOf(p));

// A provider whose first API names no sign-in method or no fixed host: try its other APIs in turn, keeping the first
// that does. Only the providers that need it, and only until one fits.
let fromAlternate = 0;
let altTried = 0;
await pool(picks, 6, async (p, i) => {
  if (usable(specs[i], p)) return;
  // At most 30 tries a provider: a big family (Azure has 650 APIs) shares one sign-in, so more seldom helps.
  for (const alt of p.alternates.slice(0, 30)) {
    altTried++;
    const spec = await specOf(alt, 5_000_000).catch((e) => ({ error: String(e) }));
    if (!usable(spec, p)) continue;
    specs[i] = spec;
    Object.assign(p, { key: alt.key, url: alt.url, origin: alt.origin });
    fromAlternate++;
    return;
  }
});

const noIcon = [];
const iconRestricted = [];
const usedIcons = new Map();

function iconFor(name, provider) {
  const first = norm(name.split(/\s+/)[0]);
  const i = brandOf(provider) ?? icons.byName.get(norm(name)) ?? (first.length >= 4 && first === norm(provider.split(".")[0]) ? icons.byName.get(first) : undefined);
  if (!i) return null;
  // Icons with a licence of their own (other than CC0) are left out; the project's CC0 covers the rest.
  if (i.license && i.license.type !== "CC0-1.0") {
    iconRestricted.push({ name, slug: i.slug, license: i.license.type ?? "custom" });
    return null;
  }
  if (!usedIcons.has(i.slug)) {
    const path = icons.pathOf(i.slug);
    if (!path) return null;
    usedIcons.set(i.slug, { title: i.title, hex: i.hex, path, ...(i.guidelines ? { guidelines: i.guidelines } : {}) });
  }
  return { slug: i.slug, color: `#${i.hex}` };
}

const services = [];
const skipped = { noSpec: 0, noScheme: 0, noHost: 0, multi: [] };
const seen = new Set();
picks.forEach((p, i) => {
  const spec = specs[i];
  if (!spec || spec.error) return void skipped.noSpec++;
  const hosts = hostsOf(spec).filter((h) => h === p.provider || !SHARED_HOSTS.has(h));
  const ways = schemesOf(spec);
  if (!ways.length) {
    if (p.apiCount > 1) skipped.multi.push(p.provider);
    return void skipped.noScheme++;
  }
  if (!hosts.length) return void skipped.noHost++;
  // A spec filed under a brand's domain but served elsewhere (the directory has a few) keeps its own title.
  const trusted = !p.fromBrand || hosts.includes(p.provider);
  const name = (trusted ? p.name : p.fallback) || p.provider;
  const icon = trusted ? iconFor(name, p.provider) : null;
  if (!icon) noIcon.push(name);
  const base = kebab(name) || kebab(p.provider);
  const source = { from: "apis.guru", api: p.key, ...(p.origin && /^https?:\/\//.test(p.origin) ? { spec: p.origin } : {}) };

  // The simplest way to sign in becomes the main entry; an OAuth app gets its own.
  const order = { key: 0, header: 1, basic: 2 };
  const direct = ways.filter((w) => w.kind !== "oauth-app").sort((a, b) => order[a.kind] - order[b.kind]);
  const oauth = ways.find((w) => w.kind === "oauth-app" && w.oauth.flow === "authorizationCode") ?? ways.find((w) => w.kind === "oauth-app");
  const push = (entry) => {
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    services.push(entry);
  };
  if (direct[0]) {
    push({ id: base, name, kind: direct[0].kind, hosts, ...(direct[0].sentAs ? { sentAs: direct[0].sentAs } : {}), ...(icon ? { icon } : {}), source });
  }
  if (oauth) {
    const oauthHosts = uniq([...hosts, domainOf(oauth.oauth.tokenUrl), oauth.oauth.authorizationUrl && domainOf(oauth.oauth.authorizationUrl)]).filter((h) => h === p.provider || !SHARED_HOSTS.has(h));
    push({ id: `${base}-oauth`, name: `${name} OAuth app`, kind: "oauth-app", hosts: oauthHosts, oauth: oauth.oauth, ...(icon ? { icon } : {}), source });
  }
});
services.sort((a, b) => a.name.localeCompare(b.name, "en"));

// Logos for the services Ubyss lists itself (CREDENTIAL_SERVICES), keyed by the same slug when simple-icons has it.
const ours = readFileSync(join(root, "packages/contract/src/credentials.ts"), "utf8");
for (const m of ours.matchAll(/\{ id: "([^"]+)", name: "([^"]+)"/g)) {
  const i = icons.bySlug.get(m[1]) ?? icons.byName.get(norm(m[2])) ?? icons.byName.get(norm(m[2].split(" ")[0]));
  if (!i || (i.license && i.license.type !== "CC0-1.0") || usedIcons.has(m[1])) continue;
  const path = icons.pathOf(i.slug);
  if (path) usedIcons.set(m[1] === i.slug ? i.slug : m[1], { title: i.title, hex: i.hex, path, ...(i.guidelines ? { guidelines: i.guidelines } : {}) });
}

// ------------------------------------------------------------------ write the package

const pkgVersion = JSON.parse(existsSync(join(outDir, "package.json")) ? readFileSync(join(outDir, "package.json"), "utf8") : '{"version":"0.1.0"}').version;
mkdirSync(outDir, { recursive: true });
const sources = {
  apisGuru: { name: "APIs.guru openapi-directory", url: "https://github.com/APIs-guru/openapi-directory", license: "CC0-1.0" },
  simpleIcons: { name: "simple-icons", version: icons.version, url: "https://github.com/simple-icons/simple-icons", license: "CC0-1.0" },
};
writeFileSync(join(outDir, "catalogue.json"), JSON.stringify({ license: "CC0-1.0", sources, count: services.length, services }, null, 1) + "\n");
writeFileSync(join(outDir, "icons.json"), JSON.stringify({ license: "CC0-1.0", source: sources.simpleIcons, notice: "Logos are trademarks of their owners, shown for identification only", icons: Object.fromEntries([...usedIcons].sort(([a], [b]) => a.localeCompare(b))) }) + "\n");
writeFileSync(
  join(outDir, "no-icon.json"),
  JSON.stringify({ count: noIcon.length, withOwnLicence: iconRestricted, names: [...new Set(noIcon)].sort() }, null, 1) + "\n",
);

const TYPES = `/** How a credential is used: one key or token, a username and password, a named header, or an OAuth app. */
export type CredentialKind = "key" | "basic" | "header" | "oauth-app";

export interface CatalogueService {
  /** Stable id, kebab case. An OAuth app's id ends in "-oauth". */
  id: string;
  name: string;
  kind: CredentialKind;
  /** Registrable domains the credential may be sent to. */
  hosts: string[];
  /** Where the key goes on each request, when the API says. */
  sentAs?: { in: "header" | "query"; name: string; prefix?: string };
  /** For kind "oauth-app". */
  oauth?: { flow: "authorizationCode" | "clientCredentials"; authorizationUrl?: string; tokenUrl: string; scopes: string[] };
  /** A simple-icons slug and the brand's colour. The path is in icons.json. */
  icon?: { slug: string; color: string };
  source: { from: "apis.guru"; api: string; spec?: string };
}

export interface CatalogueIcon {
  title: string;
  /** Brand colour, hex without "#". */
  hex: string;
  /** SVG path data on a 24 by 24 grid. */
  path: string;
  /** The brand's guidelines for its logo, where it has some. */
  guidelines?: string;
}
`;
writeFileSync(
  join(outDir, "index.ts"),
  `// Generated by scripts/credential-catalogue.mjs. Do not edit by hand.\n${TYPES}
import catalogue from "./catalogue.json" with { type: "json" };

export const SERVICES = catalogue.services as CatalogueService[];

/** Logos, loaded on demand: they are most of the package's weight. */
export async function loadIcons(): Promise<Record<string, CatalogueIcon>> {
  return ((await import("./icons.json", { with: { type: "json" } })).default as { icons: Record<string, CatalogueIcon> }).icons;
}
`,
);
writeFileSync(
  join(outDir, "index.js"),
  `// Generated by scripts/credential-catalogue.mjs. Do not edit by hand.
import catalogue from "./catalogue.json" with { type: "json" };

export const SERVICES = catalogue.services;

export async function loadIcons() {
  return (await import("./icons.json", { with: { type: "json" } })).default.icons;
}
`,
);
writeFileSync(
  join(outDir, "index.d.ts"),
  `// Generated by scripts/credential-catalogue.mjs. Do not edit by hand.\n${TYPES}
export declare const SERVICES: CatalogueService[];
export declare function loadIcons(): Promise<Record<string, CatalogueIcon>>;
`,
);
writeFileSync(
  join(outDir, "package.json"),
  JSON.stringify(
    {
      name: "@ubyss/credential-catalogue",
      version: pkgVersion,
      description: `Credential types for ${services.length} APIs: hosts, how the secret is sent, OAuth URLs and scopes, with brand icons. Open data.`,
      license: "CC0-1.0",
      type: "module",
      main: "./index.js",
      types: "./index.d.ts",
      exports: {
        ".": { types: "./index.d.ts", default: "./index.js" },
        "./catalogue.json": "./catalogue.json",
        "./icons.json": "./icons.json",
        "./no-icon.json": "./no-icon.json",
      },
      files: ["index.js", "index.d.ts", "index.ts", "catalogue.json", "icons.json", "no-icon.json", "README.md", "LICENSE"],
      sideEffects: false,
      keywords: ["credentials", "api", "oauth", "openapi", "catalogue", "icons"],
      repository: { type: "git", url: "https://github.com/ubyss/ubyss" },
      publishConfig: { access: "public" },
    },
    null,
    2,
  ) + "\n",
);
writeFileSync(
  join(outDir, "LICENSE"),
  `The data in this package (catalogue.json, icons.json, no-icon.json) and its code are dedicated to the public domain
under CC0 1.0 Universal: https://creativecommons.org/publicdomain/zero/1.0/legalcode

To the extent possible under law, the authors have waived all copyright and related or neighbouring rights to this
work. No trademark or patent rights are waived.

Logos are trademarks of their respective owners and are included for identification only. Their use does not imply
endorsement. Check each brand's guidelines (the "guidelines" field in icons.json) before using a logo elsewhere.

This licence covers this package only. The rest of the Ubyss repository is proprietary and under its own licence.
`,
);
const byKind = (k) => services.filter((s) => s.kind === k).length;
writeFileSync(
  join(outDir, "README.md"),
  `# @ubyss/credential-catalogue

Credential types for ${services.length} APIs, as open data: who issues the credential, which hosts it may be sent to,
how it is sent, and for OAuth apps the authorization and token URLs and scope names. ${services.filter((s) => s.icon).length} services come
with a brand icon.

| Kind | Entries |
|---|---|
| \`key\` (one key or token) | ${byKind("key")} |
| \`header\` (a named header) | ${byKind("header")} |
| \`basic\` (username and password) | ${byKind("basic")} |
| \`oauth-app\` (client ID and secret) | ${byKind("oauth-app")} |

\`\`\`ts
import { SERVICES, loadIcons } from "@ubyss/credential-catalogue";

const stripe = SERVICES.find((s) => s.id === "stripe");
const icons = await loadIcons(); // { [slug]: { title, hex, path } }, path on a 24 by 24 grid
\`\`\`

Each entry: \`id\`, \`name\`, \`kind\`, \`hosts\`, optional \`sentAs\` (\`{ in: "header" | "query", name, prefix? }\`), optional
\`oauth\` (\`{ flow, authorizationUrl?, tokenUrl, scopes }\`), optional \`icon\` (\`{ slug, color }\`) and \`source\`.

## Sources

- **[APIs.guru openapi-directory](https://github.com/APIs-guru/openapi-directory)**, CC0 1.0. One API per provider;
  only facts are taken from its OpenAPI definitions (server hosts, security scheme types, header and query parameter
  names, OAuth URLs and scope names). No descriptions or other text are copied.
- **[simple-icons](https://github.com/simple-icons/simple-icons) ${icons.version}**, CC0 1.0. Slug, brand colour and
  SVG path. Icons that carry a licence of their own are left out; \`no-icon.json\` lists every service without an icon
  and the icons skipped for their licence.

Regenerate with \`node scripts/credential-catalogue.mjs\` in the Ubyss repository.

## Licence

The data and code are dedicated to the public domain under [CC0 1.0](./LICENSE). This covers this package only; the rest of the
Ubyss repository is proprietary and under its own licence.

**Logos are trademarks of their respective owners and are shown for identification only.** Their inclusion does not
imply endorsement by, or affiliation with, the brand. Follow each brand's guidelines (\`guidelines\` in icons.json) when
using a logo. Service names are likewise the property of their owners.

The catalogue is generated from public API definitions and may be incomplete or out of date. Check a service's own
documentation before relying on a host or scope.
`,
);

console.log(`Providers in APIs.guru: ${picks.length}; downloaded ${downloaded} specs this run`);
console.log(`Other APIs tried for providers whose first did not fit: ${altTried}; providers filled from one: ${fromAlternate}`);
console.log(`Skipped: ${skipped.noSpec} without a spec, ${skipped.noScheme} without a usable security scheme, ${skipped.noHost} without a fixed host`);
console.log(`Services: ${services.length}  (key ${byKind("key")}, header ${byKind("header")}, basic ${byKind("basic")}, oauth-app ${byKind("oauth-app")})`);
console.log(`Icons: ${services.filter((s) => s.icon).length} services with one, ${usedIcons.size} logos from simple-icons ${icons.version}; ${new Set(noIcon).size} services without one; ${iconRestricted.length} skipped for their own licence`);
console.log(`Wrote ${outDir}`);

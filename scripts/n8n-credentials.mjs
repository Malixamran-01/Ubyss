#!/usr/bin/env node
// Reads n8n's list of credential types and turns each into a candidate entry for CREDENTIAL_SERVICES
// (packages/contract/src/credentials.ts): kind, the hosts it may be sent to, and the fields it asks for.
//
// n8n publishes the list as dist/types/credentials.json in its n8n-nodes-base package (about 400 types).
// Only facts are kept: service names, hosts, field names and how the key is sent. n8n's descriptions,
// notices and icons are left out.
//
//   node scripts/n8n-credentials.mjs                  latest n8n-nodes-base, from unpkg
//   node scripts/n8n-credentials.mjs --version 3.7.4  a pinned release
//   node scripts/n8n-credentials.mjs --file x.json    a credentials.json you already have
//   node scripts/n8n-credentials.mjs --out dir        where to write (default dist/n8n-credentials)
//
// Writes:
//   credentials.json  every type, with its fields, kind, hosts and whether it fits as is
//   services.ts       ready-to-paste CREDENTIAL_SERVICES lines for the ones that fit and that we lack
// and prints a summary.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const outDir = resolve(root, opt("out") ?? "dist/n8n-credentials");

async function load() {
  const file = opt("file");
  if (file) return { list: JSON.parse(readFileSync(file, "utf8")), source: file };
  const version = opt("version") ?? "latest";
  const url = `https://unpkg.com/n8n-nodes-base@${version}/dist/types/credentials.json`;
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`${url}: ${res.status} ${res.statusText}`);
  // unpkg redirects "latest" to the exact version; keep it so the output says which one it read.
  return { list: await res.json(), source: res.url };
}

// n8n's own building blocks: generic HTTP auth and the bases other types extend. Not services.
const GENERIC = new Set([
  "httpBasicAuth", "httpBearerAuth", "httpDigestAuth", "httpHeaderAuth", "httpMultipleHeadersAuth",
  "httpCustomAuth", "httpQueryAuth", "httpTemplatedCustomAuth", "oAuth1Api", "oAuth2Api",
]);
const OAUTH2_BASES = new Set(["oAuth2Api", "microsoftOAuth2Api", "googleOAuth2Api", "atlassianOAuth2Api", "facebookGraphApiOAuth2Api"]);
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "ne", "or"]);

/** The domain a URL belongs to, with any {{ template }} parts removed: "=https://{{x}}.myshopify.com/a" -> "myshopify.com". */
function domainOf(raw) {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/^=/, "").replace(/\{\{[^}]*\}\}/g, "x").trim();
  let host;
  try {
    host = new URL(s).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!host.includes(".") || /^[\d.]+$/.test(host) || host === "localhost") return null;
  const labels = host.split(".").filter((l) => l && l !== "x");
  if (labels.length < 2) return null;
  const n = labels.length >= 3 && SECOND_LEVEL.has(labels.at(-2)) && labels.at(-1).length === 2 ? 3 : 2;
  return labels.slice(-n).join(".");
}

/** Every URL-looking string in a value, deeply. */
function urls(v, out = []) {
  if (typeof v === "string") {
    if (/^=?https?:\/\//.test(v)) out.push(v);
  } else if (Array.isArray(v)) v.forEach((x) => urls(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => urls(x, out));
  return out;
}

const slug = (name) =>
  name
    .replace(/(OAuth2?)?Api$/i, (m) => (/oauth/i.test(m) ? "-oauth" : ""))
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase();

const label = (displayName) =>
  displayName.replace(/\s+OAuth2 API$/i, " OAuth app").replace(/\s+API$/i, "").trim();

function convert(c, byName) {
  const chain = [];
  for (let at = c; at; at = at.extends?.[0] ? byName.get(at.extends[0]) : undefined) chain.push(at.name);
  const props = (c.properties ?? []).filter((p) => p.type !== "notice" && p.type !== "hidden");
  const secrets = props.filter((p) => p.typeOptions?.password).map((p) => p.name);
  const plain = props.filter((p) => !p.typeOptions?.password).map((p) => p.name);
  const auth = c.authenticate?.properties ?? {};
  const headers = Object.keys(auth.headers ?? {});
  const qs = Object.keys(auth.qs ?? {});

  let kind;
  let header;
  if (chain.some((n) => OAUTH2_BASES.has(n))) kind = "oauth-app";
  else if (chain.includes("oAuth1Api")) kind = "oauth1";
  else if (auth.auth || chain.includes("httpBasicAuth")) kind = "basic";
  else if (headers.length === 1 && !/^authorization$/i.test(headers[0])) {
    kind = "header";
    header = headers[0];
  } else if (qs.length === 1 && headers.length === 0) {
    kind = "query";
    header = qs[0];
  } else kind = "key";

  // Hosts: the test request, the OAuth URLs and any other fixed URL in its fields.
  const hosts = [
    ...new Set(
      [...urls(c.test), ...urls((c.properties ?? []).map((p) => p.default)), ...urls(c.authenticate)]
        .map(domainOf)
        .filter(Boolean),
    ),
  ];

  // Our four kinds have fixed parts: key {key}, basic {username, password}, header {name, value},
  // oauth-app {clientId, clientSecret}. Anything else (a subdomain, a region, a second secret) belongs
  // in the connection's settings, or the type does not fit as is.
  const fitsParts =
    (kind === "key" && secrets.length === 1) ||
    (kind === "header" && secrets.length === 1) ||
    (kind === "basic" && secrets.length === 1 && plain.length <= 2) ||
    kind === "oauth-app";
  const reasons = [];
  if (kind === "oauth1") reasons.push("OAuth 1, which Ubyss does not support");
  if (kind === "query") reasons.push("key sent as a query parameter");
  if (!fitsParts && kind !== "oauth1" && kind !== "query") reasons.push(`${secrets.length} secret fields`);
  if (!hosts.length) reasons.push("no fixed host (self-hosted or per-account URL)");

  const docs = typeof c.documentationUrl === "string" && /^https?:\/\//.test(c.documentationUrl) ? c.documentationUrl : undefined;
  return {
    n8nName: c.name,
    id: slug(c.name),
    name: label(c.displayName),
    kind,
    ...(header ? { header } : {}),
    hosts,
    ...(docs ? { docs } : {}),
    secretFields: secrets,
    otherFields: plain,
    fits: reasons.length === 0,
    ...(reasons.length ? { why: reasons } : {}),
  };
}

const { list, source } = await load();
if (!Array.isArray(list)) throw new Error("Expected an array of credential types");
const byName = new Map(list.map((c) => [c.name, c]));
const all = list.filter((c) => !c.hidden && !GENERIC.has(c.name) && !c.genericAuth).map((c) => convert(c, byName));

// Skip services we already list, by id or by host.
const ours = readFileSync(join(root, "packages/contract/src/credentials.ts"), "utf8");
const haveIds = new Set([...ours.matchAll(/\bid: "([^"]+)"/g)].map((m) => m[1]));
const haveHosts = new Set([...ours.matchAll(/hosts: \[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((h) => h[1])));
const fresh = all.filter((s) => s.fits && !haveIds.has(s.id) && !(s.kind !== "oauth-app" && s.hosts.every((h) => haveHosts.has(h))));

// "header" here is ours: the header's name is a plain part, so a preset name rides along as a comment.
const line = (s) =>
  `  { id: ${JSON.stringify(s.id)}, name: ${JSON.stringify(s.name)}, kind: ${JSON.stringify(s.kind)}, hosts: ${JSON.stringify(s.hosts)}${s.docs ? `, docs: ${JSON.stringify(s.docs)}` : ""} },${s.header ? ` // sent as ${s.header}` : ""}`;

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "credentials.json"), JSON.stringify({ source, count: all.length, services: all }, null, 2) + "\n");
writeFileSync(
  join(outDir, "services.ts"),
  `// From ${source}: ${fresh.length} services that fit Ubyss's credential kinds and are not in CREDENTIAL_SERVICES yet.\n` +
    `// Check each before pasting: hosts are read from n8n's test request and OAuth URLs, docs links are often missing.\n` +
    fresh.map(line).join("\n") +
    "\n",
);

const count = (f) => all.filter(f).length;
console.log(`Read ${list.length} credential types from ${source}`);
console.log(`Services: ${all.length} (left out ${list.length - all.length} generic or hidden)`);
for (const k of ["key", "header", "basic", "oauth-app", "query", "oauth1"]) console.log(`  ${k.padEnd(10)} ${count((s) => s.kind === k)}`);
console.log(`Fit as is: ${count((s) => s.fits)}; new to Ubyss: ${fresh.length}`);
console.log(`Wrote ${join(outDir, "credentials.json")} and services.ts`);

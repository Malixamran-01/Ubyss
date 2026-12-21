/**
 * App logos. Every catalogue entry and connection names its logo as a path on
 * this server ("/v1/logos/site/notion.so"); the server fetches the image once,
 * keeps it in memory and serves it, so browsers load nothing from third
 * parties. A fallback favicon service sees the requested public domain.
 *
 * The server only ever fetches from fixed hosts (the favicon services and
 * GitHub avatars) or, for icons a registry entry lists, from a short list of
 * public file hosts: a crafted path cannot make it reach an internal address.
 */

export type LogoKind = "site" | "github" | "icon";

/** Hosts an MCP registry icon may come from. */
const ICON_HOSTS = new Set([
  "raw.githubusercontent.com",
  "avatars.githubusercontent.com",
  "user-images.githubusercontent.com",
  "github.com",
  "cdn.jsdelivr.net",
  "unpkg.com",
  "static.modelcontextprotocol.io",
  "gitlab.com",
]);

const DOMAIN = /^(?=.{3,253}$)(?!-)[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63})*\.[a-z]{2,24}$/;
const GITHUB_USER = /^[a-z0-9](?:[a-z0-9-]{0,38})$/i;
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov", "edu", "or", "ne"]);
/** Leading labels that name a service rather than the brand: mcp.notion.com is Notion's. */
const SERVICE_LABEL = /^(www|mcp|api|app|apps|server|servers|remote|gateway|ai|cloud|my|dashboard|console|portal|connect)\d*$/;

const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const unb64url = (s: string) => Buffer.from(s, "base64url").toString("utf8");

/** The host of a URL or bare domain, lower case, or null. */
function hostOf(input: string): string | null {
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
    const h = u.hostname.toLowerCase().replace(/\.$/, "");
    return DOMAIN.test(h) ? h : null;
  } catch {
    return null;
  }
}

/** "mcp.eu.notion.com" -> "notion.com"; "shop.example.co.uk" -> "example.co.uk". */
export function brandDomain(input: string): string | null {
  const h = hostOf(input);
  if (!h) return null;
  const parts = h.split(".");
  const keep = parts.length >= 3 && SECOND_LEVEL.has(parts[parts.length - 2]!) && parts[parts.length - 1]!.length === 2 ? 3 : 2;
  return parts.slice(-keep).join(".");
}

/** A site's own host, without a service label in front ("mcp.linear.app" -> "linear.app"). */
export function siteDomain(input: string): string | null {
  const h = hostOf(input);
  if (!h) return null;
  const parts = h.split(".");
  const brand = brandDomain(h)!;
  while (parts.length > brand.split(".").length && SERVICE_LABEL.test(parts[0]!)) parts.shift();
  return parts.join(".");
}

export const siteLogo = (input: string | null | undefined): string | undefined => {
  const d = input ? siteDomain(input) : null;
  return d ? `/v1/logos/site/${d}` : undefined;
};
export const githubLogo = (user: string): string | undefined => (GITHUB_USER.test(user) ? `/v1/logos/github/${user.toLowerCase()}` : undefined);

/** A registry icon URL, when it is https on an allowed host. */
export function iconLogo(src: string | undefined): string | undefined {
  if (!src) return undefined;
  try {
    const u = new URL(src);
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.href.length > 512 || !ICON_HOSTS.has(u.hostname)) return undefined;
    return `/v1/logos/icon/${b64url(u.toString())}`;
  } catch {
    return undefined;
  }
}

/** Built-in modules and where their logo comes from, for connections made before the catalogue. */
const MODULE_SITES: Record<string, string> = {
  "ubyss/anthropic": "anthropic.com",
  "ubyss/ollama": "ollama.com",
  "ubyss/n8n": "n8n.io",
  "ubyss/google-drive": "drive.google.com",
  "ubyss/dropbox": "dropbox.com",
  "ubyss/onedrive": "onedrive.live.com",
  "ubyss/mega": "mega.io",
};

/** A connection's logo: from its catalogue entry when known, else from the address it calls. */
export function connectionLogo(moduleId: string, config: Record<string, unknown>, pluginLogo?: string): string | undefined {
  if (pluginLogo) return pluginLogo;
  if (MODULE_SITES[moduleId]) return siteLogo(MODULE_SITES[moduleId]);
  for (const key of ["url", "baseUrl", "endpoint", "host"]) {
    const v = config[key];
    if (typeof v !== "string" || !v) continue;
    const h = hostOf(v);
    // Local and private addresses have no public logo.
    if (!h || /(^|\.)(localhost|local|internal|lan)$/.test(h)) continue;
    return siteLogo(h);
  }
  return undefined;
}

// ----------------------------------------------------------------- fetching

interface Cached {
  at: number;
  logo: { type: string; body: Buffer } | null;
}

const DAY = 24 * 60 * 60_000;
const MAX_BYTES = 512 * 1024;
const MAX_ENTRIES = 4000;

// Match exact domains only. A lookalike host must not inherit an official mark.
const brands = new Map(Object.entries({
  "mail.google.com":"google-gmail", "gmail.com":"google-gmail", "drive.google.com":"google-drive",
  "calendar.google.com":"google-calendar", "meet.google.com":"google-meet", "ai.google.dev":"google-gemini-icon",
  "github.com":"github-icon", "slack.com":"slack-icon", "discord.com":"discord-icon", "notion.so":"notion-icon",
  "notion.com":"notion-icon", "anthropic.com":"anthropic-icon", "claude.ai":"claude-icon", "openai.com":"openai-icon",
  "linear.app":"linear-icon", "n8n.io":"n8n-icon", "vercel.com":"vercel-icon", "dropbox.com":"dropbox",
  "teams.microsoft.com":"microsoft-teams", "onedrive.live.com":"microsoft-onedrive", "cloudflare.com":"cloudflare-icon",
  "telegram.org":"telegram", "figma.com":"figma", "gitlab.com":"gitlab-icon", "atlassian.com":"atlassian-icon",
  "aws.amazon.com":"aws", "supabase.com":"supabase-icon", "airtable.com":"airtable-icon", "zapier.com":"zapier-icon",
}));

async function brandImage(name: string) {
  const { icons } = await import("@iconify-json/logos");
  const icon = icons.icons[name];
  if (!icon) return null;
  const width = icon.width ?? icons.width ?? 256, height = icon.height ?? icons.height ?? 256;
  return {type:"image/svg+xml", body:Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${icon.body}</svg>`)};
}

export class Logos {
  private readonly cache = new Map<string, Cached>();
  private readonly pending = new Map<string, Promise<Cached["logo"]>>();

  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  /** Where to look for one logo, best first. */
  private sources(kind: LogoKind, value: string): string[] {
    if (kind === "site") {
      const d = siteDomain(value);
      if (!d) return [];
      const brand = brandDomain(d)!;
      const out = [`https://www.google.com/s2/favicons?domain=${d}&sz=128`, `https://icons.duckduckgo.com/ip3/${d}.ico`];
      if (brand !== d) out.push(`https://www.google.com/s2/favicons?domain=${brand}&sz=128`);
      return out;
    }
    if (kind === "github") return GITHUB_USER.test(value) ? [`https://github.com/${value}.png?size=128`] : [];
    if (kind === "icon") {
      let src: string;
      try {
        src = unb64url(value);
      } catch {
        return [];
      }
      return iconLogo(src) ? [src] : [];
    }
    return [];
  }

  /** The image, or null when there is none to be had. */
  async get(kind: LogoKind, value: string): Promise<{ type: string; body: Buffer } | null> {
    const key = `${kind}:${value}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < (hit.logo ? 7 * DAY : DAY / 4)) return hit.logo;
    const running = this.pending.get(key);
    if (running) return running;
    const brand = kind === "site" && brands.get(value);
    const job = (async () => (brand ? await brandImage(brand) : null) ?? this.load(this.sources(kind, value)))().then((logo) => {
      if (this.cache.size >= MAX_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { at: Date.now(), logo });
      this.pending.delete(key);
      return logo;
    });
    this.pending.set(key, job);
    return job;
  }

  private async load(sources: string[]): Promise<Cached["logo"]> {
    for (const src of sources) {
      try {
        const signal = AbortSignal.timeout(6_000);
        let dest = new URL(src);
        let res: Response | undefined;
        for (let i=0;i<4;i++) {
          if (dest.protocol !== "https:" || dest.port || dest.username || dest.password ||
            (!ICON_HOSTS.has(dest.hostname) && !/^(www\.google\.com|icons\.duckduckgo\.com|([a-z0-9-]+\.)*gstatic\.com)$/.test(dest.hostname))) break;
          res = await this.fetchImpl(dest.href, { signal, redirect:"manual", headers:{accept:"image/*"} });
          if (res.ok) break;
          await res.body?.cancel();
          const location = res.headers.get("location");
          if (res.status < 300 || res.status >= 400 || !location) break;
          dest = new URL(location,dest);
        }
        if (!res?.body || !res.ok) continue;
        if (!res.ok) continue;
        // A redirect may only end on a host this module would fetch from itself.
        const end = new URL(res.url || src).hostname;
        if (!/(^|\.)(google\.com|gstatic\.com|duckduckgo\.com|github\.com|githubusercontent\.com)$/.test(end) && !ICON_HOSTS.has(end)) continue;
        const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
        if (!/^image\/(png|jpeg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon|avif)$/.test(type)) continue;
        const reader = res.body.getReader();
        const parts: Uint8Array[] = [];
        let length = 0;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          length += chunk.value.byteLength;
          if (length > MAX_BYTES) { await reader.cancel(); break; }
          parts.push(chunk.value);
        }
        if (length > MAX_BYTES) continue;
        const body = Buffer.concat(parts);
        // Tiny answers are the services' blank placeholders.
        if (body.length < 120 || body.length > MAX_BYTES) continue;
        return { type, body };
      } catch {
        continue;
      }
    }
    return null;
  }
}

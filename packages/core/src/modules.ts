import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivateAddress } from "./public-fetch";
import { NodeCallError, type AgentSkill, type KnowledgeSource, type ModuleDto, type ModelInfo, type ToolInfo, type WorkflowInfo } from "@ubyss/contract";
import { currentModuleId } from "./legacy";
import type { ConnectionHint, ModelCatalog } from "./catalog";
import { CAUSE_HEADER, causeHeader } from "./cause";
import type { UbyssModule, ModuleInstance, ModuleManifest } from "@ubyss/module-sdk";

/** Installed modules. Core never refers to one by product name (MOD-001). */
export class ModuleRegistry {
  private readonly modules = new Map<string, UbyssModule>();
  private readonly sources = new Map<string, ModuleDto["source"]>();

  constructor(modules: UbyssModule[] = []) {
    for (const m of modules) this.install(m);
  }

  /** Add a module. Ones the server admin added later are marked "installed" (MOD-002). */
  install(mod: UbyssModule, source: ModuleDto["source"] = "built-in"): void {
    this.modules.set(mod.manifest.id, mod);
    this.sources.set(mod.manifest.id, source);
  }

  /** Take a module out. Connections to it fail with "not installed" until it is back. */
  remove(id: string): void {
    this.modules.delete(id);
    this.sources.delete(id);
  }

  get(id: string): UbyssModule {
    const mod = this.modules.get(currentModuleId(id));
    if (!mod) throw new NodeCallError("not_found", `Module "${id}" is not installed.`, false);
    return mod;
  }

  has(id: string): boolean {
    return this.modules.has(currentModuleId(id));
  }

  list(): ModuleDto[] {
    return [...this.modules.values()].map((m) => toModuleDto(m.manifest, this.sources.get(m.manifest.id)));
  }
}

export function toModuleDto(manifest: ModuleManifest, source: ModuleDto["source"] = "built-in"): ModuleDto {
  return {
    id: manifest.id,
    version: manifest.version,
    name: manifest.name,
    description: manifest.description,
    ports: manifest.ports,
    docks: manifest.docks,
    reference: manifest.reference,
    permissions: { egress: [...manifest.permissions.egress], secrets: [...manifest.permissions.secrets] },
    source,
    configFields: manifest.config.map((f) => ({
      key: f.key,
      label: f.label,
      type: f.type,
      required: f.required,
      ...(f.placeholder !== undefined ? { placeholder: f.placeholder } : {}),
      ...(f.help !== undefined ? { help: f.help } : {}),
      ...(f.default !== undefined ? { default: f.default } : {}),
      ...(f.options ? { options: f.options.map((o) => ({ ...o })) } : {}),
    })),
  };
}

/**
 * Hosts a module may reach (MOD-010): "{config.key}" is the host of that URL
 * setting, and "{config.key[]}" a comma-separated list of hosts in that setting.
 */
export function allowedHosts(manifest: ModuleManifest, config: Record<string, unknown>): Set<string> {
  const hosts = new Set<string>();
  for (const entry of manifest.permissions.egress) {
    const list = /^\{config\.([A-Za-z0-9_]+)\[\]\}$/.exec(entry);
    if (list) {
      const value = config[list[1]!];
      if (typeof value === "string") for (const h of value.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean)) hosts.add(h);
      continue;
    }
    const placeholder = /^\{config\.([A-Za-z0-9_]+)\}$/.exec(entry);
    if (placeholder) {
      const value = config[placeholder[1]!];
      if (typeof value === "string" && value) {
        try {
          hosts.add(new URL(value).host);
        } catch {
          /* invalid URLs are rejected when the connection is saved */
        }
      }
    } else {
      hosts.add(entry);
    }
  }
  return hosts;
}

/**
 * Which private addresses connections may reach (UBYSS_PRIVATE_EGRESS). "all" suits a server on your own network
 * (local models, an internal API); a list allows only those hosts; none allows no private address at all. Cloud
 * metadata addresses are refused whatever this says.
 */
export interface EgressPolicy {
  privateHosts: "all" | string[];
  /** Tests pass their own resolver. */
  lookup?: (host: string) => Promise<string[]>;
}

const METADATA = (ip: string) => {
  const v = ip.toLowerCase();
  return /^169\.254\./.test(v) || v === "100.100.100.200" || v === "fd00:ec2::254" || /^::ffff:169\.254\./.test(v) || /^::ffff:a9fe:/.test(v);
};
const resolveHost = async (host: string): Promise<string[]> =>
  isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Refuse an address a connection must not reach under this policy. */
async function checkAddress(url: URL, policy: EgressPolicy, moduleId: string): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const addresses = await (policy.lookup ?? resolveHost)(host);
  if (addresses.some(METADATA)) throw new NodeCallError("invalid_request", `${moduleId} tried to reach ${url.host}, a cloud metadata address. That is never allowed.`, false);
  if (policy.privateHosts === "all") return;
  if (policy.privateHosts.some((h) => h.toLowerCase() === host || h.toLowerCase() === url.host.toLowerCase())) return;
  if (addresses.some(isPrivateAddress)) {
    throw new NodeCallError("invalid_request", `${moduleId} tried to reach ${url.host}, which is on a private network. The server admin can allow it with UBYSS_PRIVATE_EGRESS.`, false);
  }
}

export function egressFetch(manifest: ModuleManifest, config: Record<string, unknown>, base: typeof fetch = fetch, policy?: EgressPolicy): typeof fetch {
  const hosts = allowedHosts(manifest, config);
  const declared = (url: URL) => {
    // "*.example.com" allows any host under example.com (not example.com itself).
    if (!hosts.has(url.host) && ![...hosts].some((h) => h.startsWith("*.") && url.hostname.endsWith(h.slice(1)))) {
      throw new NodeCallError(
        "invalid_request",
        `Module ${manifest.id} tried to reach ${url.host}, which its manifest does not declare.`,
        false,
      );
    }
  };
  const once = (input: Parameters<typeof fetch>[0], url: URL, init?: RequestInit) => {
    // A request back to this server names the task that sent it, so a trigger it reaches can tell a loop.
    const cause = causeHeader(url);
    if (cause) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set(CAUSE_HEADER, cause);
      return base(input, { ...init, headers });
    }
    return base(input, init);
  };
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    let url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    declared(url);
    if (!policy) return once(input, url, init);
    await checkAddress(url, policy, manifest.id);
    // Redirects are followed here, so each hop is checked like the first (declared, and not private).
    const mode = init?.redirect ?? (input instanceof Request ? input.redirect : "follow");
    if (mode !== "follow") return once(input, url, init);
    let next: Parameters<typeof fetch>[0] = input;
    let opts: RequestInit | undefined = { ...init, redirect: "manual" };
    for (let hop = 0; hop <= 5; hop++) {
      const res = await once(next, url, opts);
      const location = res.headers.get("location");
      if (!REDIRECTS.has(res.status) || !location) return res;
      if (hop === 5) throw new NodeCallError("invalid_request", `${url.host} redirected too many times.`, false);
      url = new URL(location, url);
      declared(url);
      await checkAddress(url, policy, manifest.id);
      const method: string = (opts?.method ?? (next instanceof Request ? next.method : "GET")).toUpperCase();
      const keep: boolean = res.status === 307 || res.status === 308 || (method !== "POST" && res.status !== 303);
      const headers: Headers = new Headers(opts?.headers ?? (next instanceof Request ? next.headers : undefined));
      // Credentials never follow a redirect to another host.
      if (new URL(location, url).host !== new URL(typeof next === "string" ? next : next instanceof URL ? next.href : next.url).host) {
        headers.delete("authorization");
        headers.delete("cookie");
      }
      opts = keep ? { ...opts, headers, redirect: "manual" } : { ...opts, method: "GET", body: undefined, headers, redirect: "manual" };
      next = url.href;
    }
    throw new NodeCallError("invalid_request", `${url.host} redirected too many times.`, false);
  }) as typeof fetch;
}

/** What a connection offers, read from it at most once per ten minutes. */
type ListKind = "models" | "tools" | "skills" | "workflows" | "sources";
const LIST_MS = 10 * 60_000;

/** Live module instances, one per connection, rebuilt when the connection changes. */
export class ModuleRuntime {
  private readonly instances = new Map<string, { stamp: string; instance: ModuleInstance }>();
  /**
   * Lists by connection and kind. A read in progress is shared, so requests at the same moment call the
   * provider once; a read that started before the connection changed (or its lists were forgotten) is
   * not kept, so an older answer never replaces a newer one.
   */
  private readonly lists = new Map<string, { at: number; resolved?: unknown; value: Promise<unknown>; generation: number }>();
  private readonly generations = new Map<string, number>();
  private readonly hints = new Map<string, ConnectionHint>();
  /** Fills in prices and limits a module does not state (COST-008). */
  catalog: ModelCatalog | undefined;

  /** What the catalog needs to price a connection's models: its module and settings. */
  hint(connectionId: string, hint: ConnectionHint): void {
    this.hints.set(connectionId, hint);
  }

  /** True when a live instance was built from exactly these settings. */
  has(connectionId: string, stamp: string): boolean {
    return this.instances.get(connectionId)?.stamp === stamp;
  }

  get(connectionId: string, stamp: string, build: () => ModuleInstance): ModuleInstance {
    const cached = this.instances.get(connectionId);
    if (cached && cached.stamp === stamp) return cached.instance;
    void cached?.instance.close?.();
    const instance = build();
    this.instances.set(connectionId, { stamp, instance });
    this.forgetLists(connectionId);
    return instance;
  }

  private list<T>(connectionId: string, kind: ListKind, read: () => Promise<T>): Promise<T> {
    const key = `${connectionId}:${kind}`;
    const generation = this.generations.get(connectionId) ?? 0;
    const cached = this.lists.get(key);
    if (cached && cached.generation === generation && Date.now() - cached.at < LIST_MS) return cached.value as Promise<T>;
    const value = read();
    const entry = { at: Date.now(), value, generation, resolved: undefined as unknown };
    value.then(result => { entry.resolved = result; }, () => {});
    this.lists.set(key, entry);
    // A failed read is not kept: the next request tries again.
    value.catch(() => {
      if (this.lists.get(key) === entry) this.lists.delete(key);
    });
    return value;
  }

  cachedModels(connectionId: string): ModelInfo[] {
    const entry = this.lists.get(connectionId + ":models");
    return entry && Date.now() - entry.at < LIST_MS ? (entry.resolved as ModelInfo[] | undefined) ?? [] : [];
  }

  models(connectionId: string, instance: ModuleInstance): Promise<ModelInfo[]> {
    return this.list(connectionId, "models", async () => {
      const listed = (await instance.ports.model?.listModels()) ?? [];
      return this.catalog ? this.catalog.enrich(listed, this.hints.get(connectionId)) : listed;
    });
  }

  tools(connectionId: string, instance: ModuleInstance): Promise<ToolInfo[]> {
    return this.list(connectionId, "tools", async () => (await instance.ports.tool?.listTools()) ?? []);
  }

  skills(connectionId: string, instance: ModuleInstance): Promise<AgentSkill[]> {
    return this.list(connectionId, "skills", async () => (await instance.ports.agent?.listSkills()) ?? []);
  }

  workflows(connectionId: string, instance: ModuleInstance): Promise<WorkflowInfo[]> {
    return this.list(connectionId, "workflows", async () => (await instance.ports.workflow?.listWorkflows()) ?? []);
  }

  sources(connectionId: string, instance: ModuleInstance): Promise<KnowledgeSource[]> {
    return this.list(connectionId, "sources", async () => (await instance.ports.knowledge?.listSources()) ?? []);
  }

  /** Lists are read again on next use; a read already under way is not kept. */
  forgetLists(connectionId: string): void {
    this.generations.set(connectionId, (this.generations.get(connectionId) ?? 0) + 1);
    for (const kind of ["models", "tools", "skills", "workflows", "sources"] as const) this.lists.delete(`${connectionId}:${kind}`);
  }

  evict(connectionId: string): void {
    this.forgetLists(connectionId);
    const cached = this.instances.get(connectionId);
    void cached?.instance.close?.();
    this.instances.delete(connectionId);
  }
}

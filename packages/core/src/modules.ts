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

export function egressFetch(manifest: ModuleManifest, config: Record<string, unknown>, base: typeof fetch = fetch): typeof fetch {
  const hosts = allowedHosts(manifest, config);
  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    // "*.example.com" allows any host under example.com (not example.com itself).
    if (!hosts.has(url.host) && ![...hosts].some((h) => h.startsWith("*.") && url.hostname.endsWith(h.slice(1)))) {
      throw new NodeCallError(
        "invalid_request",
        `Module ${manifest.id} tried to reach ${url.host}, which its manifest does not declare.`,
        false,
      );
    }
    // A request back to this server names the task that sent it, so a trigger it reaches can tell a loop.
    const cause = causeHeader(url);
    if (cause) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set(CAUSE_HEADER, cause);
      return base(input, { ...init, headers });
    }
    return base(input, init);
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
  private readonly lists = new Map<string, { at: number; value: Promise<unknown>; generation: number }>();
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
    const entry = { at: Date.now(), value, generation };
    this.lists.set(key, entry);
    // A failed read is not kept: the next request tries again.
    value.catch(() => {
      if (this.lists.get(key) === entry) this.lists.delete(key);
    });
    return value;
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

import { newId, type PluginDto, type PluginFieldDto } from "@ubyss/contract";
import { json, type Db } from "@ubyss/db";
import { invalid } from "../errors";
import { DEFAULT_REGISTRY, fromRegistry, guessCategory } from "./directory";
import { FEATURED } from "./featured";
import { iconLogo, siteLogo } from "./logos";

type Fetch = typeof fetch;
type Source = "MCP" | "APIs.guru" | "health";
const specs = "https://api.apis.guru/v2/specs/";
const bound = (s: unknown, max: number) => typeof s === "string" ? s.replaceAll("\0", "").trim().slice(0, max) : "";

async function read(fetcher: Fetch, url: string, limit: number, stop: AbortSignal) {
  const res = await fetcher(url, { redirect: "error", signal: AbortSignal.any([stop, AbortSignal.timeout(30000)]) });
  if (!res.ok || !res.body) throw Error("Directory returned HTTP " + res.status);
  const reader = res.body.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const part = await reader.read();
    if (part.done) break;
    bytes += part.value.length;
    if (bytes > limit) {
      await reader.cancel();
      throw Error("Directory response too large");
    }
    chunks.push(part.value);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function specUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith(specs) || value.length > 500) return false;
  try { return new URL(value).href.startsWith(specs) && value.endsWith(".json"); } catch { return false; }
}

export function apiEntries(list: Record<string, { preferred: string; versions: Record<string, { swaggerUrl: string; info: Record<string, unknown> }> }>): PluginDto[] {
  const result: PluginDto[] = [];
  for (const [key, item] of Object.entries(list)) {
    const v = item?.versions?.[item.preferred];
    if (!v?.info || !specUrl(v.swaggerUrl) || !/^[\w.:-]{1,180}$/.test(key)) continue;
    const publisher = key.split(":")[0]!;
    const name = bound(v.info.title, 120) || key;
    const description = bound(v.info.description, 500).replace(/<[^>]*>/g, " ").slice(0, 210);
    const logo = iconLogo((v.info["x-logo"] as {url?:string} | undefined)?.url) ?? siteLogo(publisher);
    result.push({
      id: "oas:" + key, name, description, publisher, category: guessCategory(name+" "+description),
      source: "directory", registry: "APIs.guru", kind: "api", moduleId: "ubyss/http-api", verified: false,
      auth: "none", fields: [], values: { openapiUrl: v.swaggerUrl }, ...(logo ? {logo} : {}),
    });
  }
  return result;
}

// Only fetch a known registry spec. Never contact a community host during discovery.
export function describeApi(p: PluginDto, spec: any): PluginDto {
  const server = spec.servers?.[0]?.url ?? (spec.host ? "https://" + spec.host + (spec.basePath || "") : "");
  let url: URL;
  try { url = new URL(server); } catch { throw invalid(["This API needs manual server setup."]); }
  if (url.protocol !== "https:" || url.username || url.password || /[{}]/.test(server) || url.search || url.hash)
    throw invalid(["Use manual setup for this API's server address."]);
  const schemes = spec.components?.securitySchemes ?? spec.securityDefinitions ?? {};
  const key = spec.security?.[0] ? Object.keys(spec.security[0])[0] : Object.keys(schemes)[0];
  const auth = key ? schemes[key] : null;
  const values: PluginDto["values"] = { ...p.values, baseUrl: url.href, authType: "none" };
  const fields: PluginFieldDto[] = [];
  if (key) {
    if (auth?.type === "apiKey" && ["header","query"].includes(auth.in) && /^[\w.-]+$/.test(auth.name)) {
      values.authType = auth.in;
      values.authName = auth.name;
    } else if (auth?.type === "http" && auth.scheme === "bearer") values.authType = "bearer";
    else throw invalid(["This API needs custom authentication. Use Add your own."]);
    fields.push({key:"token",label:"API key",type:"secret",required:true});
  }
  return { ...p, values, fields, auth: key ? "key" : "none" };
}

export const endpoint = (p: PluginDto) => String(p.values.url ?? p.values.baseUrl ?? p.values.openapiUrl ?? "").replace(/\/$/, "");
export class IntegrationSync {
  private timer?: ReturnType<typeof setInterval>;
  private stopSignal = new AbortController();
  private running?: Promise<void> | undefined;

  constructor(private db: Db, private base: string | null, private fetcher: Fetch = fetch) {}

  start() {
    if (!this.base || this.timer) return;
    this.stopSignal = new AbortController();
    const tick = () => {
      if (!this.running) this.running = this.sync().catch(e => console.warn("Catalogue sync", e.message)).finally(() => { this.running = undefined; });
    };
    tick();
    this.timer = setInterval(tick, 60_000);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    delete this.timer;
    this.stopSignal.abort();
    await this.running;
  }

  async sync() {
    if (!this.base) return;
    const sources: Source[] = this.base === DEFAULT_REGISTRY ? ["MCP","APIs.guru","health"] : ["MCP"];
    await Promise.all(sources.map(source => this.refresh(source).catch(e => console.warn("Catalogue", source, e.message))));
  }

  async resolve(id: string, orgId?: string) {
    const [r] = await this.db.query<{plugin: PluginDto; pending: unknown}>(`select case when r.approved=c.pending then c.pending else c.plugin end as plugin,
        case when r.approved=c.pending then null else c.pending end as pending
        from integration_catalogue c left join integration_reviews r on r.org_id=$2 and r.id=c.id
        where c.id=$1 and c.active and c.source='APIs.guru'`,[id,orgId??null]);
    if (!this.base || !r || r.pending || !specUrl(r.plugin.values.openapiUrl)) throw invalid(["This listing needs review."]);
    return describeApi(r.plugin, await read(this.fetcher, r.plugin.values.openapiUrl, 8_000_000, this.stopSignal.signal));
  }


  // A short database lease lets other workers take over a partial crawl after a restart.
  async refresh(source: Source) {
    const lease = newId();
    const [job] = await this.db.query<{cursor:string|null}>(`
      insert into integration_sync(source,due,lease,started) values($1, now()+interval '2 minutes',$2,now())
      on conflict(source) do update set due=excluded.due,lease=excluded.lease,
        started=case when integration_sync.cursor is null then now() else integration_sync.started end
        where integration_sync.due<=now() returning cursor`,[source,lease]);
    if (!job) return;
    const signal = this.stopSignal.signal;
    let cursor = job.cursor;
    do {
      signal.throwIfAborted();
      let entries: PluginDto[] = [];
      let next: string | null = null;
      if (source === "MCP") {
        const url = new URL(this.base!.replace(/\/$/,"")+"/v0/servers");
        url.searchParams.set("version","latest");
        url.searchParams.set("limit","100");
        if (cursor) url.searchParams.set("cursor",cursor);
        const data = await read(this.fetcher,url.href,8_000_000,signal);
        if (!Array.isArray(data.servers)) throw Error("Invalid registry page");
        for (const item of data.servers) {
          if (item?._meta?.["io.modelcontextprotocol.registry/official"]?.status === "deleted") continue;
          try {
            const p = fromRegistry(item?.server ?? {});
            if (p && p.id.length <= 200 && JSON.stringify(p).length < 24000) entries.push({...p,registry:"MCP"});
          } catch { /* Ignore malformed third-party metadata. */ }
        }
        next = bound(data.metadata?.nextCursor,2048) || null;
        if (next && next === cursor) throw Error("Repeated registry cursor");
      } else if (source === "APIs.guru") {
        entries = apiEntries(await read(this.fetcher,"https://api.apis.guru/v2/list.json",32_000_000,signal));
        if (!entries.length) throw Error("Empty API directory");
      } else {
        // Check only pre-reviewed public addresses, with no credentials or redirects.
        const hosts = FEATURED.filter(p => p.kind === "mcp" && /^https:\/\//.test(endpoint(p)) && !endpoint(p).includes("{"));
        const offset = Number(cursor ?? 0);
        const batch = hosts.slice(offset,offset+6);
        entries = await Promise.all(batch.map(async p => {
          let reachable = false;
          try {
            const res = await this.fetcher(String(p.values.url), {method:"HEAD", redirect:"manual", signal:AbortSignal.any([signal,AbortSignal.timeout(6000)])});
            reachable = res.ok || [401,403,405].includes(res.status);
          } catch { /* A timeout does not prove the service is down. */ }
          return {...p, availability:reachable ? "reachable" as const : "unconfirmed" as const, checkedAt:new Date().toISOString()};
        }));
        if (offset+batch.length<hosts.length) next = String(offset+batch.length);
      }
      signal.throwIfAborted();
      const owned = await this.db.tx(async q => {
        const [claim] = await q.query("select 1 from integration_sync where source=$1 and lease=$2 for update",[source,lease]);
        if (!claim) return false;
        for (let i=0; i<entries.length; i+=200) {
          const batch = [...new Map(entries.slice(i,i+200).map(p=>[p.id,p])).values()];
          await q.query(`
            insert into integration_catalogue as old (id,source,plugin,search_text)
            select p->>'id',$1,p,lower(concat_ws(' ',p->>'name',p->>'publisher',p->>'description',p->>'kind'))
            from jsonb_array_elements($2::jsonb) as p
            on conflict(id) do update set seen_at=now(), active=true,
              pending=case when old.plugin->'values' <> excluded.plugin->'values'
                or old.plugin->'fields' <> excluded.plugin->'fields' or old.plugin->'auth' <> excluded.plugin->'auth'
                or old.plugin->'publisher' <> excluded.plugin->'publisher' then excluded.plugin end,
              plugin=case when old.plugin->'values'=excluded.plugin->'values' and old.plugin->'fields'=excluded.plugin->'fields'
                and old.plugin->'auth'=excluded.plugin->'auth' and old.plugin->'publisher'=excluded.plugin->'publisher'
                then excluded.plugin else old.plugin end, search_text=excluded.search_text`,[source,json(batch)]);
        }
        if (!next) await q.query(`update integration_catalogue set active=false where source=$1 and active and seen_at <
          (select started from integration_sync where source=$1) and exists
          (select 1 from integration_catalogue where source=$1 and seen_at >= (select started from integration_sync where source=$1))`,[source]);
        await q.query(`update integration_sync set cursor=$2,due=now()+case when $2::text is null then interval '1 day' else interval '2 minutes' end,
          completed=case when $2::text is null then now() else completed end where source=$1`,[source,next]);
        return true;
      });
      if (!owned) return;
      cursor = next;
      if (cursor) await new Promise(resolve=>setTimeout(resolve,source==="health"?1500:600));
    } while (cursor);
  }
}


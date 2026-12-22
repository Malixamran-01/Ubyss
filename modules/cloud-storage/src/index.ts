import { NodeCallError, type StoragePortV1 } from "@ubyss/contract";
import { defineModule, httpError, statusForError, type ModuleContext, type UbyssModule } from "@ubyss/module-sdk";
import { S3Client, S3Error } from "@ubyss/module-sdk/s3";

/**
 * Cloud storage for workspace files (MVP item 10). Each module only moves bytes: core picks the path
 * ("<workspace>/<yyyy-mm>/<id>-<name>"), checks the workspace's limit, keeps the index, and deletes through
 * here when a file's task goes. Accounts are reached with the least access each service offers:
 * Google Drive's drive.file (only files Ubyss made), a Dropbox app folder, OneDrive's app folder.
 */

const TIMEOUT = 120_000;
const signal = (s?: AbortSignal) => s ?? AbortSignal.timeout(TIMEOUT);
const folderOf = (ctx: ModuleContext) => String(ctx.config.folder ?? "Ubyss").replace(/^\/+|\/+$/g, "") || "Ubyss";
const nameOf = (path: string) => path.split("/").pop() || "file";
const asBody = (data: Uint8Array) => data as unknown as RequestInit["body"];

/** Read a response or throw a contract error naming the service. */
async function ok(res: Response, service: string, allowMissing = false): Promise<Response> {
  if (res.ok || (allowMissing && res.status === 404)) return res;
  const text = (await res.text().catch(() => "")).slice(0, 200);
  throw httpError(res.status, `${service} answered HTTP ${res.status}${text ? `: ${text}` : ""}`);
}

function needToken(ctx: ModuleContext, service: string): string {
  const token = ctx.secrets.token;
  if (!token) throw new NodeCallError("auth", `Sign in to ${service} first.`, false);
  return token;
}

const oauthConfig = (secretHelp: string) => [
  { key: "clientId", label: "OAuth client ID", type: "string" as const, help: "From the app you registered with the service" },
  { key: "clientSecret", label: "OAuth client secret", type: "secret" as const, help: secretHelp },
  { key: "folder", label: "Folder", type: "string" as const, default: "Ubyss", help: "Workspace files go inside this folder" },
];

const instance = (ctx: ModuleContext, storage: StoragePortV1, check: (s?: AbortSignal) => Promise<string>) => ({
  ports: { storage },
  async health(s?: AbortSignal) {
    try {
      return { status: "working" as const, detail: await check(s) };
    } catch (e) {
      return statusForError(e);
    }
  },
});

const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;
const spaceLine = (sp: { used: number; total: number | null }) => (sp.total ? `${gb(sp.used)} of ${gb(sp.total)} used` : `${gb(sp.used)} used`);

// ------------------------------------------------------------------ S3-compatible

export const s3Storage: UbyssModule = defineModule({
  manifest: {
    id: "ubyss/s3-storage",
    version: "1.0.0",
    name: "S3-compatible bucket",
    description: "Keep workspace files in your own bucket: AWS S3, Cloudflare R2, Backblaze B2, Wasabi or MinIO.",
    ports: ["storage@1"],
    docks: ["built-in"],
    config: [
      { key: "endpoint", label: "Endpoint", type: "url", required: true, placeholder: "https://s3.eu-west-1.amazonaws.com", help: "AWS: https://s3.<region>.amazonaws.com. R2: https://<account>.r2.cloudflarestorage.com" },
      { key: "region", label: "Region", type: "string", default: "auto", help: "auto for R2; the bucket's region for AWS" },
      { key: "bucket", label: "Bucket", type: "string", required: true },
      { key: "prefix", label: "Folder in the bucket", type: "string", default: "ubyss" },
      { key: "accessKeyId", label: "Access key ID", type: "string", required: true },
      { key: "secretAccessKey", label: "Secret access key", type: "secret", required: true },
    ],
    permissions: { egress: ["{config.endpoint}"], secrets: ["secretAccessKey"] },
    reference: true,
  },
  create(ctx) {
    const client = new S3Client(
      {
        endpoint: String(ctx.config.endpoint ?? ""),
        region: String(ctx.config.region || "auto"),
        bucket: String(ctx.config.bucket ?? ""),
        accessKeyId: String(ctx.config.accessKeyId ?? ""),
        secretAccessKey: ctx.secrets.secretAccessKey ?? "",
        pathStyle: true,
      },
      ctx.fetch,
    );
    const prefix = String(ctx.config.prefix ?? "").replace(/^\/+|\/+$/g, "");
    const key = (path: string) => (prefix ? `${prefix}/${path}` : path);
    const wrap = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (e) {
        throw e instanceof S3Error ? httpError(e.status, e.message) : e;
      }
    };
    const storage: StoragePortV1 = {
      put: (path, data, mime, c) => wrap(async () => (await client.put(key(path), data, mime, c?.signal), { key: key(path) })),
      get: (k, c) => wrap(() => client.get(k, c?.signal)),
      delete: (k, c) => wrap(() => client.delete(k, c?.signal)),
    };
    return instance(ctx, storage, async (s) => (await wrap(() => client.check(signal(s))), `Bucket ${ctx.config.bucket} answers`));
  },
});

// ------------------------------------------------------------------ WebDAV

const DAV_SPACE = `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:quota-used-bytes/><d:quota-available-bytes/></d:prop></d:propfind>`;

export const webdavStorage: UbyssModule = defineModule({
  manifest: {
    id: "ubyss/webdav-storage",
    version: "1.0.0",
    name: "WebDAV",
    description: "Keep workspace files on a WebDAV share: Nextcloud, ownCloud, pCloud, Synology or Koofr.",
    ports: ["storage@1"],
    docks: ["built-in"],
    config: [
      { key: "url", label: "Folder address", type: "url", required: true, placeholder: "https://cloud.example.com/remote.php/dav/files/me/Ubyss" },
      { key: "username", label: "User name", type: "string", required: true },
      { key: "password", label: "App password", type: "secret", required: true, help: "Make an app password for Ubyss rather than using your own" },
    ],
    permissions: { egress: ["{config.url}"], secrets: ["password"] },
    reference: true,
  },
  create(ctx) {
    const base = String(ctx.config.url ?? "").replace(/\/+$/, "") + "/";
    const auth = `Basic ${Buffer.from(`${ctx.config.username ?? ""}:${ctx.secrets.password ?? ""}`).toString("base64")}`;
    const at = (path: string) => new URL(path.split("/").map(encodeURIComponent).join("/"), base);
    const call = (method: string, url: URL, init: RequestInit = {}, s?: AbortSignal) =>
      ctx.fetch(url, { ...init, method, headers: { authorization: auth, ...(init.headers as Record<string, string>) }, redirect: "error", signal: signal(s) });
    const space = async (s?: AbortSignal) => {
      const res = await ok(await call("PROPFIND", new URL(base), { body: DAV_SPACE, headers: { depth: "0", "content-type": "application/xml" } }, s), "The WebDAV server");
      const xml = await res.text();
      const num = (tag: string) => Number(new RegExp(`<[a-z]*:?${tag}>(-?\\d+)<`, "i").exec(xml)?.[1] ?? NaN);
      const used = num("quota-used-bytes");
      const free = num("quota-available-bytes");
      return { used: Number.isFinite(used) ? used : 0, total: Number.isFinite(used) && Number.isFinite(free) && free >= 0 ? used + free : null };
    };
    const storage: StoragePortV1 = {
      async put(path, data, mime, c) {
        const parts = path.split("/");
        for (let i = 1; i < parts.length; i++) {
          const res = await call("MKCOL", at(parts.slice(0, i).join("/") + "/"), {}, c?.signal);
          if (!res.ok && res.status !== 405) await ok(res, "The WebDAV server");
        }
        await ok(await call("PUT", at(path), { body: asBody(data), headers: { "content-type": mime } }, c?.signal), "The WebDAV server");
        return { key: path };
      },
      async get(key, c) {
        return new Uint8Array(await (await ok(await call("GET", at(key), {}, c?.signal), "The WebDAV server")).arrayBuffer());
      },
      async delete(key, c) {
        await ok(await call("DELETE", at(key), {}, c?.signal), "The WebDAV server", true);
      },
      space: (c) => space(c?.signal),
    };
    return instance(ctx, storage, async (s) => spaceLine(await space(s)));
  },
});

// ------------------------------------------------------------------ Google Drive

const DRIVE = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";

export const googleDrive: UbyssModule = defineModule({
  manifest: {
    id: "ubyss/google-drive",
    version: "1.0.0",
    name: "Google Drive",
    description: "Keep workspace files in your Google Drive. Ubyss sees only the files it made there.",
    ports: ["storage@1"],
    docks: ["built-in"],
    config: oauthConfig("Leave both empty to use this server's Google sign-in, when the admin set one up"),
    permissions: { egress: ["www.googleapis.com"], secrets: ["clientSecret"] },
    reference: true,
  },
  create(ctx) {
    const api = async (url: string, init: RequestInit = {}, s?: AbortSignal, allowMissing = false) =>
      ok(
        await ctx.fetch(url, { ...init, headers: { authorization: `Bearer ${needToken(ctx, "Google")}`, ...(init.headers as Record<string, string>) }, redirect: "error", signal: signal(s) }),
        "Google Drive",
        allowMissing,
      );
    let folderId: Promise<string> | null = null;
    const folder = (s?: AbortSignal) =>
      (folderId ??= (async () => {
        const name = folderOf(ctx).replace(/'/g, "\\'");
        const q = encodeURIComponent(`name = '${name}' and mimeType = '${FOLDER}' and trashed = false and 'root' in parents`);
        const found = (await (await api(`${DRIVE}/files?q=${q}&fields=files(id)&spaces=drive`, {}, s)).json()) as { files: { id: string }[] };
        if (found.files[0]) return found.files[0].id;
        const made = (await (await api(`${DRIVE}/files?fields=id`, { method: "POST", body: JSON.stringify({ name: folderOf(ctx), mimeType: FOLDER }), headers: { "content-type": "application/json" } }, s)).json()) as { id: string };
        return made.id;
      })().catch((e) => {
        folderId = null;
        throw e;
      }));
    const space = async (s?: AbortSignal) => {
      const q = (await (await api(`${DRIVE}/about?fields=storageQuota`, {}, s)).json()) as { storageQuota: { limit?: string; usage?: string } };
      return { used: Number(q.storageQuota.usage ?? 0), total: q.storageQuota.limit ? Number(q.storageQuota.limit) : null };
    };
    const storage: StoragePortV1 = {
      async put(path, data, mime, c) {
        const boundary = `ubyss${Date.now().toString(36)}`;
        const meta = JSON.stringify({ name: nameOf(path), parents: [await folder(c?.signal)], appProperties: { ubyssPath: path.slice(0, 120) } });
        const body = Buffer.concat([
          Buffer.from(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: ${mime}\r\n\r\n`),
          Buffer.from(data),
          Buffer.from(`\r\n--${boundary}--`),
        ]);
        const made = (await (await api(`${DRIVE_UPLOAD}?uploadType=multipart&fields=id`, { method: "POST", body: asBody(body), headers: { "content-type": `multipart/related; boundary=${boundary}` } }, c?.signal)).json()) as { id: string };
        return { key: made.id };
      },
      async get(key, c) {
        return new Uint8Array(await (await api(`${DRIVE}/files/${encodeURIComponent(key)}?alt=media`, {}, c?.signal)).arrayBuffer());
      },
      async delete(key, c) {
        await api(`${DRIVE}/files/${encodeURIComponent(key)}`, { method: "DELETE" }, c?.signal, true);
      },
      space: (c) => space(c?.signal),
    };
    return instance(ctx, storage, async (s) => spaceLine(await space(s)));
  },
});

// ------------------------------------------------------------------ Dropbox

/** Dropbox wants its JSON argument header in ASCII, with anything else escaped. */
const dropboxArg = (v: unknown) => JSON.stringify(v).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

export const dropbox: UbyssModule = defineModule({
  manifest: {
    id: "ubyss/dropbox",
    version: "1.0.0",
    name: "Dropbox",
    description: "Keep workspace files in your Dropbox, inside the app's own folder.",
    ports: ["storage@1"],
    docks: ["built-in"],
    config: oauthConfig("Optional: Dropbox signs in with PKCE without one"),
    permissions: { egress: ["api.dropboxapi.com", "content.dropboxapi.com"], secrets: ["clientSecret"] },
    reference: true,
  },
  create(ctx) {
    const call = async (url: string, init: RequestInit, s?: AbortSignal) =>
      ctx.fetch(url, { ...init, method: "POST", headers: { authorization: `Bearer ${needToken(ctx, "Dropbox")}`, ...(init.headers as Record<string, string>) }, redirect: "error", signal: signal(s) });
    const space = async (s?: AbortSignal) => {
      const r = (await (await ok(await call("https://api.dropboxapi.com/2/users/get_space_usage", { body: "null", headers: { "content-type": "application/json" } }, s), "Dropbox")).json()) as {
        used: number;
        allocation?: { allocated?: number };
      };
      return { used: r.used, total: r.allocation?.allocated ?? null };
    };
    const storage: StoragePortV1 = {
      async put(path, data, _mime, c) {
        const res = await call(
          "https://content.dropboxapi.com/2/files/upload",
          { body: asBody(data), headers: { "content-type": "application/octet-stream", "dropbox-api-arg": dropboxArg({ path: `/${folderOf(ctx)}/${path}`, mode: "add", autorename: true, mute: true }) } },
          c?.signal,
        );
        const made = (await (await ok(res, "Dropbox")).json()) as { id: string };
        return { key: made.id };
      },
      async get(key, c) {
        const res = await call("https://content.dropboxapi.com/2/files/download", { headers: { "dropbox-api-arg": dropboxArg({ path: key }) } }, c?.signal);
        return new Uint8Array(await (await ok(res, "Dropbox")).arrayBuffer());
      },
      async delete(key, c) {
        const res = await call("https://api.dropboxapi.com/2/files/delete_v2", { body: JSON.stringify({ path: key }), headers: { "content-type": "application/json" } }, c?.signal);
        // 409 path_lookup/not_found: already gone.
        if (res.status === 409 && (await res.clone().text()).includes("not_found")) return;
        await ok(res, "Dropbox");
      },
      space: (c) => space(c?.signal),
    };
    return instance(ctx, storage, async (s) => spaceLine(await space(s)));
  },
});

// ------------------------------------------------------------------ OneDrive

const GRAPH = "https://graph.microsoft.com/v1.0/me/drive";

export const oneDrive: UbyssModule = defineModule({
  manifest: {
    id: "ubyss/onedrive",
    version: "1.0.0",
    name: "OneDrive",
    description: "Keep workspace files in your OneDrive, inside the app's own folder.",
    ports: ["storage@1"],
    docks: ["built-in"],
    config: oauthConfig("Optional for a public client app registered in Microsoft Entra"),
    // Downloads are handed off to a short-lived address on SharePoint or 1drv.com.
    permissions: { egress: ["graph.microsoft.com", "*.sharepoint.com", "*.1drv.com", "*.livefilestore.com"], secrets: ["clientSecret"] },
    reference: true,
  },
  create(ctx) {
    const api = async (url: string, init: RequestInit = {}, s?: AbortSignal) =>
      ctx.fetch(url, { ...init, headers: { authorization: `Bearer ${needToken(ctx, "Microsoft")}`, ...(init.headers as Record<string, string>) }, redirect: "manual", signal: signal(s) });
    const space = async (s?: AbortSignal) => {
      const d = (await (await ok(await api(`${GRAPH}?$select=quota`, {}, s), "OneDrive")).json()) as { quota?: { used?: number; total?: number } };
      return { used: d.quota?.used ?? 0, total: d.quota?.total ?? null };
    };
    const storage: StoragePortV1 = {
      async put(path, data, mime, c) {
        const where = [folderOf(ctx), ...path.split("/")].map(encodeURIComponent).join("/");
        const res = await api(`${GRAPH}/special/approot:/${where}:/content?@microsoft.graph.conflictBehavior=rename`, { method: "PUT", body: asBody(data), headers: { "content-type": mime } }, c?.signal);
        const made = (await (await ok(res, "OneDrive")).json()) as { id: string };
        return { key: made.id };
      },
      async get(key, c) {
        const res = await api(`${GRAPH}/items/${encodeURIComponent(key)}/content`, {}, c?.signal);
        const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
        const final = to ? await ctx.fetch(to, { redirect: "error", signal: signal(c?.signal) }) : res;
        return new Uint8Array(await (await ok(final, "OneDrive")).arrayBuffer());
      },
      async delete(key, c) {
        await ok(await api(`${GRAPH}/items/${encodeURIComponent(key)}`, { method: "DELETE" }, c?.signal), "OneDrive", true);
      },
      space: (c) => space(c?.signal),
    };
    return instance(ctx, storage, async (s) => spaceLine(await space(s)));
  },
});

// ------------------------------------------------------------------ MEGA

/** What the MEGA client needs; the real one is megajs, and tests pass a stand-in. */
export interface MegaAccount {
  mkdirOnce(name: string): Promise<void>;
  upload(name: string, data: Uint8Array): Promise<string>;
  download(nodeId: string): Promise<Uint8Array>;
  remove(nodeId: string): Promise<void>;
  space(): Promise<{ used: number; total: number }>;
  close(): Promise<void>;
}

/** Sign in to MEGA with megajs. Files are encrypted on this server before they leave, as MEGA does. */
async function megajsAccount(email: string, password: string): Promise<MegaAccount> {
  const { Storage } = await import("megajs");
  const storage = new Storage({ email, password, keepalive: false, autologin: true });
  await storage.ready;
  type Node = { name?: string; nodeId?: string; directory?: boolean; children?: Node[]; mkdir(n: string): Promise<Node>; upload(o: unknown, d: Buffer): { complete: Promise<Node> } };
  const root = storage.root as unknown as Node;
  let dir: Node | null = null;
  const files = () => storage.files as unknown as Record<string, { downloadBuffer(o?: unknown): Promise<Buffer>; delete(permanent?: boolean): Promise<unknown> } | undefined>;
  return {
    async mkdirOnce(name) {
      dir ??= root.children?.find((c) => c.directory && c.name === name) ?? (await root.mkdir(name));
    },
    async upload(name, data) {
      const node = await dir!.upload({ name, size: data.byteLength }, Buffer.from(data)).complete;
      return node.nodeId!;
    },
    async download(id) {
      const f = files()[id];
      if (!f) throw new NodeCallError("not_found", "MEGA has no such file any more.", false);
      return new Uint8Array(await f.downloadBuffer({}));
    },
    async remove(id) {
      await files()[id]?.delete(true);
    },
    async space() {
      const info = (await storage.getAccountInfo()) as { spaceUsed: number; spaceTotal: number };
      return { used: info.spaceUsed, total: info.spaceTotal };
    },
    async close() {
      await storage.close();
    },
  };
}

export function megaModule(open: (email: string, password: string) => Promise<MegaAccount> = megajsAccount): UbyssModule {
  return defineModule({
    manifest: {
      id: "ubyss/mega",
      version: "1.0.0",
      name: "MEGA",
      description: "Keep workspace files in your MEGA account, encrypted end to end.",
      ports: ["storage@1"],
      docks: ["built-in"],
      config: [
        { key: "email", label: "Email", type: "string", required: true },
        { key: "password", label: "Password", type: "secret", required: true, help: "MEGA has no app sign-in; a separate MEGA account for Ubyss is safest" },
        { key: "folder", label: "Folder", type: "string", default: "Ubyss" },
      ],
      permissions: { egress: ["g.api.mega.co.nz", "*.userstorage.mega.co.nz"], secrets: ["password"] },
      reference: true,
    },
    create(ctx) {
      let account: Promise<MegaAccount> | null = null;
      const get = () =>
        (account ??= (async () => {
          if (!ctx.config.email || !ctx.secrets.password) throw new NodeCallError("auth", "Add the MEGA email and password.", false);
          try {
            const a = await open(String(ctx.config.email), ctx.secrets.password);
            await a.mkdirOnce(folderOf(ctx));
            return a;
          } catch (e) {
            if (e instanceof NodeCallError) throw e;
            throw new NodeCallError("auth", `MEGA refused the sign-in: ${e instanceof Error ? e.message : String(e)}`, false);
          }
        })().catch((e) => {
          account = null;
          throw e;
        }));
      const storage: StoragePortV1 = {
        put: async (path, data) => ({ key: await (await get()).upload(nameOf(path), data) }),
        get: async (key) => (await get()).download(key),
        delete: async (key) => (await get()).remove(key),
        space: async () => (await get()).space(),
      };
      return {
        ...instance(ctx, storage, async () => spaceLine(await (await get()).space())),
        async close() {
          if (account) await (await account.catch(() => null))?.close();
        },
      };
    },
  });
}
export const mega: UbyssModule = megaModule();

/** Every cloud storage module. */
export { googleSheets, googleDriveFiles } from "./google-watch";
import { googleDriveFiles, googleSheets } from "./google-watch";
export const cloudStorage: UbyssModule[] = [s3Storage, webdavStorage, googleDrive, dropbox, oneDrive, mega, googleSheets, googleDriveFiles];

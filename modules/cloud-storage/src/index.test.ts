import type { StoragePortV1 } from "@ubyss/contract";
import type { UbyssModule } from "@ubyss/module-sdk";
import { describe, expect, it } from "vitest";
import { dropbox, googleDrive, megaModule, oneDrive, s3Storage, webdavStorage, type MegaAccount } from "./index";

type Call = { method: string; url: string; headers: Record<string, string>; body: Buffer };
/** A fake service: records calls and answers with `route`. */
function fake(route: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL, init: RequestInit = {}) => {
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init.body ? Buffer.from(await new Response(init.body).arrayBuffer()) : Buffer.alloc(0);
    const c = { method: init.method ?? "GET", url: String(input), headers, body };
    calls.push(c);
    return route(c);
  }) as typeof fetch;
  return { calls, fetchImpl };
}
const open = (mod: UbyssModule, fetchImpl: typeof fetch, config: Record<string, string> = {}, secrets: Record<string, string> = { token: "t0k" }) => {
  const inst = mod.create({ config, secrets, fetch: fetchImpl, log: { info() {}, warn() {} } });
  return { storage: inst.ports.storage as StoragePortV1, inst };
};
const bytes = new Uint8Array([1, 2, 3, 4]);
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

describe("cloud storage modules", () => {
  it("Google Drive: finds or makes its folder once, uploads multipart, reads, deletes, reports space", async () => {
    const { calls, fetchImpl } = fake((c) => {
      if (c.url.includes("/drive/v3/files?q=")) return json({ files: [] });
      if (c.url.endsWith("/drive/v3/files?fields=id") && c.method === "POST") return json({ id: "folder1" });
      if (c.url.includes("uploadType=multipart")) return json({ id: "file1" });
      if (c.url.endsWith("/files/file1?alt=media")) return new Response(bytes);
      if (c.method === "DELETE") return new Response(null, { status: 404 });
      if (c.url.includes("/about")) return json({ storageQuota: { limit: "16106127360", usage: "1073741824" } });
      return new Response("no", { status: 500 });
    });
    const { storage, inst } = open(googleDrive, fetchImpl, { folder: "Ubyss" });
    expect(await storage.put("ws/2026-12/id-a.png", bytes, "image/png")).toEqual({ key: "file1" });
    await storage.put("ws/2026-12/id-b.png", bytes, "image/png");
    expect(calls.filter((c) => c.url.includes("?q=")).length).toBe(1);
    const up = calls.find((c) => c.url.includes("uploadType=multipart"))!;
    expect(up.headers.authorization).toBe("Bearer t0k");
    expect(up.body.toString("latin1")).toContain('"parents":["folder1"]');
    expect(up.body.toString("latin1")).toContain('"name":"id-a.png"');
    expect([...(await storage.get("file1"))]).toEqual([1, 2, 3, 4]);
    await storage.delete("file1");
    expect(await storage.space!()).toEqual({ used: 1073741824, total: 16106127360 });
    expect((await inst.health()).detail).toBe("1.0 GB of 15.0 GB used");
    const signedOut = open(googleDrive, fetchImpl, {}, {});
    await expect(signedOut.storage.get("x")).rejects.toMatchObject({ code: "auth" });
  });

  it("Dropbox: ASCII-escaped arguments, ids as keys, not-found deletes are fine", async () => {
    const { calls, fetchImpl } = fake((c) => {
      if (c.url.endsWith("/files/upload")) return json({ id: "id:abc" });
      if (c.url.endsWith("/files/download")) return new Response(bytes);
      if (c.url.endsWith("/delete_v2")) return json({ error_summary: "path_lookup/not_found/." }, 409);
      if (c.url.endsWith("/get_space_usage")) return json({ used: 10, allocation: { ".tag": "individual", allocated: 100 } });
      return new Response("no", { status: 500 });
    });
    const { storage } = open(dropbox, fetchImpl, { folder: "Ubyss" });
    expect(await storage.put("ws/m/id-café.txt", bytes, "text/plain")).toEqual({ key: "id:abc" });
    const arg = calls[0]!.headers["dropbox-api-arg"]!;
    expect(arg).toBe('{"path":"/Ubyss/ws/m/id-caf\\u00e9.txt","mode":"add","autorename":true,"mute":true}');
    expect([...(await storage.get("id:abc"))]).toEqual([1, 2, 3, 4]);
    await storage.delete("id:abc");
    expect(await storage.space!()).toEqual({ used: 10, total: 100 });
  });

  it("OneDrive: uploads to the app folder and follows the download hand-off", async () => {
    const { calls, fetchImpl } = fake((c) => {
      if (c.method === "PUT") return json({ id: "item9" }, 201);
      if (c.url.endsWith("/items/item9/content")) return new Response(null, { status: 302, headers: { location: "https://public.sn.files.1drv.com/x?t=1" } });
      if (c.url.startsWith("https://public.sn.files.1drv.com")) return new Response(bytes);
      if (c.method === "DELETE") return new Response(null, { status: 204 });
      if (c.url.includes("$select=quota")) return json({ quota: { used: 5, total: 50 } });
      return new Response("no", { status: 500 });
    });
    const { storage } = open(oneDrive, fetchImpl, { folder: "Ubyss" });
    expect(await storage.put("ws/m/id-a b.png", bytes, "image/png")).toEqual({ key: "item9" });
    expect(calls[0]!.url).toBe("https://graph.microsoft.com/v1.0/me/drive/special/approot:/Ubyss/ws/m/id-a%20b.png:/content?@microsoft.graph.conflictBehavior=rename");
    expect([...(await storage.get("item9"))]).toEqual([1, 2, 3, 4]);
    expect(calls.find((c) => c.url.includes("1drv.com"))!.headers.authorization).toBeUndefined();
    await storage.delete("item9");
    expect(await storage.space!()).toEqual({ used: 5, total: 50 });
  });

  it("WebDAV: makes folders, puts with basic auth, reads quota", async () => {
    const files = new Map<string, Buffer>();
    const { calls, fetchImpl } = fake((c) => {
      const path = new URL(c.url).pathname;
      if (c.method === "MKCOL") return new Response(null, { status: path.endsWith("/ws/") ? 405 : 201 });
      if (c.method === "PUT") return files.set(path, c.body), new Response(null, { status: 201 });
      if (c.method === "GET") return files.has(path) ? new Response(files.get(path)) : new Response(null, { status: 404 });
      if (c.method === "DELETE") return new Response(null, { status: 404 });
      if (c.method === "PROPFIND")
        return new Response(`<d:multistatus xmlns:d="DAV:"><d:response><d:propstat><d:prop><d:quota-used-bytes>300</d:quota-used-bytes><d:quota-available-bytes>700</d:quota-available-bytes></d:prop></d:propstat></d:response></d:multistatus>`, { status: 207 });
      return new Response("no", { status: 500 });
    });
    const { storage } = open(webdavStorage, fetchImpl, { url: "https://cloud.example.com/dav/Ubyss", username: "me" }, { password: "app-pass" });
    expect(await storage.put("ws/m/id-a.txt", bytes, "text/plain")).toEqual({ key: "ws/m/id-a.txt" });
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual(["MKCOL /dav/Ubyss/ws/", "MKCOL /dav/Ubyss/ws/m/", "PUT /dav/Ubyss/ws/m/id-a.txt"]);
    expect(calls[2]!.headers.authorization).toBe(`Basic ${Buffer.from("me:app-pass").toString("base64")}`);
    expect([...(await storage.get("ws/m/id-a.txt"))]).toEqual([1, 2, 3, 4]);
    await storage.delete("ws/m/id-a.txt");
    expect(await storage.space!()).toEqual({ used: 300, total: 1000 });
  });

  it("S3: path-style under the prefix, refusals as contract errors", async () => {
    const { calls, fetchImpl } = fake((c) =>
      c.url.includes("denied") ? new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 }) : c.method === "GET" ? new Response(bytes) : new Response(null, { status: 200 }),
    );
    const { storage } = open(s3Storage, fetchImpl, { endpoint: "https://acc.r2.cloudflarestorage.com", region: "auto", bucket: "team", prefix: "ubyss", accessKeyId: "AK" }, { secretAccessKey: "SK" });
    expect(await storage.put("ws/m/id-a.txt", bytes, "text/plain")).toEqual({ key: "ubyss/ws/m/id-a.txt" });
    expect(calls[0]!.url).toBe("https://acc.r2.cloudflarestorage.com/team/ubyss/ws/m/id-a.txt");
    expect([...(await storage.get("ubyss/ws/m/id-a.txt"))]).toEqual([1, 2, 3, 4]);
    await expect(storage.get("denied")).rejects.toMatchObject({ code: "auth" });
  });

  it("MEGA: signs in once, keeps files in its folder, says when the sign-in fails", async () => {
    const shelf = new Map<string, Uint8Array>();
    let opened = 0;
    const account: MegaAccount = {
      mkdirOnce: async () => {},
      upload: async (name, data) => (shelf.set(`n-${name}`, data), `n-${name}`),
      download: async (id) => shelf.get(id)!,
      remove: async (id) => void shelf.delete(id),
      space: async () => ({ used: 1, total: 20 * 1024 ** 3 }),
      close: async () => {},
    };
    const mod = megaModule(async (email, password) => {
      opened++;
      if (password !== "right") throw new Error("ENOENT (-9)");
      return account;
    });
    const { storage } = open(mod, fetch, { email: "bot@example.com", folder: "Ubyss" }, { password: "right" });
    expect(await storage.put("ws/m/id-a.txt", bytes, "text/plain")).toEqual({ key: "n-id-a.txt" });
    expect([...(await storage.get("n-id-a.txt"))]).toEqual([1, 2, 3, 4]);
    await storage.delete("n-id-a.txt");
    expect(shelf.size).toBe(0);
    expect(opened).toBe(1);
    const wrong = open(mod, fetch, { email: "bot@example.com" }, { password: "wrong" });
    await expect(wrong.storage.get("x")).rejects.toMatchObject({ code: "auth", message: expect.stringContaining("MEGA refused the sign-in") });
    expect((await wrong.inst.health()).status).toBe("signed_out");
  });
});

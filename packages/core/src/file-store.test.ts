import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StoragePortV1 } from "@ubyss/contract";
import { defineModule } from "@ubyss/module-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { configureFileStore, DiskStore, serverStoreFrom, sweepTombstones } from "./file-store";
import { readFile, saveUpload } from "./files";
import { harness, type Harness } from "./test-helpers";

/** File storage (MVP item 10): where bytes go, limits per workspace, and cleaning up after deletes. */

let h: Harness;
let dir = "";
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

/** An in-memory storage connection, as a cloud drive would behave. */
const shelf = new Map<string, Uint8Array>();
let down = false;
const memory = defineModule({
  manifest: { id: "test/memory-storage", version: "1.0.0", name: "Memory", ports: ["storage@1"], docks: ["built-in"] },
  create() {
    const storage: StoragePortV1 = {
      async put(path, data) {
        if (down) throw new Error("the service is down");
        shelf.set(`k:${path}`, data);
        return { key: `k:${path}` };
      },
      async get(key) {
        const v = shelf.get(key);
        if (!v) throw new Error("no such key");
        return v;
      },
      async delete(key) {
        shelf.delete(key);
      },
      space: async () => ({ used: 123, total: 1000 }),
    };
    return { ports: { storage }, health: async () => ({ status: "working", detail: "ok" }) };
  },
});

const up = (name: string, size = 10) => saveUpload(h.ubyss.db, { orgId: h.actor.orgId, workspaceId: h.workspaceId }, { name, mimeType: "text/plain", data: new Uint8Array(size).fill(65) });

describe("file storage", () => {
  it("publishes one stored file for a redelivered binary webhook",async()=>{
    dir=mkdtempSync(join(tmpdir(),"ubyss-hook-"));
    h=await harness({edition:"cloud",files:{store:new DiskStore(dir)}});
    const t=h.ubyss.triggers;
    const {hookPath}=await t.create(h.actor,h.workspaceId,{kind:"webhook",name:"Attachment",taskTypeId:h.taskTypeId,brief:{topic:"{{payload.file}}"}});
    const token=hookPath!.split("/").at(-1)!;
    const upload=()=>t.acceptHook(token,{method:"POST",path:"",payload:Buffer.from("proof"),headers:{"webhook-id":"same","content-type":"text/plain"}});
    const results=await Promise.all([upload(),upload()]);
    expect(results.filter(r=>!r.preflight && r.duplicate)).toHaveLength(1);
    await sweepTombstones(h.ubyss.db);
    expect(await h.ubyss.db.query("select store from files where workspace_id=$1",[h.workspaceId])).toEqual([{store:"disk"}]);
    expect(await h.ubyss.db.query("select id from upload_reservations")).toEqual([]);
  });

  it("retains exhausted deletes for operator replay", async()=>{
    h=await harness();
    const db=h.ubyss.db;
    await db.query("insert into file_tombstones(store,store_key,org_id,attempts) values('missing','retry-me',$1,19)",[h.actor.orgId]);
    expect(await sweepTombstones(db)).toEqual({removed:0,failed:1});
    expect(await sweepTombstones(db)).toEqual({removed:0,failed:0});
    expect(await db.query("select attempts from file_tombstones where store_key='retry-me'")).toEqual([{attempts:20}]);
  });

  it("reserves capacity before writing and releases failed uploads to cleanup",async()=>{
    dir=mkdtempSync(join(tmpdir(),"ubyss-files-"));
    const disk=new DiskStore(dir);
    h=await harness({edition:"cloud",files:{store:disk}});
    const db=h.ubyss.db;
    let seen=0;
    disk.put=async()=>{
      seen=(await db.query("select id from upload_reservations")).length;
      throw Error("offline");
    };
    await expect(up("broken.txt")).rejects.toMatchObject({status:502});
    expect(seen).toBe(1);
    await sweepTombstones(db);
    expect(await db.query("select id from upload_reservations")).toEqual([]);
  });
  it("keeps bytes in a folder on the server, and the sweep removes them after their row goes", async () => {
    dir = mkdtempSync(join(tmpdir(), "ubyss-files-"));
    h = await harness({ files: { store: new DiskStore(dir) } });
    const f = await up("notes.txt");
    const [row] = await h.ubyss.db.query<{ store: string; store_key: string; data: unknown }>(`select store, store_key, data from files where id = $1`, [f.id]);
    expect(row).toMatchObject({ store: "disk", data: null });
    expect(row!.store_key).toMatch(new RegExp(`^${h.workspaceId}/\\d{4}-\\d{2}/${f.id}-notes.txt$`));
    expect(existsSync(join(dir, ...row!.store_key.split("/")))).toBe(true);
    // Switching the write destination must preserve historical disk reads and deletes.
    configureFileStore({ server: null, disk: new DiskStore(dir) });
    expect((await readFile(h.ubyss.db, h.actor.orgId, f.id)).data.toString()).toBe("A".repeat(10));
    await h.ubyss.db.query(`delete from files where id = $1`, [f.id]);
    expect(await sweepTombstones(h.ubyss.db)).toEqual({ removed: 1, failed: 0 });
    expect(existsSync(join(dir, ...row!.store_key.split("/")))).toBe(false);
  });

  it("refuses keys that leave the folder", async () => {
    dir = mkdtempSync(join(tmpdir(), "ubyss-files-"));
    await expect(new DiskStore(dir).get("../../etc/passwd")).rejects.toMatchObject({ status: 400, title: "Bad file key" });
  });

  it("stops a workspace at its limit, naming what is used", async () => {
    h = await harness({ files: { workspaceLimitBytes: 25 } });
    await up("a.txt");
    await up("b.txt");
    await expect(up("c.txt")).rejects.toMatchObject({ status: 413, title: "Workspace storage is full" });
    await h.ubyss.storage.set(h.actor, h.workspaceId, { limitBytes: 2 * 1024 ** 2 });
    await expect(up("c.txt")).resolves.toMatchObject({ name: "c.txt" });
    expect(await h.ubyss.storage.get(h.actor, h.workspaceId)).toMatchObject({ usedBytes: 30, files: 3, limitBytes: 2 * 1024 ** 2, customLimit: true, place: { kind: "server", store: "db" } });
    await expect(h.ubyss.storage.set(h.actor, h.workspaceId, { limitBytes: 10 })).rejects.toMatchObject({ status: 400 });
  });

  it("sends new files to a storage connection after checking it, and keeps old ones readable", async () => {
    shelf.clear();
    down = false;
    h = await harness({ modules: [memory] });
    const old = await up("before.txt");
    const conn = await h.ubyss.connections.create(h.actor, { moduleId: "test/memory-storage", name: "Team drive", values: {} });
    const set = await h.ubyss.storage.set(h.actor, h.workspaceId, { connectionId: conn.id });
    expect(set).toMatchObject({ place: { kind: "connection", name: "Team drive" }, space: { used: 123, total: 1000 }, elsewhere: 1 });
    expect(shelf.size).toBe(0);
    const now = await up("after.txt");
    const [row] = await h.ubyss.db.query<{ store: string; connection_id: string }>(`select store, connection_id from files where id = $1`, [now.id]);
    expect(row).toEqual({ store: "connection", connection_id: conn.id });
    expect((await readFile(h.ubyss.db, h.actor.orgId, now.id)).data.toString()).toBe("A".repeat(10));
    expect((await readFile(h.ubyss.db, h.actor.orgId, old.id)).data.toString()).toBe("A".repeat(10));

    // A connection that holds files can't be deleted out from under them.
    await expect(h.ubyss.connections.remove(h.actor, conn.id)).rejects.toMatchObject({ status: 409 });

    // A service that fails says so, and nothing half-saved is left.
    down = true;
    await expect(up("lost.txt")).rejects.toMatchObject({ status: 502, title: "Storage refused the file" });
    down = false;

    await h.ubyss.db.query(`delete from files where id = $1`, [now.id]);
    await sweepTombstones(h.ubyss.db);
    expect(shelf.size).toBe(0);
    await h.ubyss.connections.remove(h.actor, conn.id);
    expect((await h.ubyss.storage.get(h.actor, h.workspaceId)).place.kind).toBe("server");
  });

  it("refuses a connection that can't keep files, or fails its check", async () => {
    down = true;
    h = await harness({ modules: [memory] });
    const conn = await h.ubyss.connections.create(h.actor, { moduleId: "test/memory-storage", name: "Broken", values: {} });
    await expect(h.ubyss.storage.set(h.actor, h.workspaceId, { connectionId: conn.id })).rejects.toMatchObject({ status: 502, title: "Storage check failed" });
    await expect(h.ubyss.storage.set(h.actor, h.workspaceId, { connectionId: h.connectionId })).rejects.toMatchObject({ status: 400, title: "Not storage" });
    down = false;
  });

  it("reads the server's choice from its settings", () => {
    expect(serverStoreFrom({}, "/data")).toBeNull();
    expect(serverStoreFrom({ UBYSS_FILES: "disk" }, tmpdir())?.kind).toBe("disk");
    expect(serverStoreFrom({ UBYSS_FILES: "s3", UBYSS_S3_BUCKET: "b", UBYSS_S3_ACCESS_KEY_ID: "k", UBYSS_S3_SECRET_ACCESS_KEY: "s" }, "/d")?.label).toBe("The b bucket");
    expect(() => serverStoreFrom({ UBYSS_FILES: "s3" }, "/d")).toThrow(/needs UBYSS_S3_BUCKET/);
    expect(() => serverStoreFrom({ UBYSS_FILES: "ftp" }, "/d")).toThrow(/db, disk or s3/);
  });
});

describe("signing in to storage services", () => {
  it("sends people to each service with its narrowest scope, and asks Dropbox for offline access", async () => {
    const { googleDrive, dropbox, oneDrive } = await import("@ubyss/module-cloud-storage");
    h = await harness({ modules: [googleDrive, dropbox, oneDrive] });
    const start = async (moduleId: string, values: Record<string, string>) => {
      const c = await h.ubyss.connections.create(h.actor, { moduleId, name: moduleId, values });
      expect(c.oauth).toBeTruthy();
      return new URL((await h.ubyss.oauth.start(h.actor, c.id, await h.ubyss.connections.oauthTarget(h.actor, c.id))).authorizeUrl);
    };
    const g = await start("ubyss/google-drive", { clientId: "g-id", clientSecret: "g-secret" });
    expect(g.host).toBe("accounts.google.com");
    expect(g.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/drive.file");
    expect(g.searchParams.get("access_type")).toBe("offline");
    expect(g.searchParams.get("code_challenge_method")).toBe("S256");
    const d = await start("ubyss/dropbox", { clientId: "d-id" });
    expect(d.searchParams.get("token_access_type")).toBe("offline");
    expect(d.searchParams.get("client_id")).toBe("d-id");
    const o = await start("ubyss/onedrive", { clientId: "o-id" });
    expect(o.searchParams.get("scope")).toBe("Files.ReadWrite.AppFolder offline_access User.Read");
    const none = await h.ubyss.connections.create(h.actor, { moduleId: "ubyss/google-drive", name: "No app", values: {} });
    await expect(h.ubyss.oauth.start(h.actor, none.id, await h.ubyss.connections.oauthTarget(h.actor, none.id))).rejects.toMatchObject({ status: 422 });
  });

  it("lets a module reach hosts under a declared wildcard, and nothing else", async () => {
    const { egressFetch } = await import("./modules");
    const { oneDrive } = await import("@ubyss/module-cloud-storage");
    const guarded = egressFetch(oneDrive.manifest, {}, (async () => new Response("ok")) as unknown as typeof fetch);
    await expect(guarded("https://public.sn.files.1drv.com/x")).resolves.toBeInstanceOf(Response);
    await expect(guarded("https://contoso-my.sharepoint.com/x")).resolves.toBeInstanceOf(Response);
    await expect(guarded("https://1drv.com.evil.example/x")).rejects.toThrow(/does not declare/);
    await expect(guarded("https://sharepoint.com/x")).rejects.toThrow(/does not declare/);
  });
});

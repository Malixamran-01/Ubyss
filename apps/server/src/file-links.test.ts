import { expect, it } from "vitest";
import { createUbyss, SecretVault } from "@ubyss/core";
import { createTestDb } from "@ubyss/db";
import { buildApp } from "./app";

/** Public links over HTTP (MVP item 9): off by default, no sign-in to open, ranges for scrubbing, one 404 for every dead link. */
it("makes, opens, ranges and revokes public links", async () => {
  const db = await createTestDb();
  const ubyss = await createUbyss({ db, modules: [], masterKey: SecretVault.generateMasterKey() });
  await ubyss.bootstrapOwner();
  const app = await buildApp({ ubyss });
  try {
    const owner = await app.inject({ method: "POST", url: "/v1/auth/setup", payload: { name: "Ada", email: "ada@example.com", password: "correct horse battery", orgName: "Example" } });
    const headers = { cookie: owner.cookies[0]!.name + "=" + owner.cookies[0]!.value, "x-requested-with": "ubyss" };
    const ws = (await app.inject({ method: "POST", url: "/v1/workspaces", headers, payload: { blank: true, name: "Studio" } })).json();
    expect(ws.publicLinks).toBe(false);
    const body = Buffer.from("0123456789abcdef");
    const up = await app.inject({ method: "POST", url: `/v1/workspaces/${ws.id}/files?name=notes%20one.txt`, headers: { ...headers, "content-type": "text/plain" }, payload: body });
    expect(up.statusCode).toBe(201);
    const fileId = up.json().id;

    const make = (expiresIn?: string) => app.inject({ method: "POST", url: `/v1/files/${fileId}/links`, headers, payload: expiresIn ? { expiresIn } : {} });
    expect((await make()).statusCode).toBe(409);
    expect((await app.inject({ method: "PUT", url: `/v1/workspaces/${ws.id}/public-links`, headers, payload: { enabled: true } })).json()).toEqual({ enabled: true, revoked: 0 });
    expect((await make("forever")).statusCode).toBe(422);
    const made = await make("1h");
    expect(made.statusCode).toBe(201);
    const link = made.json();
    expect(link.url).toMatch(/^http:\/\/localhost:8787\/p\/[A-Za-z0-9_-]{43}\/notes%20one\.txt$/);
    const path = new URL(link.url).pathname;

    // Anyone can open it, with no cookie.
    const open = await app.inject({ url: path });
    expect(open.statusCode).toBe(200);
    expect(open.rawPayload.equals(body)).toBe(true);
    expect(open.headers).toMatchObject({ "x-content-type-options": "nosniff", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer", "accept-ranges": "bytes" });
    expect(String(open.headers["cache-control"])).toMatch(/^private, max-age=(60|59)$/);
    expect(String(open.headers["content-disposition"])).toContain("inline");
    expect(String((await app.inject({ url: path + "?download" })).headers["content-disposition"])).toContain("attachment");
    expect((await app.inject({ url: path.replace(/\/[^/]+$/, "") })).statusCode).toBe(200);

    const part = await app.inject({ url: path, headers: { range: "bytes=4-7" } });
    expect(part.statusCode).toBe(206);
    expect(part.payload).toBe("4567");
    expect(part.headers["content-range"]).toBe("bytes 4-7/16");
    expect((await app.inject({ url: path, headers: { range: "bytes=-3" } })).payload).toBe("def");
    expect((await app.inject({ url: path, headers: { range: "bytes=99-" } })).statusCode).toBe(416);

    // Signed-in reads range too.
    expect((await app.inject({ url: `/v1/files/${fileId}`, headers: { ...headers, range: "bytes=0-1" } })).payload).toBe("01");

    // Opens count once per read from the start, not per seek.
    const listed = (await app.inject({ url: `/v1/workspaces/${ws.id}/links`, headers })).json();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: link.id, createdBy: "Ada", fileName: "notes one.txt", opens: 3 });
    expect((await app.inject({ url: `/v1/files/${fileId}/links`, headers })).json()).toHaveLength(1);

    // A dead link and a forged one look the same.
    const token = path.split("/")[2]!;
    const forged = await app.inject({ url: `/p/${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}/x` });
    expect(forged.statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/v1/links/${link.id}`, headers })).statusCode).toBe(204);
    const gone = await app.inject({ url: path });
    expect(gone.statusCode).toBe(404);
    expect(gone.payload).toBe(forged.payload);
    expect(gone.headers["cache-control"]).toBe("no-store");

    // Signed out, nobody can make, list or revoke.
    expect((await app.inject({ method: "POST", url: `/v1/files/${fileId}/links`, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ url: `/v1/workspaces/${ws.id}/links` })).statusCode).toBe(401);

    // Turning links off revokes the rest.
    const again = (await make("7d")).json();
    expect((await app.inject({ method: "PUT", url: `/v1/workspaces/${ws.id}/public-links`, headers, payload: { enabled: false } })).json()).toEqual({ enabled: false, revoked: 1 });
    expect((await app.inject({ url: new URL(again.url).pathname })).statusCode).toBe(404);
  } finally {
    await app.close();
    await ubyss.stop();
    await db.close();
  }
});

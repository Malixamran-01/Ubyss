import { expect, it } from "vitest";
import sharp from "sharp";
import { createUbyss, SecretVault } from "@ubyss/core";
import { createTestDb } from "@ubyss/db";
import { buildApp } from "./app";

it("normalizes workspace uploads, protects reads and deletes replaced images", async () => {
  const db = await createTestDb();
  const ubyss = await createUbyss({ db, modules: [], masterKey: SecretVault.generateMasterKey() });
  await ubyss.bootstrapOwner();
  const app = await buildApp({ ubyss });
  try {
    const owner = await app.inject({ method: "POST", url: "/v1/auth/setup", payload: {
      name: "Ada", email: "ada@example.com", password: "correct horse battery", orgName: "Example",
    } });
    const headers = { cookie: owner.cookies[0]!.name + "=" + owner.cookies[0]!.value, "x-requested-with": "ubyss" };
    const png = await sharp({ create: { width: 20, height: 40, channels: 3, background: "red" } }).png().toBuffer();
    const create = await app.inject({ method: "POST", url: "/v1/workspaces", headers,
      payload: { blank: true, name: "Studio", avatar: "data:image/png;base64," + png.toString("base64") } });
    expect(create.statusCode).toBe(201);
    const { id, avatar } = create.json();
    const url = "/v1/workspaces/" + id;
    const image = url + "/avatar/" + avatar;
    const patch = (value: string) => app.inject({ method: "PATCH", url, headers, payload: { avatar: value } });
    expect((await app.inject({ url: image })).statusCode).toBe(401);
    for (const value of ["49", "data:image/png;base64,AAAA", "data:image/svg+xml;base64,AAAA"]) {
      expect((await patch(value)).statusCode).toBe(422);
    }
    const response = await app.inject({ url: image, headers });
    expect(response.statusCode).toBe(200);
    expect(await sharp(response.rawPayload).metadata()).toMatchObject({ format: "webp", width: 256, height: 256 });
    expect((await patch("48")).json().avatar).toBe("48");
    expect((await app.inject({ url: image, headers })).statusCode).toBe(404);
    expect(await db.query("select workspace_id from workspace_images where workspace_id = $1", [id])).toHaveLength(0);
  } finally { await app.close(); await ubyss.stop(); await db.close(); }
});

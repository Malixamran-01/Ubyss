import { expect, it } from "vitest";
import { createUbyss, SecretVault } from "@ubyss/core";
import { createTestDb } from "@ubyss/db";
import { buildApp } from "./app";
import { speechModules } from "./speech";
import type { SpeechChoice } from "@ubyss/contract";

it("sends only the owner's audio to the chosen speech connection and enforces model limits", async () => {
  const db = await createTestDb();
  const calls: Request[] = [];
  let failure = 0;
  const modules = speechModules("http://localhost:8000/v1/audio/transcriptions", "Qwen3-ASR");
  const ubyss = await createUbyss({ db, modules, masterKey: SecretVault.generateMasterKey(),
    fetch: async (url, init) => {
      const req = new Request(url, init);
      calls.push(req);
      if (failure) return new Response(null, { status: failure });
      return Response.json({ text: "draft", transcript: "draft", results: { channels: [{ alternatives: [{ transcript: "draft" }] }] } });
    } });
  await ubyss.bootstrapOwner();
  const app = await buildApp({ ubyss });
  try {
    const password = "correct horse battery";
    const owner = await app.inject({ method: "POST", url: "/v1/auth/setup", payload: { name: "Ada", email: "ada@example.com", password, orgName: "Example" } });
    const headers = { cookie: owner.cookies[0]!.name + "=" + owner.cookies[0]!.value, "x-requested-with": "ubyss" };
    for (const mod of modules) {
      const result = await app.inject({ method: "POST", url: "/v1/connections", headers, payload: {
        name: mod.manifest.name, moduleId: mod.manifest.id, values: { apiKey: "private-key" },
      } });
      expect(result.statusCode, result.body).toBe(201);
    }
    const list = await app.inject({ method: "GET", url: "/v1/speech/models", headers });
    expect(list.body).not.toContain("private-key");
    const options = list.json<SpeechChoice[]>();
    expect(options).toHaveLength(6);
    const item = options[0]!;
    const path = "/v1/connections/" + item.connectionId;
    const health = async () => (await app.inject({ method: "POST", url: path + "/test", headers })).json();
    expect(await health()).toMatchObject({ ok: false, status: "unknown" });
    expect(calls).toHaveLength(0);
    const send = (item: SpeechChoice, length = 32000, who = headers) =>
      app.inject({ method: "POST", url: "/v1/speech/transcribe?" + new URLSearchParams({
        connection: item.connectionId, destination: item.destination, model: item.id, language: "en",
      }), headers: { ...who, "content-type": "audio/pcm" }, payload: Buffer.alloc(length) });
    for (const item of options) {
      const reply = await send(item);
      expect(reply.statusCode, reply.body).toBe(200);
      expect(reply.json()).toEqual({ text: "draft" });
      const req = calls.at(-1)!;
      expect(new URL(req.url).host).toBe(item.destination);
      expect(req.redirect).toBe("error");
      const wav = item.id === "nova-3" ? await req.blob() : (await req.formData()).get("file") as Blob;
      expect(wav.size).toBe(32044);
      expect(await wav.slice(0,4).text()).toBe("RIFF");
    }
    expect(await health()).toMatchObject({ ok: true, status: "working" });
    for (const [code, status] of [[401, "signed_out"], [429, "rate_limited"], [503, "unreachable"]] as const) {
      failure = code;
      expect((await send(item)).statusCode).toBeGreaterThanOrEqual(400);
      expect(await health()).toMatchObject({ ok: false, status });
    }
    const rotated = await app.inject({ method: "PATCH", url: path, headers, payload: { values: { apiKey: "replacement" } } });
    expect(rotated.statusCode).toBe(200);
    expect(await health()).toMatchObject({ ok: false, status: "unknown" });
    failure = 0;
    expect((await send(item)).statusCode).toBe(200);
    expect(await health()).toMatchObject({ ok: true, status: "working" });
    expect((await send({ ...item, destination: "other.example" })).statusCode).toBe(422);
    expect((await send({ ...item, id: "unlisted" })).statusCode).toBe(422);
    expect((await send(item, 9999)).statusCode).toBe(422);
    expect((await send(options.find(o => o.id === "saaras:v4")!, 31 * 32000)).statusCode).toBe(422);
    const invited = await app.inject({ method: "POST", url: "/v1/org/invites", headers, payload: { email: "ben@example.com", role: "editor" } });
    const token = invited.json().link.split("/invite/")[1];
    const other = await app.inject({ method: "POST", url: "/v1/auth/invites/" + token + "/accept", payload: { name: "Ben", password } });
    const second = { ...headers, cookie: other.cookies[0]!.name + "=" + other.cookies[0]!.value };
    expect((await app.inject({ method: "GET", url: "/v1/speech/models", headers: second })).json()).toEqual([]);
    expect((await send(item, 32000, second)).statusCode).toBe(403);
    await app.inject({ method: "POST", url: "/v1/connections/" + item.connectionId + "/disable", headers });
    expect((await send(item)).statusCode).toBe(403);
    expect(calls).toHaveLength(10);
  } finally { await app.close(); await ubyss.stop(); await db.close(); }
});

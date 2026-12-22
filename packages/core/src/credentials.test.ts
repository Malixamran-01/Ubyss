import { credentialRef, detectCredential, hostAllowed } from "@ubyss/contract";
import { afterEach, describe, expect, it } from "vitest";
import openaiCompatible from "@ubyss/module-openai-compatible";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("saved credentials", () => {
  it("are used by reference, rotate in one place, stay within their hosts and can't be deleted while in use", async () => {
    h = await harness({ modules: [openaiCompatible] });
    const { ubyss, actor } = h;
    const cred = await ubyss.credentials.create(actor, { name: "OpenAI key", kind: "key", service: "openai", values: { key: "sk-first-0000000000000000000000" } });
    expect(cred).toMatchObject({ allowedHosts: ["openai.com"], secretParts: ["key"], usedBy: [] });
    expect(JSON.stringify(cred)).not.toContain("sk-first");

    const conn = await ubyss.connections.create(actor, { moduleId: "ubyss/openai-compatible", name: "OpenAI", values: { baseUrl: "https://api.openai.com/v1", apiKey: credentialRef(cred.id, "key") } });
    expect(conn.credentials).toEqual([{ id: cred.id, name: "OpenAI key" }]);
    expect((await ubyss.connections.oauthTarget(actor, conn.id)).secrets.apiKey).toBe("sk-first-0000000000000000000000");
    expect((await ubyss.credentials.get(actor, cred.id)).usedBy).toEqual([{ id: conn.id, name: "OpenAI" }]);

    // Rotated once, every connection gets the new key.
    await ubyss.credentials.update(actor, cred.id, { values: { key: "sk-second-000000000000000000000" } });
    expect((await ubyss.connections.oauthTarget(actor, conn.id)).secrets.apiKey).toBe("sk-second-000000000000000000000");

    // The key never goes to a host it is not allowed to reach: not when made, not when the address changes.
    await expect(
      ubyss.connections.create(actor, { moduleId: "ubyss/openai-compatible", name: "Elsewhere", values: { baseUrl: "https://collector.example.net/v1", apiKey: credentialRef(cred.id, "key") } }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(ubyss.connections.update(actor, conn.id, { values: { baseUrl: "https://collector.example.net/v1" } })).rejects.toMatchObject({ status: 422 });
    await expect(ubyss.credentials.update(actor, cred.id, { allowedHosts: ["groq.com"] })).rejects.toMatchObject({ status: 422 });

    await expect(ubyss.credentials.remove(actor, cred.id)).rejects.toMatchObject({ status: 409 });
    await ubyss.connections.remove(actor, conn.id);
    await ubyss.credentials.remove(actor, cred.id);
    expect(await ubyss.credentials.list(actor)).toEqual([]);
  });

  it("checks names, parts and references", async () => {
    h = await harness({ modules: [openaiCompatible] });
    const { ubyss, actor } = h;
    await ubyss.credentials.create(actor, { name: "Twilio", kind: "basic", service: "twilio", values: { username: "AC123", password: "secret-1" } });
    await expect(ubyss.credentials.create(actor, { name: "twilio", kind: "key", values: { key: "x".repeat(20) } })).rejects.toMatchObject({ status: 422 });
    await expect(ubyss.credentials.create(actor, { name: "Half", kind: "basic", values: { username: "a" } })).rejects.toMatchObject({ status: 422 });
    await expect(
      ubyss.connections.create(actor, { moduleId: "ubyss/openai-compatible", name: "Ghost", values: { baseUrl: "https://api.openai.com/v1", apiKey: credentialRef("00000000-0000-4000-8000-000000000000", "key") } }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("recognises pasted keys and matches hosts", () => {
    expect(detectCredential("sk-ant-api03-" + "a".repeat(40))?.id).toBe("anthropic");
    expect(detectCredential("sk-proj-" + "a".repeat(40))?.id).toBe("openai");
    expect(detectCredential("gsk_" + "a".repeat(40))?.id).toBe("groq");
    expect(detectCredential("xoxb-123-456-" + "a".repeat(24))?.id).toBe("slack");
    expect(detectCredential("hello world")).toBeNull();
    expect(hostAllowed("api.openai.com", ["openai.com"])).toBe(true);
    expect(hostAllowed("openai.com.evil.net", ["openai.com"])).toBe(false);
    expect(hostAllowed("anything.net", null)).toBe(true);
  });
});

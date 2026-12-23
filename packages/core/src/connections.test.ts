import { defineModule } from "@ubyss/module-sdk";
import openaiCompatible from "@ubyss/module-openai-compatible";
import { afterEach, describe, expect, it } from "vitest";
import { egressFetch, toModuleDto } from "./modules";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const SECRET = "sk-live-super-secret-value-123";

describe("Connections", () => {
  it("encrypts secrets and never returns them (CON-002)", async () => {
    h = await harness({ modules: [openaiCompatible] });
    const created = await h.ubyss.connections.create(h.actor, {
      moduleId: "ubyss/openai-compatible",
      name: "Local server",
      values: { baseUrl: "http://localhost:11434/v1", apiKey: SECRET },
    });
    expect(created.secretKeys).toEqual(["apiKey"]);
    const everything = JSON.stringify([created, await h.ubyss.connections.list(h.actor), await h.ubyss.connections.get(h.actor, created.id)]);
    expect(everything).not.toContain(SECRET);

    const rows = await h.ubyss.db.query(`select * from secrets`);
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    const audit = await h.ubyss.db.query(`select * from audit_log`);
    expect(JSON.stringify(audit)).not.toContain(SECRET);
  });

  it("validates config against the module schema", async () => {
    h = await harness({ modules: [openaiCompatible] });
    await expect(
      h.ubyss.connections.create(h.actor, { moduleId: "ubyss/openai-compatible", name: "Bad", values: { baseUrl: "not a url", nope: 1 } }),
    ).rejects.toThrow(/Unknown setting "nope".*Base URL must be an http or https URL/s);
  });

  it("keeps a choices field to its options, and unticking every one clears it", async () => {
    const agent = defineModule({
      manifest: {
        id: "test/choosy",
        version: "1.0.0",
        name: "Choosy agent",
        ports: ["agent@1"],
        docks: ["built-in"],
        config: [{ key: "allowedTools", label: "Allowed tools", type: "choices", options: [{ value: "WebSearch", label: "Search the web" }, { value: "Bash", label: "Run commands" }] }],
        permissions: { egress: [], secrets: [] },
      },
      create: () => ({ ports: {}, health: async () => ({ status: "working", detail: "Ready." }) }),
    });
    h = await harness({ modules: [agent] });
    const conn = await h.ubyss.connections.create(h.actor, { moduleId: "test/choosy", name: "Choosy", values: { allowedTools: " WebSearch,Bash,WebSearch " } });
    expect(conn.config.allowedTools).toBe("WebSearch,Bash");
    await expect(h.ubyss.connections.update(h.actor, conn.id, { values: { allowedTools: "WebSearch,rm" } })).rejects.toThrow(/Allowed tools has no option "rm"/);
    const cleared = await h.ubyss.connections.update(h.actor, conn.id, { values: { allowedTools: "" } });
    expect(cleared.config.allowedTools).toBe("");
    expect(toModuleDto(agent.manifest).configFields[0]).toMatchObject({ type: "choices", options: [{ value: "WebSearch" }, { value: "Bash" }] });
  });

  it("tests a connection and records its status (CON-003)", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/models")) return Response.json({ data: [{ id: "llama-test" }] });
      return new Response("no", { status: 404 });
    }) as typeof fetch;
    h = await harness({ modules: [openaiCompatible], fetch: fetchImpl });
    const conn = await h.ubyss.connections.create(h.actor, {
      moduleId: "ubyss/openai-compatible",
      name: "Local",
      values: { baseUrl: "http://localhost:11434/v1" },
    });
    const result = await h.ubyss.connections.test(h.actor, conn.id);
    expect(result).toMatchObject({ ok: true, status: "working", capabilities: { models: [{ id: "llama-test" }] } });
    expect((await h.ubyss.connections.get(h.actor, conn.id)).status).toBe("working");
  });

  it("kill switch stops new calls (CON-009)", async () => {
    h = await harness();
    await h.ubyss.connections.setDisabled(h.actor, h.connectionId, true);
    const { id } = await h.ubyss.orchestrator.start(h.actor, {
      workspaceId: h.workspaceId,
      taskTypeId: h.taskTypeId,
      brief: { topic: "Anything" },
    });
    await h.settle();
    const run = await h.ubyss.orchestrator.get(h.actor, id);
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/kill switch/);
  });
});

describe("Egress (MOD-010)", () => {
  it("lets a module reach only the hosts its manifest declares", async () => {
    const seen: string[] = [];
    const base = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return new Response("ok");
    }) as typeof fetch;
    const guarded = egressFetch(openaiCompatible.manifest, { baseUrl: "https://api.example.com/v1" }, base);
    await guarded("https://api.example.com/v1/models");
    await expect(guarded("https://evil.example.net/steal")).rejects.toThrow(/does not declare/);
    expect(seen).toEqual(["https://api.example.com/v1/models"]);
  });

  it("checks every redirect, and keeps modules off private and metadata addresses", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const base = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
      if (url.endsWith("/hop")) return new Response(null, { status: 302, headers: { location: "https://evil.example.net/steal" } });
      if (url.endsWith("/inside")) return new Response(null, { status: 302, headers: { location: "https://api.example.com/v1/models" } });
      return new Response("ok");
    }) as typeof fetch;
    const lookup = async (host: string) => [host === "internal.example.com" ? "10.0.0.5" : host === "meta.example.com" ? "169.254.169.254" : "93.184.216.34"];
    const manifest = { id: "test/http", permissions: { egress: ["api.example.com", "internal.example.com", "meta.example.com"], secrets: [] } } as unknown as Parameters<typeof egressFetch>[0];
    const cloud = egressFetch(manifest, {}, base, { privateHosts: [], lookup });
    // A redirect to a host the module didn't declare is refused, not followed.
    await expect(cloud("https://api.example.com/hop", { headers: { authorization: "Bearer k" } })).rejects.toThrow(/does not declare/);
    // A redirect within declared hosts is followed, keeping the key.
    expect(await (await cloud("https://api.example.com/inside", { headers: { authorization: "Bearer k" } })).text()).toBe("ok");
    expect(seen.at(-1)).toEqual({ url: "https://api.example.com/v1/models", auth: "Bearer k" });
    // A name that resolves to a private or metadata address is refused unless the admin allows it.
    await expect(cloud("https://internal.example.com/x")).rejects.toThrow(/private/i);
    await expect(cloud("https://meta.example.com/x")).rejects.toThrow();
    const selfHosted = egressFetch(manifest, {}, base, { privateHosts: "all", lookup });
    expect(await (await selfHosted("https://internal.example.com/x")).text()).toBe("ok");
    // Cloud metadata stays closed even on a self-hosted server.
    await expect(selfHosted("https://meta.example.com/x")).rejects.toThrow();
  });
});

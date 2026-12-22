import { HTTP_PRESETS, withHttpPreset } from "@ubyss/contract";
import httpApi from "@ubyss/module-http-api";
import { afterEach, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

it("fills a REST API connection from a service preset, and what it sets itself wins (MVP item 36)", async () => {
  expect(withHttpPreset({ preset: "github", baseUrl: "https://ghe.example.com/api/v3" })).toMatchObject({ baseUrl: "https://ghe.example.com/api/v3", authType: "oauth2", tokenUrl: "https://github.com/login/oauth/access_token" });
  expect(new Set(HTTP_PRESETS.map((p) => p.id)).size).toBe(HTTP_PRESETS.length);
  for (const p of HTTP_PRESETS) {
    expect(() => new URL(p.baseUrl.replace("{token}", "x"))).not.toThrow();
    if (p.authType === "oauth2") expect(p.authorizeUrl && p.tokenUrl).toBeTruthy();
  }
  h = await harness({ modules: [httpApi] });
  const conn = await h.ubyss.connections.create(h.actor, { moduleId: "ubyss/http-api", name: "Notion", values: { preset: "notion", clientId: "abc" } });
  expect(conn.config).toMatchObject({ preset: "notion", baseUrl: "https://api.notion.com/v1", authType: "oauth2", headers: "Notion-Version: 2022-06-28" });
  await expect(h.ubyss.connections.create(h.actor, { moduleId: "ubyss/http-api", name: "Bad", values: { preset: "nope" } })).rejects.toMatchObject({ status: 422 });
  await expect(h.ubyss.connections.create(h.actor, { moduleId: "ubyss/http-api", name: "Empty", values: {} })).rejects.toMatchObject({ status: 422 });
});

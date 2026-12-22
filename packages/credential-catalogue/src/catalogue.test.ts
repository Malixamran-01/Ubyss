import { readFileSync } from "node:fs";
import { CREDENTIAL_PARTS, hostAllowed } from "@ubyss/contract";
import { describe, expect, it } from "vitest";

// Not shipped (package.json "files" leaves src out): checks what scripts/credential-catalogue.mjs wrote.
const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));
const { services, license } = read("catalogue.json") as { license: string; services: { id: string; name: string; kind: string; hosts: string[]; sentAs?: { in: string; name: string }; oauth?: { tokenUrl: string; authorizationUrl?: string; scopes: string[] }; icon?: { slug: string; color: string }; source: { from: string; api: string } }[] };
const { icons } = read("icons.json") as { icons: Record<string, { hex: string; path: string }> };

describe("credential catalogue", () => {
  it("is open data with hundreds of services", () => {
    expect(license).toBe("CC0-1.0");
    expect(services.length).toBeGreaterThan(200);
  });

  it("has unique ids and only Ubyss's credential kinds", () => {
    expect(new Set(services.map((s) => s.id)).size).toBe(services.length);
    for (const s of services) {
      expect(s.id).toMatch(/^[a-z0-9-]+$/);
      expect(Object.keys(CREDENTIAL_PARTS)).toContain(s.kind);
      expect(s.source.from).toBe("apis.guru");
    }
  });

  it("names real hosts, never shared hosting or placeholders", () => {
    for (const s of services) {
      expect(s.hosts.length, s.id).toBeGreaterThan(0);
      for (const h of s.hosts) {
        expect(h, s.id).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
        // A shared host only for that host's own API (RapidAPI's own credential goes to rapidapi.com).
        if (!s.source.api.startsWith(h)) expect(["rapidapi.com", "herokuapp.com", "azurewebsites.net", "example.com"]).not.toContain(h);
        expect(hostAllowed(`api.${h}`, s.hosts)).toBe(true);
      }
    }
  });

  it("gives OAuth apps https URLs and others how the key is sent", () => {
    for (const s of services.filter((x) => x.kind === "oauth-app")) {
      expect(s.oauth?.tokenUrl, s.id).toMatch(/^https:\/\//);
      if (s.oauth?.authorizationUrl) expect(s.oauth.authorizationUrl).toMatch(/^https:\/\//);
    }
    for (const s of services.filter((x) => x.kind === "header")) expect(s.sentAs?.name, s.id).toBeTruthy();
  });

  it("has a logo for every icon it names", () => {
    for (const s of services.filter((x) => x.icon)) {
      const i = icons[s.icon!.slug];
      expect(i, s.id).toBeTruthy();
      expect(s.icon!.color).toBe(`#${i!.hex}`);
      expect(i!.path).toMatch(/^[MmLlHhVvCcSsQqTtAaZz0-9.,\s-]+$/);
    }
  });
});

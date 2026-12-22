import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const headers = { "x-requested-with": "ubyss" };

/** Phase 8, item 47: a secret store the server signs in to and lists names from. */
test("Secret stores: add a Vault, list its names and pick it in a secret field", async ({ page }) => {
  const seen: string[] = [];
  const vault: Server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers["x-vault-token"] ? "token" : "none"}`);
    res.setHeader("content-type", "application/json");
    if (req.url?.startsWith("/v1/secret/metadata/")) return res.end(JSON.stringify({ data: { keys: ["openai", "stripe"] } }));
    if (req.url === "/v1/secret/data/openai") return res.end(JSON.stringify({ data: { data: { key: "sk-e2e" } } }));
    res.writeHead(404).end("{}");
  });
  await new Promise<void>((r) => vault.listen(0, "127.0.0.1", r));
  const port = (vault.address() as AddressInfo).port;
  try {
    await page.goto("/settings?tab=secret-stores");
    await page.getByRole("button", { name: "Add secret store" }).click();
    const dialog = page.getByRole("dialog", { name: "Add secret store" });
    await dialog.getByLabel("Name", { exact: true }).fill("Team vault");
    await dialog.getByLabel("Key", { exact: true }).fill("e2e-vault");
    await dialog.getByLabel("Address", { exact: true }).fill(`http://127.0.0.1:${port}`);
    await dialog.getByLabel("Token, or the AppRole's secret ID", { exact: true }).fill("hvs.e2e-test-token");
    await dialog.getByRole("button", { name: "Add secret store" }).click();
    const row = page.getByRole("listitem", { name: "Team vault" });
    await expect(row).toContainText("HashiCorp Vault · e2e-vault");
    await row.getByRole("button", { name: "More for Team vault" }).click();
    await page.getByRole("menuitem", { name: "Check and list names" }).click();
    await expect(row.getByText("openai")).toBeVisible();
    expect(seen.some((s) => s.includes("/v1/secret/metadata/") && s.endsWith("token"))).toBe(true);
  } finally {
    vault.close();
    const list = (await (await page.request.get("/v1/secret-stores")).json()) as { id: string; key: string }[];
    for (const s of list.filter((x) => x.key === "e2e-vault")) await page.request.delete(`/v1/secret-stores/${s.id}`, { headers });
  }
});

/** Item 50: the security check lists findings and opens one. */
test("Security check: findings by severity, each with what to do", async ({ page }) => {
  await page.goto("/settings?tab=security-check");
  await expect(page.getByRole("heading", { name: "Security check", level: 2 })).toBeVisible();
  await expect(page.getByText(/Checked/)).toBeVisible();
  const first = page.locator("#check-title").locator("xpath=ancestor::section").getByRole("button", { expanded: false }).first();
  await first.click();
  await expect(page.getByRole("button", { expanded: true }).first()).toBeVisible();
});

/** Item 49: a connection restricted to the people and workspaces it is shared with. */
test("Sharing: restrict a connection and see who it is shared with", async ({ page }) => {
  const made = await page.request.post("/v1/connections", { headers, data: { moduleId: "ubyss/mock-model", name: "Shared mock", values: {} } });
  const conn = (await made.json()) as { id: string };
  try {
    await page.goto("/connections");
    const row = page.getByRole("listitem", { name: "Shared mock" });
    await row.getByRole("button", { name: "More for Shared mock" }).click();
    await page.getByRole("menuitem", { name: "Sharing…" }).click();
    const dialog = page.getByRole("dialog", { name: "Share Shared mock" });
    await dialog.getByRole("button", { name: "Only those listed" }).click();
    await expect(dialog.getByText("Only owners until you add someone").or(dialog.getByText("Can edit"))).toBeVisible();
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(row.getByText(/Shared with/)).toBeVisible();
    expect(((await (await page.request.get(`/v1/connections/${conn.id}/sharing`)).json()) as { access: string }).access).toBe("restricted");
  } finally {
    await page.request.delete(`/v1/connections/${conn.id}`, { headers });
  }
});

/** Item 48: keep workspaces in a repository and push them. */
test("Git: set up a repository and push the workspaces to it", async ({ page }) => {
  const root = mkdtempSync(join(tmpdir(), "ubyss-e2e-git-"));
  execFileSync("git", ["init", "-q", "--bare", join(root, "remote.git")]);
  const url = pathToFileURL(join(root, "remote.git")).href;
  try {
    await page.goto("/settings?tab=git");
    await page.getByRole("button", { name: "Set up…" }).click();
    await page.getByLabel("Address", { exact: true }).fill(url);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Changes" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Push" })).toBeEnabled({ timeout: 30_000 });
    await page.getByLabel("Commit message (optional)").fill("From the e2e test");
    await page.getByRole("button", { name: "Push" }).click();
    await expect(page.getByText(/^Pushed \d+ files?/)).toBeVisible({ timeout: 30_000 });
    expect(execFileSync("git", ["--git-dir", join(root, "remote.git"), "log", "--format=%s", "main"]).toString()).toContain("From the e2e test");
  } finally {
    await page.request.put("/v1/git/settings", { headers, data: { repoUrl: null } });
  }
});

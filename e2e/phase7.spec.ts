import { expect, test } from "@playwright/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";

const ids = () => JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
const headers = { "x-requested-with": "ubyss" };

/** Phase 7: the organisation's limit, a log stream that delivers, and /metrics for a scraper. */
test("Operations: a limit on tasks running at once and a log stream to a webhook", async ({ page }) => {
  const got: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];
  const receiver: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      got.push({ headers: req.headers, body });
      res.writeHead(204).end();
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  const port = (receiver.address() as AddressInfo).port;
  try {
    await page.goto("/settings?tab=operations");
    await page.getByLabel("Most at once", { exact: true }).fill("5");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await (await page.request.get("/v1/org/run-limit")).json()).maxRunning).toBe(5);
    await expect(page.getByText("running now")).toBeVisible();

    await page.getByRole("button", { name: "Add log stream" }).click();
    const dialog = page.getByRole("dialog", { name: "Add log stream" });
    await dialog.getByLabel("Name").fill("Test receiver");
    await dialog.getByLabel("Address", { exact: true }).fill(`http://127.0.0.1:${port}/hook`);
    await dialog.getByLabel("Signing secret (optional)", { exact: true }).fill("e2e-signing-secret");
    await dialog.getByRole("button", { name: "Add log stream" }).click();
    const row = page.getByRole("listitem", { name: "Test receiver" });
    await expect(row).toContainText("Webhook · 127.0.0.1");

    await row.getByRole("button", { name: "More for Test receiver" }).click();
    await page.getByRole("menuitem", { name: "Send a test event" }).click();
    await expect(row.getByText("Test event delivered")).toBeVisible();
    const test = got.find((g) => g.body.includes("stream.test"))!;
    expect(test.headers["x-ubyss-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);

    // A stream starts from when it was made: a limit changed now reaches it on its own within a few seconds.
    await page.request.put("/v1/org/run-limit", { headers, data: { maxRunning: 6 } });
    await expect.poll(() => got.some((g) => g.body.includes("org.run_limit")), { timeout: 20_000 }).toBe(true);

    // Delete goes last, in red, behind a confirm.
    await row.getByRole("button", { name: "More for Test receiver" }).click();
    await page.getByRole("menuitem", { name: "Delete log stream…" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await expect(row).toHaveCount(0);
  } finally {
    await page.request.put("/v1/org/run-limit", { headers, data: { maxRunning: null } });
    for (const s of await (await page.request.get("/v1/log-streams")).json()) await page.request.delete(`/v1/log-streams/${s.id}`, { headers });
    receiver.close();
  }

  const metrics = await page.request.get("/metrics", { headers: { authorization: "Bearer e2e-metrics" } });
  expect(metrics.status()).toBe(200);
  expect(await metrics.text()).toContain("ubyss_runs_total");
  expect((await page.request.get("/metrics")).status()).toBe(401);
});

/** A task type's run settings, its row in insights, and a held task that says why it waits. */
test("Run settings, insights per task type, and a task waiting for a place", async ({ page }) => {
  test.setTimeout(90_000);
  const wsId = ids().workspaceId;
  const api = "/v1/workspaces/" + wsId;
  // Its own task type: one text step after a 15 s wait, so the first task holds its place for certain.
  const made = await page.request.post(api + "/task-types", {
    headers,
    data: {
      key: "phase7",
      name: "Phase seven",
      inputFields: [{ key: "topic", label: "Topic", type: "text", required: true }],
      workflow: { version: 1, steps: [{ kind: "wait", key: "pause", waitFor: { mode: "duration", seconds: 15 } }, { kind: "text", key: "out", template: "{{input.topic}}", needs: ["pause"] }] },
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  const tt = (await made.json()).taskTypes.find((t: { key: string }) => t.key === "phase7");
  const started: string[] = [];
  try {
    await page.goto(`/workspaces/${wsId}/workflows`);
    await page.getByRole("button", { name: "More for Phase seven" }).first().click();
    await page.getByRole("menuitem", { name: "Run settings…" }).click();
    const dialog = page.getByRole("dialog", { name: "Run settings for Phase seven" });
    await dialog.getByLabel("Most at once", { exact: true }).fill("1");
    await dialog.getByLabel("Minutes saved per task", { exact: true }).fill("15");
    await dialog.getByLabel("Test runs from the editor").uncheck();
    await dialog.getByLabel("For at most (days)", { exact: true }).fill("90");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const runs = (await (await page.request.get(api)).json()).taskTypes.find((t: { key: string }) => t.key === "phase7").runs;
    expect(runs).toMatchObject({ maxRunning: 1, minutesSaved: 15, retention: { saveTests: false, maxAgeDays: 90 } });

    // With room for one of this type, the second task waits in the queue and says so.
    for (const topic of ["First", "Second"]) {
      const r = await page.request.post(api + "/tasks", { headers, data: { taskTypeId: tt.id, brief: { topic } } });
      expect(r.status(), await r.text()).toBe(201);
      started.push((await r.json()).id);
    }
    await expect
      .poll(async () => (await (await page.request.get(`/v1/tasks/${started[1]}`)).json()).held?.by, { timeout: 20_000 })
      .toBe("task type");
    await page.goto(`/workspaces/${wsId}/tasks/${started[1]}`);
    await expect(page.getByText("Queued behind the task type's limit on tasks running at once")).toBeVisible();

    await page.goto("/insights");
    await page.getByRole("tab", { name: "Task types" }).click();
    await expect(page.getByRole("region", { name: "Task types, as a table" }).getByText("Phase seven")).toBeVisible();
    await expect(page.getByRole("group", { name: /Totals, last/ })).toContainText("Failure rate");
  } finally {
    for (const id of started) await page.request.post(`/v1/tasks/${id}/cancel`, { headers });
    await page.request.delete(api + "/task-types/phase7", { headers });
  }
});

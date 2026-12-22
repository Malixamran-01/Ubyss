import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const ids = () => JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
const headers = { "x-requested-with": "ubyss" };

/** Phase 6: a built-in agent and a vector store in one task, then an evaluation run from the editor. */
test("Phase 6 agent and vector steps run, and an evaluation scores the task type", async ({ page }) => {
  test.setTimeout(90_000);
  const wsId = ids().workspaceId;
  const api = "/v1/workspaces/" + wsId;
  const ws = await (await page.request.get(api)).json();
  const role = ws.roles.find((r: { port: string; connectionId: string | null }) => r.port === "model@1" && r.connectionId)?.key as string;
  expect(role).toBeTruthy();

  const made = await page.request.post(api + "/task-types", {
    headers,
    data: {
      key: "phase6",
      name: "Phase six",
      inputFields: [{ key: "topic", label: "Topic", type: "text", required: true }],
      workflow: {
        version: 1,
        steps: [
          { kind: "vectors", key: "store", role, model: "mock-embed", collection: "phase6", operation: "add", from: "text", source: "Harbour cranes lift containers at night. {{input.topic}} grows in the valley.", doc: "notes" },
          { kind: "vectors", key: "find", role, model: "mock-embed", collection: "phase6", operation: "search", query: "{{input.topic}}", limit: 1, needs: ["store"] },
          { kind: "assistant", key: "helper", role, prompt: "Answer from this passage: {{steps.find.output}}", maxTurns: 2, needs: ["find"] },
          { kind: "text", key: "out", template: "{{steps.find.output}}", needs: ["helper"] },
        ],
      },
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  const taskTypeId = (await made.json()).taskTypes.find((t: { key: string }) => t.key === "phase6").id;

  const started = await page.request.post(api + "/tasks", { headers, data: { taskTypeId, brief: { topic: "Saffron" } } });
  expect(started.status(), await started.text()).toBe(201);
  const taskId = (await started.json()).id;
  await expect
    .poll(async () => (await (await page.request.get(`/v1/tasks/${taskId}`)).json()).status, { timeout: 30_000 })
    .toBe("succeeded");
  const task = await (await page.request.get(`/v1/tasks/${taskId}`)).json();
  expect(JSON.stringify(task.output)).toContain("Saffron");
  const collections = await (await page.request.get(api + "/collections")).json();
  expect(JSON.stringify(collections)).toContain("phase6");

  // An evaluation, made and run in the editor: the run's score shows in the runs table.
  await page.goto(`/workspaces/${wsId}/workflows/phase6`);
  await page.getByRole("button", { name: "Evaluate" }).click();
  const dialog = page.getByRole("dialog", { name: "Evaluations" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Name").fill("Saffron check");
  await dialog.getByLabel("Topic, row 1").fill("Saffron");
  await dialog.getByLabel("Expected answer, row 1").fill("Saffron");
  await dialog.getByRole("button", { name: "Create dataset" }).click();
  await dialog.getByRole("button", { name: "Run published" }).click();
  await expect(dialog.getByText("100%")).toBeVisible({ timeout: 45_000 });

  const sets = await (await page.request.get(api + "/evals")).json();
  for (const s of sets) await page.request.delete(`${api}/evals/${s.id}`, { headers });
  await page.request.delete(`${api}/task-types/phase6`, { headers });
});

/** Without a marketplace or starter connections set, the Connections page shows neither. */
test("Phase 6 marketplace and starter allowance stay hidden when the server sets none", async ({ page }) => {
  const market = await (await page.request.get("/v1/marketplace")).json();
  expect(market).toMatchObject({ configured: false, modules: [] });
  expect(await (await page.request.get("/v1/starter")).json()).toMatchObject({ allowanceUsd: 0 });
  await page.goto("/connections");
  await expect(page.getByRole("heading", { name: "Connections" }).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Marketplace" })).toHaveCount(0);
});

import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const ids = () => JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
const headers = { "x-requested-with": "ubyss" };

/** Phase 4: drafts and versions, the gallery, import and export, folders and tags, and the editor's tools. */
test("Phase 4 drafts publish as versions, and the gallery, import and folders work", async ({ page }) => {
  const wsId = ids().workspaceId;
  const api = "/v1/workspaces/" + wsId;
  // A task type of its own, so other specs are untouched.
  const created = await page.request.post(api + "/task-types", {
    headers,
    data: {
      key: "phase4",
      name: "Phase four",
      inputFields: [{ key: "topic", label: "Topic", type: "text" }],
      workflow: { version: 1, steps: [{ kind: "text", key: "say", template: "About {{input.topic}}" }] },
    },
  });
  expect(created.status(), await created.text()).toBe(201);

  // Save a draft in the editor: the published version stays, and the list shows a draft.
  await page.goto(`/workspaces/${wsId}/workflows/phase4`);
  await expect(page.getByText(/Published · v1/)).toBeVisible();
  const draft = await page.request.put(api + "/task-types/phase4/draft", {
    headers,
    data: { key: "phase4", name: "Phase four, edited", inputFields: [{ key: "topic", label: "Topic", type: "text" }], workflow: { version: 1, steps: [{ kind: "text", key: "say", template: "On {{input.topic}}" }] } },
  });
  expect(draft.status(), await draft.text()).toBe(200);
  await page.reload();
  await expect(page.getByText(/Draft saved .* · v1 live/)).toBeVisible();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await page.getByPlaceholder("What changed").fill("Shorter words");
  await page.getByRole("button", { name: "Publish version 2" }).click();
  await expect(page.getByText(/Published · v2/)).toBeVisible();
  await page.getByRole("button", { name: "Versions" }).click();
  const dialog = page.getByRole("dialog", { name: "Versions" });
  await expect(dialog.getByText("Shorter words")).toBeVisible();
  await dialog.getByRole("button", { name: "Compare with editor" }).last().click();
  await expect(dialog.getByText(/Name: Phase four → Phase four, edited|Say: template/).first()).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();

  // The shortcut sheet and the test window open from the editor.
  await page.keyboard.press("Shift+?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Test", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Test the draft" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Folder and tags from the Workflows tab, then search finds it.
  const placed = await page.request.put(api + "/task-types/phase4/place", { headers, data: { folder: "Experiments", tags: ["Phase4"] } });
  expect(placed.status()).toBe(200);
  await page.goto(`/workspaces/${wsId}/workflows`);
  await expect(page.getByText("Experiments", { exact: true })).toBeVisible();
  await page.getByLabel("Find a task type").fill("phase four");
  await expect(page.getByRole("heading", { name: /Phase four, edited/ })).toBeVisible();

  // Export, then import the file: it lands under a free key.
  const file = await (await page.request.get(api + "/task-types/phase4/export")).json();
  expect(file.ubyss).toBe("task-type@1");
  const imported = await page.request.post(api + "/task-types/import", { headers, data: { file } });
  expect(imported.status(), await imported.text()).toBe(201);
  expect((await imported.json()).key).toBe("phase4-2");
  // A private address is refused.
  const blocked = await page.request.post(api + "/task-types/import", { headers, data: { url: "http://127.0.0.1:1/x.json" } });
  expect(blocked.status()).toBe(422);

  // The gallery lists templates and adds one.
  await page.getByRole("button", { name: "Templates" }).click();
  const gallery = page.getByRole("dialog", { name: "Templates" });
  await expect(gallery.getByText("Meeting notes to actions")).toBeVisible();
  await gallery.getByLabel("Search templates").fill("meeting");
  await gallery.getByRole("button", { name: "Add" }).click();
  await expect(page).toHaveURL(/workflows\/meeting-actions/);

  // Clean up what this test added.
  for (const key of ["phase4", "phase4-2", "meeting-actions"]) await page.request.delete(`${api}/task-types/${key}`, { headers });
  await page.request.delete(`${api}/roles/analyst`, { headers });
});

test("Phase 4 Ctrl+drag selects several steps to duplicate and delete together", async ({ page }) => {
  const wsId = ids().workspaceId;
  const api = "/v1/workspaces/" + wsId;
  const made = await page.request.post(api + "/task-types", {
    headers,
    data: {
      key: "phase4-pick",
      name: "Phase four pick",
      inputFields: [{ key: "topic", label: "Topic", type: "text" }],
      workflow: {
        version: 1,
        steps: [
          { kind: "text", key: "one", template: "A {{input.topic}}" },
          { kind: "text", key: "two", template: "B", needs: ["one"] },
        ],
      },
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  await page.goto(`/workspaces/${wsId}/workflows/phase4-pick`);
  const canvas = page.getByRole("group", { name: "Workflow canvas" });
  await expect(canvas.getByRole("button", { name: /^One|one/ }).first()).toBeVisible();
  // Box around every node, drawn from empty space below them.
  const nodes = canvas.locator("[aria-describedby^='node-desc-']");
  // The brief has its own node beside the steps; only steps are picked.
  const before = await nodes.count();
  const boxes = await nodes.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom })));
  const left = Math.min(...boxes.map((b) => b.l)) - 20;
  const top = Math.min(...boxes.map((b) => b.t)) - 20;
  const right = Math.max(...boxes.map((b) => b.r)) + 20;
  const bottom = Math.max(...boxes.map((b) => b.b)) + 30;
  await page.keyboard.down("Control");
  await page.mouse.move(right, bottom);
  await page.mouse.down();
  await page.mouse.move((left + right) / 2, (top + bottom) / 2, { steps: 4 });
  await page.mouse.move(left, top, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Control");
  const bar = page.getByRole("toolbar", { name: "2 steps selected" });
  await expect(bar).toBeVisible();
  // The bar floats inside the canvas, clear of the zoom and legend footer below it.
  const barBox = (await bar.boundingBox())!;
  const footer = (await page.getByRole("button", { name: "Zoom out" }).boundingBox())!;
  expect(barBox.y + barBox.height).toBeLessThan(footer.y - 12);
  await bar.getByRole("button", { name: "Duplicate" }).click();
  await expect(nodes).toHaveCount(before + 2);
  await expect(page.getByRole("toolbar", { name: "2 steps selected" })).toBeVisible();
  await page.getByRole("toolbar", { name: "2 steps selected" }).getByRole("button", { name: "Delete…" }).click();
  await page.getByRole("button", { name: "Delete 2 steps" }).click();
  await expect(nodes).toHaveCount(before);
  await page.request.delete(`${api}/task-types/phase4-pick`, { headers });
});

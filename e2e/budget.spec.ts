import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("budget preview, locking, execution and measured performance", async ({ page, request }) => {
  test.setTimeout(45000);
  page.setDefaultTimeout(5000);
  const checkAccess = async (selector: string) => {
    const report = await new AxeBuilder({ page }).include(selector)
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect.soft(report.violations.map(v => [v.id, v.nodes[0]?.failureSummary, v.nodes[0]?.target])).toEqual([]);
  };
  const headers = { "x-requested-with": "ubyss" };
  const connections = await (await request.get("/v1/connections")).json();
  const connectionId = connections.find((c: { name: string }) => c.name === "Mock model").id;
  const ws = await (await request.post("/v1/workspaces", {
    headers, data: { blank: true, name: "Budget lab", defaultNode: { connectionId, model: "mock-large" } },
  })).json();
  const saved = await request.post("/v1/workspaces/" + ws.id + "/task-types", {
    headers, data: {
      key: "draft", name: "Draft",
      inputFields: [{ key: "request", label: "Request", type: "longtext", required: true }],
      workflow: { version: 1, steps: [
        { kind: "role", role: "assistant", key: "write", qualityJudge: "auto", prompt: "Write {{input.request}}", maxTokens: 4000, output: "text" },
      ] },
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  const url = "/workspaces/" + ws.id;
  await page.goto(url);
  const composer = page.getByRole("region", { name: "New task" });
  const open = composer.getByRole("button", { name: "Budget Beta", exact: true });
  const start = composer.getByRole("button", { name: "Start task" });
  const panel = page.getByRole("dialog", { name: "Task budget" });
  const apply = panel.getByRole("button", { name: "Apply plan" });
  const edit = composer.getByRole("button", { name: "Edit budget Beta" });
  const amount = panel.getByRole("spinbutton");
  await expect(composer).toBeVisible();
  await expect(open).toHaveCount(0);
  const toggle = page.getByRole("switch", { name: /Enable cost-aware planner/ });
  await page.goto(url + "/settings");
  await expect(toggle).not.toBeChecked();
  await expect(page.locator("#planner-help")).toContainText("A budget and model choice per step");
  await expect(page.getByText("Beta", { exact: true })).toBeVisible();
  await toggle.locator("xpath=ancestor::section[1]").screenshot({path:test.info().outputPath("settings.png")});
  await checkAccess("section:has(#planner-help)");
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.goto(url);
  await composer.locator("textarea").fill("a short brief about heat pumps");
  await open.click();
  await panel.getByRole("slider").press("Home");
  await expect(apply).toBeDisabled();
  await expect(panel).toContainText("above");
  await amount.fill("0.004");
  await panel.getByRole("button", { name: /Effort/ }).click();
  await page.getByRole("menuitemradio", { name: /^Low/ }).click();
  await expect(panel).toContainText("mock-small");
  await expect(apply).toBeEnabled();
  await panel.screenshot({path:test.info().outputPath("plan.png")});
  await checkAccess('[role="dialog"][aria-label="Task budget"]');
  await panel.getByLabel("Keep default").check();
  await expect(panel).toContainText("above");
  await expect(apply).toBeDisabled();
  await panel.getByLabel("Keep default").uncheck();
  await expect(panel).toContainText("mock-small");
  await expect(panel).toContainText("for review");
  await apply.click();
  await edit.click();
  await amount.fill("0.01");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(start).toBeEnabled();
  const started = page.waitForResponse(r => r.url().endsWith("/tasks") && r.request().method() === "POST");
  await start.click();
  const task = await (await started).json();
  expect(task.budgetUsd).toBe(0.004);
  expect(task.plan.steps.write.model).toBe("mock-small");
  await expect.poll(async () => (await (await request.get("/v1/tasks/" + task.id)).json()).status).toBe("succeeded");
  const completed = await (await request.get("/v1/tasks/" + task.id)).json();
  expect(completed.steps[0].review.reason).toContain("cost limit");
  expect(completed.steps[0].review.costUsd).toBe(0);
  expect(completed.steps[0].review.judge).toBe("mock-large");
  await page.goto(url + "/tasks/" + task.id + "?step=write");
  await page.getByText("Rate this output", { exact: true }).last().click();
  const rating = page.getByLabel("Follows requirements").last();
  await rating.fill("75");
  await rating.locator("xpath=ancestor::form[1]").screenshot({path:test.info().outputPath("rating.png")});
  await page.getByRole("button", { name: "Save rating" }).last().click();
  await expect(page.getByText("Rating saved")).toBeVisible();
  await checkAccess('form:has(input[name="requirements"])');
  await rating.fill("76");
  await page.getByRole("button", { name: "Save rating" }).last().click();
  await expect(page.getByText("Rating saved")).toBeVisible();
  await page.evaluate(() => localStorage.setItem("ubyss.theme", "light"));
  await page.goto(url);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await composer.locator("textarea").fill("a follow-up");
  await open.click();
  await amount.fill("0.5");
  await expect(panel).toContainText("No past attempts");
  await expect(panel).toContainText("mock-large");
  await amount.fill("0.0001");
  await expect(panel).toContainText("1 of 1 successful attempts");
  await expect(panel).toContainText("Human rated 1 · Requirements 76/100");
  await expect(panel).toContainText("mock-small");
  // Three successes should change the selection even when the default fits.
  for (let i = 0; i < 2; i++) {
    const res = await request.post("/v1/workspaces/" + ws.id + "/tasks", {
      headers, data: { taskTypeId: task.taskTypeId, brief: { request: "sample " + i },
        plan: { budgetUsd: 0.5, steps: { write: { connectionId, model: "mock-small" } } } },
    });
    const run = await res.json();
    await expect.poll(async () => (await (await request.get("/v1/tasks/" + run.id)).json()).status).toBe("succeeded");
  }
  await amount.fill("0.6");
  await expect(panel).toContainText("3 of 3 successful attempts");
  await expect(panel).toContainText("mock-small");
  // Give the estimate the height of a long workflow without extra model calls.
  const details = panel.locator("header + div");
  await details.evaluate(el => {
    const extra = document.createElement("div");
    extra.style.height = "1200px";
    extra.dataset.extraSteps = "";
    el.append(extra);
  });
  for (const size of [{ width: 1852, height: 880 }, { width: 1482, height: 704 }, { width: 390, height: 568 }]) {
    await page.setViewportSize(size);
    await details.evaluate(el => { el.scrollTop = el.scrollHeight; });
    expect(await details.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    await expect(panel.getByRole("heading", { name: "Task budget" })).toBeInViewport({ ratio: 1 });
    await expect(apply).toBeInViewport({ ratio: 1 });
    expect(await panel.evaluate(el => [el, el.parentElement!].every(node => node.scrollHeight <= node.clientHeight))).toBe(true);
  }
  await details.evaluate(el => { el.querySelector("[data-extra-steps]")?.remove(); el.scrollTop = 0; });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel).toBeVisible();
  await panel.screenshot({ path: test.info().outputPath("mobile.png") });
  await checkAccess('[role="dialog"][aria-label="Task budget"]');
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
  await page.setViewportSize({ width: 1280, height: 720 });
  await apply.click();
  await edit.click();
  await panel.getByRole("button", { name: "Remove plan" }).click();
  await expect(panel).toBeHidden();
  await expect(start).toBeEnabled();
  await page.goto(url + "/workflows/draft");
  await page.getByRole("button", { name: /^Write Assistant/i }).click();
  await page.getByText("Task budget", { exact: true }).click();
  const words = page.getByRole("textbox", { name: "Target length in words" });
  await words.fill("400");
  await words.press("Tab");
  await expect(words).toHaveValue("400");
  await checkAccess('details:has(input[placeholder="No target"])');
  await words.locator("xpath=ancestor::details[1]").screenshot({ path: test.info().outputPath("editor.png") });
  await page.goto(url + "/settings");
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.goto(url);
  await expect(composer).toBeVisible();
  await expect(open).toHaveCount(0);
  await page.goto(url + "/tasks/" + task.id + "?step=write");
  await expect(page.getByText("Edit your rating")).toHaveCount(0);
  const denied = await request.post("/v1/workspaces/" + ws.id + "/plan", { headers, data: { taskTypeId: task.taskTypeId, brief: {} } });
  expect(denied.ok()).toBeFalsy();
  expect(await denied.text()).toContain("planner beta");
});

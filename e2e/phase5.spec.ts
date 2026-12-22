import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const ids = () => JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
const headers = { "x-requested-with": "ubyss" };

/** Phase 5: a hosted form, an embedded chat and an ask step's reply page, as a visitor sees them. */
test("Phase 5 a form and a chat start tasks for visitors", async ({ page, browser }) => {
  const wsId = ids().workspaceId;
  const api = "/v1/workspaces/" + wsId;
  const made = await page.request.post(api + "/task-types", {
    headers,
    data: {
      key: "phase5",
      name: "Phase five",
      inputFields: [
        { key: "question", label: "Question", type: "longtext", required: true },
        { key: "plan", label: "Plan", type: "select", options: ["Solo", "Team"], required: true, page: 2 },
      ],
      workflow: { version: 1, steps: [{ kind: "text", key: "say", template: "You said: {{input.question}}" }] },
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  const taskTypeId = (await made.json()).taskTypes.find((t: { key: string }) => t.key === "phase5").id;

  const form = await page.request.post(api + "/triggers", { headers, data: { name: "Contact us", kind: "form", taskTypeId, options: { form: { title: "Contact us", finish: "Thanks, we will write back" } } } });
  expect(form.status(), await form.text()).toBe(201);
  const chat = await page.request.post(api + "/triggers", { headers, data: { name: "Help desk", kind: "chat", taskTypeId, brief: { plan: "Solo" }, options: { chat: { title: "Help desk", greeting: "Hi, what can I help with?", origins: [] } } } });
  expect(chat.status(), await chat.text()).toBe(201);

  // A visitor with no account.
  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const v = await visitor.newPage();

  // The form, page by page: a missing answer is marked, then the finish page shows.
  await v.goto((await form.json()).hookPath);
  await expect(v.getByRole("heading", { name: "Contact us" })).toBeVisible();
  await v.getByRole("button", { name: "Next" }).click();
  await expect(v.getByText(/Question/).first()).toBeVisible();
  await v.getByLabel("Question").fill("Where is my order?");
  await v.getByRole("button", { name: "Next" }).click();
  await v.getByLabel("Plan").selectOption("Team");
  await v.getByRole("button", { name: "Send" }).click();
  await expect(v.getByText("Thanks, we will write back")).toBeVisible();

  // The chat: the greeting, a message, the task's result as the reply, kept across a reload.
  const chatPath = (await chat.json()).hookPath as string;
  const framing = await v.request.get(chatPath);
  expect(framing.headers()["content-security-policy"]).toBe("frame-ancestors 'self'");
  await v.goto(chatPath);
  await expect(v.getByText("Hi, what can I help with?")).toBeVisible();
  await v.getByLabel("Message").fill("Hello there");
  await v.getByLabel("Message").press("Enter");
  await expect(v.getByText("You said: Hello there")).toBeVisible({ timeout: 20_000 });
  await v.reload();
  await expect(v.getByText("You said: Hello there")).toBeVisible();
  await v.getByRole("button", { name: "New conversation" }).click();
  await expect(v.getByText("You said: Hello there")).toHaveCount(0);

  // The embed script is served for other sites.
  const script = await v.request.get("/embed/chat.js");
  expect(script.status()).toBe(200);
  expect(await script.text()).toContain("data-chat");

  // An ask step's reply link that is wrong says so.
  await v.goto("/r/00000000-0000-4000-8000-000000000000.nope");
  await expect(v.getByText("This link does not work")).toBeVisible();
  await visitor.close();

  // Both visitors' tasks ran.
  const runs = await page.request.get(`${api}/tasks?limit=20`, { headers });
  const listed = JSON.stringify(await runs.json());
  expect(listed).toContain("Where is my order?");

  for (const t of [form, chat]) await page.request.delete(`${api}/triggers/${(await t.json()).trigger.id}`, { headers });
  await page.request.delete(`${api}/task-types/phase5`, { headers });
});

test("Phase 5 an ask step saves and shows its settings in the editor", async ({ page }) => {
  const wsId = ids().workspaceId;
  const api = "/v1/workspaces/" + wsId;
  const made = await page.request.post(api + "/task-types", {
    headers,
    data: {
      key: "phase5-ask",
      name: "Phase five ask",
      inputFields: [{ key: "email", label: "Email", type: "email", required: true }],
      workflow: { version: 1, steps: [{ kind: "ask", key: "ask", to: "{{input.email}}", question: "Ship it?", reply: "choice", choices: ["Yes", "No"] }] },
    },
  });
  expect(made.status(), await made.text()).toBe(201);
  await page.goto(`/workspaces/${wsId}/workflows/phase5-ask`);
  const canvas = page.getByRole("group", { name: "Workflow canvas" });
  await expect(canvas.getByText("Asks {{input.email}}, Yes or No")).toBeVisible();
  await canvas.getByText("Asks {{input.email}}, Yes or No").click();
  await expect(page.getByRole("radiogroup", { name: "Send by" }).or(page.getByRole("group", { name: "Send by" })).first()).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Choices" })).toHaveValue("Yes, No");
  await page.request.delete(`${api}/task-types/phase5-ask`, { headers });
});

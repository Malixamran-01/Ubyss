import { expect, test, type Locator } from "@playwright/test";

const headers = { "x-requested-with": "ubyss" };
const size = async (l: Locator) => {
  // Measured once the opening motion has settled.
  await l.page().waitForTimeout(350);
  const b = (await l.boundingBox())!;
  return { w: Math.round(b.width), h: Math.round(b.height), y: Math.round(b.y) };
};

/** A pasted key names its service, is saved once, and shows which connections use it. */
test("Credentials are saved apart from connections and used by reference", async ({ page }) => {
  await page.goto("/connections");
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: /Credentials/ }).click();
  await page.getByRole("button", { name: "New credential" }).click();
  const dialog = page.getByRole("dialog", { name: "New credential" });
  const before = await size(dialog);
  await dialog.getByLabel("Search services, or paste a key").fill("gsk_" + "a1B2c3D4".repeat(6));
  await expect(dialog.getByText("Looks like a Groq key")).toBeVisible();
  // The window keeps its size while the list under the search changes.
  expect(await size(dialog)).toEqual(before);
  await dialog.getByText("Looks like a Groq key").click();
  await expect(dialog.getByLabel("Name")).toHaveValue("Groq key");
  await expect(dialog.getByRole("button", { name: "Only groq.com" })).toHaveAttribute("aria-pressed", "true");
  expect(await size(dialog)).toEqual(before);
  await dialog.getByRole("button", { name: "Save credential" }).click();
  const row = page.getByRole("listitem", { name: "Groq key" });
  await expect(row).toContainText("only groq.com");
  await expect(row).toContainText("Not used yet");

  // A connection points at it instead of holding the key.
  const cred = (await (await page.request.get("/v1/credentials")).json()).find((c: { name: string }) => c.name === "Groq key");
  const made = await page.request.post("/v1/connections", {
    headers,
    data: { moduleId: "ubyss/openai-compatible", name: "Groq by reference", values: { baseUrl: "https://api.groq.com/openai/v1", apiKey: `{{credential:${cred.id}.key}}` } },
  });
  expect(made.status(), await made.text()).toBe(201);
  const outside = await page.request.post("/v1/connections", {
    headers,
    data: { moduleId: "ubyss/openai-compatible", name: "Elsewhere", values: { baseUrl: "https://collector.example.net/v1", apiKey: `{{credential:${cred.id}.key}}` } },
  });
  expect(outside.status()).toBe(422);
  await page.reload();
  await expect(page.getByRole("listitem", { name: "Groq key" })).toContainText("1 connection");

  // The connection's form offers it beside the key field.
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: /^Connections/ }).click();
  await expect(page.getByRole("listitem", { name: "Groq by reference" })).toContainText("Groq key");
  await page.request.delete(`/v1/connections/${(await made.json()).id}`, { headers });
  const gone = await page.request.delete(`/v1/credentials/${cred.id}`, { headers });
  expect(gone.status()).toBe(204);
});

/** Add your own holds both the catalogue entry and one-off module setup, and switching or filtering never resizes the window. */
test("The add window keeps one size across the app list, Add your own and its filters", async ({ page }) => {
  await page.goto("/connections");
  await page.getByRole("button", { name: "Add a connection" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a connection" });
  await expect(dialog.getByRole("button", { name: "Add your own" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Set up by hand" })).toHaveCount(0);
  const first = await size(dialog);
  await dialog.getByRole("button", { name: "Add your own" }).click();
  await expect(dialog.getByRole("heading", { name: "Add your own" })).toBeVisible();
  const mode = dialog.getByRole("group", { name: "Save it" });
  await mode.getByRole("button", { name: "For your team" }).click();
  await expect(dialog.getByRole("button", { name: "Add to your catalogue" })).toBeVisible();
  expect(await size(dialog)).toEqual(first);
  await mode.getByRole("button", { name: "Just this connection" }).click();
  await expect(dialog.getByPlaceholder("Search modules")).toBeVisible();
  expect(await size(dialog)).toEqual(first);
  const kinds = dialog.getByRole("group", { name: "Kind" });
  for (const name of ["Knowledge", "Tools", "All"]) {
    const b = kinds.getByRole("button", { name, exact: true });
    if (!(await b.count())) continue;
    await b.click();
    expect(await size(dialog)).toEqual(first);
  }
  await dialog.getByPlaceholder("Search modules").fill("zzzz-nothing");
  expect(await size(dialog)).toEqual(first);
});

/** The open catalogue adds hundreds of services under the built-in ones, with logos, and fills in a named header. */
test("New credential lists catalogue services with logos and presets their header", async ({ page }) => {
  await page.goto("/connections");
  await page.getByRole("group", { name: "Show" }).getByRole("button", { name: /Credentials/ }).click();
  await page.getByRole("button", { name: "New credential" }).click();
  const dialog = page.getByRole("dialog", { name: "New credential" });
  await expect(dialog.getByText("More services")).toBeVisible();
  const total = Number(await dialog.getByText("More services").locator("xpath=..").locator(".font-mono").innerText());
  expect(total).toBeGreaterThan(200);

  // Built-in services win: Stripe appears once, under Services.
  await dialog.getByLabel("Search services, or paste a key").fill("stripe");
  await expect(dialog.getByRole("button", { name: /^Stripe/ })).toHaveCount(1);

  // A catalogue service with a logo, found by its host too.
  await dialog.getByLabel("Search services, or paste a key").fill("bitbucket.org");
  const bitbucket = dialog.getByRole("button", { name: /^Bitbucket API key or token/ });
  await expect(bitbucket).toBeVisible();
  await expect(bitbucket.locator("svg path")).toHaveCount(1);

  // A header credential comes with the header's name.
  await dialog.getByLabel("Search services, or paste a key").fill("pinecone");
  await dialog.getByRole("button", { name: /^Pinecone/ }).click();
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Pinecone key");
  await expect(dialog.getByLabel("Header name")).toHaveValue("Api-Key");
  await expect(dialog.getByRole("button", { name: "Only pinecone.io" })).toHaveAttribute("aria-pressed", "true");
});

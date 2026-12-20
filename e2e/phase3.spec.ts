import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

const ids = () => JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
const headers = { "x-requested-with": "ubyss" };

test("Phase 3 settings persist a record and preview zoned cron", async ({ page }) => {
  const root = "/workspaces/" + ids().workspaceId;
  await page.goto(root + "/settings");
  await page.locator("#store-key").fill("cursor");
  await page.locator("#store-value").fill('{"id":7}');
  await page.getByRole("button", { name: "Add record" }).click();
  await expect(page.locator("#store-key")).toHaveValue("");
  await page.reload();
  await page.locator("#store-record").click();
  await page.getByRole("menuitemradio", { name: "cursor" }).click();
  await expect(page.locator("#store-value")).toHaveValue('{"id":7}');
  await page.getByRole("button", { name: "Add a trigger" }).click();
  if (!(await page.getByText("Cron", { exact: true }).isVisible())) await page.getByText("A schedule", { exact: true }).first().click();
  await page.getByText("Cron", { exact: true }).click();
  await page.locator('[id$="-cron"]').fill("0 9 * * 1-5");
  await page.locator('[id$="-zone"]').fill("Asia/Kolkata");
  await expect(page.locator("time[datetime]").filter({ hasText: /9:00/ })).toHaveCount(5);
  await page.locator('[id$="-cron"]').fill("* * * * *");
  await expect(page.getByRole("button", { name: "Add trigger", exact: true })).toBeDisabled();
  await page.locator('[id$="-cron"]').fill("0 9 * * 1-5");
  await page.getByPlaceholder("Morning brief").fill("Zoned campaign");
  await page.locator('[id$="-brief-topic"]').fill("Campaign");
  await page.getByRole("button", { name: "Add trigger", exact: true }).click();
  await expect(page.getByText("Zoned campaign", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(/0 9 .*Asia\/Kolkata/).first()).toBeVisible();
});

test("Phase 3 webhook requires its credential and returns a step response", async ({ page }) => {
  const root = "/v1/workspaces/" + ids().workspaceId;
  const create = async (path: string, data: unknown) => {
    const response = await page.request.post(root + path, { data, headers });
    expect(response.status(), await response.text()).toBe(201);
    return response.json();
  };
  const ws = await create("/task-types", {
    key: "callback", name: "Reply to order", inputFields: [{ key: "item", type: "text", label: "Item", required: true }],
    workflow: { version: 1, steps: [
      { kind: "store", key: "save", operation: "set", table: "orders", record: "last", value: "{{input.item}}" },
      { kind: "respond", key: "answer", status: 201, headers: { "X-Test": "ok" }, body: "Received {{input.item}}", needs: ["save"] },
    ] },
  });
  const taskTypeId = ws.taskTypes.find((t: { key: string }) => t.key === "callback").id;
  const trigger = await create("/triggers", { name: "Orders", kind: "webhook", taskTypeId,
    brief: { item: "{{payload.params.id}}" },
    options: { webhook: { path: "orders/:id", auth: "header", origin: "", method: "PUT", respond: "step" } },
  });
  const address = await (await page.request.get(root + "/triggers/" + trigger.trigger.id + "/address")).json();
  const url = address.path.replace(":id", "P34");
  expect((await page.request.put(url, { data: {} })).status()).toBe(401);
  const sent = await page.request.put(url, { data: {}, headers: { "X-Ubyss-Key": address.secret } });
  expect(sent.status(), await sent.text()).toBe(201);
  expect(sent.headers()["x-test"]).toBe("ok");
  expect(await sent.text()).toBe("Received P34");
  await page.goto("/workspaces/" + ids().workspaceId + "/settings");
  await expect(page.getByText("Orders", { exact: true }).first()).toBeVisible();
});

test("Phase 3 connection pacing saves through the menu", async ({ page }) => {
  await page.goto("/connections");
  await page.getByRole("button", { name: "More for Mock model" }).click();
  await page.getByText("Workflow rate limit", { exact: true }).click();
  await page.locator("#rate-limit").fill("600");
  await page.getByRole("button", { name: "Save limit" }).click();
  await expect(page.locator("#rate-limit")).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "More for Mock model" }).click();
  await page.getByText("Workflow rate limit", { exact: true }).click();
  await expect(page.locator("#rate-limit")).toHaveValue("600");
});

for (const [name, field] of [["HTTP request", "Path"], ["Wait", "Seconds"], ["Workspace store", "Record key"], ["Respond", "Response body"], ["Run a workspace", "Continue without waiting"]]) {
  test("Phase 3 editor opens " + name, async ({ page }) => {
    await page.goto("/workspaces/" + ids().workspaceId + "/workflows/new");
    await page.getByRole("button", { name: "+ Add" }).click();
    await page.getByRole("searchbox", { name: /Search steps/ }).fill(name!);
    await page.getByRole("button", { name: new RegExp("^" + name + " ") }).first().click();
    await expect(page.getByText(field!, { exact: true }).first()).toBeVisible();
  });
}

test("Phase 3 NEFOL approvals and publication in a browser", async ({ page }) => {
  test.setTimeout(55000);
  const { createServer } = await import("node:http");
  const { execFileSync, spawnSync } = await import("node:child_process");
  test.skip(spawnSync("ffmpeg", ["-version"]).status !== 0, "FFmpeg required");
  const calls: string[] = [];
  const mock = createServer((req,res) => {
    req.resume();
    req.on("end", () => {
      calls.push(req.url!);
      res.setHeader("Content-Type","application/json");
      res.end(JSON.stringify(req.url === "/publish" ? { id: "example" } : { published: true, cost: 0.02 }));
    });
  });
  await new Promise<void>(resolve => mock.listen(0,"127.0.0.1",resolve));
  try {
    const addr = mock.address() as { port: number };
    const post = async (path: string, data: unknown, mime?: string) => {
      const response = await page.request.post(path, { data, headers: mime ? { ...headers, "Content-Type": mime } : headers });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const example = JSON.parse(readFileSync("plugins/ubyss/skills/ubyss/examples/nefol.json","utf8"));
    const conn = await post("/v1/connections", { name: "Local publisher", moduleId: "ubyss/http-api", values: { baseUrl: "http://127.0.0.1:" + addr.port + "/", authType: "none" } });
    const model = await post("/v1/connections", { name: "QA", moduleId: "ubyss/mock-model", values: {} });
    const ws = await post("/v1/workspaces", { name: "Campaigns", blank: true, defaultNode: { connectionId: model.id, model: "mock-small" } });
    const root = "/v1/workspaces/" + ws.id;
    await post(root + "/roles", { key: "publisher", name: "Publisher", port: "tool@1" });
    const assigned = await page.request.put(root + "/roles/publisher", { headers, data: { connectionId: conn.id, model: "request" } });
    expect(assigned.ok(), await assigned.text()).toBe(true);
    const saved = await post(root + "/task-types", example);
    const type = saved.taskTypes.find((t: {key:string}) => t.key === "nefol");
    const image = await (await import("sharp")).default({ create: {width: 720, height: 900, channels: 3, background: "navy"} }).png().toBuffer();
    const audio = execFileSync("ffmpeg", ["-loglevel","error","-f","lavfi","-i","sine=frequency=440:duration=2","-f","mp3","pipe:1"]);
    const photo = await post(root + "/files?name=frame.png", image, "image/png");
    const voice = await post(root + "/files?name=voice.mp3", audio, "audio/mpeg");
    const task = await post(root + "/tasks", { taskTypeId: type.id, brief: { photo: photo.url, voice: voice.url, products: '[{"id":"one","weight":3},{"id":"two","weight":1}]' } });
    const path = "/workspaces/" + ws.id + "/tasks/" + task.id;
    const detail = async () => (await page.request.get("/v1/tasks/" + task.id)).json();
    for (const key of ["frameapproval","publishapproval"]) {
      await expect.poll(async () => {
        const r = await detail();
        return r.error || r.steps.find((s: {key:string}) => s.key === key)?.status;
      }, { timeout: 15000 }).toBe("waiting");
      expect(calls).toHaveLength(0);
      await page.goto(path);
      await page.getByRole("button", {name:"Approve",exact:true}).first().click();
    }
    await expect.poll(async () => { const r = await detail(); return r.error || r.status; }, {timeout:15000}).toBe("succeeded");
    expect(calls).toEqual(["/publish","/status/example"]);
    await page.goto(path + "/trace");
    await expect(page.getByText(/Publish/i).first()).toBeVisible();
  } finally { mock.close(); }
});

test("Phase 3 protects webhook files, origins, JWTs and Basic credentials", async ({page}) => {
  const { SignJWT } = await import("jose");
  const root = "/v1/workspaces/" + ids().workspaceId;
  const create = async (path: string, data: unknown) => {
    const res = await page.request.post(root + path, { data, headers });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };
  const ws = await create("/task-types", {
    key: "filehook", name: "File webhook", inputFields: [{ key: "photo", type: "file", label: "Photo", required: true }],
    workflow: { version: 1, steps: [
      { kind: "image", key: "crop", from: "{{input.photo}}", ops: [{ op: "resize", width: 64, height: 64 }, { op: "format", type: "png" }] },
      { kind: "respond", key: "answer", file: true, body: "{{steps.crop.files}}" },
    ] },
  });
  const taskTypeId = ws.taskTypes.find((t: {key:string}) => t.key === "filehook").id;
  const image = await (await import("sharp")).default({ create: { width: 128, height: 128, channels: 3, background: "navy" } }).png().toBuffer();
  for (const auth of ["jwt", "basic"]) {
    const trigger = await create("/triggers", { name: "Upload " + auth, kind: "webhook", taskTypeId, brief: { photo: "{{payload.file}}" },
      options: { webhook: { method: "POST", auth, respond: "step", path: "", origin: "https://client.example" } } });
    const address = await (await page.request.get(root + "/triggers/" + trigger.trigger.id + "/address")).json();
    const authorization = auth === "basic" ? "Basic " + Buffer.from("ubyss:" + address.secret).toString("base64") :
      "Bearer " + await new SignJWT({}).setProtectedHeader({alg:"HS256"}).setExpirationTime("1m").sign(Buffer.from(address.secret));
    const send = (origin: string, credential: string) => page.request.post(address.path, {
      data: image, headers: { "content-type":"image/png", "idempotency-key":"one-upload", origin, authorization: credential },
    });
    expect((await send("https://other.example", authorization)).status()).toBe(403);
    expect((await send("https://client.example", "Bearer invalid")).status()).toBe(401);
    const response = await send("https://client.example", authorization);
    expect(response.status(), (await response.text()).slice(0,150)).toBe(200);
    expect(response.headers()["access-control-allow-origin"]).toBe("https://client.example");
    expect((await response.body()).subarray(1,4).toString()).toBe("PNG");
    const duplicate = await send("https://client.example", authorization);
    expect(await duplicate.body()).toEqual(await response.body());
  }
});

test("Phase 3 a background child parks at its own callback and resumes once", async ({ page }) => {
  const api = page.request;
  const root = "/v1/workspaces/" + ids().workspaceId;
  const save = async (key: string, steps: unknown[]) => {
    const res = await api.post(root + "/task-types", { headers, data: { name: key, key, inputFields: [{key:"item",label:"Item",type:"text",required:true}], workflow: {version:1,steps} } });
    expect(res.ok(), await res.text()).toBe(true);
    return (await res.json()).taskTypes.find((t: {key:string}) => t.key === key).id;
  };
  await save("receive", [{key:"signal",kind:"wait",waitFor:{mode:"webhook"}},{key:"receipt",kind:"text",template:"{{steps.signal.output}}"}]);
  const taskTypeId = await save("dispatch", [{key:"launch",kind:"workspace",workspace:"self",taskType:"receive",inputs:{item:"{{input.item}}"},detached:true}]);
  const started = await api.post(root + "/tasks",{headers,data:{taskTypeId,brief:{item:"callback"}}});
  const task = (await started.json()).id;
  const detail = async (id: string) => (await api.get("/v1/tasks/" + id)).json();
  await expect.poll(async () => (await detail(task)).status).toBe("succeeded");
  const [child] = JSON.parse((await detail(task)).output);
  await expect.poll(async () => (await detail(child)).steps[0]?.status).toBe("waiting");
  await page.goto("/workspaces/" + ids().workspaceId + "/tasks/" + child);
  await expect(page.getByRole("button",{name:"Copy callback URL"})).toBeVisible();
  const url = "/v1/tasks/" + child + "/waits/" + (await detail(child)).steps[0].id;
  const release = async () => (await api.post(url,{headers,data:{ok:true}})).json();
  expect(await release()).toEqual({released:true});
  expect(await release()).toEqual({released:false});
  await expect.poll(async () => (await detail(child)).status).toBe("succeeded");
  await expect(page.getByRole("button",{name:"Copy callback URL"})).toHaveCount(0);
});

test("Phase 3 shows HTTP permission in an already open task without reloading", async ({ page }) => {
  const { createServer } = await import("node:http");
  let calls = 0;
  const mock = createServer((_req, res) => {
    calls++;
    res.setHeader("Content-Type", "application/json");
    res.end('{"id":1}');
  });
  await new Promise<void>(resolve => mock.listen(0, "127.0.0.1", resolve));
  const baseUrl = "http://127.0.0.1:" + (mock.address() as { port: number }).port + "/";
  const post = async (path: string, data: unknown) => {
    const response = await page.request.post(path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  try {
    const conn = await post("/v1/connections", { name: "HTTP approval QA", moduleId: "ubyss/http-api", values: { baseUrl, authType: "none" } });
    const ws = await post("/v1/workspaces", { name: "HTTP approval QA", blank: true, private: true });
    const root = "/v1/workspaces/" + ws.id;
    await post(root + "/roles", { key: "reader", name: "Reader", port: "tool@1" });
    const assigned = await page.request.put(root + "/roles/reader", { headers, data: { connectionId: conn.id, model: "request" } });
    expect(assigned.ok(), await assigned.text()).toBe(true);
    const saved = await post(root + "/task-types", {
      key: "readpage", name: "Read page", inputFields: [{ key: "topic", type: "text", label: "Topic", required: true }],
      workflow: { version: 1, steps: [
        { key: "signal", kind: "wait", waitFor: { mode: "webhook" } },
        { key: "fetch", kind: "tool", role: "reader", needs: ["signal"], args: { method: "GET", path: "todos/1" },
          http: { method: "GET", encoding: "json", response: "json" } },
      ] },
    });
    const taskTypeId = saved.taskTypes.find((t: { key: string }) => t.key === "readpage").id;
    const task = await post(root + "/tasks", { taskTypeId, brief: { topic: "Permission check" } });
    const detail = async () => (await page.request.get("/v1/tasks/" + task.id)).json();
    await page.goto("/workspaces/" + ws.id + "/tasks/" + task.id);
    await expect(page.getByRole("button", { name: "Copy callback URL" })).toBeVisible();
    const navigations: string[] = [];
    page.on("request", req => { if (req.isNavigationRequest()) navigations.push(req.url()); });
    const signal = (await detail()).steps[0];
    await post("/v1/tasks/" + task.id + "/waits/" + signal.id, { ok: true });
    const allow = page.getByRole("button", { name: "Allow and continue", exact: true });
    await expect(allow).toBeVisible();
    expect(calls).toBe(0);
    await allow.click();
    await expect(allow).toHaveCount(0);
    await expect.poll(async () => (await detail()).status, { timeout: 15000 }).toBe("succeeded");
    expect(calls).toBe(1);
    expect(navigations).toEqual([]);
  } finally {
    mock.close();
  }
});

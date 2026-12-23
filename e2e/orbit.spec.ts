import {test, expect} from "@playwright/test";

test("Orbit settings search, section scrolling and reduced motion", async ({page})=>{
  await page.goto("/settings");
  const search = page.getByRole("searchbox",{name:"Search settings"});
  await search.fill("microphone");
  await search.press("Enter");
  await expect(page.locator(".settings-body")).toHaveAttribute("aria-label","Dictation");
  await search.fill("no-match-xyz");
  await expect(page.getByText("No matching settings")).toBeVisible();
  await search.press("Escape");
  await page.getByRole("button",{name:"Notifications",exact:true}).click();
  await page.waitForLoadState("networkidle");
  await page.screenshot({path:"test-results/orbit-settings.png"});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.setViewportSize({width:375,height:650});
  await search.fill("profile");
  await search.press("Enter");
  await expect(page.locator(".settings-body")).toHaveAttribute("aria-label","Account");
  await expect(search).toHaveCSS("transform","none");
  expect(await page.locator(".settings-body").evaluate(el => el.scrollWidth-el.clientWidth)).toBeLessThan(2);
  await page.screenshot({path:"test-results/orbit-phone.png"});
});

test("Catalogue hands off to results and menus follow the trigger", async ({page})=>{
  let release!: () => void;
  const pending = new Promise<void>(resolve=>{release=resolve});
  await page.route(/\/v1\/plugins(\?|$)/,async route=>{await pending; await route.continue()});
  await page.goto("/connections");
  await page.getByRole("button",{name:"Add a connection",exact:true}).click();
  const placeholder=page.getByRole("status",{name:"Loading connections"});
  try { await expect(placeholder).toBeVisible(); } finally { release(); }
  await expect(placeholder).toHaveCount(0);
  await expect(page.getByRole("list",{name:"Apps"}).getByRole("button").first()).toBeVisible();
  await page.getByRole("button",{name:/Shelf: Every shelf/}).click();
  await expect(page.getByRole("menu")).toBeVisible();
  expect(await page.getByRole("menu").evaluate(el=>el.style.transformOrigin)).toMatch(/top|bottom|0px/);
});

test("Settings actions reflect actual pending requests and switch presses",async({page})=>{
  await page.goto("/settings?tab=account");
  await page.locator("#me-name").fill("Alex");
  const save=page.getByRole("button",{name:"Save",exact:true}).first();
  await save.hover({position:{x:9,y:12}});
  await expect.poll(()=>save.evaluate(el=>el.style.getPropertyValue("--nudge"))).toMatch(/px/);
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve});
  await page.route("**/v1/me",async route=>{
    if(route.request().method()!=="PATCH") return route.continue();
    await pending;
    await route.fulfill({status:400,json:{message:"Test only"}});
  });
  await save.click();
  try { await expect(save).toHaveAttribute("aria-busy","true"); await expect(save).toBeDisabled(); }
  finally {release()}
  await expect(save).toBeEnabled();
  await page.getByRole("button",{name:"Notifications",exact:true}).click();
  const toggle=page.locator('input[role=switch]:enabled').first();
  await toggle.hover();
  await page.mouse.down();
  await expect.poll(()=>toggle.evaluate(el=>getComputedStyle(el,"::before").scale)).toContain("1.32");
  await page.mouse.move(0,0);
  await page.mouse.up();
});

test("Period selection glides and workflow tilt clears on drop",async({page})=>{
  await page.goto("/insights");
  const period=page.getByRole("group",{name:"Period"});
  await expect(period.locator("[data-glide]")).toBeVisible();
  await period.getByRole("button",{name:"7 days",exact:true}).click();
  await expect(period.getByRole("button",{name:"7 days",exact:true}).locator("[data-glide]")).toHaveCount(1);
  await page.getByRole("tab",{name:"Map",exact:true}).click();
  await expect(page.getByRole("tab",{name:"Map",exact:true}).locator("[data-glide]")).toBeVisible();
  const {workspaceId}=JSON.parse((await import("node:fs")).readFileSync("e2e/.auth/ids.json","utf8"));
  await page.goto("/workspaces/"+workspaceId+"/workflows/research-brief");
  const step=page.getByRole("button",{name:"Draft Editor",exact:true});
  await step.hover();
  const b=(await step.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(b.x+b.width/2+30,b.y+b.height/2);
  const angle=()=>step.evaluate(el=>el.style.getPropertyValue("--drag-angle"));
  await expect.poll(angle).toMatch(/deg/);
  await page.mouse.up();
  await expect.poll(angle).toBe("");
});

test("Orbit light theme and independent Settings scrolling",async({page})=>{
  await page.addInitScript(()=>localStorage.setItem("ubyss.theme","light"));
  await page.setViewportSize({width:1260,height:610});
  await page.goto("/settings?tab=account");
  await expect(page.locator("html")).toHaveAttribute("data-theme","light");
  const body=page.locator(".settings-body");
  await expect(body).toBeVisible();
  await body.evaluate(el=>{el.scrollTop=el.scrollHeight});
  expect(await body.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await expect(page.getByRole("searchbox",{name:"Search settings"})).toBeInViewport();
  await page.getByRole("button",{name:"Devices",exact:true}).click();
  await expect(body).toHaveAttribute("aria-label","Devices");
  await page.waitForLoadState("networkidle");
  expect(await body.evaluate(el=>el.scrollTop)).toBe(0);
  await page.screenshot({path:"test-results/orbit-light.png"});
});

test("Account opens full-page Settings and the spend preview stays anchored", async ({page}) => {
  await page.goto("/");
  const account = page.getByRole("button", {name:/account and theme/i});
  await account.getByText("Ada Lovelace").click();
  await page.getByRole("menu").getByText("Settings", {exact:true}).click();
  await expect(page.locator(".settings-body")).toBeVisible();
  await expect(page.getByRole("button",{name:"Close settings"})).toHaveCount(0);
  const main = (await page.locator("main").boundingBox())!;
  expect(main.y).toBeLessThan(2);
  expect(main.x + main.width).toBeGreaterThan(page.viewportSize()!.width - 16);
  const ring = page.getByRole("button", {name:"Spend and activity"});
  const preview = page.getByRole("dialog", {name:"Spend and activity"});
  await ring.hover();
  await expect(preview).toBeVisible();
  const r = (await ring.boundingBox())!;
  await expect.poll(async () => {
    const b = (await preview.boundingBox())!;
    return Math.abs(r.y - b.y - b.height);
  }).toBeLessThan(8);
  await preview.getByText("See all").hover();
  await page.screenshot({path:"test-results/orbit-footer.png"});
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await ring.click();
  await preview.getByText("See all").click();
  await expect(page).toHaveURL(/\/insights/);
  await expect(preview).toBeHidden();
  const row = page.locator("#main-nav").getByRole("link",{name:/Writing desk/});
  await row.hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toBeVisible();
  const a = (await row.boundingBox())!;
  await expect.poll(async () => {
    const b = (await tip.boundingBox())!;
    return Math.abs(b.x - a.x - a.width) + Math.abs(b.y + b.height/2 - a.y - a.height/2);
  }).toBeLessThan(12);
});

import { test, expect } from "@playwright/test";

test("Catalogue shows branded apps, generated fallback artwork and optional media servers", async ({page}) => {
  await page.goto("/connections");
  await page.getByRole("button",{name:"Add a connection",exact:true}).click();
  const input = page.getByPlaceholder(/Search apps/);
  await input.fill("Gmail");
  const list = page.getByRole("list",{name:"Apps"});
  await expect(list.getByRole("button").first()).toHaveAccessibleName(/^Gmail Send email in workflows/);
  const logo = list.locator('img[src="/v1/logos/site/mail.google.com"]').first();
  await expect.poll(()=>logo.evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBeGreaterThan(0);
  await page.route("**/v1/logos/site/pixverse.ai",route=>route.abort());
  await input.fill("PixVerse");
  const pix = list.getByRole("button",{name:/PixVerse/}).first();
  await expect(pix.getByText("Official")).toBeVisible();
  await expect(pix.locator('svg[viewBox="0 0 32 32"]')).toBeVisible();
  await page.getByText("Free",{exact:true}).click();
  await input.fill("");
  await expect(list.getByText("Groq",{exact:true})).toBeVisible();
  await expect(list.getByText("Grok (xAI)",{exact:true})).toHaveCount(0);
  await input.fill("Z-Image Turbo");
  await expect(list.getByText("Z-Image Turbo",{exact:true})).toBeVisible();
  await input.fill("Wan");
  await list.getByText("Wan 2.1 Turbo",{exact:true}).click();
  await expect(page.getByText(/Free Quota Only/)).toBeVisible();
  await expect(page.getByText("Singapore API key",{exact:true})).toBeVisible();
  await expect(page.getByRole("link",{name:/Get an API key/})).toHaveAttribute("href",/^https:\/\/modelstudio\.console\.alibabacloud\.com/);
});

test("Live registry search includes REST listings and MCP providers",async ({page})=>{
  test.skip(process.env.UBYSS_LIVE_REGISTRY !== "1");
  test.setTimeout(90000);
  await page.goto("/connections");
  await page.getByRole("button",{name:"Add a connection",exact:true}).click();
  await expect.poll(async()=>{
    const response=await page.request.get("/v1/plugins?source=directory");
    const body=await response.json();
    return body.total;
  },{timeout:60000}).toBeGreaterThan(2000);
  const input=page.getByPlaceholder(/Search apps/);
  await input.fill("1forge");
  const result=page.getByRole("list",{name:"Apps"}).getByRole("button",{name:/Check sign-in/}).first();
  await expect(result).toBeVisible();
  await result.click();
  await expect(page.getByText(/APIs.guru ·/)).toBeVisible();
});

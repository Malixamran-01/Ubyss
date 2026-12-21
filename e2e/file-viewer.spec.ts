import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import sharp from "sharp";

for (const width of [1280, 360]) test("Output previews keep the task open and restore focus at " + width, async ({ page }) => {
  const { workspaceId, taskId } = JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
  await page.setContent('<p style="break-after:page">Report</p><p>Page two</p>');
  const pdf = await page.pdf();
  const png = await sharp({create:{width:900,height:1400,channels:3,background:"teal"}}).png().toBuffer();
  const upload = async (name: string, type: string, data: Buffer) => {
    const response = await page.request.post(`/v1/workspaces/${workspaceId}/files?name=${name}`, {
      headers: { "x-requested-with": "ubyss", "content-type": type }, data,
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const files = [
    await upload("photo.png","image/png",png),
    await upload("report.pdf","application/pdf",pdf),
    await upload("notes.txt","text/plain",Buffer.from("Sample notes")),
  ];
  // Attach the real uploaded files to a seeded task without running a provider.
  await page.route("**/v1/tasks/" + taskId, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), files } });
  });
  await page.setViewportSize({width,height:680});
  await page.goto(`/workspaces/${workspaceId}/tasks/${taskId}`);
  await page.getByRole("tab", { name: /^Files/ }).click();
  const url = page.url();
  const open = (name: string) => page.getByRole("button",{ name:"Preview " + name }).first();
  const dialog = page.getByRole("dialog",{name:/Preview /});
  await open("photo.png").click();
  await expect(dialog.locator("img")).toBeVisible();
  await expect.poll(() => dialog.locator("img").evaluate(img => {
    const r = img.getBoundingClientRect();
    return Math.abs(r.top + r.height / 2 - innerHeight / 2);
  })).toBeLessThan(1);
  await dialog.getByRole("button",{name:"Zoom in"}).click();
  await expect(dialog.getByText("125%")).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await dialog.getByLabel("Download file").click();
  expect((await downloaded).suggestedFilename()).toBe("photo.png");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(open("photo.png")).toBeFocused();
  await open("report.pdf").click();
  await expect(dialog.locator("canvas")).toHaveAttribute("width", /\d+/);
  await dialog.getByLabel("Next page").click();
  await expect(dialog.getByText("2 of 2")).toBeVisible();
  await dialog.getByLabel("Close preview").click();
  await open("notes.txt").click();
  await expect(dialog.getByText("Sample notes")).toBeVisible();

  await expect(dialog.getByLabel("Close preview")).toBeInViewport();
  await dialog.getByLabel("Close preview").click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(url);
});

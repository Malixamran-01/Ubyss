import { test, expect } from "@playwright/test";

test("Connections and dialogs stay centred with either desktop sidebar state", async ({page}) => {
  await page.addInitScript(() => Object.assign(window, {ubyssDesktop:{platform:"win32"}}));
  await page.setViewportSize({width:1920,height:1020});
  await page.goto("/connections");
  const main = page.locator("main").filter({hasText:"Add a connection"});
  for (const label of ["Hide the sidebar","Show the sidebar"]) {
    await expect(main).toBeVisible();
    await expect.poll(() => main.evaluate(el => {
      const r = el.getBoundingClientRect(), p = el.parentElement!.getBoundingClientRect();
      return Math.abs(r.left + r.right - p.left - p.right);
    })).toBeLessThan(2);
    await page.getByRole("button",{name:label,exact:true}).click();
  }
  await page.getByRole("button",{name:"Add a connection",exact:true}).click();
  for (const height of [1020,620]) {
    await page.setViewportSize({width:1920,height});
    await expect.poll(() => page.getByRole("dialog").evaluate(el => {
      const r = el.getBoundingClientRect();
      return Math.abs(r.top + r.bottom - innerHeight);
    })).toBeLessThan(2);
  }
});

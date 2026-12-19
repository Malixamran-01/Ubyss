import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";

for (const motion of ["peek", "abyss", "delivery", "signal"]) {
  test(`mascot: ${motion} animates only during the pending request`, async ({ page }) => {
    const { workspaceId } = JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
    const workspace = "/workspaces/" + workspaceId;
    const path = motion === "peek" ? "/" : motion === "abyss" ? workspace : motion === "signal" ? "/insights" : "/inbox";
    const endpoint = motion === "peek" ? "/v1/auth/state" : motion === "abyss" ? "/v1" + workspace : motion === "signal" ? "/v1/insights/usage" : "/v1/inbox";
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    await page.route(url => url.pathname === endpoint, async route => {
      await waiting;
      await route.continue();
    });
    try {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      const loader = page.locator(`[data-motion="${motion}"]`);
      const actor = loader.locator(motion === "signal" ? ".eyes" : ".actor");
      await expect(loader.locator("svg")).toBeVisible();
      await expect(loader).toHaveAccessibleName(/.+/);
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 800 });
        const offset = await loader.evaluate(el => {
          const box = el.getBoundingClientRect();
          const region = el.parentElement!.getBoundingClientRect();
          return {
            horizontal: Math.abs(box.left + box.width / 2 - (region.left + region.width / 2)),
            vertical: Math.abs(box.top + box.height / 2 - (region.top + innerHeight) / 2),
          };
        });
        expect(offset.horizontal).toBeLessThan(2);
        expect(offset.vertical).toBeLessThan(21); // Allow the page's bottom padding.
      }
      const pose = await actor.getAttribute("transform");
      await expect.poll(() => actor.getAttribute("transform")).not.toBe(pose);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForTimeout(100);
      const still = await actor.getAttribute("transform");
      await page.waitForTimeout(180);
      expect(await actor.getAttribute("transform")).toBe(still);
      release();
      await expect(loader).toHaveCount(0);
      await expect(page.locator("main").first()).toBeVisible();
    } finally {
      release();
    }
  });
}

test("mascot: search uses the miniature inline and respects reduced motion", async ({ page }) => {
  await page.goto("/inbox");
  await page.getByRole("heading", { name: "Inbox" }).waitFor();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/v1/search?*", async route => {
    await pending;
    await route.continue();
  });
  try {
    await page.keyboard.press("Control+k");
    await page.getByRole("dialog").getByRole("combobox").fill("example");
    const mini = page.locator('[data-motion="mini"][aria-label="Searching"] svg');
    await expect(mini).toBeVisible();
    await expect.poll(() => mini.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(1);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(() => mini.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
    release();
    await expect(mini).toHaveCount(0);
  } finally {
    release();
  }
});

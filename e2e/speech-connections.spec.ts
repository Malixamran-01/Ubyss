import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

test("connect a dictation alternative, explicitly choose it, cancel and switch back to local", async ({ page }) => {
  test.setTimeout(65000);
  const { workspaceId } = JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
  const url = "/workspaces/" + workspaceId;
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const sink = context.createMediaStreamDestination();
      const source = context.createOscillator();
      source.connect(sink);
      source.start();
      return sink.stream;
    };
  });
  let uploads = 0;
  await page.route("**/v1/speech/transcribe?*", async route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("model")).toBe("scribe_v3");
    expect(query.get("destination")).toBe("api.elevenlabs.io");
    expect(route.request().headers()["content-type"]).toBe("audio/pcm");
    expect(route.request().postDataBuffer()!.length).toBeGreaterThan(8000);
    uploads++;
    if (uploads === 1) await route.fulfill({ json: { text: "dictated text" } });
    else await route.fulfill({ status: 502, json: { detail: "Check your API key." } });
  });
  await page.goto(url);
  const settings = page.getByRole("button", { name: "Dictation settings" });
  const model = page.getByRole("button", { name: /^Voice model/ });
  await settings.click();
  await expect(model).toContainText("Whisper Small");
  await page.getByRole("link", { name: "Connect a speech provider" }).click();
  const providers = page.getByRole("list", { name: "Speech providers" });
  await expect(providers.getByRole("button")).toHaveCount(5);
  await providers.screenshot({ path: test.info().outputPath("providers.png") });
  await providers.getByText("ElevenLabs dictation", { exact: true }).click();
  const form = page.getByRole("dialog", { name: "Add a connection" });
  await form.getByLabel("API key", { exact: true }).fill("mock-key");
  await form.getByRole("button", { name: "Save connection" }).click();
  await form.getByRole("button", { name: "Done", exact: true }).click();
  await expect(form).toBeHidden();
  await page.goto(url);
  await settings.click();
  await expect(model).toContainText("Whisper Small");
  await expect(page.getByText("Connect another provider")).toBeVisible();
  await model.click();
  await page.getByRole("menuitemradio", { name: /Scribe v3/ }).click();
  await expect(page.getByText(/Audio goes to api.elevenlabs.io/)).toBeVisible();
  await page.getByRole("dialog", { name: "Dictation settings" }).screenshot({path:test.info().outputPath("speech.png")});
  await page.keyboard.press("Escape");
  await page.reload();
  const mic = page.getByRole("button", { name: "Dictate", exact: true });
  await expect(mic).toHaveAttribute("title", /Scribe v3/);
  const draft = page.getByRole("region", { name: "New task" }).locator("textarea");
  await draft.fill("Before");
  await mic.click();
  await page.getByRole("button", { name: "Cancel dictation" }).click();
  expect(uploads).toBe(0);
  for (let i = 0; i < 2; i++) {
    await mic.click();
    await expect(page.getByText("Recording", { exact: true })).toBeVisible();
    await page.waitForTimeout(850);
    await page.getByRole("button", { name: "Finish dictation" }).click();
    await expect(draft).toHaveValue("Before dictated text");
  }
  await expect(page.getByText("Check your API key.")).toBeVisible();
  expect(uploads).toBe(2);
  await page.setViewportSize({width:375,height:620});
  await settings.click();
  await model.click();
  await page.getByRole("menuitemradio", {name:/Whisper Small/}).click();
  await expect(model).toContainText("Whisper Small");
});

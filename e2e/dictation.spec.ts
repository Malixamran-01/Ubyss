import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";

// Optional reference audio: FLEURS hi_in validation, id 1652. Keep the clip outside the repo.
test("bundled speech worker recognizes Hindi in manual and automatic modes", async ({ page }) => {
  test.skip(!process.env.FLEURS_HINDI_WAV, "Reference audio not provided");
  test.skip(!existsSync("apps/web/public/speech/whisper-small/config.json"), "On-device speech model not downloaded (npm run speech:download)");
  test.setTimeout(180000);
  const wave = readFileSync(process.env.FLEURS_HINDI_WAV!).toString("base64");
  const { workspaceId } = JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
  await page.route("**/*", route => new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort());
  await page.goto("/workspaces/" + workspaceId);
  const workerReady = page.waitForEvent("worker");
  await page.getByRole("button", { name: "Dictation settings" }).click();
  const worker = await workerReady;
  await page.keyboard.press("Escape");
  const results = await page.evaluate(async ({ base64, url }) => {
    const raw = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    const audio = (await new OfflineAudioContext(1, 1, 16000).decodeAudioData(raw.buffer)).getChannelData(0);
    const speech = new Worker(url, { type: "module" });
    const output = [];
    for (const language of ["hi", ""]) {
      output.push(await new Promise<{ language: string; text: string }>((resolve, reject) => {
        speech.onerror = () => reject(Error("Worker failed"));
        speech.onmessage = ({ data }) => {
          if (data.status) return;
          if (data.error) reject(Error(data.error));
          else resolve(data);
        };
        speech.postMessage({ audio, language });
      }));
    }
    speech.terminate();
    return output;
  }, { base64: wave, url: worker.url() });
  for (const [index, result] of results.entries()) {
    const language = index ? "" : "hi";
    console.log(language || "auto", result);
    expect.soft(result.language).toBe("hi");
    expect.soft(result.text).toMatch(/\p{Script=Devanagari}/u);
  }
  expect(results[0]?.text).toBe(results[1]?.text);
  // Track the known spelling issue independently of language routing.
  if (!results[0]?.text.includes("धर्म")) test.info().annotations.push({ type: "Known Hindi spelling issue", description: "धर्म was mistranscribed in FLEURS hi_in 1652." });
});

test("dictation selects an input, cancels and inserts editable text without sending", async ({ page }) => {
  test.setTimeout(200000);
  const file = process.env.DICTATION_WAV;
  const { workspaceId } = JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
  await page.addInitScript(({ wave }) => {
    const devices = navigator.mediaDevices;
    Object.defineProperty(devices, "enumerateDevices", { value: async () =>
      ["Laptop", "Desk microphone"].map(label => ({ label, deviceId: label, kind: "audioinput" })) });
    Object.defineProperty(devices, "getUserMedia", { value: async ({ audio }: MediaStreamConstraints) => {
      if (typeof audio !== "object" || JSON.stringify(audio.deviceId) !== '{"exact":"Desk microphone"}')
        throw new DOMException("denied", "NotAllowedError");
      const context = new AudioContext();
      const sink = context.createMediaStreamDestination();
      const source = wave ? context.createBufferSource() : context.createOscillator();
      if (source instanceof AudioBufferSourceNode)
        source.buffer = await context.decodeAudioData(Uint8Array.from(atob(wave), c => c.charCodeAt(0)).buffer);
      source.connect(sink);
      source.start();
      const track = sink.stream.getAudioTracks()[0]!;
      const stop = track.stop.bind(track);
      track.stop = () => { stop(); void context.close(); document.body.dataset.released = "yes"; };
      return sink.stream;
    } });
    if (!wave) {
      const RealWorker = window.Worker;
      window.Worker = class extends RealWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(String(url).includes("dictation.worker") ? URL.createObjectURL(new Blob([
            'onmessage = ({data}) => data.audio && postMessage({text: data.audio.length ? (data.language || "auto") + " speech" : ""})'
          ], { type: "text/javascript" })) : url, options);
        }
      };
    }
  }, { wave: file ? readFileSync(file).toString("base64") : "" });
  page.on("console", m => { if (m.type() === "warning" || m.type() === "error") console.log(m.text().split("?")[0]?.slice(0,250)); });
  await page.goto("/workspaces/" + workspaceId);
  const box = page.getByRole("region", { name: "New task" });
  const draft = box.locator("textarea");
  await draft.fill("Before after");
  await box.getByRole("button", { name: "Dictate", exact: true }).click();
  await expect(box.getByRole("alert")).toContainText("Allow microphone");
  await box.getByRole("button", { name: "Dismiss" }).click();
  const settings = box.getByRole("button", { name: "Dictation settings" });
  await settings.click();
  const menu = page.getByRole("dialog", { name: "Dictation settings" });
  await menu.getByText("Desk microphone").click();
  await menu.getByRole("button", { name: /Language/ }).click();
  await page.getByRole("menuitemradio", { name: "Hindi", exact: true }).click();
  await menu.getByRole("button", { name: "Language: Hindi" }).click();
  await page.getByRole("menuitemradio", { name: "English", exact: true }).click();
  await menu.getByRole("switch").check();
  await menu.screenshot({ path: test.info().outputPath("settings.png") });
  await page.keyboard.press("Escape");
  const mic = box.getByRole("button", { name: "Hold to record" });
  await mic.focus();
  await page.keyboard.down("Space");
  await expect(box.getByText("Recording")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.up("Space");
  await expect(draft).toHaveValue("Before after");
  await expect(page.locator("body")).toHaveAttribute("data-released", "yes");
  await draft.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(6,6));
  await mic.hover();
  await page.mouse.down();
  await expect(box.getByText("Recording")).toBeVisible();
  await box.screenshot({ path: test.info().outputPath("recording.png") });
  await page.waitForTimeout(file ? 4600 : 850);
  await page.mouse.up();
  await expect(box.getByText("Recording")).toBeHidden();
  await expect(draft).toBeVisible({ timeout: 170000 });
  expect(await box.getByRole("alert").allTextContents()).toEqual([]);
  expect(await draft.inputValue()).toMatch(file ? /^Before .*dog.* after$/i : /^Before en speech after$/);
  await expect(draft).toBeEditable();
  await page.setViewportSize({ width: 375, height: 620 });
  await settings.click();
  await expect(menu).toBeInViewport({ ratio: 1 });
  await expect(menu.getByRole("switch")).toBeChecked();
  await menu.getByRole("switch").uncheck();
  await menu.getByRole("button", { name: /Language/ }).click();
  await page.getByRole("menuitemradio", { name: "Auto", exact: true }).click();
  await page.keyboard.press("Escape");
  await draft.fill("");
  await box.getByRole("button", { name: "Dictate", exact: true }).click();
  await expect(box.getByText("Recording")).toBeVisible();
  await page.waitForTimeout(file ? 4600 : 850);
  await box.getByRole("button", { name: "Finish dictation" }).click();
  await expect(draft).toBeVisible({ timeout: 90000 });
  expect(await box.getByRole("alert").allTextContents()).toEqual([]);
  expect(await draft.inputValue()).toMatch(file ? /dog/i : /^auto speech$/);
});

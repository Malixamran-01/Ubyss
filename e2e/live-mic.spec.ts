import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";

test.skip(process.env.LIVE_MIC !== "1", "Interactive test. Requires a speaker at the keyboard.");
test.use({ trace: "off", screenshot: "off", video: "off", headless: false });

test("physical microphone and Hindi dictation", async ({ page, context, baseURL }) => {
  test.setTimeout(600000);
  await context.grantPermissions(["microphone"], {origin: baseURL!});
  // Observe the real track without intercepting audio data.
  await page.addInitScript(() => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await get(constraints);
      const audio = constraints?.audio as MediaTrackConstraints;
      const selected = (audio.deviceId as ConstrainDOMStringParameters)?.exact;
      const track = stream.getAudioTracks()[0]!;
      document.body.dataset.matchesInput = String(!!selected && track.getSettings().deviceId === selected);
      return stream;
    };
  });
  const { workspaceId } = JSON.parse(readFileSync("e2e/.auth/ids.json", "utf8"));
  await page.goto("/workspaces/" + workspaceId);
  const box = page.getByRole("region", {name:"New task"});
  const draft = box.locator("textarea");
  const opts = box.getByRole("button",{name:"Dictation settings"});
  const menu = page.getByRole("dialog",{name:"Dictation settings"});
  async function instructions(t: string) {
    await page.evaluate(t => {
      let banner = document.getElementById("live-test");
      if (!banner) {
        banner = document.createElement("div");
        banner.id = "live-test";
        banner.style.cssText = "position:fixed;top:10px;left:10%;right:10%;background:#132e6a;color:white;padding:18px;font:18px/1.6 system-ui;z-index:1000;border-radius:12px;pointer-events:none;white-space:pre-line";
        document.body.append(banner);
      }
      banner.textContent = t;
    },t);
  }
  await opts.click();
  const names = await page.evaluate(async () => (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput" && !["default","communications"].includes(d.deviceId)).map(d=>d.label));
  expect(names.length).toBeGreaterThan(0);
  const chosen = names.find(n => /C-Media/i.test(n)) ?? names[0]!;
  await menu.getByText(chosen,{exact:true}).first().click();
  for (const lang of ["Hindi","Auto"]) {
    const hold = lang === "Hindi";
    await menu.getByRole("button",{name:/Language/}).click();
    await page.getByRole("menuitemradio",{name:lang, exact:true}).click();
    await menu.getByRole("switch").setChecked(hold);
    await page.keyboard.press("Escape");
    const phrase = hold ? "आज सुबह मैं अपने दोस्त के साथ बाजार गया था" : "मुझे कल सुबह दस बजे अपने डॉक्टर से मिलने जाना है";
    await instructions((hold ? "1 / 2    Hindi    •    Hold down the mic button while speaking, then release." : "2 / 2    Auto    •    Click the mic once. Speak, then click the checkmark.") +
      "\n" + chosen + "\nSay in Hindi after Recording appears:   " + phrase + "\nPlease wait for the test to advance. Do not submit.");
    console.log("Ready",lang);
    await box.getByText("Recording",{exact:true}).waitFor({ timeout: 200000 });
    await expect(page.locator("body")).toHaveAttribute("data-matches-input","true");
    await expect(draft).toBeVisible({timeout:155000});
    if (await box.getByRole("alert").count()) throw Error(await box.getByRole("alert").innerText());
    const result = await draft.inputValue();
    const words = phrase.split(" ");
    console.log(lang, "matched microphone", "Devanagari", /[\u0900-\u097F]/.test(result), "expected words present", words.filter(w=>result.includes(w)).length, "of",words.length);
    await instructions("Transcript: " + result + "\n" + (hold ? "Next up: Auto. Please wait." : "Both tests finished. This window will close automatically."));
    await page.waitForTimeout(6000);
    if (hold) { await draft.fill(""); await opts.click(); }
  }
});

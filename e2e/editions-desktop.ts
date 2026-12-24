import { _electron } from "playwright";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import setup from "./server";
import { checkEdition } from "./editions";

async function run(){
  if (process.env.UBYSS_DATABASE_URL || process.env.UBYSS_MASTER_KEY)
    throw Error("Run desktop tests without deployment database or master key settings.");
  process.env.E2E_PORT = "8897";
  process.env.E2E_PADDLE = "1";
  const url = "http://127.0.0.1:8897";
  const stop = await setup();
  const profile = mkdtempSync(resolve(tmpdir(),"ubyss-editions-"));
  let app;
  try {
    writeFileSync(resolve(profile,"settings.json"), JSON.stringify({
      server:url, runBridge:false, toldAboutTray:true, startAtLogin:false,
    }));
    app = await _electron.launch({
      args:["--user-data-dir="+profile,resolve("e2e/desktop-test.cjs")],timeout:30000,
    });
    const page = await app.firstWindow({timeout:20000});
    page.setDefaultTimeout(20000);
    await page.fill("#setup-name","Operations QA");
    await page.fill("#setup-email","operations@example.test");
    await page.fill("#setup-password",randomUUID());
    await page.press("#setup-password","Enter");
    await page.waitForSelector("#main-nav");
    await checkEdition(page,url);
    console.log("Desktop edition passed",process.env.UBYSS_EDITION??"local");
  } finally {
    try { await app?.close(); } finally {
      await stop();
      rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});
    }
  }
}
run().catch(error=>{console.error(error);process.exitCode=1;});

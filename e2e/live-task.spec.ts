import {test,expect} from "@playwright/test";
import {readFileSync} from "node:fs";
import {exerciseMap} from "./live-task";

test("live task follows parallel work through retry and approval",async({page,baseURL})=>{
  const {workspaceId}=JSON.parse(readFileSync("e2e/.auth/ids.json","utf8"));
  await exerciseMap(page,baseURL!,workspaceId);
});

test("task map stacks on a small screen with reduced motion",async({page})=>{
  const {workspaceId,taskId}=JSON.parse(readFileSync("e2e/.auth/ids.json","utf8"));
  await page.setViewportSize({width:375,height:700});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.goto("/workspaces/"+workspaceId+"/tasks/"+taskId);
  await page.getByRole("button",{name:"View live task"}).click();
  const dialog=page.getByRole("dialog",{name:"Task map"});
  await dialog.getByText("Fit",{exact:true}).click();
  const canvas=dialog.getByLabel("Workflow canvas");
  await expect(canvas).toBeVisible();
  await expect(dialog.getByRole("button",{name:"Approve",exact:true})).toBeVisible();
  expect(await dialog.evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThan(2);
  await page.screenshot({path:"test-results/live-mobile.png"});
  await dialog.getByLabel("Close task map").click();
  await expect(dialog).toHaveCount(0);
});

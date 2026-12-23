import {expect,test} from "@playwright/test";
import {checkLibrary} from "./library";

test("browse final outputs and fold dates only",async({page,baseURL})=>{
  test.setTimeout(60000);
  await checkLibrary(page,baseURL!);
  await page.goto(page.url()+"/library");
  const create=page.getByRole("button",{name:"New folder",exact:true});
  const folders=page.getByRole("button",{name:"Folder: All folders"});
  for(const width of [1280,360]){
    await page.setViewportSize({width,height:760});
    await expect(create).toBeVisible();
    const a=await folders.boundingBox(), b=await create.boundingBox();
    expect(Math.abs(a!.y-b!.y)).toBeLessThan(3);
    expect(b!.x-a!.x-a!.width).toBeCloseTo(8,0);
    expect(b!.x+b!.width).toBeLessThanOrEqual(width);
  }
  await create.click();
  await expect(page.getByRole("dialog",{name:"New folder"})).toBeVisible();
});

import {expect,type Page} from "@playwright/test";

export async function checkLibrary(page:Page,url:string){
  const base=url+"/v1";
  const send=async(path:string,data:unknown,method="POST")=>{
    const res=await page.request.fetch(base+path,{method,data,headers:{"x-requested-with":"ubyss"}});
    if(!res.ok())throw Error(await res.text());
    return res.json();
  };
  const conn=await send("/connections",{moduleId:"ubyss/mock-model",name:"Library model",values:{}});
  const ws=await send("/workspaces",{blank:true,name:"Gallery",defaultNode:{connectionId:conn.id,model:"mock-small"}});
  const root="/workspaces/"+ws.id;
  for(const [role,model] of [["artist","mock-image"],["writer","mock-small"]]){
    await send(root+"/roles",{key:role,name:role,port:"model@1"});
    await send(root+"/roles/"+role,{connectionId:conn.id,model},"PUT");
    const key=role==="artist"?"photo":"caption";
    const updated=await send(root+"/task-types",{key,name:key,inputFields:[{key:"topic",type:"text",label:"Topic",required:true}],
      workflow:{version:1,steps:[{kind:"role",key,role,prompt:"Create {{input.topic}}",output:key==="photo"?"image":"text"}]}});
    const task=await send(root+"/tasks",{taskTypeId:updated.taskTypes.find((t:{key:string})=>t.key===key).id,brief:{topic:key+" for winter"}});
    await expect.poll(async()=> (await (await page.request.get(base+"/tasks/"+task.id)).json()).status,{timeout:15000}).toBe("succeeded");
  }
  await page.goto(url+root+"/library");
  const btn=(name:string)=>page.getByRole("button",{name,exact:true});
  const previews=page.getByRole("button",{name:/^Preview /});
  // A card is named by its text: "Preview", the name, then its kind and date.
  const preview=(name:string)=>page.getByRole("button",{name:new RegExp("^Preview "+name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"))});
  await expect(previews).toHaveCount(3);
  await btn("Images").click();
  await preview("photo.png").click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.locator("img")).toHaveJSProperty("naturalWidth",1);
  await expect(dialog.getByText(/Task cost/)).toBeVisible();
  await dialog.getByRole("button",{name:"Bookmark",exact:true}).click();
  await page.keyboard.press("Escape");
  await page.reload();
  await btn("Bookmarks").click();
  await expect(previews).toHaveCount(1);
  await btn("Remove bookmark").click();
  await expect(page.getByText("No bookmarks yet")).toBeVisible();
  await btn("All").click();
  await btn("List view").click();
  await btn("↓ Newest").click();
  await expect(previews.first()).toHaveAccessibleName(/^Preview photo/);
  const search=page.getByRole("searchbox",{name:"Search library"});
  await search.fill("caption");
  await expect(previews).toHaveCount(1);
  
  await btn("Text").click();
  await preview("caption for winter").click();
  await expect(dialog.locator("pre")).toContainText(/caption/i);
  await dialog.getByRole("link",{name:/Source task/}).click();
  await expect(page).toHaveURL(/\/tasks\//);
  await page.goto(url+root);
  await expect(page.getByRole("heading",{name:"Finished",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:/^Finished/})).toHaveCount(0);
  const today=page.getByRole("button",{name:/Today 2/});
  await today.click();
  await expect(today).toHaveAttribute("aria-expanded","false");
  await today.click();
  await expect(today).toHaveAttribute("aria-expanded","true");
}
import {expect,type Page} from "@playwright/test";
import {checkLibrary} from "./library";

export async function checkEdition(page:Page,url:string){
  const cloud=process.env.UBYSS_EDITION==="cloud";
  const report=async()=> (await page.request.get(url+"/v1/org/plan")).json();
  const before=await report();
  expect(before.mode).toBe(cloud?"enforced":"local");
  expect(before.limits.runs).toBe(cloud?100:null);
  await checkLibrary(page,url);
  await page.goto(url+"/settings?tab=plan");
  await expect(page.getByRole("heading",{name:cloud?"Cloud Free":"Local",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Refresh",exact:true}).click();
  await expect(page.getByText("Task runs",{exact:true})).toBeVisible();
  const after=await report();
  expect(after.usage.runs).toBe(before.usage.runs+2);
  expect(after.missingAdmissions).toBe(0);
  expect(after.usage.storage).toBeGreaterThan(before.usage.storage);
  await expect(page.getByText(/Task runs reset on/)).toBeVisible();
  await expect(page.getByText(/Free a seat before another member joins/)).toHaveCount(cloud?1:0);
  if(cloud) await expect(page.getByText((100-after.usage.runs)+" remaining",{exact:true})).toBeVisible();
  else await expect(page.getByText(/No subscription limits/)).toBeVisible();
  const size=page.viewportSize();
  if(size){
    await page.setViewportSize({width:375,height:760});
    await expect(page.getByText("Task runs",{exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.setViewportSize(size);
  }
  const workspaces=await (await page.request.get(url+"/v1/workspaces")).json();
  const workspace=workspaces.find((w:{name:string})=>w.name==="Gallery");
  const upload=await page.request.post(url+"/v1/workspaces/"+workspace.id+"/files?name=quota.txt",{
    headers:{"x-requested-with":"ubyss","content-type":"text/plain"},data:Buffer.alloc(26*1048576,65)
  });
  expect(upload.status()).toBe(cloud?413:201);
  expect((await report()).usage.storage).toBe(after.usage.storage+(cloud?0:26*1048576));
  if(process.env.UBYSS_SMTP_URL==="smtp://127.0.0.1:18767" && cloud){
    const {createServer}=await import("node:net");
    let code="";
    const inbox=createServer(socket=>{
      socket.write("220 localhost\r\n");
      let buffer="",body="",data=false;
      socket.on("data",chunk=>{
        buffer+=chunk;
        while(buffer.includes("\r\n")){
          const end=buffer.indexOf("\r\n"),line=buffer.slice(0,end);
          buffer=buffer.slice(end+2);
          if(data&&line!=="."){body+=line+"\n";continue;}
          if(data){data=false;code=body.replace(/=\n/g,"").match(/code is ([a-f0-9]{24})/)?.[1]??"";}
          if(line==="DATA"){data=true;socket.write("354 go\r\n");}
          else if(line==="QUIT")socket.end("221 bye\r\n");else socket.write("250 OK\r\n");
        }
      });
    });
    await new Promise<void>((resolve,reject)=>inbox.once("error",reject).listen(18767,"127.0.0.1",resolve));
    try {
    await page.request.post(url+"/v1/auth/sign-out",{headers:{"x-requested-with":"ubyss"}});
    await page.goto(url);
    await page.getByRole("button",{name:"Create a Cloud organisation"}).click();
    await page.fill("#join-email","fresh@example.test");
    await page.getByRole("button",{name:"Email me a code"}).click();
    await page.waitForSelector("#join-code");
    await page.fill("#join-code",code);
    await page.fill("#join-name","Example");
    await page.fill("#join-orgName","New company");
    await page.fill("#join-password",crypto.randomUUID());
    await page.getByRole("button",{name:"Create organisation",exact:true}).click();
    await page.waitForSelector("#main-nav");
    expect(await report()).toMatchObject({plan:"Cloud Free",usage:{seats:1,runs:0,storage:0}});
    } finally {inbox.close();}
  }
}

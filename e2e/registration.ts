import {expect,type Page} from "@playwright/test";
export async function checkRegistration(page:Page,url:string){
  const headers={"x-requested-with":"ubyss"};
  const mode=process.env.UBYSS_EDITION==="cloud"?(process.env.UBYSS_REGISTRATION??"invite_only"):"local";
  const state=async()=> (await page.request.get(url+"/v1/auth/state")).json();
  expect((await state()).registration).toBe(mode);
  await page.goto(url+"/settings?tab=account");
  await expect(page.getByRole("heading",{name:"Profile",exact:true})).toBeVisible();
  if(mode==="local"){
    for(const name of ["First extra","Second extra"]){
      await page.fill("#new-org",name);
      await page.getByRole("button",{name:"Create organisation",exact:true}).click();
      await expect(page.getByText(name,{exact:true}).first()).toBeVisible();
    }
  }else{
    await expect(page.locator("#new-org")).toHaveCount(0);
    const extra=await page.request.post(url+"/v1/orgs",{headers,data:{name:"Not available"}});
    expect(extra.status()).toBe(mode==="open"?409:403);
  }
  await page.goto(url+"/settings?tab=members");
  await expect(page.getByRole("heading",{name:"Invite someone"})).toBeVisible();
  const invite=page.getByRole("button",{name:"Create invite link"});
  let link="";
  if(mode==="closed"){
    await expect(invite).toHaveCount(0);
    expect((await page.request.post(url+"/v1/org/invites",{headers,data:{role:"runner",email:"invited@example.test"}})).status()).toBe(403);
  }else{
    if(mode!=="local")await page.fill("#inv-email","invited@example.test");
    const response=page.waitForResponse(r=>r.url().endsWith("/v1/org/invites")&&r.request().method()==="POST");
    await invite.click();
    const made=await response;
    expect(made.status()).toBe(201);
    link=(await made.json()).link;
  }
  await page.context().clearCookies();
  await page.goto(url);
  if(mode!=="open"){
    await expect(page.getByRole("button",{name:"Create a Cloud organisation"})).toHaveCount(0);
    const send=await page.request.post(url+"/v1/auth/signup/code",{headers,data:{email:"qa@example.test"}});
    expect(send.status()).toBe(mode==="local"?404:403);
  }
  if(mode==="closed"){
    await expect(page.getByText(/Registration is closed/)).toBeVisible();
    return;
  }
  if(mode==="local"){
    await page.goto(link);
    await page.fill("#inv-email","local-member@example.test");
    await page.fill("#inv-name","New member");
    await page.fill("#inv-password",crypto.randomUUID());
    await page.locator("#inv-password").press("Enter");
    await page.waitForSelector("#main-nav");
    return;
  }
  if(process.env.UBYSS_SMTP_URL!=="smtp://127.0.0.1:18767")return;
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
    if(mode==="invite_only"){
      await expect(page.getByText(/Registration is by invitation only/)).toBeVisible();
      await page.goto(link);
      await page.getByRole("button",{name:"Email me a code"}).click();
      await page.waitForSelector("#inv-code");
      expect(code).toHaveLength(24);
      await expect(page.getByRole("button",{name:/Resend code in/})).toBeDisabled();
      await page.fill("#inv-code",code);
      await page.fill("#inv-name","New member");
      await page.fill("#inv-password",crypto.randomUUID());
      await page.locator("#inv-password").press("Enter");
      if(process.env.E2E_REGISTRATION_SPARE_SEAT==="1"){
        await page.waitForSelector("#main-nav");
        expect((await state()).me.role).toBe("runner");
        await page.goto(link);
        await expect(page.getByRole("heading",{name:"This invite does not work"})).toBeVisible();
      }else await expect(page.getByText(/All seats are in use/)).toBeVisible();
      return;
    }
    await page.getByRole("button",{name:"Create a Cloud organisation"}).click();
    await page.fill("#join-email","fresh@example.test");
    await page.getByRole("button",{name:"Email me a code"}).click();
    await page.waitForSelector("#join-code");
    expect(code).toHaveLength(24);
    await expect(page.getByRole("button",{name:/Resend code in/})).toBeDisabled();
    await page.fill("#join-code",code);
    await page.fill("#join-name","Example");
    await page.fill("#join-orgName","New company");
    await page.fill("#join-password",crypto.randomUUID());
    await page.getByRole("button",{name:"Create organisation",exact:true}).click();
    await page.waitForSelector("#main-nav");
    expect(await (await page.request.get(url+"/v1/org/plan")).json()).toMatchObject({plan:"Cloud Free",usage:{seats:1,runs:0,storage:0}});
    } finally {inbox.close();}
}

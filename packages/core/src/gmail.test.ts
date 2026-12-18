import { readFileSync } from "node:fs";
import { gmail } from "@ubyss/module-email";
import { expect, it } from "vitest";
import { OAuthFlows } from "./oauth";
import { harness } from "./test-helpers";

it("uses Google consent and accepts only a direct Sent reply to the pencil approval", async () => {
  const email = "owner@example.test";
  let key = "", sent = false, deliveries = 0;
  const headers = (fields: Record<string,string>) => Object.entries(fields).map(([name,value]) => ({name,value}));
  const h = await harness({ modules: [gmail], fetch: async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/profile")) return Response.json({emailAddress: email});
    if (url.endsWith("/messages/send")) {
      deliveries++;
      const body = input instanceof Request ? await input.text() : String(init?.body);
      expect(Buffer.from(JSON.parse(body).raw,"base64url").toString()).toContain("To: " + email);
      return Response.json({id:"original",threadId:"thread"});
    }
    if (!url.endsWith("/threads/thread?format=full")) throw Error(url);
    return Response.json({messages:[
      {id:"original",threadId:"thread",labelIds:["SENT"],payload:{headers:headers({"Message-ID":"<original>",Subject:"Approve [ref:"+key+"]"})}},
      {id:"reply",threadId:"thread",labelIds:[sent?"SENT":"INBOX"],payload:{
        headers:headers({"In-Reply-To":"<original>",From:email,To:email}),mimeType:"text/plain",
        body:{data:Buffer.from("okay\n\n> prior message").toString("base64url")}}}
    ]});
  }});
  try {
    const {connections,channels,orchestrator:o,db} = h.ubyss;
    const c = await connections.create(h.actor,{name:"Google",moduleId:"ubyss/gmail",values:{}});
    let scope = "";
    const oauth = new OAuthFlows("http://localhost:8787",async () => Response.json({
      access_token:"access",refresh_token:"refresh",scope,expires_in:3600,token_type:"Bearer"
    }),undefined,{clientId:"client",clientSecret:"private-test-value"});
    const params = new URL((await oauth.start(h.actor,c.id,{moduleId:c.moduleId,config:{},secrets:{}})).authorizeUrl).searchParams;
    scope = params.get("scope")!;
    expect(scope).toContain("gmail.readonly");
    expect(params.get("access_type")).toBe("offline");
    const {secrets} = await oauth.finish(params.get("state")!,"code");
    expect(JSON.stringify(secrets)).not.toContain("private-test-value");
    await expect(oauth.finish(params.get("state")!,"code")).rejects.toThrow();
    const due = { ...secrets, oauth: JSON.stringify({ ...JSON.parse(secrets.oauth!), expiresAt: 1 }) };
    expect((await oauth.refreshIfDue(due))?.token).toBe("access");
    await connections.writeSecrets(h.actor,c.id,secrets,{});
    const w = await h.ubyss.workspaces.create(h.actor,{package:JSON.parse(readFileSync(new URL("../../../demo/pencil-test.ubyss.json",import.meta.url),"utf8"))});
    await channels.create(h.actor,w.id,{name:"Gmail",connectionId:c.id,address:email,sends:["approvals"]});
    const {id} = await o.start(h.actor,{workspaceId:w.id,taskTypeId:w.taskTypes[0]!.id,brief:{guess:"B"}});
    await h.settle();
    await channels.tick();
    const [row] = await db.query<{reply_key:string;status:string;error:string}>("select reply_key,status,error from channel_messages where run_id=$1",[id]);
    expect(row?.status,row?.error).toBe("sent");
    key = row!.reply_key;
    await channels.pollAll();
    expect((await o.get(h.actor,id)).status).toBe("waiting");
    sent = true;
    await db.query("update channel_messages set next_try_at=null where run_id=$1",[id]);
    expect(await channels.pollAll()).toBe(1);
    await h.settle();
    const result = await o.get(h.actor,id);
    expect(result.status).toBe("succeeded");
    expect(JSON.stringify(result.output)).toContain("₹4");
    expect(await channels.pollAll()).toBe(0);
    expect(deliveries).toBe(1);
  } finally { await h.close(); }
});

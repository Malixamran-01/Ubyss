import {money} from "../apps/web/src/lib/format";
import {expect, type Page} from "@playwright/test";

// Only use with a temporary seeded instance and the offline mock model.
export async function exerciseMap(page: Page, url:string, workspaceId:string) {
  const base=url+"/v1/workspaces/"+workspaceId;
  async function post(path:string,data:unknown){
    const res=await page.request.post(base+path,{headers:{"x-requested-with":"ubyss"},data});
    if(!res.ok()) throw Error(await res.text());
    return res.json();
  }
  const ws=await post("/task-types",{
    key:"map-check",name:"Market comparison",
    inputFields:[{key:"topic",label:"Topic",type:"text",required:true}],
    workflow:{version:1,steps:[
      {kind:"role",key:"research",role:"researcher",prompt:"Research {{input.topic}} across three markets.\n[[stream]] [[slow:3000]]"},
      {kind:"role",key:"check_costs",role:"editor",needs:[],prompt:"Costs [[fail:1]]"},
      {kind:"role",key:"compare",role:"editor",needs:["research","check_costs"],prompt:"Compare {{steps.research.output}}\n[[slow:1000]]"},
      {kind:"approval",key:"review",title:"Review comparison",show:"{{steps.compare.output}}"}
    ]}
  });
  const taskTypeId=ws.taskTypes.find((t:{key:string})=>t.key==="map-check").id;
  const modelId=ws.roles.find((r:{key:string})=>r.key==="researcher").connectionId;
  expect((await page.request.get(url+"/v1/connections/"+modelId+"/models")).ok()).toBeTruthy();
  const task=await post("/tasks",{taskTypeId,brief:{topic:"Solar panels"}});
  await page.goto(url+"/workspaces/"+workspaceId+"/tasks/"+task.id);
  const open=page.getByRole("button",{name:"View live task"});
  await open.click();
  const dialog=page.getByRole("dialog",{name:"Task map"});
  const canvas=dialog.getByRole("region",{name:"Workflow canvas"});
  const inspector=dialog.getByRole("complementary",{name:"Step inspector"});
  await expect(canvas.getByRole("button")).toHaveCount(4);
  await expect(canvas.locator("svg.absolute > g")).toHaveCount(3);
  await expect(canvas.getByText("Estimate",{exact:true})).toHaveCount(4);
  await expect(canvas.getByText("Unknown")).toHaveCount(0);
  await canvas.evaluate(el=>{
    const seen=new Set<Element>();
    const observer=setInterval(()=>{
      if(!el.isConnected){clearInterval(observer);return;}
      for(const dot of el.querySelectorAll("g > circle")) if(dot.getAnimations().length)seen.add(dot);
      el.setAttribute("data-transfers",String(seen.size));
    },32);
  });
  await expect(inspector.getByText("Live output")).toBeVisible({timeout:10000});
  await expect(inspector.getByText(/mock-small.*Research/).first()).toBeVisible();
  await dialog.getByRole("button",{name:"Zoom in"}).click();
  await expect(dialog.getByLabel("Reset zoom")).toHaveText("120%");
  for(let i=0;i<3;i++) await dialog.getByRole("button",{name:"Zoom in"}).click();
  const box=(await canvas.boundingBox())!;
  await page.mouse.move(box.x+10,box.y+80);
  await page.mouse.down();
  await page.mouse.move(box.x+10,box.y+20,{steps:5});
  await page.mouse.up();
  expect(await canvas.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await dialog.getByText("Fit",{exact:true}).click();
  await dialog.getByText("Follow",{exact:true}).click();
  const approve=inspector.getByRole("button",{name:"Approve",exact:true});
  await expect(approve).toBeVisible({timeout:18000});
  await expect(canvas).toHaveAttribute("data-transfers","3");
  await expect(canvas.getByText("Actual",{exact:true})).toHaveCount(3);
  await expect(dialog.getByText("Run history")).toBeVisible();
  await expect(dialog.locator("header").getByText("Waiting on you")).toBeVisible();
  await expect(canvas.getByText("Waiting", {exact:true})).toBeVisible();
  await expect(inspector.getByText(/s elapsed/)).toBeVisible();
  await page.screenshot({path:"test-results/live-task-"+new URL(url).port+".png"});
  await canvas.getByText("Check costs",{exact:true}).click();
  await inspector.getByRole("button",{name:/Attempt history/}).click();
  await page.getByRole("menuitemradio",{name:/Attempt 1/}).click();
  await expect(inspector.getByText(/Simulated outage/).first()).toBeVisible();
  await canvas.getByText("Compare",{exact:true}).click();
  await inspector.getByText("Brief and upstream results").click();
  await expect(inspector.getByText("Solar panels",{exact:true})).toBeVisible();
  await dialog.getByText("Follow",{exact:true}).click();
  await approve.click();
  await expect.poll(async()=> (await (await page.request.get(url+"/v1/tasks/"+task.id)).json()).status).toBe("succeeded");
  await expect(approve).toHaveCount(0);
  await expect(dialog.locator("header").getByText("Done")).toBeVisible();
  await expect(canvas.getByText("Actual",{exact:true})).toHaveCount(4);
  const finalRun=await (await page.request.get(url+"/v1/tasks/"+task.id)).json();
  let estimate=0;
  for(const node of finalRun.graph.nodes){
    const button=canvas.locator("button").filter({has:page.getByText(new RegExp("^"+node.key.replaceAll("_"," ")+"$","i"))});
    expect(typeof node.estimateUsd).toBe("number");
    estimate+=node.estimateUsd;
    const cost=finalRun.steps.filter((s:{key:string})=>s.key===node.key)
      .reduce((sum:number,s:{costUsd:number})=>sum+s.costUsd,0);
    await expect(button).toContainText("Estimate"+money(node.estimateUsd));
    await expect(button).toContainText("Actual"+money(cost));
  }
  expect(estimate).toBeGreaterThan(0);
  const summary=dialog.getByLabel("Run costs");
  await expect(summary).toContainText("Estimate "+money(estimate));
  await expect(summary).toContainText("Actual "+money(finalRun.costUsd));
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button",{name:"View task map"}).click();
  await expect(canvas).toBeVisible();
  await dialog.getByLabel("Close task map").click();
  const failed=await post("/tasks",{taskTypeId,brief:{topic:"[[refuse]]"}});
  await page.goto(url+"/workspaces/"+workspaceId+"/tasks/"+failed.id);
  await page.getByRole("button",{name:/View (live task|task map)/}).click();
  await expect(inspector.getByRole("button",{name:"Resume",exact:true})).toBeVisible({timeout:10000});
  await expect(inspector.getByText(/Simulated refusal/).first()).toBeVisible();
  await dialog.getByLabel("Close task map").click();
}

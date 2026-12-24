import {test,expect} from "@playwright/test";
import {readFileSync} from "node:fs";
import {checkEdition} from "./editions";

test("organisation usage reflects completed tasks",async({page,baseURL})=>{
  test.setTimeout(60000);
  await checkEdition(page,baseURL!);
});

test("the separate checkout page uses the public sandbox client and reports submission only",async({page})=>{
  const html=readFileSync("deploy/paddle-checkout.html","utf8").replace("REPLACE_WITH_CLIENT_TOKEN","test_fixture");
  await page.route("https://checkout.example.test/**",route=>route.fulfill({contentType:"text/html",body:html}));
  await page.route("https://cdn.paddle.com/**",route=>route.fulfill({contentType:"application/javascript",body:`
    let environment;
    window.Paddle={Environment:{set(value){environment=value}},Initialize({token,eventCallback}){
      if(environment==="sandbox" && token==="test_fixture")eventCallback({name:"checkout.completed"});
    }};
  `}));
  await page.goto("https://checkout.example.test/");
  await expect(page.getByRole("status")).toContainText("Open checkout from");
  await page.goto("https://checkout.example.test/?_ptxn=txn_fixture");
  await expect(page.getByRole("status")).toContainText("Payment submitted");
});

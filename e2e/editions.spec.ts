import {test} from "@playwright/test";
import {checkEdition} from "./editions";

test("organisation usage reflects completed tasks",async({page,baseURL})=>{
  test.setTimeout(60000);
  await checkEdition(page,baseURL!);
});

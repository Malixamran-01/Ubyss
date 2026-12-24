import {test} from "@playwright/test";
import {checkRegistration} from "./registration";
test("registration controls match the server edition",async({page,baseURL})=>{
  test.setTimeout(60000);
  await checkRegistration(page,baseURL!);
});

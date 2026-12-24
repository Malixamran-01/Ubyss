import {createDb} from "@ubyss/db";
import {moderateAccount} from "../../../packages/core/src/registration";
import {parseEdition} from "@ubyss/core";
import {z} from "zod";

if(parseEdition(process.env.UBYSS_EDITION)!=="cloud" || !process.env.UBYSS_DATABASE_URL?.startsWith("postgres"))
  throw Error("Run this inside the Cloud service with its PostgreSQL database.");
const [action,id,confirmation]=process.argv.slice(2);
const command=z.enum(["suspend","restore","remove"]).parse(action);
const userId=z.uuid().parse(id);
if(command==="remove" && confirmation!=="--confirm-removal")throw Error("Permanent removal requires --confirm-removal");
const db=await createDb(process.env.UBYSS_DATABASE_URL);
try{
  await moderateAccount(db,userId,command);
  console.log("Completed",command,userId);
}finally{await db.close();}

import {test,expect} from "vitest";
import type {StepDto,RunDetailDto} from "@ubyss/contract";
import {liveGraph} from "./liveGraph";

test("parallel nodes keep their positions as a retry advances to review",()=>{
  const graph:RunDetailDto["graph"]={
    nodes:["review","first","second"].map(key=>({key,kind:"role"})),
    edges:["first","second"].map(from=>({from,to:"review",type:"always",taken:null}))
  };
  const steps=[
    {key:"first",attempt:2,status:"running"},
    {key:"first",attempt:1,status:"failed"},
    {key:"second",attempt:1,status:"running"}
  ] as StepDto[];
  const a=liveGraph({graph,steps});
  expect(a.active).toEqual(["first","second"]);
  expect(a.history.get("first")?.map(s=>s.attempt)).toEqual([2,1]);
  expect(a.positions.get("first")!.y).not.toBe(a.positions.get("second")!.y);
  expect(a.positions.get("review")!.x).toBeGreaterThan(a.positions.get("first")!.x);
  const b=liveGraph({graph,steps:[...steps,{key:"review",status:"waiting",attempt:1} as StepDto]});
  expect(b.focus).toBe("review");
  expect(b.positions).toEqual(a.positions);
});

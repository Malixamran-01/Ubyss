import {expect,test} from "vitest";
import type {StepDto} from "@ubyss/contract";
import {charge,forecastTotal,transferKey} from "./liveCosts";

test("unpriced steps are distinct from known zero cost",()=>{
  expect(forecastTotal([{estimateUsd:0},{estimateUsd:.01},{}])).toEqual({usd:.01,missing:1});
  expect(forecastTotal([{estimateUsd:null}]).usd).toBeNull();
  expect(charge([]).usd).toBeNull();
  expect(charge([{kind:"approval",status:"succeeded",costUsd:0} as StepDto])).toEqual({label:"Actual",usd:0});
});
test("include failed attempts and distinguish estimated charges",()=>{
  const rows=[{status:"succeeded",costUsd:.02,costSource:"reported"},{status:"failed",costUsd:.01,costSource:"metered"}] as StepDto[];
  expect(charge(rows)).toEqual({label:"Actual",usd:.03});
  rows[1]!.costSource="estimated";
  expect(charge(rows).label).toBe("Recorded");
  rows[1]!.costSource="reported";
  rows[0]!.status="running";
  expect(charge(rows).label).toBe("So far");
});
test("only a new attempt on a taken path triggers a transfer",()=>{
  const row={id:"1",status:"running"} as StepDto;
  expect(transferKey(false,row)).toBeNull();
  expect(transferKey(null,row)).toBeNull();
  expect(transferKey(true,{...row,status:"not_taken"})).toBeNull();
  expect(transferKey(true,{...row,status:"pending"})).toBeNull();
  expect(transferKey(true,row)).toBe(transferKey(true,{...row,status:"succeeded"}));
  expect(transferKey(true,row)).not.toBe(transferKey(true,{...row,id:"2"}));
});

import {expect, test} from "vitest";
import {workflowDefinitionSchema} from "@ubyss/contract";
import {executionGraph} from "./dto";

test("maps decisions from the latest live attempt without exposing templates or conditions",()=>{
  const def=workflowDefinitionSchema.parse({version:1,steps:[
    {key:"source",kind:"text",template:"private template"},
    {key:"choose",kind:"branch",cases:[{key:"yes",label:"Yes",when:{rules:[{op:"empty"}]}}]},
    {key:"yes",kind:"text",template:"a",needs:[{step:"choose",port:"yes"}]},
    {key:"no",kind:"text",template:"b",needs:[{step:"choose",port:"else"}]}
  ]});
  const rows:Parameters<typeof executionGraph>[1]=[
    {step_key:"choose",attempt:2,status:"succeeded",output:"",input:{chosen:["yes"]}},
    {step_key:"choose",attempt:1,status:"failed",output:null,input:null},
    {step_key:"choose",attempt:3,status:"superseded",output:null,input:null}
  ];
  const graph=executionGraph(def,rows);
  expect(graph.edges.map(e=>e.taken)).toEqual([null,true,false]);
  expect(graph.edges[0]).toMatchObject({from:"source",to:"choose"});
  expect(JSON.stringify(graph)).not.toMatch(/private template|rules|chosen/);
  expect(executionGraph(def,rows,true).edges.every(e=>e.taken===null)).toBe(true);
});

test("run estimates survive price changes, retries and zero-dollar steps",()=>{
  const def=workflowDefinitionSchema.parse({version:1,steps:[
    {key:"research",kind:"role",role:"writer",prompt:"test"},
    {key:"review",kind:"approval",title:"Check",show:"text"}
  ]});
  const rows:Parameters<typeof executionGraph>[1]=[2,1].map(attempt=>({
    step_key:"research",kind:"role",attempt,status:"succeeded",output:"text",input:{forecastUsd:attempt*.01}
  }));
  expect(executionGraph(def,[]).nodes[0]?.estimateUsd).toBeNull();
  expect(executionGraph(def,rows).nodes[0]?.estimateUsd).toBe(.01);
  const frozen=executionGraph({...def,estimates:{research:.03,review:0}},rows);
  expect(frozen.nodes.map(n=>n.estimateUsd)).toEqual([.03,0]);
});

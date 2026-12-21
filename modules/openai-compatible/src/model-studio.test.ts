import {describe, it, expect, vi} from "vitest";
import {testCallContext} from "@ubyss/module-sdk/conformance";
import {modelStudioMedia} from "./model-studio";

function setup(model:string, link="https://dashscope-result-sgp.oss-ap-southeast-1.aliyuncs.com/file") {
  const calls:{url:string;init?:RequestInit|undefined}[]=[];
  const instance=modelStudioMedia.create({config:{model},secrets:{apiKey:"test-key"},log:{info(){},warn(){}},
    fetch:async (input,init)=>{
      const url=String(input);
      calls.push({url,init});
      if(url===link) return new Response(new Uint8Array([1,2,3]));
      if(url.endsWith("/models")) return Response.json({data:[]});
      if(url.endsWith("/video-synthesis"))return Response.json({output:{task_id:"job"}});
      if(url.endsWith("/tasks/job"))return Response.json({output:{task_status:"SUCCEEDED",video_url:link}});
      return Response.json({output:{choices:[{message:{content:[{image:link}]}}]}});
    }
  });
  return {instance,calls,generate:instance.ports.model!.generateMedia!};
}

describe("Singapore hosted generation",()=>{
  it("checks the key without generating and never sends it to storage",async()=>{
    const model="z-image-turbo";
    const {calls,instance,generate}=setup(model);
    expect((await instance.health()).status).toBe("working");
    expect(calls.map(c=>c.init?.method)).toEqual(["GET"]);
    const result=await generate({kind:"image",model,prompt:"sky"},testCallContext());
    expect(JSON.parse(String(calls[1]?.init?.body))).toMatchObject({model,parameters:{prompt_extend:false,size:"1024*1024"}});
    expect(new Headers(calls[1]?.init?.headers).get("authorization")).toBe("Bearer test-key");
    expect(calls[2]?.init?.headers).toBeUndefined();
    expect(result).toMatchObject({files:[{mimeType:"image/png"}],costUsd:0.015});
  });
  it("polls one Wan job and returns a five-second file",async()=>{
    const model="wan2.1-t2v-turbo";
    const {calls,generate}=setup(model);
    vi.useFakeTimers();
    try {
      const task=generate({kind:"video",model,prompt:"sky"},testCallContext());
      await vi.advanceTimersByTimeAsync(5000);
      expect(await task).toMatchObject({files:[{mimeType:"video/mp4",seconds:5}],costUsd:0.18});
      expect(calls).toHaveLength(3);
      expect(new Headers(calls[0]?.init?.headers).get("X-DashScope-Async")).toBe("enable");
      expect(JSON.parse(String(calls[0]?.init?.body))).toMatchObject({model,parameters:{duration:5}});
    } finally {vi.useRealTimers();}
  });
  it("blocks incompatible requests and untrusted output locations",async()=>{
    const model="wan2.1-t2v-turbo";
    const {calls,generate}=setup(model);
    await expect(generate({kind:"video",model,prompt:"sky",seconds:8},testCallContext())).rejects.toMatchObject({retryable:false});
    expect(calls).toHaveLength(0);
    const image=setup("z-image-turbo","https://example.com/bad.png");
    await expect(image.generate({kind:"image",model:"z-image-turbo",prompt:"sky"},testCallContext())).rejects.toThrow(/host/);
    expect(image.calls).toHaveLength(1);
  });
});

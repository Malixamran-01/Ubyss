import { setTimeout as delay } from "node:timers/promises";
import { NodeCallError, type MediaRequest, type ModelInfo, type MediaFile } from "@ubyss/contract";
import { defineModule, httpError, requireString, statusForError } from "@ubyss/module-sdk";

const origin = "https://dashscope-intl.aliyuncs.com";
const wan = "wan2.1-t2v-turbo";
const image = "z-image-turbo";
const invalid = (message: string) => new NodeCallError("invalid_request", message, false);

async function fileBytes(response: Response) {
  if (!response.ok || !response.body) throw invalid("Model Studio could not deliver the generated file.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const {value,done} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 50 * 1024 * 1024) {
      await reader.cancel();
      throw invalid("The generated file exceeds the 50 MB file limit.");
    }
    chunks.push(value);
  }
  if (!size) throw invalid("Model Studio returned an empty file.");
  return Buffer.concat(chunks);
}

interface Result {
  code?: string;
  output?: {
    task_id?: string;
    task_status?: string;
    video_url?: string;
    choices?: {message?: {content?: {image?:string}[]}}[];
  };
}

export const modelStudioMedia = defineModule({
  manifest: {
    id: "ubyss/model-studio-media", version:"0.1.0", name:"Alibaba Cloud Model Studio",
    description:"Hosted Wan and Z-Image generation using a personal Singapore API key.",
    ports:["model@1"], docks:["protocol"],
    config:[
      {key:"model",type:"string",label:"Model",required:true,help:"wan2.1-t2v-turbo or z-image-turbo"},
      {key:"apiKey",type:"secret",label:"Singapore API key",required:true},
    ],
    permissions:{egress:["dashscope-intl.aliyuncs.com","*.aliyuncs.com"],secrets:["apiKey"]},
  },
  create(ctx) {
    const id = requireString(ctx.config.model,"Model");
    if (id !== wan && id !== image) throw invalid("Choose wan2.1-t2v-turbo or z-image-turbo.");
    const video = id === wan;
    const info: ModelInfo = {id,makes:[video?"video":"image"],...(video ? {fixedVideoSeconds:5} : {}),mediaPricing:video?{perSecondUsd:0.036}:{perImageUsd:0.015}};
    const authorization = "Bearer " + requireString(ctx.secrets.apiKey,"Singapore API key");
    async function request(path:string, signal:AbortSignal, data?:unknown):Promise<Result> {
      const res = await ctx.fetch(origin + path,{
        method:data?"POST":"GET", signal, redirect:"error",
        headers:{authorization,"content-type":"application/json",...(video && data ? {"X-DashScope-Async":"enable"}:{})},
        ...(data ? {body:JSON.stringify(data)}:{}),
      });
      if (!res.ok) {
        const err = httpError(res.status, "Model Studio returned HTTP " + res.status + ". Check the Singapore key, model access and remaining quota.");
        throw new NodeCallError(err.code,err.message,false);
      }
      const result = await res.json() as Result;
      if (result.code) throw invalid("Model Studio refused this request. Check the model and quota.");
      return result;
    }
    async function make(req: MediaRequest,signal:AbortSignal):Promise<MediaFile> {
      if (req.model !== id || req.kind !== info.makes![0] || !req.prompt.trim() || req.inputs?.length)
        throw invalid("This connection accepts a text prompt for its selected model only.");
      const prompt = [req.system,req.prompt].filter(Boolean).join("\n\n");
      const size = (req.size && req.size !== "auto" ? req.size : video ? "1280x720" : "1024x1024").replace("x","*");
      let link: string | undefined;
      if (video) {
        if ((req.seconds ?? 5)!==5 || !["1280*720","720*1280","832*480","480*832"].includes(size))
          throw invalid("Wan 2.1 Turbo needs a five-second clip in landscape or portrait.");
        const job = await request("/api/v1/services/aigc/video-generation/video-synthesis",signal,{
          model:id,input:{prompt},parameters:{size,duration:5,prompt_extend:false},
        });
        const task = job.output?.task_id;
        if (!task || !/^[a-zA-Z0-9_-]+$/.test(task)) throw invalid("Model Studio returned no video task.");
        for (let i=0;i<90;i++) {
          await delay(5000,undefined,{signal});
          const {output} = await request("/api/v1/tasks/"+task,signal);
          if (output?.task_status==="SUCCEEDED") {link=output.video_url;break;}
          if (!["PENDING","RUNNING","QUEUED"].includes(output?.task_status ?? "")) throw invalid("The Wan job did not complete. Check Model Studio before retrying.");
        }
      } else {
        const result = await request("/api/v1/services/aigc/multimodal-generation/generation",signal,{
          model:id,input:{messages:[{role:"user",content:[{text:prompt}]}]},parameters:{size,prompt_extend:false},
        });
        link=result.output?.choices?.[0]?.message?.content?.find(c=>c.image)?.image;
      }
      if (!link) throw invalid("No file returned. Check Model Studio before retrying.");
      const url = new URL(link);
      if (url.protocol!=="https:" || url.username || url.password || url.port || !/^dashscope-[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com$/.test(url.hostname))
        throw invalid("Unexpected Model Studio file host.");
      // Signed OSS links are fetched separately and never receive the API key.
      const res=await ctx.fetch(url.href,{signal,redirect:"error",credentials:"omit"});
      const mimeType=res.headers.get("content-type")?.split(";")[0] || "";
      if (mimeType && mimeType!=="application/octet-stream" && !(video ? mimeType==="video/mp4" : /^image\/(png|jpeg|webp)$/.test(mimeType)))
        throw invalid("Unexpected Model Studio file type.");
      const data=await fileBytes(res);
      return video ? {mimeType:"video/mp4",seconds:5,data} : {mimeType:mimeType.startsWith("image/") ? mimeType : "image/png",data};
    }
    return {
      ports:{model:{
        async listModels(){return [info];},
        async generate(){throw invalid("Choose an image or video output for Model Studio.");},
        async generateMedia(req,call){
          try {
            return {files:[await make(req,call.signal)],model:id,usage:{inputTokens:0,outputTokens:0},usageSource:"estimated",costUsd:video?0.18:0.015};
          } catch (e) {
            if (call.signal.aborted) throw new NodeCallError("cancelled","Generation cancelled.",false);
            if (e instanceof NodeCallError) throw e;
            throw invalid("Connection interrupted. Check Model Studio before retrying to avoid duplicate charges.");
          }
        }
      }},
      async health(signal = AbortSignal.timeout(20000)){
        try {
          await request("/compatible-mode/v1/models", signal);
          return {status:"working",detail:"Singapore API key accepted. Check trial credits in Model Studio."};
        } catch(e) {return statusForError(e);}
      },
    };
  }
});

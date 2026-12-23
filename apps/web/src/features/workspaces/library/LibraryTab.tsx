import type { LibraryChange, LibraryItem, LibraryQuery } from "@ubyss/contract";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { FolderBar, FolderDialog, type Editor } from "./LibraryFolders";
import { api, ApiError } from "../../../lib/api";
import { useMe } from "../../../lib/auth";
import { byDay, clock, money } from "../../../lib/format";
import { Button, Empty } from "../../../ui";
import { facts } from "../../../ui/Files";
import { Pdf, Viewer } from "../../../ui/FileViewer";
import { LoadingScreen } from "../../../ui/Loader";
import { SearchIcon, ListIcon, TextIcon, MicIcon, ImageIcon, OpenIcon, FolderIcon } from "../../../ui/icons";
import { useWorkspace } from "../WorkspaceLayout";

const filters = {all:"All",image:"Images",file:"Documents",video:"Videos",audio:"Audio",text:"Text",saved:"Bookmarks"};
const control = "inline-flex h-9 min-w-9 items-center justify-center gap-2 rounded-lg px-2 text-sm text-ink-2 hover:bg-surface-2 hover:text-ink aria-pressed:bg-surface-2 aria-pressed:text-ink";
function Bookmark({active,toggle,busy}:{active:boolean;toggle:()=>void;busy:boolean}) {
  return <button type="button" aria-label={active?"Remove bookmark":"Bookmark"} aria-pressed={active} disabled={busy} onClick={toggle}
    className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-2 hover:text-ink aria-pressed:text-accent-ink">
    <svg width="18" height="18" viewBox="0 0 20 20" fill={active?"currentColor":"none"} stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 6Q4 2.5 7.5 2.5h5Q16 2.5 16 6v10.6q0 1.1-1 .55L10 14l-5 3.15q-1 .55-1-.55Z"/>
      <path d="M7.5 6.5h5" strokeLinecap="round" className={active?"stroke-surface":""}/>
    </svg>
  </button>;
}

function Thumbnail({item,list}:{item:LibraryItem;list:boolean}) {
  const [failed,fail]=useState(false);
  const f=item.file;
  const target=useRef<HTMLSpanElement>(null);
  const [visible,show]=useState(false);
  useEffect(()=>{
    if(!target.current || (f?.kind!=="video" && f?.mimeType!=="application/pdf"))return;
    const observer=new IntersectionObserver(([entry])=>show(!!entry?.isIntersecting),{rootMargin:"180px"});
    observer.observe(target.current);
    return ()=>observer.disconnect();
  },[f]);
  return <span ref={target} className={`flex shrink-0 items-center justify-center overflow-hidden bg-surface text-muted ring-1 ring-inset ring-line ${list?"size-12 rounded-lg":"aspect-[4/3] w-full rounded-xl"}`}>
    {f?.kind==="image"&&!failed ? <img loading="lazy" decoding="async" alt="" src={f.url} onError={()=>fail(true)} className="size-full object-cover"/> :
    f?.mimeType==="application/pdf"&&visible&&!list ? <Pdf url={f.url} zoom={0} thumbnail/> :
    f?.kind==="video"&&visible&&!failed ? <video muted playsInline preload="metadata" src={f.url+"#t=0.1"} onError={()=>fail(true)} className="size-full object-cover"/> :
    f?.kind==="audio"?<MicIcon size={24}/> : failed?<ImageIcon/> :
    !f&&!list?<span className="w-full px-4"><span className="line-clamp-4 whitespace-pre-wrap break-words text-sm leading-6 text-ink-2">{item.excerpt}</span></span>:
    <span className="flex flex-col items-center gap-2"><TextIcon size={list?18:32}/>{!list&&f?.name.split('.').pop()?.slice(0,10).toUpperCase()}</span>}
  </span>;
}

function Preview({item,workspace,close,active,toggle,busy,error}:{item:LibraryItem;busy:boolean;error:string;workspace:string;close:()=>void;active:boolean;toggle:()=>void}) {
  const task=useQuery({queryKey:["task",item.taskId],queryFn:()=>api.task(item.taskId),enabled:!item.file});
  const text=task.data?.output;
  const [url,setUrl]=useState("");
  useEffect(()=>{
    if(item.file||!text)return;
    const href=URL.createObjectURL(new Blob([text],{type:"text/plain"}));
    setUrl(href);
    return ()=>URL.revokeObjectURL(href);
  },[item.file,text]);
  const file=item.file??{id:item.id,name:item.title+".txt",mimeType:"text/plain",kind:"file" as const,bytes:0,url};
  return <Viewer file={file} close={close} {...(!item.file?{text:text??(task.isPending?"Loading text…":"Text unavailable")}: {})}
    footer={<div className="flex min-h-16 shrink-0 flex-wrap items-center gap-3 bg-surface px-4 py-2 text-sm">
      <Link className="flex min-w-0 flex-1 items-center gap-2 text-accent-ink" to={`/workspaces/${workspace}/tasks/${item.taskId}`} onClick={close}>
        <OpenIcon/><span className="truncate">Source task · {item.title}</span>
      </Link>
      <span className="font-mono text-xs text-ink-2">Task cost {money(item.costUsd)}</span>
      {error&&<span role="alert">{error}</span>}
      <Bookmark busy={busy} active={active} toggle={toggle}/>
    </div>}/>;
}

export function LibraryTab(){
  const {workspaceId}=useWorkspace();
  const me=useMe();
  const storage=`ubyss.library.${me.user.id}.${workspaceId}`;
  return <Gallery key={storage} storage={storage} workspace={workspaceId}/>;
}

function Gallery({storage,workspace}:{storage:string;workspace:string}){
  const qc=useQueryClient();
  const scope=["tasks",workspace,"library",storage];
  const stateKey=["library-state",storage];
  const [folder,setFolder]=useState("");
  const [editor,edit]=useState<Editor>();
  const state=useQuery({
    queryKey:stateKey, staleTime:0, refetchInterval:15000,
    queryFn:async()=>{
      let raw:string|null=null;
      try { raw=localStorage.getItem(storage); } catch { /* Storage may be unavailable. */ }
      if(raw){
        let old:unknown;
        try{ old=JSON.parse(raw); }catch{ old=null; }
        if(Array.isArray(old)){
          const ids=old.filter((v):v is string=>typeof v==="string"&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v));
          for(let i=0;i<ids.length;i+=500)await api.changeLibrary(workspace,{action:"import",ids:ids.slice(i,i+500)});
          try{if(localStorage.getItem(storage)===raw)localStorage.removeItem(storage);}catch{ /* Import is idempotent. */ }
        }
      }
      return api.libraryState(workspace);
    },
  });
  const folders=state.data?.folders??[];
  const names=new Map(folders.map(f=>[f.id,f.name]));
  const current=folders.find(f=>f.id===folder);
  const revision=useRef<string|undefined>(state.data?.revision);
  useEffect(()=>{
    if(!state.data)return;
    if(revision.current!==undefined&&revision.current!==state.data.revision)void qc.invalidateQueries({queryKey:scope});
    revision.current=state.data.revision;
    if(folder&&!current)setFolder("");
  },[state.data,folder,current]);
  const change=useMutation({
    mutationFn:(request:LibraryChange)=>api.changeLibrary(workspace,request),
    onSuccess:async(data,request)=>{
      await qc.cancelQueries({queryKey:stateKey});
      revision.current=data.revision;
      qc.setQueryData(stateKey,data);
      if(request.action==="bookmark")select(old=>old?.id===request.id?{...old,bookmarked:request.value}:old);
      if(request.action==="delete")setFolder("");
      edit(undefined);
      await qc.invalidateQueries({queryKey:scope});
    },
    onError:()=>void qc.invalidateQueries({queryKey:stateKey}),
  });
  const error=change.error instanceof ApiError&&change.error.status===409?"That folder name is already in use":change.isError?"Could not save changes. Try again.":"";
  const toggle=(item:LibraryItem)=>change.mutate({action:"bookmark",id:item.id,taskId:item.taskId,value:!item.bookmarked});
  const show=(editor?:Editor)=>{if(!change.isPending){change.reset();edit(editor);}};
  const [selected,select]=useState<LibraryItem>();
  const [list,setList]=useState(false);
  const [oldest,sort]=useState(false);
  const [filter,choose]=useState<keyof typeof filters>("all");
  const [value,type]=useState("");
  const [search,setSearch]=useState("");
  useEffect(()=>{const timer=setTimeout(()=>setSearch(value.trim()),220);return ()=>clearTimeout(timer);},[value]);
  const params:Omit<LibraryQuery,"offset">={oldest,search,kind:filter==="saved"?"all":filter,bookmarked:filter==="saved",...(current?{folder:current.id}:{})};
  const results=useInfiniteQuery({
    queryKey:[...scope,params], enabled:!!state.data,
    initialPageParam:0,
    queryFn:({pageParam})=>api.library(workspace,{...params,offset:pageParam}),
    getNextPageParam:(last,_,offset)=>last.length===48?offset+48:undefined,
  });
  const items=Array.from(new Map(results.data?.pages.flat().map(i=>[i.id,i])).values());
  const preview=selected&&(items.find(i=>i.id===selected.id)??selected);
  return <main className="flex min-w-0 flex-col gap-4 px-4 py-5 md:px-8 md:py-6">
    <div className="flex flex-wrap items-center gap-2">
      <label className="mr-auto flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-surface px-3 text-muted focus-within:border-accent-ink sm:max-w-sm">
        <SearchIcon size={16}/><input type="search" aria-label="Search library" maxLength={256} value={value} onChange={e=>type(e.target.value)} placeholder="Search library" className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none"/>
      </label>
      <button className={control} onClick={()=>sort(!oldest)}>{oldest?"↑ Oldest":"↓ Newest"}</button>
      <button className={control} aria-label="Grid view" aria-pressed={!list} onClick={()=>setList(false)}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">{[1,9].flatMap(x=>[1,9].map(y=><rect key={x+":"+y} x={x} y={y} width="5.5" height="5.5" rx="1.5"/>))}</svg>
      </button>
      <button className={control} aria-label="List view" aria-pressed={list} onClick={()=>setList(true)}><ListIcon/></button>
    </div>
    <div className="flex flex-wrap gap-1">{(Object.keys(filters) as (keyof typeof filters)[]).map(k=>
      <button key={k} className={control} aria-pressed={filter===k} onClick={()=>choose(k)}>{filters[k]}</button>)}</div>
    <FolderBar folders={folders} current={current} choose={setFolder} edit={show}/>
    {editor&&<FolderDialog editor={editor} folders={folders} busy={change.isPending} error={error} close={()=>show()} submit={change.mutate}/>}
    {error&&!editor&&!selected&&<span role="alert">{error}</span>}
    {state.isError&&<Button onClick={()=>void state.refetch()}>Retry Library sync</Button>}
    {state.isError&&!state.data?null:results.isPending?<LoadingScreen motion="peek" label="Loading library"/>:
      !items.length&&!results.isError?<Empty title={search?"No matches":filter==="saved"?"No bookmarks yet":"No outputs yet"}/>:
      byDay(items,i=>i.finishedAt).map(({bucket,items:group})=><section key={bucket.key}>
      <h2 className="mb-3 mt-0 text-sm font-medium text-ink-2">{bucket.label}</h2>
      <ul className={list?"m-0 list-none divide-y divide-line p-0":"m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,208px),1fr))] gap-4 p-0"}>
        {group.map(item=>{
          const f=item.file;
          const name=f?.name??item.title;
          return <li key={item.id} className={list?"flex items-center gap-2 py-2":"relative min-w-0"}>
            <button aria-haspopup="dialog" onClick={()=>select(item)} className={`group flex min-w-0 rounded-xl text-left ${list?"flex-1 items-center gap-4":"w-full flex-col gap-2"}`}>
              {/* Named by its text, so what people see is what a screen reader says. */}
              <span className="sr-only">Preview </span>
              <Thumbnail item={item} list={list}/>
              <span className={`flex min-w-0 flex-col gap-1 ${list?"flex-1":"w-full pr-20"}`}>
                <span className="truncate text-sm font-medium text-ink group-hover:text-accent-ink" title={name}>{name}</span>
                <span className="truncate text-xs text-muted">{item.folder&&!current&&names.has(item.folder)?names.get(item.folder)+" · ":""}{f?f.name.split(".").pop()?.toUpperCase():"Text"} · {clock(item.finishedAt)}{f&&` · ${facts(f)}`}</span>
              </span>
            </button>
            <div className={list?"flex":"absolute bottom-0 right-0 flex"}>
              <button className={control} aria-label={`Move ${name} to folder`} title="Move to folder" disabled={change.isPending}
                onClick={()=>show(folders.length?{action:"move",item}:{action:"create",item})}><FolderIcon size={16}/></button>
              <Bookmark busy={change.isPending} active={item.bookmarked} toggle={()=>toggle(item)}/>
            </div>
          </li>;
        })}
      </ul></section>)}
    {results.isError?<Button onClick={()=>void results.refetch()}>Retry loading library</Button>:results.hasNextPage&&<Button disabled={results.isFetching} onClick={()=>void results.fetchNextPage()}>Show more</Button>}
    {preview&&<Preview item={preview} workspace={workspace} close={()=>select(undefined)} busy={change.isPending} error={error} active={preview.bookmarked} toggle={()=>toggle(preview)}/>}
  </main>;
}

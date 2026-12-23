import type { LibraryChange, LibraryFolder, LibraryItem } from "@ubyss/contract";
import { useState } from "react";
import { Button, Input } from "../../../ui";
import { FolderIcon, MoreIcon } from "../../../ui/icons";
import { MenuButton, Modal, Select } from "../../../ui/overlay";

export type Editor = { action: "create"; item?:LibraryItem } | { action: "rename" | "delete"; folder: LibraryFolder } | { action: "move"; item: LibraryItem };

export function FolderBar({ folders, current, choose, edit }: {
  folders: LibraryFolder[]; current?: LibraryFolder | undefined; choose: (id:string)=>void; edit:(editor:Editor)=>void;
}) {
  return <div className="flex min-w-0 items-center gap-2">
    <FolderIcon size={16} className="shrink-0 text-muted"/>
    <Select className="max-w-xs" aria-label="Folder" value={current?.id ?? ""} onChange={e=>choose(e.target.value)}>
      <option value="">All folders</option>
      {folders.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}
    </Select>
    {current && <MenuButton label="Folder options" items={[
      {label:"Rename folder…",onSelect:()=>edit({action:"rename",folder:current})},
      {label:"Delete folder…",danger:true,onSelect:()=>edit({action:"delete",folder:current})},
    ]}><MoreIcon/></MenuButton>}
    <Button variant="quiet" className="shrink-0" onClick={()=>edit({action:"create"})}>New folder</Button>
  </div>;
}

export function FolderDialog({ editor, folders, close, submit, busy, error }: {
  editor: Editor; folders:LibraryFolder[]; close:()=>void; submit:(change:LibraryChange)=>void; busy:boolean; error:string;
}) {
  const [name,setName]=useState(editor.action==="rename"?editor.folder.name:"");
  const title={create:"New folder",rename:"Rename folder",delete:"Delete folder",move:"Move to folder"}[editor.action];
  return <Modal open label={title} onClose={close}>
    <form className="flex flex-col gap-4 p-5" onSubmit={e=>{
      e.preventDefault();
      if(busy)return;
      if(editor.action==="create")submit({action:"create",name:name.trim(),item:editor.item&&{id:editor.item.id,taskId:editor.item.taskId}});
      if(editor.action==="rename")submit({action:"rename",id:editor.folder.id,name:name.trim()});
      if(editor.action==="delete")submit({action:"delete",id:editor.folder.id});
    }}>
      <h2 className="m-0 text-base font-medium">{title}</h2>
      {editor.action==="move" ? <>
        <Input aria-label="Find folder" placeholder="Find folder" value={name} onChange={e=>setName(e.target.value)}/>
        <div className="flex flex-col gap-1">
          {[{id:"",name:"No folder"},...folders].filter(f=>f.name.toLowerCase().includes(name.trim().toLowerCase())).map(f=>
            <button type="button" key={f.id} className="flex min-h-9 items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-surface-2 disabled:text-muted"
              disabled={busy||f.id===(editor.item.folder??"")} onClick={()=>submit({action:"move",id:editor.item.id,taskId:editor.item.taskId,folder:f.id||null})}>
              <FolderIcon className="shrink-0"/><span className="break-all">{f.name}</span>
            </button>)}
        </div>
      </> : editor.action==="delete" ?
        <p className="m-0 break-words text-sm">Delete “{editor.folder.name}”? Its outputs will stay in the Library.</p> :
        <label className="flex flex-col gap-2 text-sm">Folder name<Input required maxLength={80} value={name} onChange={e=>setName(e.target.value)}/></label>}
      {error&&<span role="alert" className="text-sm">{error}</span>}
      <div className="flex justify-end gap-2">
        <Button onClick={close} disabled={busy}>Cancel</Button>
        {editor.action!=="move"&&<Button type="submit" busy={busy} disabled={editor.action!=="delete"&&!name.trim()} variant={editor.action==="delete"?"danger":"primary"}>
          {editor.action==="delete"?"Delete folder":editor.action==="create"?editor.item?"Create and move":"Create folder":"Save"}
        </Button>}
      </div>
    </form>
  </Modal>;
}

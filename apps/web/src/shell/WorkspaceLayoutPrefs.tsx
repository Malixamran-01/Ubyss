import { useMemo, useState, useSyncExternalStore } from "react";
import type { WorkspaceDto } from "@ubyss/contract";
import { Button, CloseButton, Field, Input, Modal } from "../ui";
import { WorkspaceAvatar } from "../ui/WorkspaceAvatar";
import { CheckIcon } from "../ui/icons";

type Group = { id: string; name: string; members: string[] };
type Layout = { pins: string[]; groups: Group[]; closed: string[] };
export type Edit = {kind:"move"; workspace:string} | { kind: "create"; workspace?: string } | { kind: "edit" | "remove"; group: Group };

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string"))] : [];

export function readLayout(raw: string | null): Layout {
  try {
    const data = JSON.parse(raw ?? "{}");
    const groups: Group[] = [];
    for (const g of data.groups ?? []) {
      if (typeof g?.id === "string" && typeof g.name === "string" && g.name.trim()) {
        groups.push({ id: g.id, name: g.name, members: strings(g.members) });
      }
    }
    return { pins: strings(data.pins), groups, closed: strings(data.closed) };
  } catch {
    return { pins: [], groups: [], closed: [] };
  }
}

export function sections(layout: Layout, list: WorkspaceDto[]) {
  const remaining = new Map(list.map(w => [w.id, w]));
  function take(ids: string[]) {
    const rows: WorkspaceDto[] = [];
    for (const id of ids) {
      const w = remaining.get(id);
      if (w) rows.push(w);
      remaining.delete(id);
    }
    return rows;
  }
  const pinned = take(layout.pins);
  const groups = layout.groups.map(group => ({ ...group, rows: take(group.members) }));
  return { pinned, groups, other: [...remaining.values()] };
}

export function saveGroup(layout: Layout, group: Group): Layout {
  const selected = new Set(group.members);
  const groups = layout.groups.map(g => g.id === group.id ? group :
    { ...g, members: g.members.filter(id => !selected.has(id)) });
  if (!groups.includes(group)) groups.push(group);
  return { ...layout, groups, closed: layout.closed.filter(id => id !== group.id && id !== "other") };
}

function subscribe(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener("ubyss-layout", refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener("ubyss-layout", refresh);
  };
}

export function useWorkspaceLayout(user: string, org: string) {
  const key = "ubyss.sidebar.v1." + user + "." + org;
  const read = () => localStorage.getItem(key) ??
    (localStorage.getItem("ubyss.nav.workspaces.closed")==="1" ? JSON.stringify({closed:["other"]}) : null);
  const raw = useSyncExternalStore(subscribe, read);
  const layout = useMemo(() => readLayout(raw), [raw]);
  const [editing, setEditing] = useState<{ key: string; edit: Edit }>();
  function update(change: (current: Layout) => Layout) {
    const next = change(readLayout(read()));
    localStorage.setItem(key, JSON.stringify(next));
    window.dispatchEvent(new Event("ubyss-layout"));
  }
  return {
    layout, update, editing: editing?.key === key ? editing.edit : undefined,
    edit: (edit?: Edit) => setEditing(edit && { key, edit }),
    pin(id: string) {
      update(l => {
        const pinned = l.pins.includes(id);
        const destination = pinned ? l.groups.find(g => g.members.includes(id))?.id ?? "other" : "pins";
        return { ...l, pins: pinned ? l.pins.filter(v => v !== id) : [...l.pins, id],
          closed: l.closed.filter(v => v !== destination) };
      });
    },
    toggle(id: string) {
      update(l => ({ ...l, closed: l.closed.includes(id) ? l.closed.filter(v => v !== id) : [...l.closed, id] }));
    },
  };
}

type Props = { list: WorkspaceDto[]; store: ReturnType<typeof useWorkspaceLayout> };

export function GroupDialog({edit,list,store}: Props & {edit:Edit}) {
  if (edit.kind!=="move") return <GroupForm edit={edit} list={list} store={store}/>;
  const workspace = edit.workspace;
  const ws = list.find(w=>w.id===workspace);
  const close = () => store.edit();
  const current = store.layout.groups.find(g=>g.members.includes(edit.workspace));
  function move(id?:string) {
    store.update(l=>({
      ...l,
      closed:l.closed.filter(k=>k!==(id??"other")),
      groups:l.groups.map(g=>({
        ...g, members:g.id===id ? [...new Set([...g.members,workspace])] : g.members.filter(k=>k!==workspace)
      }))
    }));
    close();
  }
  return <Modal open onClose={close} label="Move to group">
    <div className="flex items-center justify-between border-b border-line px-5 py-3">
      <h2 className="m-0 text-base font-medium">Move to group</h2><CloseButton onClick={close}/>
    </div>
    <div className="min-h-0 overflow-y-auto p-4">
      <p className="m-0 mb-3 break-words px-2 text-sm text-ink-2">{ws?.name}{store.layout.pins.includes(edit.workspace)?" · Stays pinned":""}</p>
      {store.layout.groups.map(g=><button type="button" key={g.id} onClick={()=>move(g.id)} aria-pressed={current?.id===g.id}
        className="flex min-h-9 w-full items-center justify-between rounded-lg px-2 text-left hover:bg-raised aria-pressed:bg-selected">
        <span className="break-all">{g.name}</span>{current?.id===g.id && <CheckIcon size={16}/>}
      </button>)}
      {current && <button type="button" className="min-h-9 w-full rounded-lg px-2 text-left hover:bg-raised" onClick={()=>move()}>Remove from group</button>}
      <button type="button" className="min-h-9 w-full rounded-lg px-2 text-left text-accent-ink hover:bg-raised"
        onClick={()=>store.edit({kind:"create",workspace:edit.workspace})}>New group…</button>
    </div>
  </Modal>;
}

function GroupForm({edit,list,store}: Props & {edit:Exclude<Edit,{kind:"move"}>}) {
  const group = edit.kind === "create" ? undefined : edit.group;
  const [name, setName] = useState(group?.name ?? "");
  const [members, setMembers] = useState(() => new Set(group?.members ?? (edit.kind === "create" && edit.workspace ? [edit.workspace] : [])));
  const [query, setQuery] = useState("");
  const close = () => store.edit();
  const remove = edit.kind === "remove";
  const title = remove ? "Remove group" : group ? "Edit group" : "New group";
  const duplicate = ["pinned","workspaces"].includes(name.trim().toLowerCase()) || store.layout.groups.some(g => g.id !== group?.id && g.name.toLowerCase() === name.trim().toLowerCase());
  const rows = list.filter(w => w.name.toLowerCase().includes(query.trim().toLowerCase()));
  const owners = new Map(store.layout.groups.flatMap(g => g.members.map(id => [id, g] as const)));
  return <Modal open onClose={close} label={title}>
    <div className="flex items-center justify-between border-b border-line px-5 py-3">
      <h2 className="m-0 text-base font-medium">{title}</h2><CloseButton onClick={close}/>
    </div>
    <form className="flex min-h-0 flex-col" onSubmit={e => {
      e.preventDefault();
      if (remove) {
        store.update(l => ({ ...l, groups: l.groups.filter(g => g.id !== group?.id),
          closed: l.closed.filter(id => id !== group?.id && id !== "other") }));
      } else {
        if (!name.trim() || duplicate) return;
        store.update(l => saveGroup(l, { id: group?.id ?? crypto.getRandomValues(new Uint32Array(4)).join("-"), name: name.trim(), members: [...members] }));
      }
      close();
    }}>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain p-5">
        {remove ? <p className="m-0 break-words">Remove “{group?.name}” from your sidebar? Its workspaces and pins will stay.</p> : <>
          <Field label="Group name" htmlFor="sidebar-group">
            <Input id="sidebar-group" autoFocus maxLength={48} value={name} onChange={e => setName(e.target.value)}/>
          </Field>
          {duplicate && <span role="alert" className="text-sm">That group name is already in use</span>}
          {list.length > 8 && <Input aria-label="Find workspaces" placeholder="Find workspaces" value={query} onChange={e => setQuery(e.target.value)}/>}
          <div>
            {rows.map(w => {
              const owner = owners.get(w.id);
              const checked = members.has(w.id);
              return <button key={w.id} type="button" aria-pressed={checked} onClick={() => {
                const next = new Set(members);
                if (checked) next.delete(w.id); else next.add(w.id);
                setMembers(next);
              }} className="flex min-h-10 w-full items-center gap-3 rounded-lg px-2 py-1 text-left hover:bg-raised aria-pressed:bg-selected">
                <WorkspaceAvatar id={w.id} value={w.avatar} size={22}/>
                <span className="min-w-0 flex-1 truncate">{w.name}
                  {owner && owner.id !== group?.id && <span className="block truncate text-xs text-ink-2">{checked ? "Move from " : ""}{owner.name}</span>}
                </span>
                {checked && <CheckIcon size={16}/>}
              </button>;
            })}
            {!rows.length && <span className="text-sm text-muted">No workspaces found</span>}
          </div>
          <span className="text-xs text-ink-2">Only in your sidebar on this device. Pinned workspaces stay at the top.</span>
        </>}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-line px-5 py-3">
        <Button type="button" variant="secondary" onClick={close}>Cancel</Button>
        <Button type="submit" variant={remove ? "danger" : "primary"} disabled={!remove && (!name.trim() || duplicate)}>
          {remove ? "Remove group" : group ? "Save" : "Create group"}
        </Button>
      </div>
    </form>
  </Modal>;
}

import type { LibraryChange, LibraryState } from "@ubyss/contract";
import type { Db, Queryable } from "@ubyss/db";
import { conflict, notFound, type Actor } from "./errors";

export async function libraryState(q: Queryable, actor: Actor, workspace: string): Promise<LibraryState> {
  const [state] = await q.query<LibraryState>(
    `select revision, coalesce((select json_agg(json_build_object('id',id,'name',name) order by lower(name))
       from library_folders where user_id=$1 and workspace_id=$2), '[]') as folders
     from library_state where user_id=$1 and workspace_id=$2`, [actor.userId, workspace]);
  return state ?? { revision: "", folders: [] };
}

// Only final results of visible top-level runs can acquire personal metadata.
const outputs = `select r.id as run_id, item.id from runs r cross join lateral (
  select (f->>'id')::uuid as id from jsonb_array_elements(r.files) f
  union all select r.id where btrim(r.output, E' \\n\\r\\t') <> ''
) item where r.workspace_id=$2 and r.org_id=$3 and r.status='succeeded'
  and r.parent_run_id is null and r.pruned_at is null and not r.test`;

async function updateItem(q: Queryable, actor: Actor, workspace: string,
  item: { id:string; taskId:string }, field: "folder_id" | "bookmarked", value: string | null | boolean) {
  const rows = await q.query(`insert into library_items(user_id,workspace_id,item_id,run_id,${field})
    select $1,$2,id,run_id,$6 from (${outputs} and item.id=$4 and r.id=$5) o
    on conflict(user_id,workspace_id,item_id) do update set ${field}=excluded.${field} returning item_id`,
    [actor.userId, workspace, actor.orgId, item.id, item.taskId, value]);
  if (!rows.length) throw notFound("Output");
}

export function changeLibrary(db: Db, actor: Actor, workspace: string, change: LibraryChange) {
  return db.tx(async q => {
    const scope = [actor.userId, workspace];
    // Serialize only this user's edits in this workspace, including concurrent imports.
    await q.query(`insert into library_state(user_id,workspace_id) values ($1,$2)
      on conflict(user_id,workspace_id) do update set revision=excluded.revision`, scope);
    if (change.action === "create" || change.action === "rename") {
      const duplicate = await q.query(`select id from library_folders where user_id=$1 and workspace_id=$2
        and lower(name)=lower($3) and id is distinct from $4::uuid`,
        [...scope, change.name, change.action === "rename" ? change.id : null]);
      if (duplicate.length) throw conflict("A folder with that name already exists");
      if (change.action === "create") {
        const [folder] = await q.query<{id:string}>("insert into library_folders(user_id,workspace_id,name) values($1,$2,$3) returning id", [...scope, change.name]);
        if (change.item) await updateItem(q, actor, workspace, change.item, "folder_id", folder!.id);
      } else {
        const rows = await q.query("update library_folders set name=$4 where user_id=$1 and workspace_id=$2 and id=$3 returning id",
          [...scope, change.id, change.name]);
        if (!rows.length) throw notFound("Folder");
      }
    } else if (change.action === "delete") {
      const rows = await q.query("delete from library_folders where user_id=$1 and workspace_id=$2 and id=$3 returning id", [...scope, change.id]);
      if (!rows.length) throw notFound("Folder");
    } else if (change.action === "import") {
      // An explicit removal on a different device must win over a stale local bookmark.
      await q.query(`insert into library_items(user_id,workspace_id,item_id,run_id,bookmarked)
        select $1,$2,id,run_id,true from (${outputs} and item.id=any($4::uuid[])) o
        on conflict(user_id,workspace_id,item_id) do update set bookmarked=true where library_items.bookmarked is null`,
        [...scope, actor.orgId, change.ids]);
    } else {
      if (change.action === "move" && change.folder) {
        const rows = await q.query("select id from library_folders where user_id=$1 and workspace_id=$2 and id=$3", [...scope, change.folder]);
        if (!rows.length) throw notFound("Folder");
      }
      if (change.action === "move") await updateItem(q, actor, workspace, change, "folder_id", change.folder);
      else await updateItem(q, actor, workspace, change, "bookmarked", change.value);
    }
    return libraryState(q, actor, workspace);
  });
}

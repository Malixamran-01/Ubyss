import { useWorkspaceCan } from "../../../lib/auth";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../../lib/api";
import { clock } from "../../../lib/format";
import { Button, Card, ErrorNote, Info } from "../../../ui";
import { AvatarPicker, defaultAvatar } from "../../../ui/WorkspaceAvatar";
import { BudgetCard } from "../team/TeamTab";
import { useWorkspace } from "../WorkspaceLayout";
import { PoliciesCard } from "./PoliciesCard";
import { TriggersCard } from "./TriggersCard";
import { ChannelsCard } from "./ChannelsCard";
import { VariablesPanel } from "../../settings/VariablesPanel";
import { PublicLinksCard } from "../files/PublicLinks";
import { StoreCard } from "./StoreCard";
import { StorageCard } from "./StorageCard";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { foldersOf, PlaceDialog } from "../PlaceDialog";

export function SettingsTab() {
  const { workspaceId, ws } = useWorkspace();
  const qc = useQueryClient();
  const canEdit = useWorkspaceCan(ws.data, "workspace:edit");
  const changeAvatar = useMutation({
    mutationFn: (avatar: string) => api.renameWorkspace(workspaceId, { avatar }),
    onSuccess: next => {
      qc.setQueryData(["workspace", next.id], next);
      void qc.invalidateQueries({ queryKey: ["workspaces"] });
    },
  });
  const planner = useMutation({
    mutationFn: (enabled: boolean) => api.updateBudget(workspaceId, { plannerEnabled: enabled }),
    onSuccess: next => {
      qc.setQueryData(["workspace", next.id], next);
      void qc.invalidateQueries({ queryKey: ["workspaces"] });
      void qc.invalidateQueries({ queryKey: ["estimate", next.id] });
    },
  });
  const exportPkg = useMutation({
    mutationFn: () => api.exportWorkspace(workspaceId),
    onSuccess: (pkg) => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(pkg, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `${ws.data?.name.replace(/\W+/g, "-").toLowerCase() ?? "workspace"}.ubyss.json`;
      a.click();
      URL.revokeObjectURL(url);
    },
  });
  const all = useQuery({ queryKey: ["workspaces"], queryFn: api.workspaces });
  const [placing, setPlacing] = useState(false);
  if (!ws.data) return null;

  return (
    <main className="grid w-full max-w-[1040px] gap-4 px-4 py-5 md:px-8 md:py-6 grid-cols-[repeat(auto-fit,minmax(min(100%,340px),1fr))]">
      {canEdit && <Card as="section" className="flex flex-col gap-3 p-5">
        <h2 className="m-0 text-[15px] font-medium">Workspace avatar</h2>
        <AvatarPicker key={workspaceId} id={workspaceId} value={ws.data.avatar ?? defaultAvatar(workspaceId)}
          onChange={value => changeAvatar.mutate(value)} disabled={changeAvatar.isPending} />
        <ErrorNote error={changeAvatar.error} />
      </Card>}
      {canEdit && <Card as="section" className="flex flex-col gap-3 p-5">
        <div className="flex items-center gap-3">
          <h2 className="m-0 mr-auto text-[15px] font-medium">Folder and tags</h2>
          <Button size="sm" variant="ghost" onClick={() => setPlacing(true)}>Change…</Button>
        </div>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
          <dt className="text-ink-2">Folder</dt>
          <dd className="m-0 text-ink">{ws.data.folder || <span className="text-muted">None</span>}</dd>
          <dt className="text-ink-2">Tags</dt>
          <dd className="m-0 text-ink">{ws.data.tags.length ? ws.data.tags.join(", ") : <span className="text-muted">None</span>}</dd>
        </dl>
        <PlaceDialog open={placing} onClose={() => setPlacing(false)} title={`File ${ws.data.name}`} folder={ws.data.folder} tags={ws.data.tags}
          folders={foldersOf(all.data ?? [])}
          onSave={place => api.placeWorkspace(workspaceId, place).then(next => {
            qc.setQueryData(["workspace", next.id], next);
            void qc.invalidateQueries({ queryKey: ["workspaces"] });
          })} />
      </Card>}
      <BudgetCard ws={ws.data} />
      <Card as="section" className="flex flex-col gap-4 p-5">
        <div className="flex items-center gap-3">
          <h2 className="m-0 text-[15px] font-medium">Cost-aware planner</h2>
          <span className="mr-auto text-xs text-muted">Beta</span>
          <input className="ml-auto" type="checkbox" role="switch" aria-label="Enable cost-aware planner for this workspace"
            aria-describedby="planner-help" checked={ws.data.plannerEnabled} disabled={!canEdit || planner.isPending}
            onChange={e => planner.mutate(e.target.checked)} />
        </div>
        <p id="planner-help" className="m-0 flex items-center gap-1.5 text-[13px] leading-5 text-ink-2">
          A budget and model choice per step
          <Info label="About the cost-aware planner">
            Team members who can run tasks can also rate outputs. Still in testing: check estimates before starting. Workspace limits always
            apply.
          </Info>
        </p>
        <ErrorNote error={planner.error} />
      </Card>
      {canEdit && <Card as="section" className="flex flex-col gap-3 p-5">
        <h2 className="m-0 text-[15px] font-medium">Variables</h2>
        <VariablesPanel workspaceId={workspaceId} canEdit={canEdit} />
      </Card>}
      {canEdit && <StoreCard key={workspaceId} id={workspaceId} />}
      <TriggersCard ws={ws.data} />
      <ChannelsCard ws={ws.data} />
      <PoliciesCard ws={ws.data} />
      <StorageCard ws={ws.data} />
      <PublicLinksCard ws={ws.data} />
      <Card as="section" className="flex flex-col gap-3 p-[18px]">
        <h2 className="flex items-center gap-1.5 m-0 text-[15px] font-semibold">Export
        <Info label="About export">Download this workspace as a portable package: roles, task types and workflows, with no keys or secrets.</Info>
        </h2>
        <ErrorNote error={exportPkg.error} />
        <Button className="self-start" onClick={() => exportPkg.mutate()} disabled={exportPkg.isPending}>
          Download package
        </Button>
      </Card>
      <Card as="section" className="flex flex-col gap-2 p-[18px]">
        <h2 className="m-0 text-[15px] font-semibold">About</h2>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
          <dt className="text-muted">Template</dt>
          <dd className="m-0">{ws.data.templateKey ?? "None"}</dd>
          <dt className="text-muted">Version</dt>
          <dd className="m-0">{ws.data.version} (every change to roles or budget makes a new one)</dd>
          <dt className="text-muted">Created</dt>
          <dd className="m-0">{clock(ws.data.createdAt)}</dd>
        </dl>
      </Card>
    </main>
  );
}

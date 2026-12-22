import type { ConnectionDto, ConnectionShareDto, ShareLevel } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { Button, ChoiceMenu, CloseButton, ErrorNote, Field, Info, LoadingScreen, Modal, Segmented } from "../../ui";
import * as Icons from "../../ui/icons";

const LEVELS: { value: ShareLevel; label: string }[] = [
  { value: "use", label: "Can use" },
  { value: "edit", label: "Can edit" },
];

/** Who may use and change one connection (MVP item 49): the whole organisation, or people and workspaces it is shared with. */
export function SharingDialog({ c, onClose }: { c: ConnectionDto; onClose: () => void }) {
  const qc = useQueryClient();
  const sharing = useQuery({ queryKey: ["connection-sharing", c.id], queryFn: () => api.connectionSharing(c.id) });
  const members = useQuery({ queryKey: ["members"], queryFn: api.members });
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: api.workspaces });
  const [access, setAccess] = useState<"org" | "restricted">("org");
  const [shares, setShares] = useState<ConnectionShareDto[]>([]);
  const [adding, setAdding] = useState("");
  useEffect(() => {
    if (!sharing.data) return;
    setAccess(sharing.data.access);
    setShares(sharing.data.shares);
  }, [sharing.data]);
  const save = useMutation({
    mutationFn: () => api.setConnectionSharing(c.id, { access, shares: access === "org" ? [] : shares.map((s) => ({ kind: s.kind, id: s.id, level: s.level })) }),
    onSuccess: (d) => {
      qc.setQueryData(["connection-sharing", c.id], d);
      void qc.invalidateQueries({ queryKey: ["connections"] });
      onClose();
    },
  });
  const canEdit = !!sharing.data?.canEdit;
  const options = [
    ...(members.data ?? []).filter((m) => !shares.some((s) => s.kind === "user" && s.id === m.userId)).map((m) => ({ value: `user:${m.userId}`, label: m.you ? `${m.name} (you)` : m.name, description: m.email })),
    ...(workspaces.data ?? []).filter((w) => !shares.some((s) => s.kind === "workspace" && s.id === w.id)).map((w) => ({ value: `workspace:${w.id}`, label: w.name, description: "Workspace" })),
  ];
  const add = (v: string) => {
    const [kind, id] = v.split(":") as ["user" | "workspace", string];
    const name = kind === "user" ? members.data?.find((m) => m.userId === id)?.name : workspaces.data?.find((w) => w.id === id)?.name;
    setShares([...shares, { kind, id, name: name ?? id, level: "use" }]);
    setAdding("");
  };
  const label = `Share ${c.name}`;
  return (
    <Modal open onClose={onClose} label={label} width={560} height={600}>
      <div className="flex items-center gap-3 border-b border-line py-4 pr-4 pl-6">
        <h2 className="m-0 flex flex-1 items-center gap-1.5 text-base font-medium">
          {label}
          <Info label="About sharing">
            Restricted: only the people and workspaces listed use it, plus owners. Can use lets them pick it for a role;
            can edit lets them change its settings and sharing too. Bringing it into a workspace you edit shares it with
            that workspace. Tasks in a workspace it isn't shared with can't call it
          </Info>
        </h2>
        <CloseButton onClick={onClose} />
      </div>
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-6 py-5">
          {sharing.isPending ? <LoadingScreen label="Loading sharing" motion="peek" /> : null}
          <ErrorNote error={sharing.error} />
          {sharing.data ? (
            <>
              <Segmented
                label="Who can use it"
                value={access}
                onChange={setAccess}
                disabled={!canEdit}
                options={[
                  { value: "org", label: "Everyone in the organisation" },
                  { value: "restricted", label: "Only those listed" },
                ]}
              />
              {sharing.data.createdBy ? <p className="m-0 text-[13px] text-muted">Added by {sharing.data.createdBy.name}</p> : null}
              {access === "restricted" ? (
                <>
                  {canEdit ? (
                    <Field label="Share with" htmlFor="share-add">
                      <ChoiceMenu label="Share with" value={adding} onChange={(v) => v && add(v)} options={[{ value: "", label: "Choose a person or workspace" }, ...options]} className="w-full" />
                    </Field>
                  ) : null}
                  {shares.length ? (
                    <ul className="m-0 list-none overflow-hidden rounded-xl border border-line p-0">
                      {shares.map((s, i) => (
                        <li key={`${s.kind}:${s.id}`} className={`flex min-h-[48px] items-center gap-3 px-4 ${i ? "border-t border-line-soft" : ""}`}>
                          {s.kind === "user" ? <Icons.TeamIcon size={16} className="text-muted" /> : <Icons.WorkspaceIcon size={16} className="text-muted" />}
                          <span className="min-w-0 flex-1 truncate text-sm text-ink">{s.name}</span>
                          <ChoiceMenu
                            label={`Access for ${s.name}`}
                            value={s.level}
                            disabled={!canEdit}
                            onChange={(level) => setShares(shares.map((x) => (x === s ? { ...x, level } : x)))}
                            options={LEVELS}
                          />
                          {canEdit ? (
                            <Button variant="ghost" aria-label={`Stop sharing with ${s.name}`} onClick={() => setShares(shares.filter((x) => x !== s))}>
                              <Icons.CloseIcon size={16} />
                            </Button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="m-0 text-[13px] text-muted">Only owners until you add someone</p>
                  )}
                </>
              ) : null}
            </>
          ) : null}
          <ErrorNote error={save.error} />
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-line px-6 py-4">
          <Button type="button" variant="ghost" onClick={onClose}>
            {canEdit ? "Cancel" : "Close"}
          </Button>
          {canEdit ? (
            <Button type="submit" variant="primary" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save"}
            </Button>
          ) : null}
        </div>
      </form>
    </Modal>
  );
}

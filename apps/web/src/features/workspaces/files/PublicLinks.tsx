import type { FileDto, FileLinkDto, WorkspaceDetailDto } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../../../lib/api";
import { useWorkspaceCan } from "../../../lib/auth";
import { plural } from "../../../lib/format";
import { Button, Card, confirmAction, cx, ErrorNote, Info, PopoverButton, Select } from "../../../ui";
import { CopyIcon, LinkIcon } from "../../../ui/icons";

type Expiry = "1h" | "1d" | "7d" | "30d";
const EXPIRY: { value: Expiry; label: string }[] = [
  { value: "1h", label: "1 hour" },
  { value: "1d", label: "1 day" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
];

/** "Ends in 52 min", "Ends in 6 days". */
function endsIn(iso: string): string {
  const s = Math.max(0, (new Date(iso).getTime() - Date.now()) / 1000);
  if (s < 3_600) return `Ends in ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 2 * 86_400) return `Ends in ${Math.round(s / 3_600)} h`;
  return `Ends in ${Math.round(s / 86_400)} days`;
}
const fullDate = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={done ? "Copied" : "Copy"}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          window.setTimeout(() => setDone(false), 1_500);
        });
      }}
      className="press grid size-7 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-raised hover:text-ink"
    >
      {done ? <span className="text-[11px] text-good">Copied</span> : <CopyIcon size={16} />}
    </button>
  );
}

/** One live link: its address to copy, when it ends, how often it was opened, and revoke. */
function LinkRow({ link, canRevoke, showFile, onRevoked }: { link: FileLinkDto; canRevoke: boolean; showFile?: boolean; onRevoked: () => void }) {
  const revoke = useMutation({ mutationFn: () => api.revokeLink(link.id), onSuccess: onRevoked });
  return (
    <li className="flex min-h-9 items-center gap-2 text-[13px]">
      <div className="min-w-0 flex-1">
        <div className="truncate text-ink" title={showFile ? link.fileName : link.url}>
          {showFile ? link.fileName : link.url.replace(/^https?:\/\//, "")}
        </div>
        <div className="truncate text-xs text-muted">
          <span title={fullDate(link.expiresAt)}>{endsIn(link.expiresAt)}</span>
          {" · "}
          <span className="font-mono tabular-nums">{link.opens}</span> {link.opens === 1 ? "open" : "opens"}
          {" · "}
          {link.createdBy}
        </div>
      </div>
      <CopyButton text={link.url} label={`Copy link to ${link.fileName}`} />
      {canRevoke && (
        <Button
          size="sm"
          variant="danger"
          disabled={revoke.isPending}
          onClick={async () => {
            if (await confirmAction({ title: "Revoke this link?", body: "Anyone who has it can no longer open the file. This can't be undone.", confirm: "Revoke", danger: true }))
              revoke.mutate();
          }}
        >
          Revoke…
        </Button>
      )}
    </li>
  );
}

/** The link button on a task file: make a public link with an end date, copy it, see and revoke the others. */
export function ShareFile({ file, ws }: { file: FileDto; ws: WorkspaceDetailDto }) {
  const qc = useQueryClient();
  const canRun = useWorkspaceCan(ws, "task:run");
  const [expiry, setExpiry] = useState<Expiry>("7d");
  const key = ["file-links", file.id];
  const links = useQuery({ queryKey: key, queryFn: () => api.fileLinks(file.id), enabled: ws.publicLinks });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ["workspace-links", ws.id] });
  };
  const make = useMutation({ mutationFn: () => api.makeFileLink(file.id, expiry), onSuccess: refresh });
  const card = (
    <div className="flex flex-col gap-3 p-4">
      <h3 className="m-0 flex items-center gap-1.5 text-[14px] font-medium">
        Public link
        <Info label="About public links">Anyone with the address can open this file, without signing in, until the link ends or is revoked.</Info>
      </h3>
      {!ws.publicLinks ? (
        <p className="m-0 text-[13px] text-ink-2">
          Off in this workspace ·{" "}
          <Link to={`/workspaces/${ws.id}/settings`} className="text-accent-ink hover:underline">
            Settings
          </Link>
        </p>
      ) : (
        <>
          {canRun && (
            <div className="flex items-center gap-2">
              <Select aria-label="Link lasts" value={expiry} onChange={(e) => setExpiry(e.target.value as Expiry)} className="flex-1">
                {EXPIRY.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
              <Button variant="primary" onClick={() => make.mutate()} disabled={make.isPending}>
                Make link
              </Button>
            </div>
          )}
          <ErrorNote error={make.error ?? links.error} />
          {links.data?.length ? (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {links.data.map((l) => (
                <LinkRow key={l.id} link={l} canRevoke={canRun} onRevoked={refresh} />
              ))}
            </ul>
          ) : links.isSuccess ? (
            <p className="m-0 text-[13px] text-muted">No links yet</p>
          ) : null}
        </>
      )}
    </div>
  );
  return (
    <PopoverButton
      label={`Public link to ${file.name}`}
      card={card}
      width={360}
      className={cx("grid size-7 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-raised hover:text-ink")}
    >
      <LinkIcon size={16} />
    </PopoverButton>
  );
}

/** Workspace settings: allow public links, and every link still open. */
export function PublicLinksCard({ ws }: { ws: WorkspaceDetailDto }) {
  const qc = useQueryClient();
  const canEdit = useWorkspaceCan(ws, "workspace:edit");
  const canRun = useWorkspaceCan(ws, "task:run");
  const [all, setAll] = useState(false);
  const links = useQuery({ queryKey: ["workspace-links", ws.id], queryFn: () => api.workspaceLinks(ws.id), enabled: ws.publicLinks });
  const toggle = useMutation({
    mutationFn: (on: boolean) => api.setPublicLinks(ws.id, on),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["workspace", ws.id] });
      void qc.invalidateQueries({ queryKey: ["workspace-links", ws.id] });
      void qc.invalidateQueries({ queryKey: ["file-links"] });
    },
  });
  const live = links.data ?? [];
  const shown = all ? live : live.slice(0, 5);
  return (
    <Card as="section" className="flex flex-col gap-3 p-5">
      <div className="flex items-center gap-3">
        <h2 className="m-0 mr-auto flex items-center gap-1.5 text-[15px] font-medium">
          Public links
          <Info label="About public links">
            Lets people here share a task file through a link anyone can open, without signing in. Each link ends after the time chosen, at most 30
            days. Workflows can use {"{{steps.<key>.links}}"} to send files to services outside, and those links last 7 days. Turning this off
            revokes every link at once.
          </Info>
        </h2>
        <input
          className="ml-auto"
          type="checkbox"
          role="switch"
          aria-label="Allow public links in this workspace"
          checked={ws.publicLinks}
          disabled={!canEdit || toggle.isPending}
          onChange={async (e) => {
            const on = e.target.checked;
            if (
              !on &&
              live.length &&
              !(await confirmAction({
                title: "Turn off public links?",
                body: `${plural(live.length, "link")} stop working at once, and can't be brought back.`,
                confirm: "Turn off",
                danger: true,
              }))
            )
              return;
            toggle.mutate(on);
          }}
        />
      </div>
      <p className="m-0 text-[13px] text-ink-2">
        {!ws.publicLinks ? "Off" : live.length ? <><span className="font-mono tabular-nums">{live.length}</span> open now</> : links.isSuccess ? "No links open" : "On"}
      </p>
      <ErrorNote error={toggle.error ?? links.error} />
      {ws.publicLinks && shown.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {shown.map((l) => (
            <LinkRow key={l.id} link={l} showFile canRevoke={canRun} onRevoked={() => void qc.invalidateQueries({ queryKey: ["workspace-links", ws.id] })} />
          ))}
        </ul>
      )}
      {ws.publicLinks && live.length > 5 && (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${live.length}`}
        </Button>
      )}
    </Card>
  );
}

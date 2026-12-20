import type { WorkspaceDetailDto, WorkspaceStorageDto } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { api } from "../../../lib/api";
import { useCan, useWorkspaceCan } from "../../../lib/auth";
import { plural } from "../../../lib/format";
import { Button, Card, cx, ErrorNote, Info, Input, Select } from "../../../ui";

const GB = 1024 ** 3;
/** "640 KB", "12.4 MB", "3.2 GB", "1.5 TB". */
export function size(bytes: number): string {
  if (bytes >= 1024 * GB) return `${(bytes / 1024 / GB).toFixed(1)} TB`;
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
}
const SERVER = "server";

/** Workspace settings: how much of its storage the workspace uses, where new files go, and its limit. */
export function StorageCard({ ws }: { ws: WorkspaceDetailDto }) {
  const qc = useQueryClient();
  const canEdit = useWorkspaceCan(ws, "workspace:edit");
  const isAdmin = useCan("org:manage");
  const storage = useQuery({ queryKey: ["workspace-storage", ws.id], queryFn: () => api.workspaceStorage(ws.id) });
  const connections = useQuery({ queryKey: ["connections"], queryFn: api.connections, enabled: canEdit });
  const done = (next: WorkspaceStorageDto) => qc.setQueryData(["workspace-storage", ws.id], next);
  const place = useMutation({ mutationFn: (id: string | null) => api.setWorkspaceStorage(ws.id, id), onSuccess: done });
  const limit = useMutation({ mutationFn: (bytes: number | null) => api.setStorageLimit(ws.id, bytes), onSuccess: done });
  const s = storage.data;
  const drives = (connections.data ?? []).filter((c) => c.ports.includes("storage@1") && !c.personal);
  const current = s?.place.kind === "connection" ? s.place.connectionId : SERVER;
  const share = s ? Math.min(1, s.usedBytes / s.limitBytes) : 0;
  const placeId = useId();

  return (
    <Card as="section" className="flex flex-col gap-4 p-5">
      <h2 className="m-0 flex items-center gap-1.5 text-[15px] font-medium">
        Storage
        <Info label="About storage">
          Task files and uploads count against this workspace&apos;s limit. New files go to the place chosen here; files kept before a change stay
          where they are and still open. Deleting a task removes its files from that place within the hour.
        </Info>
      </h2>

      {s ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline gap-2 text-[13px]">
            <span className="font-mono tabular-nums text-ink">{size(s.usedBytes)}</span>
            <span className="text-ink-2">
              of <span className="font-mono tabular-nums">{size(s.limitBytes)}</span> used
            </span>
            <span className="ml-auto font-mono text-[12px] tabular-nums text-muted">{plural(s.files, "file")}</span>
          </div>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-raised"
            role="meter"
            aria-label="Storage used"
            aria-valuemin={0}
            aria-valuemax={s.limitBytes}
            aria-valuenow={s.usedBytes}
          >
            <div className={cx("h-full rounded-full", share >= 0.9 ? "bg-warn-strong" : "bg-[#3A62C8]")} style={{ width: `${Math.max(share * 100, s.usedBytes ? 1 : 0)}%` }} />
          </div>
        </div>
      ) : (
        <ErrorNote error={storage.error} />
      )}

      {s && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1.5">
              <label id={placeId} className="text-[13px] text-ink-2">
                New files go to
              </label>
              <Info label="About where files go">
                This server, or a storage connection your organisation added: Google Drive, Dropbox, OneDrive, MEGA, a WebDAV share or an
                S3-compatible bucket. Ubyss writes, reads and deletes a test file before switching.
              </Info>
            </span>
            {canEdit ? (
              <Select aria-labelledby={placeId} value={current} disabled={place.isPending} onChange={(e) => place.mutate(e.target.value === SERVER ? null : e.target.value)}>
                <option value={SERVER}>{s.place.kind === "server" ? s.place.name : "This server"}</option>
                {drives.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                {s.place.kind === "connection" && !drives.some((c) => c.id === current) && <option value={current}>{s.place.name}</option>}
              </Select>
            ) : (
              <span className="text-sm text-ink">{s.place.name}</span>
            )}
            <span className="flex flex-wrap gap-x-3 text-[12px] text-muted">
              {s.place.kind === "connection" && s.space && (
                <span>
                  <span className="font-mono tabular-nums">{size(s.space.used)}</span>
                  {s.space.total ? (
                    <>
                      {" "}
                      of <span className="font-mono tabular-nums">{size(s.space.total)}</span>
                    </>
                  ) : null}{" "}
                  used on the account
                </span>
              )}
              {s.elsewhere > 0 && <span>{plural(s.elsewhere, "file")} kept elsewhere</span>}
              {canEdit && drives.length === 0 && (
                <Link to="/connections" className="text-accent-ink hover:underline">
                  Add a storage connection
                </Link>
              )}
            </span>
          </div>
          <LimitField s={s} canSet={isAdmin} pending={limit.isPending} onSave={(b) => limit.mutate(b)} />
        </div>
      )}
      <ErrorNote error={place.error ?? limit.error} />
    </Card>
  );
}

/** The workspace's limit in MB; organisation admins change it, everyone sees it. */
function LimitField({ s, canSet, pending, onSave }: { s: WorkspaceStorageDto; canSet: boolean; pending: boolean; onSave: (bytes: number | null) => void }) {
  const id = useId();
  const MB = 1024 ** 2;
  const shown = String(Math.round(s.limitBytes / MB));
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const mb = Number(text.replace(/[\s,]/g, ""));
  const valid = text.trim() !== "" && Number.isInteger(mb) && mb >= 1 && mb <= 1024 * 1024;
  const changed = valid && mb * MB !== s.limitBytes;
  return (
    <div className="flex flex-col gap-1.5">
      <span className="flex items-center gap-1.5">
        <label htmlFor={id} className="text-[13px] text-ink-2">
          Limit
        </label>
        <Info label="About the limit">
          In MB, from 1 to 1,048,576 (1 TB). Saving a file past the limit fails until old tasks are deleted or the limit is raised. Only organisation
          admins change it.
        </Info>
      </span>
      {canSet ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (changed) onSave(mb * MB);
          }}
        >
          <div className="relative flex-1">
            <Input id={id} inputMode="numeric" className="pr-10 font-mono tabular-nums" value={text} aria-invalid={!valid} onChange={(e) => setText(e.target.value)} />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-muted">MB</span>
          </div>
          <Button type="submit" size="sm" className="h-9" disabled={!changed || pending}>
            Save
          </Button>
          {s.customLimit && (
            <Button type="button" size="sm" variant="ghost" className="h-9" disabled={pending} onClick={() => onSave(null)}>
              Use default
            </Button>
          )}
        </form>
      ) : (
        <span id={id} className="font-mono text-sm tabular-nums text-ink">
          {size(s.limitBytes)}
        </span>
      )}
      <span className="text-[12px] text-muted">
        {s.customLimit ? (
          <>
            Server default <span className="font-mono tabular-nums">{size(s.defaultLimitBytes)}</span>
          </>
        ) : (
          "Server default"
        )}
      </span>
    </div>
  );
}

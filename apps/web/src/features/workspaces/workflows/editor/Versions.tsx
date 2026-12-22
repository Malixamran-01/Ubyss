import type { TaskTypeInput, TaskTypeVersionDto } from "@ubyss/contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../../lib/api";
import { ago } from "../../../../lib/format";
import { Button, confirmAction, ErrorNote, Modal } from "../../../../ui";
import { LoadingScreen } from "../../../../ui/Loader";
import { compareTaskTypes } from "./graph";

/**
 * Published versions of a task type (MVP item 23): what changed against the editor's draft, and restoring one
 * into the draft. Nothing live changes until the draft is published.
 */
export function VersionsDialog({
  open,
  onClose,
  workspaceId,
  taskTypeKey,
  current,
  canEdit,
  onRestored,
}: {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  taskTypeKey: string;
  /** What the editor holds now, to compare each version with. */
  current: TaskTypeInput;
  canEdit: boolean;
  onRestored: (next: Awaited<ReturnType<typeof api.restoreVersion>>) => void;
}) {
  const versions = useQuery({ queryKey: ["task-type-versions", workspaceId, taskTypeKey], queryFn: () => api.taskTypeVersions(workspaceId, taskTypeKey), enabled: open });
  const [comparing, setComparing] = useState<number | null>(null);
  const restore = useMutation({
    mutationFn: (v: number) => api.restoreVersion(workspaceId, taskTypeKey, v),
    onSuccess: (next) => {
      onRestored(next);
      onClose();
    },
  });
  const list = versions.data ?? [];
  return (
    <Modal open={open} onClose={onClose} label="Versions" width={560} height={600}>
      <div className="flex items-center gap-2 border-b border-line px-5 py-4">
        <h2 className="m-0 mr-auto text-[15px] font-medium">Versions</h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-3">
        {versions.isPending ? <LoadingScreen motion="thinking" label="Loading versions" /> : null}
        <ErrorNote error={versions.error ?? restore.error} />
        {list.map((v, i) => (
          <VersionRow
            key={v.version}
            v={v}
            live={i === 0}
            open={comparing === v.version}
            onCompare={() => setComparing(comparing === v.version ? null : v.version)}
            workspaceId={workspaceId}
            taskTypeKey={taskTypeKey}
            current={current}
            {...(canEdit && i > 0
              ? {
                  onRestore: () =>
                    void confirmAction({
                      title: `Restore version ${v.version}?`,
                      body: "It replaces the draft. Tasks keep running the published version until you publish.",
                      confirm: "Restore into draft",
                    }).then((ok) => ok && restore.mutate(v.version)),
                }
              : {})}
          />
        ))}
      </div>
    </Modal>
  );
}

function VersionRow({
  v,
  live,
  open,
  onCompare,
  onRestore,
  workspaceId,
  taskTypeKey,
  current,
}: {
  v: TaskTypeVersionDto;
  live: boolean;
  open: boolean;
  onCompare: () => void;
  onRestore?: () => void;
  workspaceId: string;
  taskTypeKey: string;
  current: TaskTypeInput;
}) {
  const full = useQuery({ queryKey: ["task-type-version", workspaceId, taskTypeKey, v.version], queryFn: () => api.taskTypeVersion(workspaceId, taskTypeKey, v.version), enabled: open });
  const changes = full.data ? compareTaskTypes(full.data.taskType, current) : [];
  return (
    <div className="flex flex-col gap-2 rounded-lg px-3 py-2.5 hover:bg-raised">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-mono text-[13px] tabular-nums text-ink">v{v.version}</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{v.note || (live ? "Published" : "No note")}</span>
        {live ? <span className="text-xs text-good">Live</span> : null}
        <span className="text-xs text-muted" title={new Date(v.publishedAt).toLocaleString()}>
          {v.by ? `${v.by} · ` : ""}
          {ago(v.publishedAt)}
        </span>
      </div>
      <div className="flex gap-1">
        <Button size="sm" variant="ghost" aria-expanded={open} onClick={onCompare}>
          {open ? "Hide changes" : "Compare with editor"}
        </Button>
        {onRestore ? (
          <Button size="sm" variant="ghost" onClick={onRestore}>
            Restore…
          </Button>
        ) : null}
      </div>
      {open ? (
        full.data ? (
          changes.length ? (
            <ul className="m-0 flex list-none flex-col gap-1 p-0 pl-1 text-[13px] text-ink-2">
              {changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          ) : (
            <p className="m-0 pl-1 text-[13px] text-muted">Same as the editor</p>
          )
        ) : (
          <ErrorNote error={full.error} />
        )
      ) : null}
    </div>
  );
}

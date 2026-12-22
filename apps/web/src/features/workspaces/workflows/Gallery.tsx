import type { WorkspaceDetailDto } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { api } from "../../../lib/api";
import { Button, cx, ErrorNote, Input, Modal } from "../../../ui";
import { LoadingScreen } from "../../../ui/Loader";

/**
 * Templates to start from (MVP item 27): task types shipped with Ubyss. Adding one imports it as version 1 and
 * opens it in the editor; roles it needs that this workspace lacks are added without a model.
 */
export function GalleryWindow({ open, onClose, ws }: { open: boolean; onClose: () => void; ws: WorkspaceDetailDto }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const list = useQuery({ queryKey: ["task-type-gallery"], queryFn: api.gallery, enabled: open, staleTime: 3_600_000 });
  const [q, setQ] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: (key: string) => api.addFromGallery(ws.id, key),
    onSuccess: (out) => {
      qc.setQueryData(["workspace", ws.id], out.workspace);
      onClose();
      void navigate({ to: `/workspaces/${ws.id}/workflows/${out.key}` });
    },
  });
  const tags = useMemo(() => [...new Set((list.data ?? []).flatMap((e) => e.tags))].sort(), [list.data]);
  const shown = (list.data ?? []).filter((e) => {
    const t = q.trim().toLowerCase();
    return (!tag || e.tags.includes(tag)) && (!t || `${e.name} ${e.summary} ${e.tags.join(" ")}`.toLowerCase().includes(t));
  });
  return (
    <Modal open={open} onClose={onClose} label="Templates" width={720} height={640}>
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
        <h2 className="m-0 mr-auto text-[15px] font-medium">Templates</h2>
        <Input aria-label="Search templates" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} className="w-56" />
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      {tags.length ? (
        <div className="flex flex-wrap gap-1 border-b border-line px-5 py-2" role="group" aria-label="Filter by tag">
          {[null, ...tags].map((t) => (
            <button
              key={t ?? "all"}
              type="button"
              aria-pressed={tag === t}
              onClick={() => setTag(t)}
              className={cx("h-7 rounded-md px-2 text-[13px] transition-colors", tag === t ? "bg-selected text-ink" : "text-ink-2 hover:bg-raised")}
            >
              {t ?? "All"}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-3">
        {list.isPending ? <LoadingScreen motion="delivery" label="Loading templates" /> : null}
        <ErrorNote error={list.error ?? add.error} />
        {list.data && !shown.length ? <p className="m-0 px-2 py-6 text-center text-[13px] text-muted">No templates match</p> : null}
        {shown.map((e) => (
          <div key={e.key} className="flex items-start gap-4 rounded-lg px-3 py-3 hover:bg-raised">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-[13px] font-medium text-ink">{e.name}</span>
              <span className="text-[13px] text-ink-2">{e.summary}</span>
              <span className="text-xs text-muted">
                <span className="font-mono tabular-nums">{e.steps}</span> steps · {e.roles.join(", ")}
                {e.tags.length ? ` · ${e.tags.join(", ")}` : ""}
              </span>
            </div>
            <Button size="sm" disabled={add.isPending} onClick={() => add.mutate(e.key)}>
              {add.isPending && add.variables === e.key ? "Adding…" : "Add"}
            </Button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

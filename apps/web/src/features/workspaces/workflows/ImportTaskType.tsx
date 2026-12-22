import type { WorkspaceDetailDto } from "@ubyss/contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { api } from "../../../lib/api";
import { Button, ErrorNote, Info, Input, Modal, Segmented } from "../../../ui";

/**
 * Add a task type from a file or a web address (MVP item 24). The server reads the address itself, refuses private
 * networks, checks the file, numbers a key that is taken, and adds the roles it calls that this workspace lacks.
 */
export function ImportTaskType({ open, onClose, ws }: { open: boolean; onClose: () => void; ws: WorkspaceDetailDto }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [from, setFrom] = useState<"file" | "url">("file");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<{ name: string; data: unknown } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileId = useId();
  const urlId = useId();
  const run = useMutation({
    mutationFn: () => api.importTaskType(ws.id, from === "url" ? { url: url.trim() } : { file: file!.data }),
    onSuccess: (out) => {
      qc.setQueryData(["workspace", ws.id], out.workspace);
      onClose();
      void navigate({ to: `/workspaces/${ws.id}/workflows/${out.key}` });
    },
  });
  const ready = from === "url" ? /^https?:\/\/\S+$/.test(url.trim()) : !!file;
  return (
    <Modal open={open} onClose={onClose} label="Import a task type" width={480}>
      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) run.mutate();
        }}
      >
        <div className="flex items-center gap-2">
          <h2 className="m-0 mr-auto flex items-center gap-1.5 text-[15px] font-medium">
            Import a task type
            <Info label="About importing">
              A file exported from any Ubyss workspace, or a web address that returns one. Roles it calls that this workspace lacks are
              added without a model; fill them in Team before running it.
            </Info>
          </h2>
        </div>
        <Segmented
          label="Import from"
          value={from}
          onChange={setFrom}
          options={[
            { value: "file", label: "A file" },
            { value: "url", label: "A web address" },
          ]}
        />
        {from === "file" ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={fileId} className="text-[13px] text-ink-2">
              Task type file
            </label>
            <input
              id={fileId}
              type="file"
              accept=".json,application/json"
              className="text-[13px] text-ink-2 file:mr-3 file:h-8 file:rounded-lg file:border file:border-line-strong file:bg-raised file:px-3 file:text-[13px] file:text-ink"
              onChange={(e) => {
                const f = e.target.files?.[0];
                setFile(null);
                setFileError(null);
                if (!f) return;
                if (f.size > 1_000_000) return setFileError("Larger than 1 MB");
                void f.text().then((t) => {
                  try {
                    setFile({ name: f.name, data: JSON.parse(t) });
                  } catch {
                    setFileError("Not a JSON file");
                  }
                });
              }}
            />
            {fileError ? <ErrorNote error={new Error(fileError)} /> : null}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={urlId} className="text-[13px] text-ink-2">
              Web address
            </label>
            <Input id={urlId} type="url" inputMode="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
        )}
        <ErrorNote error={run.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" size="sm" disabled={!ready || run.isPending}>
            {run.isPending ? "Importing…" : "Import"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Download a task type as a file another workspace can import. */
export async function downloadTaskType(workspaceId: string, key: string): Promise<void> {
  const file = await api.exportTaskType(workspaceId, key);
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${key}.ubyss.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

import { useEffect, useId, useState } from "react";
import { Button, ErrorNote, Input, Modal } from "../../ui";

/** File a workspace or task type in one folder, with tags (MVP item 28). Folders are one level deep. */
export function PlaceDialog({
  open,
  onClose,
  title,
  folder,
  tags,
  folders,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  folder: string;
  tags: string[];
  /** Folders already in use, offered as you type. */
  folders: string[];
  onSave: (place: { folder: string; tags: string[] }) => Promise<unknown>;
}) {
  const folderId = useId();
  const tagsId = useId();
  const listId = useId();
  const [f, setF] = useState(folder);
  const [t, setT] = useState(tags.join(", "));
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setF(folder);
    setT(tags.join(", "));
    setError(null);
  }, [open, folder, tags]);
  return (
    <Modal open={open} onClose={onClose} label={title} width={420}>
      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={(e) => {
          e.preventDefault();
          setSaving(true);
          onSave({ folder: f.trim(), tags: t.split(",").map((x) => x.trim()).filter(Boolean) })
            .then(onClose, setError)
            .finally(() => setSaving(false));
        }}
      >
        <h2 className="m-0 text-[15px] font-medium">{title}</h2>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={folderId} className="text-[13px] text-ink-2">
            Folder
          </label>
          <Input id={folderId} list={listId} value={f} maxLength={60} placeholder="No folder" onChange={(e) => setF(e.target.value)} />
          <datalist id={listId}>
            {folders.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={tagsId} className="text-[13px] text-ink-2">
            Tags
          </label>
          <Input id={tagsId} value={t} placeholder="Comma between tags" onChange={(e) => setT(e.target.value)} />
        </div>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" variant="primary" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** The folders in use, sorted, for the list above and the dialog. */
export const foldersOf = (items: { folder: string }[]): string[] => [...new Set(items.map((i) => i.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b));

/** Whether an item matches a search and a tag filter. */
export function matchesFilter(item: { name: string; description?: string; folder: string; tags: string[] }, q: string, tag: string | null): boolean {
  const t = q.trim().toLowerCase();
  if (tag && !item.tags.includes(tag)) return false;
  return !t || `${item.name} ${item.description ?? ""} ${item.folder} ${item.tags.join(" ")}`.toLowerCase().includes(t);
}

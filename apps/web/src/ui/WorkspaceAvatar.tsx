import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { Button, CloseButton, ErrorNote, Modal, cx } from "./index";

const names = [
  "Beanie", "Cat", "Square frames", "Headphones", "Beret", "Sprout", "Bucket hat", "Punk",
  "Rabbit", "Detective", "Star shades", "Curl", "Mushroom", "Puppy", "Diver", "Paper boat",
  "Scarf", "Bat", "Cap", "Moon", "Hard hat", "Round frames", "Bow", "Fountain",
  "Ghost", "Lightning", "Visor", "Frog", "Daisy", "Classic computer", "Ram", "Cowboy",
  "Saucer", "Chef", "Bear", "Summit", "Star", "Crab", "Tennis", "Cloud",
  "Astronaut", "Fox", "Crown", "Wizard", "Butterfly", "Dinosaur", "Bowler", "Sunrise",
];
const presets = names.map((_, i) => String(i + 1).padStart(2, "0"));
const Avatars = createContext<ReadonlyMap<string, string>>(new Map());

export function defaultAvatar(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return presets[hash % presets.length]!;
}

export function WorkspaceAvatars({ children }: { children: ReactNode }) {
  const { data } = useQuery({ queryKey: ["workspaces"], queryFn: api.workspaces });
  const avatars = useMemo(() => new Map(data?.map(w => [w.id, w.avatar ?? defaultAvatar(w.id)])), [data]);
  return <Avatars.Provider value={avatars}>{children}</Avatars.Provider>;
}

export function useSuggestedAvatar() {
  const avatars = useContext(Avatars);
  return useMemo(() => {
    const used = new Set(avatars.values());
    return presets.find(id => !used.has(id)) ?? presets[avatars.size % presets.length]!;
  }, [avatars]);
}

export function WorkspaceAvatar({ id = "", value, size = 20 }: { id?: string; value?: string | null; size?: number }) {
  const avatars = useContext(Avatars);
  const key = value ?? avatars.get(id) ?? defaultAvatar(id);
  const src = key.startsWith("data:image/") ? key : presets.includes(key)
    ? "/avatars/" + key + ".svg" : "/v1/workspaces/" + id + "/avatar/" + key;
  return <img key={src} src={src} width={size} height={size} alt="" draggable={false}
    className="block shrink-0 rounded-full object-cover" style={{ width: size, height: size }}
    onError={e => {
      const fallback = "/avatars/" + defaultAvatar(id) + ".svg";
      if (e.currentTarget.getAttribute("src") !== fallback) e.currentTarget.src = fallback;
    }} />;
}

async function thumbnail(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024)
    throw Error("Choose a PNG, JPEG or WebP image up to 5 MB.");
  const image = await createImageBitmap(file).catch(() => { throw Error("Could not read this image."); });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const side = Math.min(image.width, image.height);
    canvas.getContext("2d")!.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 256, 256);
    return canvas.toDataURL("image/png");
  } finally {
    image.close();
  }
}

export function AvatarPicker({ id, value, onChange, disabled }: {
  id?: string;
  value: string;
  onChange: (avatar: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="flex shrink-0 self-start items-center gap-3 rounded-lg text-[13px] text-ink-2 transition-colors hover:text-ink"
      aria-haspopup="dialog" disabled={disabled} onClick={() => setOpen(true)}>
      <WorkspaceAvatar id={id} value={value} size={40} />
      Change avatar
    </button>
    {open && <AvatarDialog id={id} value={value} onClose={() => setOpen(false)} onChange={onChange} />}
  </>;
}

function AvatarDialog({ id, value, onClose, onChange }: {
  id?: string; value: string; onClose: () => void; onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const upload = useRef<HTMLInputElement>(null);
  return (
    <Modal open label="Workspace avatar" onClose={onClose} width={496}>
      <div className="flex max-h-[min(640px,calc(90dvh-32px))] flex-col">
        <div className="flex shrink-0 items-center gap-3 border-b border-line px-4 py-3">
          <WorkspaceAvatar id={id} value={draft} size={40} />
          <div className="flex-1">
            <h2 className="m-0 text-base font-medium">Workspace avatar</h2>
            <p className="m-0 text-xs text-muted" aria-live="polite">{names[Number(draft) - 1] ?? "Custom image"}</p>
          </div>
          <CloseButton onClick={onClose} />
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-4">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(48px,1fr))] gap-2">
            {presets.map((key, i) => (
              <button key={key} type="button" aria-label={names[i]} title={names[i]} aria-pressed={draft === key}
                onClick={() => { setDraft(key); setError(undefined); }} disabled={busy}
                className={cx("grid h-12 w-12 place-items-center justify-self-center rounded-full transition-colors hover:bg-raised",
                  draft === key && "ring-2 ring-accent-ink")}>
                <WorkspaceAvatar value={key} size={40} />
              </button>
            ))}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-line p-4">
          <input ref={upload} type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label="Upload workspace image"
            onChange={async e => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              setBusy(true);
              setError(undefined);
              try { setDraft(await thumbnail(file)); }
              catch (err) { setError(err); }
              finally { setBusy(false); }
            }} />
          <Button type="button" disabled={busy} onClick={() => upload.current?.click()}>Upload image</Button>
          <Button type="button" variant="primary" disabled={busy || draft === value || !!error}
            onClick={() => { onChange(draft); onClose(); }}>Use avatar</Button>
          <ErrorNote error={error} />
        </div>
      </div>
    </Modal>
  );
}

import type { CanvasNote, Step } from "@ubyss/contract";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { confirmAction, cx, MenuButton, type MenuItem } from "../../../../ui";
import { Prose } from "../../../../ui/Prose";
import { NOTE_W, titleOf } from "./graph";

type Colour = NonNullable<CanvasNote["color"]>;

/** Quiet tints from the theme, one per colour a note or frame can take. */
const LOOK: Record<Colour, { box: string; frame: string; ink: string; label: string }> = {
  amber: { box: "border-warn-line bg-warn-soft", frame: "border-warn-line bg-warn-soft/30", ink: "text-warn-ink", label: "Amber" },
  navy: { box: "border-accent-line bg-accent-soft", frame: "border-accent-line bg-accent-soft/30", ink: "text-accent-ink", label: "Navy" },
  green: { box: "border-line-strong bg-good-soft", frame: "border-line-strong bg-good-soft/30", ink: "text-good", label: "Green" },
  red: { box: "border-bad-line bg-bad-soft", frame: "border-bad-line bg-bad-soft/30", ink: "text-bad", label: "Red" },
  grey: { box: "border-line-strong bg-raised", frame: "border-line-strong bg-raised/40", ink: "text-ink-2", label: "Grey" },
};

const colourItems = (current: Colour, set: (c: Colour) => void): MenuItem[] =>
  (Object.keys(LOOK) as Colour[]).map((c, i) => ({
    label: LOOK[c].label + (c === current ? " · current" : ""),
    onSelect: () => set(c),
    ...(i === 0 ? { divider: true } : {}),
  }));

const stop = (e: ReactPointerEvent) => e.stopPropagation();

/** A sticky note: markdown shown as text, edited in place on click. */
export function StickyNote({
  note,
  onDragStart,
  onChange,
  onDelete,
}: {
  note: CanvasNote;
  onDragStart: (e: ReactPointerEvent) => void;
  onChange: (next: CanvasNote, record?: boolean) => void;
  onDelete: () => void;
}) {
  const colour = note.color ?? "amber";
  const look = LOOK[colour];
  const [editing, setEditing] = useState(!note.text);
  return (
    <div className={cx("absolute flex flex-col rounded-[10px] border shadow-sm", look.box)} style={{ left: note.x, top: note.y, width: NOTE_W }}>
      <div
        className={cx("flex cursor-grab items-center justify-between gap-1 px-2 pt-1 text-[11px] font-medium", look.ink)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          onDragStart(e);
        }}
      >
        <span>Note</span>
        <span className="flex items-center" onPointerDown={stop}>
          <MenuButton
            label="Note options"
            title="Note"
            items={[
              { label: editing ? "Done editing" : "Edit", onSelect: () => setEditing((x) => !x) },
              ...colourItems(colour, (c) => onChange({ ...note, color: c })),
              { label: "Delete note…", danger: true, divider: true, onSelect: () => void confirmAction({ title: "Delete this note?", body: "Undo brings it back.", confirm: "Delete note", danger: true }).then((ok) => ok && onDelete()) },
            ]}
            className={cx("rounded px-1.5 leading-5 hover:bg-black/10", look.ink)}
          >
            ⋯
          </MenuButton>
        </span>
      </div>
      {editing ? (
        <textarea
          aria-label="Note text"
          value={note.text}
          rows={4}
          autoFocus={!!note.text}
          placeholder="Write a note for whoever edits this next. Markdown works"
          onPointerDown={stop}
          onBlur={() => note.text && setEditing(false)}
          onChange={(e) => onChange({ ...note, text: e.target.value }, false)}
          className="m-1 resize-y rounded-md border-0 bg-transparent p-1.5 text-[12px] leading-snug text-ink placeholder:text-muted focus:bg-surface"
        />
      ) : (
        <button type="button" onPointerDown={stop} onClick={() => setEditing(true)} aria-label="Edit note" className="m-1 cursor-text rounded-md p-1.5 text-left text-[12px] leading-snug text-ink hover:bg-black/5">
          <Prose text={note.text} className="text-[12px]" />
        </button>
      )}
    </div>
  );
}

/** A frame around a group of steps: its title is the first line of its text, and the steps in it move with it. */
export function GroupFrame({
  note,
  onDragStart,
  onResizeStart,
  stepsInside,
  onCopySteps,
  onChange,
  onDelete,
}: {
  note: CanvasNote;
  onDragStart: (e: ReactPointerEvent) => void;
  onResizeStart: (e: ReactPointerEvent) => void;
  stepsInside: () => string[];
  onCopySteps: (keys: string[]) => void;
  onChange: (next: CanvasNote, record?: boolean) => void;
  onDelete: () => void;
}) {
  const colour = note.color ?? "navy";
  const look = LOOK[colour];
  const title = note.text.split("\n")[0] ?? "";
  return (
    <div
      role="group"
      aria-label={`Group ${title || "without a title"}`}
      className={cx("absolute rounded-xl border border-dashed", look.frame)}
      style={{ left: note.x, top: note.y, width: note.w ?? 480, height: note.h ?? 320 }}
    >
      <div
        className="flex cursor-grab items-center gap-1 px-2 pt-1.5"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          onDragStart(e);
        }}
      >
        <input
          aria-label="Group title"
          value={title}
          placeholder="Group"
          onPointerDown={stop}
          onChange={(e) => onChange({ ...note, text: [e.target.value, ...note.text.split("\n").slice(1)].join("\n") }, false)}
          className={cx("min-w-0 flex-1 rounded-md border-0 bg-transparent px-1 py-0.5 text-[13px] font-medium placeholder:text-muted focus:bg-surface", look.ink)}
        />
        <span onPointerDown={stop}>
          <MenuButton
            label="Group options"
            title={title || "Group"}
            items={[
              { label: "Copy the steps inside", onSelect: () => onCopySteps(stepsInside()), disabled: !stepsInside().length },
              ...colourItems(colour, (c) => onChange({ ...note, color: c })),
              {
                label: "Delete frame…",
                danger: true,
                divider: true,
                onSelect: () => void confirmAction({ title: "Delete this frame?", body: "The steps in it stay where they are.", confirm: "Delete frame", danger: true }).then((ok) => ok && onDelete()),
              },
            ]}
            className={cx("rounded px-1.5 leading-6 hover:bg-black/10", look.ink)}
          >
            ⋯
          </MenuButton>
        </span>
      </div>
      <span
        aria-hidden
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          onResizeStart(e);
        }}
        className="absolute right-0 bottom-0 size-4 cursor-nwse-resize rounded-br-xl"
        style={{ background: "linear-gradient(135deg, transparent 50%, var(--color-line-strong) 50%)" }}
      />
    </div>
  );
}

/** Find a step by its name, key or text, and jump to it. */
export function FindSteps({ steps, onFound }: { steps: Step[]; onFound: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    // Ctrl+F (or ⌘F) in the editor opens it.
    const onOpen = () => {
      setOpen(true);
      requestAnimationFrame(() => input.current?.select());
    };
    window.addEventListener("workflow:find", onOpen);
    return () => window.removeEventListener("workflow:find", onOpen);
  }, []);
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    return steps
      .filter((s) => titleOf(s).toLowerCase().includes(t) || s.key.includes(t) || JSON.stringify(s).toLowerCase().includes(t))
      .slice(0, 8);
  }, [q, steps]);
  const go = (key: string) => {
    onFound(key);
    setOpen(false);
    setQ("");
  };
  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)} aria-keyshortcuts="Control+F" className="h-8 rounded-md px-2 text-xs font-semibold text-ink-2 hover:bg-sunken">
        Find
      </button>
    );
  return (
    <div className="relative">
      <input
        ref={input}
        autoFocus
        role="combobox"
        aria-expanded={matches.length > 0}
        aria-controls="find-steps"
        aria-label="Find a step"
        placeholder="Find a step"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            setOpen(false);
          } else if (e.key === "Enter" && matches[0]) go(matches[0].key);
        }}
        className="h-8 w-48 rounded-lg border border-line-strong bg-surface px-2.5 text-[13px] text-ink"
      />
      {matches.length ? (
        <ul id="find-steps" role="listbox" className="absolute bottom-10 left-0 z-20 m-0 flex w-64 list-none flex-col rounded-lg border border-line bg-raised p-1 shadow-[var(--shadow-float)]">
          {matches.map((s) => (
            <li key={s.key} role="option" aria-selected={false}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => go(s.key)} className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-ink hover:bg-selected">
                <span className="min-w-0 flex-1 truncate">{titleOf(s)}</span>
                <span className="font-mono text-[11px] text-muted">{s.key}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

import { useRef, type KeyboardEvent, type PointerEvent } from "react";

const clamp = (n: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, n)));

/**
 * The edge between two columns, dragged to make one wider or narrower. Hovering shows the
 * resize cursor and, after a moment, a thin navy line; arrow keys move it in 16 px steps
 * (Shift for 64), Home and End go to the limits, and a double click puts it back.
 *
 * `side` names where the column it sizes sits: "left" grows as the edge moves right
 * (the sidebar), "right" grows as it moves left (the task panel). Place it inside a
 * zero-width, full-height box between the two columns.
 */
export function Splitter({
  value,
  onChange,
  min,
  max,
  side,
  label,
  reset,
}: {
  value: number;
  onChange: (n: number) => void;
  min: number;
  max: number;
  side: "left" | "right";
  label: string;
  reset: number;
}) {
  const drag = useRef<{ x: number; v: number } | null>(null);
  const dir = side === "left" ? 1 : -1;

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, v: value };
    document.documentElement.dataset.resizing = "";
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    onChange(clamp(drag.current.v + (e.clientX - drag.current.x) * dir, min, max));
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    drag.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    delete document.documentElement.dataset.resizing;
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    const by: Record<string, number | undefined> = { ArrowRight: step * dir, ArrowLeft: -step * dir };
    if (by[e.key] !== undefined) onChange(clamp(value + by[e.key]!, min, max));
    else if (e.key === "Home") onChange(min);
    else if (e.key === "End") onChange(max);
    else if (e.key === "Enter") onChange(clamp(reset, min, max));
    else return;
    e.preventDefault();
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="Drag to resize. Double-click to reset"
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={() => onChange(clamp(reset, min, max))}
      onKeyDown={key}
      className="group absolute inset-y-0 -left-1 z-30 flex w-2 cursor-col-resize touch-none justify-center focus:outline-none"
    >
      <span
        aria-hidden
        className="h-full w-0.5 bg-chart opacity-0 transition-opacity delay-0 duration-150 group-hover:opacity-100 group-hover:delay-200 group-focus-visible:opacity-100 group-active:opacity-100 group-active:delay-0"
      />
    </div>
  );
}

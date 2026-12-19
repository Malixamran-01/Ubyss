import { useEffect, useId, useRef } from "react";
import { MascotArt } from "./brand";
import { animateMascot, type Motion } from "./mascot";

/** Short waits finish without a flash. This never delays the underlying action. */
export function Loader({
  size = 16,
  label,
  className = "",
  motion = "curious",
}: {
  size?: number;
  label?: string;
  className?: string;
  motion?: Motion;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const compact = size < 28;
  useEffect(() => {
    if (compact) return;
    const host = ref.current!;
    let stop: (() => void) | undefined;
    const timer = window.setTimeout(() => {
      stop = animateMascot(host, motion);
    }, 160);
    return () => {
      window.clearTimeout(timer);
      stop?.();
    };
  }, [compact, motion]);
  return (
    <span
      key={compact ? "mini" : "scene"}
      ref={ref}
      className={`loader ${className}`}
      data-motion={compact ? "mini" : motion}
      style={{ width: size, height: size }}
      {...(label ? { role: "status", "aria-label": label } : { "aria-hidden": true })}
    >
      {compact && <MiniMascot />}
    </span>
  );
}

export function LoadingScreen({ motion, label }: { motion: Motion; label: string }) {
  return (
    <div className="grid flex-1 place-items-center text-ink">
      <Loader motion={motion} size={80} label={label} />
    </div>
  );
}

function MiniMascot() {
  const id = useId();
  return (
    <svg viewBox="6 18 112 112" aria-hidden="true">
      <defs>
        <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="120" height="120">
          <MascotArt stencil />
        </mask>
      </defs>
      <g className="loader-mini">
        <rect width="120" height="120" rx="26" fill="currentColor" mask={`url(#${id})`} />
      </g>
    </svg>
  );
}

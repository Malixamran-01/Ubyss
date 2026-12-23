import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useGlide } from "./glide";
import { RightIcon } from "./icons";

const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

/**
 * A row of tabs that scrolls sideways when it does not fit: by touch, trackpad, the mouse wheel and
 * two arrow buttons at its edges. The edge that hides more tabs fades out, and the current tab
 * (aria-current or aria-selected) is kept in view.
 */
export function ScrollRow({
  children,
  className,
  wrapClassName,
  active,
  ...rest
}: {
  children: ReactNode;
  /** Classes for the scrolling row itself (gap, border, height). */
  className?: string;
  /** Classes for the outer box. */
  wrapClassName?: string;
  /** Changes when the current tab changes, to bring it into view. */
  active?: unknown;
} & Omit<ComponentProps<"div">, "className" | "children">) {
  // A tablist is a div; a row of links or filters is a nav landmark.
  const Tag = rest.role ? "div" : "nav";
  const ref = useRef<HTMLElement>(null);
  useGlide(ref, active);
  const [edges, setEdges] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((e) => (e.left === left && e.right === right ? e : { left, right }));
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    for (const c of Array.from(el.children)) ro.observe(c);
    el.addEventListener("scroll", measure, { passive: true });
    // A mouse wheel moves the row sideways while it can still move; at either end the page scrolls.
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 1) return;
      const next = el.scrollLeft + e.deltaY;
      if ((e.deltaY < 0 && el.scrollLeft <= 0) || (e.deltaY > 0 && el.scrollLeft >= max - 1)) return;
      e.preventDefault();
      el.scrollLeft = Math.max(0, Math.min(max, next));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", onWheel);
    };
  }, [measure]);

  useLayoutEffect(() => {
    const el = ref.current;
    const on = el?.querySelector<HTMLElement>('[aria-current="page"],[aria-selected="true"]');
    if (!el || !on) return;
    const pad = 40;
    const l = on.offsetLeft - el.offsetLeft;
    if (l - pad < el.scrollLeft) el.scrollLeft = Math.max(0, l - pad);
    else if (l + on.offsetWidth + pad > el.scrollLeft + el.clientWidth)
      el.scrollLeft = l + on.offsetWidth + pad - el.clientWidth;
    measure();
  }, [active, measure]);

  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(120, el.clientWidth * 0.7), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };

  const fade = 32;
  const mask =
    edges.left || edges.right
      ? `linear-gradient(to right, ${edges.left ? `transparent 0, #000 ${fade}px` : "#000 0"}, ${
          edges.right ? `#000 calc(100% - ${fade}px), transparent 100%` : "#000 100%"
        })`
      : undefined;

  const arrow = (dir: 1 | -1, show: boolean) => (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      onClick={() => page(dir)}
      className={cx(
        "absolute top-1/2 z-[1] flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md border border-line bg-raised text-ink-2 transition-[opacity,color] hover:text-ink",
        dir < 0 ? "left-0" : "right-0",
        show ? "opacity-100" : "pointer-events-none opacity-0",
      )}
    >
      <RightIcon size={14} className={dir < 0 ? "rotate-180" : undefined} />
    </button>
  );

  return (
    <div className={cx("relative min-w-0", wrapClassName)}>
      <Tag
        ref={ref as never}
        {...rest}
        style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
        className={cx("no-scrollbar flex overflow-x-auto overflow-y-hidden overscroll-x-contain whitespace-nowrap", className)}
      >
        {children}
      </Tag>
      {arrow(-1, edges.left)}
      {arrow(1, edges.right)}
    </div>
  );
}

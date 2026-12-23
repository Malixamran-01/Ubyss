import { useLayoutEffect, useRef, type RefObject } from "react";

// Animate just the selection marker. The buttons and their hit areas stay in place.
export function useGlide(group: RefObject<HTMLElement | null>, value: unknown) {
  const last = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const next = group.current?.querySelector<HTMLElement>(':scope > :is([aria-pressed="true"],[aria-selected="true"],[aria-current="page"])');
    const previous = last.current;
    last.current = next ?? null;
    if (!next || !previous?.isConnected || previous === next || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const mark = next.querySelector<HTMLElement>("[data-glide]");
    if (mark && next.offsetWidth && previous.offsetTop === next.offsetTop) {
      mark.animate([{transform: "translateX("+(previous.offsetLeft-next.offsetLeft)+"px) scaleX("+previous.offsetWidth/next.offsetWidth+")"}, {transform:"none"}], {duration:180,easing:"cubic-bezier(.22,1,.36,1)"});
    }
  }, [value]);
}

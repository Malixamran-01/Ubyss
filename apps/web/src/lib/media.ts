import { useSyncExternalStore } from "react";

/** Whether a media query matches now, kept current as the window changes. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (change) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", change);
      return () => m.removeEventListener("change", change);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Wide enough for a third column: an open task docks beside the list instead of covering it. */
export const DOCK_QUERY = "(min-width: 1280px)";
export const useDocked = () => useMedia(DOCK_QUERY);

/** The window's width in CSS pixels, kept current as it is resized. */
export function useWindowWidth(): number {
  return useSyncExternalStore(
    (change) => {
      window.addEventListener("resize", change);
      return () => window.removeEventListener("resize", change);
    },
    () => window.innerWidth,
    () => 1280,
  );
}

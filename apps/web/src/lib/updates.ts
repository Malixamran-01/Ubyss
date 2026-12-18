import { useEffect, useState } from "react";
import { desktop } from "./desktop";

/** The build this page runs: the hashed script the server's index.html loaded. Empty in development. */
function scriptOf(html: Document | string): string {
  if (typeof html !== "string") {
    return html.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute("src") ?? "";
  }
  return /<script[^>]+type="module"[^>]+src="(\/assets\/[^"]+)"/.exec(html)?.[1] ?? "";
}

/** Nothing would be lost by reloading now: no text being typed and no dialog open. */
function safeToReload() {
  if (document.visibilityState === "hidden") return true;
  if (document.querySelector('[role="dialog"], [role="menu"]')) return false;
  const el = document.activeElement as HTMLInputElement | HTMLTextAreaElement | HTMLElement | null;
  if (!el) return true;
  if (el.isContentEditable) return false;
  if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value) return false;
  return true;
}

const CHECK_EVERY = 2 * 60_000;

/**
 * Watches for a new version of Ubyss on the server. The desktop app reloads itself as soon as nothing would be
 * lost (no text being typed, no dialog open); a browser tab shows a note offering to reload instead.
 * Returns whether a new version is waiting.
 */
export function useUpdateWatch(): { waiting: boolean; reload: () => void } {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    const mine = scriptOf(document);
    if (!mine) return; // the dev server has no hashed build to compare
    let stale = false;
    let busy = false;
    const check = async () => {
      if (busy) return;
      if (!stale) {
        busy = true;
        try {
          const res = await fetch("/", { cache: "no-store", headers: { accept: "text/html" } });
          const theirs = res.ok ? scriptOf(await res.text()) : "";
          if (theirs && theirs !== mine) {
            stale = true;
            setWaiting(true);
          }
        } catch {
          // The server is restarting; the next check will see it.
        } finally {
          busy = false;
        }
      }
      if (stale && desktop && safeToReload()) location.reload();
    };
    const onVisible = () => void check();
    const timer = setInterval(() => void check(), CHECK_EVERY);
    // A dropped and restored realtime connection usually means the server restarted.
    window.addEventListener("ubyss:reconnected", onVisible);
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    // Once a new version is known, try again whenever the person stops typing or closes a dialog.
    const settle = () => stale && desktop && setTimeout(() => safeToReload() && location.reload(), 1_500);
    document.addEventListener("focusout", settle);
    return () => {
      clearInterval(timer);
      window.removeEventListener("ubyss:reconnected", onVisible);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("focusout", settle);
    };
  }, []);
  return { waiting, reload: () => location.reload() };
}

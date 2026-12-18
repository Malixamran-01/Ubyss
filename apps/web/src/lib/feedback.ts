import { api } from "./api";
import { desktop } from "./desktop";

/** Opens the "Send feedback" dialog from anywhere: a menu, the palette or the desktop bar. */
export const openFeedback = () => window.dispatchEvent(new Event("ubyss:feedback"));

/** Small facts about where someone is, sent with feedback only if they agree, and with every error. */
export function context(): Record<string, string | number | boolean> {
  return {
    app: desktop ? `desktop (${desktop.platform})` : "browser",
    browser: navigator.userAgent.slice(0, 300),
    screen: `${window.innerWidth}×${window.innerHeight}`,
    build: document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute("src") ?? "dev",
  };
}

// Errors that say nothing about Ubyss: the browser's own layout notices, and cancelled requests.
const IGNORE = [/ResizeObserver loop/, /AbortError/, /The user aborted a request/, /Load failed$/, /NetworkError when attempting to fetch/];
const MAX_PER_PAGE = 10;
let sent = 0;
const seen = new Set<string>();
let installed = false;

/** Sends an error the app caught to the server, where owners see it in Settings, Feedback (ACC-008). */
export function reportError(error: unknown) {
  const err = error instanceof Error ? error : new Error(typeof error === "string" ? error : JSON.stringify(error ?? "Unknown error"));
  const message = `${err.name && err.name !== "Error" ? `${err.name}: ` : ""}${err.message}`.slice(0, 2000);
  if (IGNORE.some((r) => r.test(message))) return;
  // Errors the server already answered (4xx and 5xx problems) are not the app's: the server records its own.
  if ((err as { status?: number }).status) return;
  if (seen.has(message) || sent >= MAX_PER_PAGE) return;
  seen.add(message);
  sent++;
  void api
    .reportError({ message, ...(err.stack ? { stack: err.stack.slice(0, 15000) } : {}), page: location.pathname, detail: context() })
    .catch(() => undefined);
}

/** Catches what nothing else did, once someone is signed in. */
export function installErrorReporting() {
  if (installed) return;
  installed = true;
  window.addEventListener("error", (e) => reportError(e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => reportError(e.reason));
}

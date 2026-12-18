/** What the Ubyss desktop app offers the page (apps/desktop/src/page-preload.ts); undefined in a browser. */
export interface DesktopApi {
  platform: string;
  reload(): void;
  zoom(step: -1 | 0 | 1): void;
  quit(): void;
}

export const desktop: DesktopApi | undefined = (window as unknown as { ubyssDesktop?: DesktopApi }).ubyssDesktop;

/**
 * Marks the page as running in the desktop app before it first draws: the stylesheet then leaves room for
 * the title bar Ubyss draws there, and the page scrolls below it.
 */
export function markDesktop() {
  if (!desktop) return;
  const html = document.documentElement;
  html.dataset.desktop = "";
  html.dataset.platform = desktop.platform;
  // The page scrolls in #root here, so menus and dialogs hold it still there too (see useScrollLock).
  document.getElementById("root")?.setAttribute("data-page-scroll", "");
}

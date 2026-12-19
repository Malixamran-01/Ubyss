import { Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { installErrorReporting } from "../lib/feedback";
import { FeedbackDialog } from "./FeedbackDialog";
import { Brand } from "../ui/brand";
import { useEffect, useRef, useState } from "react";
import { currentPushSubscription } from "../lib/notify";
import { realtime } from "../lib/realtime";
import { MenuIcon, SearchIcon } from "../ui/icons";
import { Button, ConfirmHost, confirmAction, cx, dialogOpen, useScrollLock } from "../ui";
import { useMedia } from "../lib/media";
import { useKept } from "../lib/kept";
import { Splitter } from "../ui/splitter";
import type { CSSProperties } from "react";
import { CommandPalette } from "./CommandPalette";
import { WorkspaceAvatars } from "../ui/WorkspaceAvatar";
import { Sidebar } from "./Sidebar";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { pageName, usePageTitle } from "../lib/page-title";
import { desktop } from "../lib/desktop";
import { DesktopBar, type ShellActions } from "./DesktopBar";
import { useUpdateWatch } from "../lib/updates";

export function AppShell() {
  const [palette, setPalette] = useState(false);
  const [menu, setMenu] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // The window title names the page (a workspace by its name), for tabs, screen readers and the desktop app's bar.
  const wsId = pathname.match(/^\/workspaces\/([^/]+)/)?.[1];
  const ws = useQuery({ queryKey: ["workspace", wsId], queryFn: () => api.workspace(wsId!), enabled: !!wsId && wsId !== "new" });
  usePageTitle(pageName(pathname, ws.data?.name));
  // The drawer closes when you go somewhere, or press Escape.
  useEffect(() => setMenu(false), [pathname]);
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !dialogOpen() && setMenu(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);
  // The phone menu covers the page, so the page holds still under it (on wide screens it is just the sidebar).
  const phone = !useMedia("(min-width: 768px)");
  // The sidebar's width on wide screens: dragged at its right edge, kept for next time.
  const [sideW, setSideW] = useKept("layout:sidebar", 248);
  // The desktop app's bar can hide the sidebar on wide screens, as Claude's does.
  const [sideHidden, setSideHidden] = useKept("layout:sidebar-hidden", false);
  const hideSide = !!desktop && sideHidden;
  // The sidebar lends the bar its workspace menu and "new task", so both act the same way.
  const actions = useRef<ShellActions>({}).current;
  useScrollLock(menu && phone);
  // A new version on the server: the desktop app reloads by itself, a browser tab offers to.
  const update = useUpdateWatch();
  // Errors nothing else caught go to the owners, in Settings, Feedback (ACC-008).
  useEffect(installErrorReporting, []);
  // The desktop app asks its own questions (pairing this computer) here, in the same dialog as the rest.
  useEffect(() => desktop?.onAsk?.((q) => void confirmAction(q).then((ok) => desktop?.answer?.(q.id, ok))), []);
  const navigate = useNavigate();
  useEffect(() => {
    realtime.navigate = (path) => void navigate({ to: path });
    // Learn whether this browser gets pushes, so desktop notifications do not double up.
    void currentPushSubscription().catch(() => {});
  }, [navigate]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <WorkspaceAvatars>
      <div className="flex min-h-full bg-bg text-ink" style={{ "--sidebar-w": `${sideW}px` } as CSSProperties}>
        <Sidebar
          actions={actions}
          hidden={hideSide}
          open={menu}
          onClose={() => setMenu(false)}
          onOpenPalette={() => {
            setMenu(false);
            setPalette(true);
          }}
        />
        <div className={cx("sticky top-0 z-30 hidden h-[var(--app-h)] w-0 shrink-0", !hideSide && "md:block")}>
          <Splitter side="left" label="Resize the sidebar" value={sideW} onChange={setSideW} min={200} max={360} reset={248} />
        </div>
        {menu && <div className="fixed inset-x-0 bottom-0 top-[var(--bar-h)] z-30 bg-black/40 md:hidden" aria-hidden onClick={() => setMenu(false)} />}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-line bg-surface px-3 md:hidden">
            <button
              type="button"
              aria-label="Open menu"
              aria-expanded={menu}
              aria-controls="main-nav"
              onClick={() => setMenu(true)}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-ink hover:bg-line-soft"
            >
              <MenuIcon />
            </button>
            <Brand height={24} className="flex-1" />
            <button type="button" aria-label="Search or run a command" onClick={() => setPalette(true)} className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-2 hover:bg-line-soft">
              <SearchIcon size={18} />
            </button>
          </header>
          <Outlet />
        </div>
        <CommandPalette open={palette} onClose={() => setPalette(false)} />
        {update.waiting && !desktop ? (
          <div role="status" className="fixed right-4 bottom-4 z-[55] flex items-center gap-3 rounded-xl border border-line bg-raised py-2 pr-2 pl-4 text-[13px] text-ink shadow-lg">
            A new version of Ubyss is ready
            <Button variant="primary" size="sm" onClick={update.reload}>Reload</Button>
          </div>
        ) : null}
        <FeedbackDialog />
        <ConfirmHost />
        <DesktopBar actions={actions} onOpenPalette={() => setPalette(true)} sidebarHidden={hideSide} sidebarWidth={sideW} onToggleSidebar={() => setSideHidden(!sideHidden)} />
      </div>
    </WorkspaceAvatars>
  );
}

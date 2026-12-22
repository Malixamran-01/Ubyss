import { brandName } from "../ui/brand";
import { useQuery } from "@tanstack/react-query";
import { openFeedback } from "../lib/feedback";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { WorkspaceDto } from "@ubyss/contract";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { desktop } from "../lib/desktop";
import { pageName } from "../lib/page-title";
import { cx, MenuButton, MoreButton, type MenuItem } from "../ui";
import { BackIcon, InboxIcon, MenuIcon, PanelRightIcon, PlusIcon, RightIcon, SearchIcon } from "../ui/icons";

/** What the sidebar lends the bar: its menu for a workspace and its "new task" action. */
export interface ShellActions {
  wsMenu?: (w: WorkspaceDto, here?: boolean) => { title: string; items: MenuItem[] };
  newTask?: (workspaceId?: string) => void;
}

const drag = { WebkitAppRegion: "drag" } as CSSProperties;
const noDrag = { WebkitAppRegion: "no-drag" } as CSSProperties;

function BarButton({ label, onClick, disabled, pressed, children }: { label: string; onClick: () => void; disabled?: boolean; pressed?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      style={noDrag}
      className="flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-md px-1.5 text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink disabled:text-line-strong disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}

/** Back and forward as the window's own history allows, read from the Navigation API. */
function useHistoryState() {
  const pathname = useRouterState({ select: (s) => s.location.href });
  const nav = (window as unknown as { navigation?: EventTarget & { canGoBack: boolean; canGoForward: boolean } }).navigation;
  const [state, setState] = useState({ back: false, forward: false });
  useEffect(() => {
    const update = () => setState({ back: !!nav?.canGoBack, forward: !!nav?.canGoForward });
    update();
    nav?.addEventListener("currententrychange", update);
    return () => nav?.removeEventListener("currententrychange", update);
  }, [nav, pathname]);
  return state;
}

/**
 * The desktop app's title bar, drawn by Ubyss in place of the system one, as Claude and Discord do. On the left:
 * the app menu, the sidebar, back and forward, and the page with its "⋯" menu. On the right: search, a new task
 * and the inbox, then the system's window buttons, which sit on top of the bar's right end. Empty space drags
 * the window; a double-click maximizes it. Only drawn in the desktop app.
 */
export function DesktopBar({
  actions,
  onOpenPalette,
  sidebarHidden,
  sidebarWidth,
  onToggleSidebar,
}: {
  /** The sidebar's width: the bar's left buttons sit above it and the page name lines up with the page, as in Claude. */
  sidebarWidth: number;
  actions: ShellActions;
  onOpenPalette: () => void;
  sidebarHidden: boolean;
  onToggleSidebar: () => void;
}) {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const history = useHistoryState();
  const wsId = /^\/workspaces\/([0-9a-f-]{36})/.exec(pathname)?.[1];
  const ws = useQuery({ queryKey: ["workspace", wsId], queryFn: () => api.workspace(wsId!), enabled: !!wsId });
  const counts = useQuery({ queryKey: ["inbox", "counts", ""], queryFn: () => api.inboxCounts() });
  if (!desktop) return null;

  const mac = desktop.platform === "darwin";
  const name = pageName(pathname, ws.data?.name) ?? brandName();
  const waiting = counts.data?.attention ?? 0;
  const menu = ws.data && actions.wsMenu ? actions.wsMenu(ws.data as unknown as WorkspaceDto, true) : null;
  const appMenu: MenuItem[] = [
    { label: "New task", onSelect: () => actions.newTask?.(wsId), hint: "N" },
    { label: "Search or run a command", onSelect: onOpenPalette, hint: "Ctrl K" },
    { label: "Waiting on you", to: "/inbox" },
    { label: "Settings", to: "/settings" },
    { label: "Send feedback", onSelect: openFeedback },
    { label: sidebarHidden ? "Show the sidebar" : "Hide the sidebar", onSelect: onToggleSidebar, divider: true },
    { label: "Reload", onSelect: () => desktop?.reload(), hint: "Ctrl R" },
    { label: "Zoom in", onSelect: () => desktop?.zoom(1) },
    { label: "Zoom out", onSelect: () => desktop?.zoom(-1) },
    { label: "Actual size", onSelect: () => desktop?.zoom(0) },
    { label: "Quit Ubyss", onSelect: () => desktop?.quit(), divider: true },
  ];

  return createPortal(
    <header
      aria-label="Window"
      style={{
        ...drag,
        // Room for the window buttons: Windows and Linux on the right (from the window controls overlay), a Mac's on the left.
        paddingRight: mac ? 8 : "calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 8px)",
      }}
      className={cx(
        "fixed inset-x-0 top-0 z-[45] flex h-[var(--bar-h)] select-none items-center gap-0.5 border-b border-line-soft bg-sunken",
        mac ? "pl-[78px]" : "pl-2",
      )}
    >
      {/* Above the sidebar: the app's own buttons. The page name starts where the page does. */}
      <span
        className="flex shrink-0 items-center gap-0.5 md:w-[var(--bar-side)]"
        style={{ "--bar-side": sidebarHidden ? "auto" : `${sidebarWidth - (mac ? 78 : 8)}px` } as CSSProperties}
      >
      <span style={noDrag} className="flex">
        <MenuButton items={appMenu} label="Ubyss menu" width={240} className="flex h-7 w-7 items-center justify-center rounded-md text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink">
          <MenuIcon size={16} />
        </MenuButton>
      </span>
      <BarButton label={sidebarHidden ? "Show the sidebar" : "Hide the sidebar"} pressed={!sidebarHidden} onClick={onToggleSidebar}>
        <PanelRightIcon size={16} className="-scale-x-100" />
      </BarButton>
      <BarButton label="Back (Alt+Left)" disabled={!history.back} onClick={() => window.history.back()}>
        <BackIcon size={16} />
      </BarButton>
      <BarButton label="Forward (Alt+Right)" disabled={!history.forward} onClick={() => window.history.forward()}>
        <RightIcon size={16} />
      </BarButton>
      </span>
      <span className={cx("flex min-w-0 items-center gap-1", sidebarHidden ? "ml-3" : "ml-3 md:ml-6")}>
        <span className="truncate text-[13px] font-medium text-ink">{name}</span>
        {menu ? (
          <span style={noDrag} className="flex">
            <MoreButton items={menu.items} title={menu.title} label={`Workspace actions for ${menu.title}`} />
          </span>
        ) : null}
      </span>
      <span className="flex-1" />
      <BarButton label="Search or run a command (Ctrl K)" onClick={onOpenPalette}>
        <SearchIcon size={16} />
      </BarButton>
      <BarButton label="New task" onClick={() => actions.newTask?.(wsId)}>
        <PlusIcon size={16} />
      </BarButton>
      <BarButton label={waiting ? `Waiting on you: ${waiting}` : "Waiting on you"} onClick={() => void navigate({ to: "/inbox" })}>
        <InboxIcon size={16} />
        {waiting ? <span className="font-mono text-xs tabular-nums text-muted">{waiting}</span> : null}
      </BarButton>
    </header>,
    document.body,
  );
}

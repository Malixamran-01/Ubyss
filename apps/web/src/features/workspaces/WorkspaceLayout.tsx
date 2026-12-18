import * as Icons from "../../ui/icons";
import { desktop } from "../../lib/desktop";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  Outlet,
  useNavigate,
  useParams,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../../lib/api";
import { useWorkspaceCan } from "../../lib/auth";
import { useDocked, useWindowWidth } from "../../lib/media";
import { useKept } from "../../lib/kept";
import { Splitter } from "../../ui/splitter";
import { cx, Loader, ErrorNote, MenuButton } from "../../ui";
import {
  ActivityIcon,
  GearIcon,
  LibraryIcon,
  TasksIcon,
  TeamIcon,
  WorkflowIcon,
} from "../../ui/icons";
import {
  DeleteWorkspaceDialog,
  RenameWorkspaceDialog,
} from "./WorkspaceDialogs";
import { TaskPanel } from "./tasks/TaskPanel";
import { PaneLauncher, PanelToggles, WorkspaceOverview, type PanelMode } from "./WorkspacePanel";

export function useWorkspace() {
  const { workspaceId } = useParams({ strict: false }) as {
    workspaceId: string;
  };
  const ws = useQuery({
    queryKey: ["workspace", workspaceId],
    queryFn: () => api.workspace(workspaceId),
  });
  return { workspaceId, ws };
}

export function WorkspaceLayout() {
  const { workspaceId, ws } = useWorkspace();
  const tasks = useQuery({
    queryKey: ["tasks", workspaceId],
    queryFn: () => api.tasks(workspaceId),
  });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const canEdit = useWorkspaceCan(ws.data, "workspace:edit");
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const wide = useDocked();
  // The open task's width: dragged at its left edge, kept for next time.
  const [paneW, setPaneW] = useKept("layout:task-pane", 440);
  const windowW = useWindowWidth();
  const navigate = useNavigate();
  // The right-hand column: the overview, the task panel or closed. Opening a task opens the panel.
  const [panel, setPanel] = useKept<PanelMode>("layout:panel", "pane");
  const taskInUrl = pathname.match(/\/tasks\/([^/]+)\/?$/)?.[1] ?? null;
  useEffect(() => {
    if (taskInUrl) setPanel("pane");
  }, [taskInUrl, setPanel]);
  if (ws.isLoading)
    return (
      <p className="px-8 py-6 flex items-center gap-2 text-muted">
        <Loader size={14} />
        Loading…
      </p>
    );
  if (ws.error || !ws.data) {
    return (
      <div className="px-8 py-6">
        <ErrorNote error={ws.error ?? new Error("Workspace not found.")} />
      </div>
    );
  }
  const w = ws.data;
  const done = tasks.data?.filter((t) => t.status === "succeeded").length ?? 0;
  const base = `/workspaces/${w.id}`;
  // Work first: Team and Settings live behind the settings button, and show as a tab only while open.
  const tabs = [
    { to: "", label: "Tasks", count: tasks.data?.length, icon: <TasksIcon /> },
    {
      to: "workflows",
      label: "Workflows",
      count: w.taskTypes.length,
      icon: <WorkflowIcon />,
    },
    { to: "library", label: "Library", count: done, icon: <LibraryIcon /> },
    { to: "activity", label: "Activity", icon: <ActivityIcon /> },
    ...(pathname.startsWith(`${base}/team`)
      ? [{ to: "team", label: "Team", icon: <TeamIcon /> }]
      : []),
    ...(pathname.startsWith(`${base}/settings`)
      ? [{ to: "settings", label: "Settings", icon: <GearIcon /> }]
      : []),
  ] as { to: string; label: string; count?: number; icon: ReactNode }[];
  // In the workflow editor the canvas needs the room: the header shrinks to one row and the page stops scrolling.
  const editing = new RegExp(`^${base}/workflows/[^/]+/?$`).test(pathname);
  // On wide screens a workspace is three columns, like a desk: the app's sidebar, the tab, and a
  // right-hand panel with the open task or the workspace overview, opened and closed from the two
  // buttons at the top right. The columns scroll apart; nothing covers the list. The workflow
  // editor and the full trace need the whole width, so they have no panel.
  const trace = new RegExp(`^${base}/tasks/[^/]+/trace`).test(pathname);
  // Each split column is relative: hidden labels and hover cards are placed inside it, never
  // against the page, so the page itself never grows taller than the window.
  const split = wide && !editing && !trace;
  const openTask = split ? taskInUrl : null;
  const showPanel = split && panel !== "none";
  const togglePanel = (m: Exclude<PanelMode, "none">) => {
    const next = panel === m ? "none" : m;
    setPanel(next);
    // Closing the panel puts the open task away too, so the list shows no stale selection.
    if (next === "none" && openTask) void navigate({ to: base });
  };
  // The list keeps room for its rows: the panel never takes more than half the window.
  const paneMax = Math.max(360, Math.min(800, Math.round(windowW * 0.5)));
  const paneWidth = Math.min(paneMax, Math.max(360, paneW));

  return (
    <div className={split ? "relative flex h-[var(--app-h)] min-h-0 overflow-hidden" : "contents"}>
    <div
      className={
        split
          ? "relative flex min-w-0 flex-1 flex-col overflow-hidden"
          : editing
            ? "flex min-h-[var(--app-h)] flex-col lg:h-[var(--app-h)] lg:min-h-0 lg:overflow-hidden"
            : "flex min-h-[var(--app-h)] flex-col"
      }
    >
      {/* One quiet row, like a window's title bar: the workspace and its menu, the tabs, and the
          buttons for the right-hand panel. It stays at the top while the page or list scrolls. */}
      <header
        className={cx(
          "z-20 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-bg pr-3 pl-4 md:pl-6",
          // Split view: the header sits above the list's own scroll area, so the scrollbar starts below it.
          !editing && !split && "sticky top-14 md:top-0",
        )}
      >
        {/* In the desktop app the name and this menu live in the title bar instead (DesktopBar). */}
        {desktop ? <h1 className="sr-only">{w.name}</h1> : <>
        <h1 className="m-0 max-w-[40%] min-w-0 truncate text-[15px] leading-6 font-medium">
          {w.name}
        </h1>
        <MenuButton
          label="Workspace team, settings and actions"
          title={w.name}
          width={248}
          items={[
            { label: "Team and access", to: `${base}/team` },
            { label: "Settings, rules and triggers", to: `${base}/settings` },
            {
              label: "Copy link",
              onSelect: () => void navigator.clipboard.writeText(`${location.origin}${base}`),
              divider: true,
            },
            ...(canEdit
              ? [
                  { label: "Rename", onSelect: () => setRenaming(true) },
                  { label: "Delete workspace…", onSelect: () => setDeleting(true), danger: true, divider: true },
                ]
              : []),
          ]}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-ink-2 transition-colors hover:bg-raised hover:text-ink"
        >
          <Icons.MoreIcon size={16} />
        </MenuButton>
        <span className="mx-2 h-5 w-px shrink-0 bg-line max-sm:hidden" aria-hidden />
        </>}
        {/* The tabs scroll sideways on narrow screens instead of wrapping. */}
        <nav aria-label="Workspace sections" className="no-scrollbar flex h-full min-w-0 flex-1 gap-5 overflow-x-auto whitespace-nowrap">
          {tabs.map((t) => {
            const on =
              t.to === ""
                ? pathname === base || pathname === `${base}/` || pathname.startsWith(`${base}/tasks`)
                : pathname.startsWith(`${base}/${t.to}`);
            return (
              <Link
                key={t.label}
                to={`${base}${t.to ? `/${t.to}` : ""}`}
                aria-current={on ? "page" : undefined}
                className={cx(
                  "group -mb-px flex h-full items-center gap-2 border-b-2 text-[13px] no-underline transition-colors hover:text-ink",
                  on ? "border-chart text-ink" : "border-transparent text-ink-2",
                )}
              >
                <span className={on ? "text-accent-ink" : "text-muted transition-colors group-hover:text-ink-2"}>{t.icon}</span>
                {t.label}
                {t.count !== undefined ? <span className="font-mono text-xs text-muted">{t.count}</span> : null}
              </Link>
            );
          })}
        </nav>
        {split ? <PanelToggles mode={panel} onToggle={togglePanel} /> : null}
      </header>
      {/* Keep the composer mounted when the workspace crosses the split-view breakpoint. */}
      <div data-page-scroll={split ? "" : undefined}
        className={editing ? "flex min-h-0 flex-1 flex-col" : split
          ? "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
          : "contents"}>
        <Outlet />
      </div>
      <RenameWorkspaceDialog
        ws={renaming ? w : null}
        onClose={() => setRenaming(false)}
      />
      <DeleteWorkspaceDialog
        ws={deleting ? w : null}
        onClose={() => setDeleting(false)}
      />
    </div>
      {showPanel ? (
        <div className="relative w-0 shrink-0">
          <Splitter
            side="right"
            label="Resize the right-hand panel"
            value={paneWidth}
            onChange={setPaneW}
            min={360}
            max={paneMax}
            reset={440}
          />
        </div>
      ) : null}
      {showPanel ? (
        <aside
          aria-label={panel === "overview" ? "Workspace overview" : openTask ? "Open task" : "Task panel"}
          style={{ width: paneWidth }}
          className="dock-in relative flex shrink-0 flex-col overflow-hidden border-l border-line bg-surface"
        >
          {panel === "overview" ? (
            <WorkspaceOverview ws={w} tasks={tasks.data ?? []} />
          ) : openTask ? (
            <TaskPanel key={openTask} taskId={openTask} onClose={() => void navigate({ to: base })} />
          ) : (
            <PaneLauncher ws={w} tasks={tasks.data ?? []} onOverview={() => setPanel("overview")} />
          )}
        </aside>
      ) : null}
    </div>
  );
}

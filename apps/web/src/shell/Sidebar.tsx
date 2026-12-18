import * as Icons from "../ui/icons";
import { openFeedback } from "../lib/feedback";
import type { ShellActions } from "./DesktopBar";
import { forgetKept } from "../lib/kept";
import { WorkspaceAvatar } from "../ui/WorkspaceAvatar";
import { Brand } from "../ui/brand";
import { topics, type WorkspaceDto } from "@ubyss/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { api } from "../lib/api";
import { replaceSession, useCan, useMe } from "../lib/auth";
import { money } from "../lib/format";
import { useConnected, useTopics } from "../lib/realtime";
import { setTheme, useTheme } from "../lib/theme";
import {
  cx,
  HoverCard,
  Meter,
  MenuButton,
  useContextMenu,
  type MenuItem,
} from "../ui";
import {
  CloseIcon,
  GearIcon,
  HomeIcon,
  InboxIcon,
  PlugIcon,
  SearchIcon,
  SpendIcon,
} from "../ui/icons";
import {
  DeleteWorkspaceDialog,
  RenameWorkspaceDialog,
} from "../features/workspaces/WorkspaceDialogs";

const navItem =
  "flex h-8 items-center gap-2.5 rounded-lg px-3 text-sm text-ink-2 no-underline transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-offset-0";
const navActive =
  "!bg-selected !text-ink shadow-[inset_0_0_0_1px_var(--accent-line)]";

function NavLink({
  to,
  children,
  end,
  exact,
  icon,
  ...rest
}: {
  to: string;
  children: ReactNode;
  end?: ReactNode;
  exact?: boolean;
  icon?: ReactNode;
} & Record<string, unknown>) {
  return (
    <Link
      to={to}
      activeOptions={{ exact: exact ?? false }}
      className={cx(navItem, "group")}
      activeProps={{ className: navActive, "aria-current": "page" }}
      {...rest}
    >
      {icon ? (
        <span className="grid w-[22px] shrink-0 place-items-center text-ink-2 transition-colors group-hover:text-ink group-aria-[current=page]:text-accent-ink">
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {end}
    </Link>
  );
}

const MARKS = [
  "var(--series-1)",
  "var(--series-3)",
  "var(--series-2)",
  "var(--series-4)",
  "var(--series-5)",
  "var(--series-6)",
];
/** Stable chart series colour for workspace spending. */
export function markFor(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return MARKS[h % MARKS.length]!;
}

const COLLAPSE_KEY = "ubyss.nav.workspaces.closed";

function WorkspaceCard({ ws }: { ws: WorkspaceDto }) {
  return (
    <div className="flex flex-col gap-3">
      <span className="font-medium text-ink">{ws.name}</span>
      <div className="flex flex-col gap-2">
        <div className="flex justify-between gap-3">
          <span className="whitespace-nowrap">This month</span>
          <span className="font-mono whitespace-nowrap text-muted">
            <span className="text-ink">{money(ws.monthSpendUsd)}</span> of{" "}
            {money(ws.budgetMonthUsd)}
          </span>
        </div>
        <Meter used={ws.monthSpendUsd} of={ws.budgetMonthUsd} />
        <span className="text-xs text-muted">Resets on the 1st</span>
      </div>
      <div className="flex flex-col gap-1 border-t border-line-soft pt-3">
        <span className={ws.waitingTasks ? "text-warn-ink" : undefined}>
          {ws.waitingTasks
            ? `${ws.waitingTasks} waiting for review`
            : "Nothing waiting for review"}
        </span>
        <span>
          {ws.runningTasks
            ? `${ws.runningTasks} running now`
            : "Nothing running"}
        </span>
      </div>
    </div>
  );
}

function SpendCard({ workspaces }: { workspaces: WorkspaceDto[] }) {
  const spent = workspaces.reduce((n, w) => n + w.monthSpendUsd, 0);
  const budget = workspaces.reduce((n, w) => n + w.budgetMonthUsd, 0);
  const top = [...workspaces]
    .sort((a, b) => b.monthSpendUsd - a.monthSpendUsd)
    .slice(0, 5);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-baseline justify-between">
        <span className="font-medium text-ink">Spend this month</span>
        <span className="text-xs text-muted">Resets on the 1st</span>
      </div>
      {top.map((w) => (
        <div key={w.id} className="flex flex-col gap-1.5">
          <div className="flex justify-between gap-3">
            <span className="truncate text-ink">{w.name}</span>
            <span className="shrink-0 font-mono text-muted">
              <span className="text-ink">{money(w.monthSpendUsd)}</span> of{" "}
              {money(w.budgetMonthUsd)}
            </span>
          </div>
          <Meter used={w.monthSpendUsd} of={w.budgetMonthUsd} />
        </div>
      ))}
      <span className="text-xs text-muted">
        All workspaces: <span className="font-mono">{money(spent)}</span> of{" "}
        <span className="font-mono">{money(budget)}</span>
      </span>
    </div>
  );
}

/** A ring that fills with the month's spend against all budgets, like a usage gauge. */
function SpendRing({ spent, budget }: { spent: number; budget: number }) {
  const pct = budget > 0 ? Math.min(1, spent / budget) : 0;
  const c = 2 * Math.PI * 14;
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 36 36"
      aria-hidden
      className="shrink-0"
    >
      <circle
        cx="18"
        cy="18"
        r="14"
        fill="none"
        stroke="var(--line-strong)"
        strokeWidth="4"
      />
      <circle
        cx="18"
        cy="18"
        r="14"
        fill="none"
        stroke={pct >= 0.8 ? "var(--warn-strong)" : "var(--chart)"}
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={`${Math.max(pct * c, 2)} ${c}`}
        transform="rotate(-90 18 18)"
      />
    </svg>
  );
}

/** Fixed on wide screens; a drawer below 768px, opened from the top bar. */
export function Sidebar({
  onOpenPalette,
  open = false,
  onClose,
  actions,
  hidden = false,
}: {
  onOpenPalette: () => void;
  open?: boolean;
  onClose?: () => void;
  /** Filled with this sidebar's workspace menu and "new task", for the desktop app's bar. */
  actions?: ShellActions;
  /** Hidden on wide screens from the desktop app's bar; still there on a phone and for its dialogs. */
  hidden?: boolean;
}) {
  const navigate = useNavigate();
  const me = useMe();
  const qc = useQueryClient();
  const canCreate = useCan("workspace:edit");
  const signOut = useMutation({
    mutationFn: api.signOut,
    onSuccess: () => {
      forgetKept(me.user.id);
      replaceSession(qc, null);
    },
  });
  const workspaces = useQuery({
    queryKey: ["workspaces"],
    queryFn: api.workspaces,
  });
  const counts = useQuery({ queryKey: ["inbox", "counts", ""], queryFn: () => api.inboxCounts() });
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const connected = useConnected();
  const theme = useTheme();
  const [closed, setClosed] = useState(
    () => localStorage.getItem(COLLAPSE_KEY) === "1",
  );
  const [renaming, setRenaming] = useState<WorkspaceDto | null>(null);
  const [deleting, setDeleting] = useState<WorkspaceDto | null>(null);

  // Listen to every workspace so Home, the sidebar and lists stay live.
  useTopics([
    topics.inbox(me.user.id),
    ...(workspaces.data?.map((w) => topics.workspaceRuns(w.id)) ?? []),
  ]);

  // Open asks and unread problems, counted on the server so it stays right however long the inbox gets.
  const needsYou = counts.data?.attention ?? 0;
  const list = workspaces.data ?? [];
  const spent = list.reduce((n, w) => n + w.monthSpendUsd, 0);
  const budget = list.reduce((n, w) => n + w.budgetMonthUsd, 0);
  const currentWs = /^\/workspaces\/([0-9a-f-]{36})/.exec(pathname)?.[1];

  const newTask = (target = currentWs ?? list[0]?.id) => {
    void navigate({
      to: target ? `/workspaces/${target}` : "/workspaces/new",
      ...(target ? { hash: "new-task" } : {}),
    });
    setTimeout(() => document.getElementById("brief-main")?.focus(), 80);
  };

  // On the workspace's own page (the desktop bar's menu) Open and Workflows are already in view, so they go.
  const wsMenu = (w: WorkspaceDto, here = false): { title: string; items: MenuItem[] } => ({
    title: w.name,
    items: [
      ...(here
        ? []
        : [
            { label: "Open", to: `/workspaces/${w.id}`, hint: "Enter" },
            { label: "New task here", onSelect: () => newTask(w.id), hint: "N" },
            { label: "Workflows", to: `/workspaces/${w.id}/workflows` },
          ]),
      {
        label: "Team and access",
        to: `/workspaces/${w.id}/team`,
        divider: !here,
      },
      {
        label: "Settings, rules and triggers",
        to: `/workspaces/${w.id}/settings`,
      },
      {
        label: "Copy link",
        onSelect: () =>
          void navigator.clipboard.writeText(
            `${location.origin}/workspaces/${w.id}`,
          ),
      },
      ...(canCreate
        ? [
            { label: "Rename", onSelect: () => setRenaming(w), divider: true },
            {
              label: "Delete workspace…",
              onSelect: () => setDeleting(w),
              danger: true,
            },
          ]
        : []),
    ],
  });
  const ctx = useContextMenu((w: WorkspaceDto) => wsMenu(w));
  if (actions) {
    actions.wsMenu = wsMenu;
    actions.newTask = newTask;
  }

  const toggle = () => {
    setClosed((c) => {
      localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1");
      return !c;
    });
  };

  return (
    <aside
      id="main-nav"
      data-scroll-lock-allow={open ? "" : undefined}
      aria-label="Main navigation"
      className={cx(
        "flex h-[var(--app-h)] w-[248px] md:w-[var(--sidebar-w,248px)] shrink-0 flex-col overflow-hidden border-r border-line bg-sunken px-3 py-4",
        "fixed bottom-0 top-[var(--bar-h)] left-0 z-40 transition-transform md:sticky md:top-0 md:translate-x-0",
        open
          ? "translate-x-0 shadow-xl"
          : "invisible -translate-x-full md:visible",
        hidden && "md:hidden",
      )}
    >
      <div className="mb-4 flex h-10 items-center gap-2 px-2">
        <Link
          to="/"
          className="flex min-w-0 flex-1 items-center gap-2 text-ink no-underline hover:text-ink"
        >
          <Brand height={26} />
          <span className="ml-auto truncate text-xs text-muted">
            {me.org.name}
          </span>
        </Link>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-ink-2 hover:bg-raised md:hidden"
          >
            <CloseIcon size={14} />
          </button>
        )}
      </div>

      <button
        type="button"
        onClick={onOpenPalette}
        className="flex h-9 items-center gap-2 rounded-lg border border-line bg-surface pr-2 pl-3 text-[13px] text-muted transition-colors hover:border-line-strong"
      >
        <SearchIcon />
        <span className="min-w-0 flex-1 truncate text-left">Search</span>
        <kbd className="shrink-0 rounded border border-b-2 border-line-strong px-1 font-mono text-[11px] text-ink-2">
          {navigator.platform.startsWith("Mac") ? "⌘ K" : "Ctrl K"}
        </kbd>
      </button>

      <button
        type="button"
        onClick={() => newTask()}
        className="press mt-2 mb-6 flex h-9 items-center justify-center gap-2 rounded-lg bg-accent text-sm font-medium text-on-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] transition-[background-color,transform] hover:bg-accent-fill-hover"
      >
        <Icons.PlusIcon size={16} />
        New task
      </button>

      <div className="flex flex-col gap-0.5">
        <NavLink to="/" exact icon={<HomeIcon />}>
          Home
        </NavLink>
        <NavLink
          to="/inbox"
          icon={<InboxIcon />}
          end={
            needsYou > 0 ? (
              <span className="font-mono text-xs text-warn-ink">
                {needsYou}
              </span>
            ) : null
          }
        >
          Waiting on you
        </NavLink>
      </div>

      {/* Only the workspaces scroll: the brand, search and New task stay at the top, and the
          settings and account at the foot, however many workspaces there are. */}
      <div className="-mx-3 mt-6 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4">
        <div className="mb-2 flex items-center gap-1 pr-1">
          <button
            type="button"
            onClick={toggle}
            aria-expanded={!closed}
            aria-controls="nav-workspaces"
            className="flex h-7 flex-1 items-center gap-2 rounded-lg px-3 text-[13px] text-muted transition-colors hover:text-ink"
          >
            <span className="flex-1 text-left">Workspaces</span>
            <Icons.DownIcon size={14} className={cx("transition-transform", closed && "-rotate-90")} />
          </button>
          {canCreate ? (
            <Link
              to="/workspaces/new"
              aria-label="Create a workspace"
              className="flex h-7 w-7 items-center justify-center rounded-lg text-muted no-underline transition-colors hover:bg-raised hover:text-ink"
            >
              <Icons.PlusIcon size={14} />
            </Link>
          ) : null}
        </div>
        {!closed ? (
          <div id="nav-workspaces" className="flex flex-col gap-0.5">
            {list.map((w) => (
              <HoverCard
                key={w.id}
                side="right"
                width={264}
                card={<WorkspaceCard ws={w} />}
                className="block"
              >
                <NavLink
                  to={`/workspaces/${w.id}`}
                  {...ctx.bind(w)}
                  icon={<WorkspaceAvatar id={w.id} value={w.avatar} size={22} />}
                  end={
                    w.waitingTasks > 0 ? (
                      <span className="font-mono text-xs text-warn-ink">
                        {w.waitingTasks}
                      </span>
                    ) : null
                  }
                >
                  {w.name}
                </NavLink>
              </HoverCard>
            ))}
            {list.length === 0 && !workspaces.isLoading ? (
              <p className="m-0 px-3 text-[13px] text-muted">
                No workspaces yet
              </p>
            ) : null}
          </div>
        ) : null}
        {ctx.menu}
      </div>

      <div className="flex flex-col gap-0.5">
        <NavLink to="/connections" icon={<PlugIcon />}>
          Connections
        </NavLink>
        <HoverCard
          side="right"
          width={320}
          card={<SpendCard workspaces={list} />}
          className="block"
        >
          <NavLink
            to="/insights"
            icon={<SpendIcon />}
            end={<SpendRing spent={spent} budget={budget} />}
          >
            Spend and activity
          </NavLink>
        </HoverCard>
        <NavLink to="/settings" icon={<GearIcon />}>
          Settings
        </NavLink>
      </div>

      <div className="mt-4 flex items-center gap-3 border-t border-line px-2 pt-3">
        <span
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-line bg-raised font-mono text-xs text-ink-2"
          aria-hidden
        >
          {me.user.name
            .split(/\s+/)
            .map((p) => p[0])
            .join("")
            .slice(0, 2)
            .toUpperCase()}
        </span>
        <span className="flex min-w-0 flex-1 flex-col leading-4">
          <span className="truncate text-[13px] text-ink">{me.user.name}</span>
          <span
            className="flex items-center gap-1.5 text-xs text-muted"
            title={connected ? "Live updates connected" : "Reconnecting"}
          >
            <span
              className={cx(
                "h-1.5 w-1.5 shrink-0 rounded-full",
                connected ? "bg-good" : "bg-warn-strong",
              )}
              aria-hidden
            />
            <span className="truncate capitalize">{me.role}</span>
          </span>
        </span>
        <MenuButton
          label="Account and theme"
          width={232}
          title={me.user.email}
          items={[
            { label: "Your settings", to: "/settings" },
            { label: "Send feedback", onSelect: openFeedback },
            {
              label: "Dark theme",
              checked: theme === "dark",
              onSelect: () => setTheme("dark"),
              divider: true,
            },
            {
              label: "Light theme",
              checked: theme === "light",
              onSelect: () => setTheme("light"),
            },
            {
              label: "Match the system",
              checked: theme === "system",
              onSelect: () => setTheme("system"),
            },
            {
              label: "Sign out",
              onSelect: () => signOut.mutate(),
              divider: true,
            },
          ]}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-raised hover:text-ink"
        >
          <Icons.DownIcon size={16} />
        </MenuButton>
      </div>
      <RenameWorkspaceDialog ws={renaming} onClose={() => setRenaming(null)} />
      <DeleteWorkspaceDialog ws={deleting} onClose={() => setDeleting(null)} />
    </aside>
  );
}

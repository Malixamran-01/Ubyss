import * as Icons from "../ui/icons";
import { openFeedback } from "../lib/feedback";
import type { ShellActions } from "./DesktopBar";
import { forgetKept } from "../lib/kept";
import { WorkspaceAvatar } from "../ui/WorkspaceAvatar";
import { GroupDialog, sections, useWorkspaceLayout } from "./WorkspaceLayoutPrefs";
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
  PopoverButton,
  useContextMenu,
  type MenuItem,
} from "../ui";
import {
  CloseIcon,
  HomeIcon,
  InboxIcon,
  PlugIcon,
  SearchIcon,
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
        <Link to="/insights" className="inline-flex items-center gap-1 text-xs text-accent-ink hover:underline">
          See all <Icons.RightIcon size={14} />
        </Link>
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
        Resets on the 1st · <span className="font-mono">{money(spent)}</span> of{" "}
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
      width="20"
      height="20"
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
        strokeLinecap={pct ? "round" : "butt"}
        strokeDasharray={`${pct * c} ${c}`}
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
  const store = useWorkspaceLayout(me.user.id, me.org.id);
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
  const directory = sections(store.layout, list);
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
      { label: store.layout.pins.includes(w.id) ? "Unpin workspace" : "Pin workspace", onSelect: () => store.pin(w.id), divider: !here },
      { label: "Move to group…", onSelect: () => store.edit({kind:"move", workspace:w.id}) },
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

  const section = (id:string, title:string, rows:WorkspaceDto[], group?:typeof directory.groups[number]) => {
    const closed = store.layout.closed.includes(id);
    const action = "grid size-7 shrink-0 place-items-center rounded-lg text-muted hover:bg-raised hover:text-ink";
    return <section key={id} aria-label={title} className="mb-3">
      <div className="mb-1 flex items-center gap-1 pr-1">
        <button type="button" title={title} onClick={()=>store.toggle(id)} aria-expanded={!closed} aria-controls={"nav-"+id}
          className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-[13px] text-muted hover:text-ink">
          <Icons.DownIcon size={14} className={cx("shrink-0 transition-transform", closed && "-rotate-90")}/>
          <span className="truncate">{title}</span>
          {closed && <span className="font-mono text-xs">{rows.length}</span>}
        </button>
        {group && <MenuButton label={"Manage "+title} className={action} items={[
          { label:"Edit group…", onSelect:()=>store.edit({kind:"edit",group}) },
          { label:"Remove group…", danger:true, divider:true, onSelect:()=>store.edit({kind:"remove",group}) },
        ]}><Icons.MoreIcon size={16}/></MenuButton>}
        {id==="other" && <>
          <button type="button" aria-label="New group" title="New group" className={action} onClick={()=>store.edit({kind:"create"})}>
            <Icons.FolderIcon size={16}/>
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

        </>}
      </div>
      <div id={"nav-"+id} className={closed?"hidden":"flex flex-col gap-0.5"}>
        {rows.map(w=><div className="group/entry relative" key={w.id}>
          <HoverCard side="right" width={264} card={<WorkspaceCard ws={w}/>} className="block">
            <NavLink to={"/workspaces/"+w.id} {...ctx.bind(w)}
              icon={<WorkspaceAvatar id={w.id} value={w.avatar} size={22}/>}
              end={<span className="min-w-4 shrink-0 text-right font-mono text-xs text-warn-ink group-hover/entry:opacity-0 group-focus-within/entry:opacity-0 pointer-coarse:mr-6">
                {w.waitingTasks>0?w.waitingTasks:null}
              </span>}>
              {w.name}
            </NavLink>
          </HoverCard>
          <MenuButton label={"Options for "+w.name} {...wsMenu(w)}
            className="absolute top-0 right-1 grid size-8 place-items-center rounded-lg text-ink-2 opacity-0 hover:bg-raised hover:text-ink group-hover/entry:opacity-100 group-focus-within/entry:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100">
            <Icons.MoreIcon size={16}/>
          </MenuButton>
        </div>)}
        {group && !rows.length && <button type="button" className="px-3 py-1 text-left text-xs text-muted hover:text-ink"
          onClick={()=>store.edit({kind:"edit",group})}>{group.members.some(id=>directory.pinned.some(w=>w.id===id))?"Members are pinned":"Add workspaces"}</button>}
        {id==="other" && !list.length && !workspaces.isLoading && <p className="m-0 px-3 text-[13px] text-muted">No workspaces yet</p>}
      </div>
    </section>;
  };

  return (
    <aside
      id="main-nav"
      data-scroll-lock-allow={open ? "" : undefined}
      aria-label="Main navigation"
      className={cx(
        "flex h-[var(--app-h)] w-[248px] md:w-[var(--sidebar-w,248px)] shrink-0 flex-col overflow-hidden border-r border-line bg-sunken px-3 pt-4 pb-[env(safe-area-inset-bottom)]",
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

      <div className="@container mb-4 flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={onOpenPalette}
          aria-keyshortcuts="Control+K Meta+K"
          className="flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-2 text-[13px] text-muted transition-colors hover:border-line-strong"
        >
          <SearchIcon />
          <span className="min-w-0 flex-1 truncate text-left">Search</span>
          <kbd aria-hidden className="hidden @[196px]:block shrink-0 rounded border border-b-2 border-line-strong px-1 font-mono text-[11px] text-ink-2">
            {navigator.platform.startsWith("Mac") ? "⌘ K" : "Ctrl K"}
          </kbd>
        </button>

        <button
          type="button"
          onClick={() => newTask()}
          aria-label="New task"
          title="New task"
          className="press grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-on-accent shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] transition-[background-color,transform] hover:bg-accent-fill-hover"
        >
          <Icons.PlusIcon size={18} />
        </button>
      </div>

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
        <NavLink to="/connections" icon={<PlugIcon />}>
          Connections
        </NavLink>
      </div>

      {/* Only the workspaces scroll: the brand, search and New task stay at the top, and the
          settings and account at the foot, however many workspaces there are. */}
      <div className="-mx-3 mt-3 min-h-0 flex-1 overflow-y-auto overscroll-contain px-3">
        <div className="border-t border-line pt-2">
          {directory.pinned.length>0 && section("pins","Pinned",directory.pinned)}
          {directory.groups.map(g=>section(g.id,g.name,g.rows,g))}
          {section("other","Workspaces",directory.other)}
        </div>
        {ctx.menu}
      </div>

      <div className="mt-3 flex shrink-0 items-center gap-1 border-t border-line py-2">
        <MenuButton
          width={232}
          title={me.user.email}
          items={[
            { label: "Settings", to: "/settings" },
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
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-muted transition-colors hover:bg-raised aria-expanded:bg-raised"
        >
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
          <span className="sr-only">, account and theme</span>
          <Icons.DownIcon size={16} className="shrink-0" />
        </MenuButton>
        <PopoverButton
          label="Spend and activity"
          hover
          width={336}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg hover:bg-raised aria-expanded:bg-raised"
          card={<SpendCard workspaces={list} />}
        >
          <SpendRing spent={spent} budget={budget} />
        </PopoverButton>
      </div>
      {store.editing && <GroupDialog key={me.org.id+me.user.id} edit={store.editing} store={store} list={list}/>}
      <RenameWorkspaceDialog ws={renaming} onClose={() => setRenaming(null)} />
      <DeleteWorkspaceDialog ws={deleting} onClose={() => setDeleting(null)} />
    </aside>
  );
}

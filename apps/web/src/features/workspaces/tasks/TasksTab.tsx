import * as Icons from "../../../ui/icons";
import type { RunSummaryDto } from "@ubyss/contract";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { api, cursorOf, TASK_PAGE } from "../../../lib/api";
import { useMe, useWorkspaceCan } from "../../../lib/auth";
import { isMine, waitingLabel } from "../../../lib/waiting";
import { ago, byDay, clock, money, stepLabel, type DayBucket } from "../../../lib/format";
import {
  Button,
  cx,
  Drawer,
  Loader,
  Empty,
  HoverCard,
  Meter,
  MoreButton,
  railOf,
  StatusPill,
  StepRail,
  useContextMenu,
  type MenuItem,
} from "../../../ui";
import { useWorkspace } from "../WorkspaceLayout";
import { NewTaskCard } from "./NewTaskCard";
import { ScheduleDialog } from "./ScheduleDialog";
import { TaskPanel } from "./TaskPanel";
import { TaskInline } from "./TaskInline";
import { ChevronIcon } from "../../../ui/icons";
import { useDocked } from "../../../lib/media";

type Group = {
  key: string;
  title: string;
  note?: string;
  match: (t: RunSummaryDto, meId: string) => boolean;
};
const GROUPS: Group[] = [
  {
    key: "waiting",
    title: "Waiting on you",
    note: "Oldest first",
    match: (t, me) => t.status === "waiting" && isMine(t, me),
  },
  {
    // Approvals go to whoever started the task, so these wait on a teammate.
    key: "others",
    title: "Waiting on others",
    note: "Oldest first",
    match: (t, me) => t.status === "waiting" && !isMine(t, me),
  },
  {
    key: "running",
    title: "Running",
    match: (t) => t.status === "running" || t.status === "queued",
  },
  {
    key: "stopped",
    title: "Stopped",
    match: (t) => t.status === "failed" || t.status === "cancelled",
  },
  {
    key: "done",
    title: "Finished",
    note: "Saved to the Library",
    match: (t) => t.status === "succeeded",
  },
];
const CLOSED_KEY = "ubyss.tasks.closedGroups";
/** Finished and stopped tasks split by day; the recent days start open, older months folded. */
const SETTLED_GROUPS = new Set(["stopped", "done"]);
const RECENT = new Set(["today", "yesterday", "week"]);

function DayHeader({ bucket, count, open, onToggle }: { bucket: DayBucket; count: number; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="flex items-center gap-2 self-start rounded-md px-1 text-left text-[13px] text-muted transition-colors hover:text-ink-2"
    >
      <ChevronIcon open={open} />
      <span>{bucket.label}</span>
      <span className="font-mono text-xs">{count}</span>
    </button>
  );
}

function subline(t: RunSummaryDto, meId: string): { text: string; bad?: boolean } {
  if (t.status === "failed") {
    // "Report failed: …" names the step; the whole error is one click away in the expanded card.
    const at = t.error?.match(/^(.{1,60}?) failed:/)?.[1];
    return { text: at ? `Failed at ${at}` : "Failed", bad: true };
  }
  if (t.status === "cancelled")
    return { text: `${t.taskTypeName} · cancelled` };
  if (t.status === "succeeded")
    return { text: `${t.taskTypeName} · finished ${ago(t.finishedAt)}` };
  const at = Math.min(t.stepsDone + 1, t.stepsTotal);
  const now = t.currentStep ? stepLabel(t.currentStep) : null;
  if (t.status === "queued" && t.held)
    return { text: `Waiting for a place · ${t.held.by === "organisation" ? "organisation" : "task type"} limit` };
  if (t.status === "waiting")
    return { text: `${now ?? "Review"}${isMine(t, meId) ? "" : ` · ${t.createdBy!.name}`} · since ${clock(t.createdAt)}` };
  return { text: `${now ? `${now} · ` : ""}step ${at} of ${t.stepsTotal}` };
}

const fullDate = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        dateStyle: "full",
        timeStyle: "short",
      })
    : "";

function RailCard({ t }: { t: RunSummaryDto }) {
  const where =
    t.status === "succeeded"
      ? "All steps finished"
      : t.status === "failed"
        ? `Stopped at step ${Math.min(t.stepsDone + 1, t.stepsTotal)}`
        : t.status === "cancelled"
          ? "Cancelled"
          : t.held
            ? `Waiting for a place under the ${t.held.by === "organisation" ? "organisation's" : "task type's"} limit`
            : `${t.status === "waiting" ? "Waiting at" : "On"} step ${Math.min(t.stepsDone + 1, t.stepsTotal)}${t.currentStep ? `: ${stepLabel(t.currentStep)}` : ""}`;
  return (
    <div className="flex flex-col gap-3">
      <StepRail segs={railOf(t)} max={16} />
      <span className="text-ink">{where}</span>
      <span>
        {t.stepsDone} of {t.stepsTotal} steps done · started {ago(t.createdAt)}
      </span>
    </div>
  );
}

function CostCard({ t }: { t: RunSummaryDto }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-between">
        <span className="text-ink">Cost so far</span>
        <span className="font-mono text-ink">{money(t.costUsd)}</span>
      </div>
      <Meter used={t.costUsd} of={t.budgetUsd} />
      <span>
        Limit for this task{" "}
        <span className="font-mono">{money(t.budgetUsd)}</span>. It stops and
        asks before going over
      </span>
    </div>
  );
}

export function TasksTab() {
  const { workspaceId, ws } = useWorkspace();
  const { taskId } = useParams({ strict: false }) as { taskId?: string };
  const navigate = useNavigate();
  const qc = useQueryClient();
  const canRun = useWorkspaceCan(ws.data, "task:run");
  const canEdit = useWorkspaceCan(ws.data, "workspace:edit");
  const canDecide = useWorkspaceCan(ws.data, "approval:decide");
  const me = useMe();
  // Tasks opened in place in the list; each shows its steps and what needs you.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const flip = (id: string, open?: boolean) =>
    setExpanded((cur) => {
      const next = new Set(cur);
      if (open ?? !next.has(id)) next.add(id);
      else next.delete(id);
      return next;
    });
  const docked = useDocked();
  const tasks = useQuery({
    queryKey: ["tasks", workspaceId],
    queryFn: () => api.tasks(workspaceId),
  });
  // The first read holds every task in progress and the newest finished ones; older ones load on request.
  const settledFirst = (tasks.data ?? []).filter((t) => ["succeeded", "failed", "cancelled"].includes(t.status));
  const tail = settledFirst[settledFirst.length - 1];
  const [wantOlder, setWantOlder] = useState(false);
  const older = useInfiniteQuery({
    queryKey: ["tasks", workspaceId, "older", tail ? cursorOf(tail) : ""],
    queryFn: ({ pageParam }) => api.olderTasks(workspaceId, pageParam),
    initialPageParam: tail ? cursorOf(tail) : "",
    getNextPageParam: (last) => (last.length < TASK_PAGE ? undefined : cursorOf(last[last.length - 1]!)),
    enabled: wantOlder && !!tail,
  });
  const mayHaveOlder = settledFirst.length >= TASK_PAGE && (!older.data || older.hasNextPage);
  const [openDays, setOpenDays] = useState<Record<string, boolean>>({});
  const [closed, setClosed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "{}") as Record<
        string,
        boolean
      >;
    } catch {
      return {};
    }
  });
  const [scheduling, setScheduling] = useState<RunSummaryDto | null>(null);
  const cancel = useMutation({
    mutationFn: (id: string) => api.cancelTask(id),
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ["tasks", workspaceId] }),
  });
  const resume = useMutation({
    mutationFn: (t: RunSummaryDto) => api.resumeTask(t.id),
    onSuccess: (run) => {
      void qc.invalidateQueries({ queryKey: ["tasks", workspaceId] });
      void navigate({ to: `/workspaces/${workspaceId}/tasks/${run.id}` });
    },
  });
  const again = useMutation({
    mutationFn: async (t: RunSummaryDto) => {
      const full = await api.task(t.id);
      return api.startTask(workspaceId, t.taskTypeId, full.brief);
    },
    onSuccess: (run) => {
      void qc.invalidateQueries({ queryKey: ["tasks", workspaceId] });
      void navigate({ to: `/workspaces/${workspaceId}/tasks/${run.id}` });
    },
  });

  const open = (id: string) =>
    void navigate({ to: `/workspaces/${workspaceId}/tasks/${id}` });
  const menuFor = (t: RunSummaryDto): { title: string; items: MenuItem[] } => {
    const active =
      t.status === "running" || t.status === "queued" || t.status === "waiting";
    return {
      title: t.title,
      items: [
        { label: "Quick view", onSelect: () => open(t.id), hint: "Enter" },
        {
          label: "Open the full trace",
          to: `/workspaces/${workspaceId}/tasks/${t.id}/trace`,
        },
        ...(canEdit && ws.data?.taskTypes.some((x) => x.id === t.taskTypeId)
          ? [{ label: "Debug in editor", onSelect: () => void navigate({ to: `/workspaces/${workspaceId}/workflows/${ws.data!.taskTypes.find((x) => x.id === t.taskTypeId)!.key}`, search: { run: t.id } }) }]
          : []),
        ...(canRun && (t.status === "failed" || t.status === "cancelled")
          ? [{ label: "Resume where it stopped", onSelect: () => resume.mutate(t), divider: true }]
          : []),
        ...(canRun
          ? [
              {
                label: "Run again with the same brief",
                onSelect: () => again.mutate(t),
                divider: true,
              },
              {
                label: "Repeat on a schedule…",
                onSelect: () => setScheduling(t),
              },
            ]
          : []),
        {
          label: "Copy link",
          onSelect: () =>
            void navigator.clipboard.writeText(
              `${location.origin}/workspaces/${workspaceId}/tasks/${t.id}`,
            ),
          divider: true,
        },
        ...(active && canRun
          ? [
              {
                label: "Cancel task",
                onSelect: () => cancel.mutate(t.id),
                danger: true,
              },
            ]
          : []),
      ],
    };
  };
  const ctx = useContextMenu(menuFor);

  if (!ws.data) return null;
  // A task already in the first read wins over its copy in an older page.
  const known = new Set((tasks.data ?? []).map((t) => t.id));
  const all = [...(tasks.data ?? []), ...(older.data?.pages.flat() ?? []).filter((t) => !known.has(t.id) && !!known.add(t.id))];
  const toggle = (key: string) =>
    setClosed((c) => {
      const next = { ...c, [key]: !c[key] };
      localStorage.setItem(CLOSED_KEY, JSON.stringify(next));
      return next;
    });

  const renderRow = (t: RunSummaryDto) => {
    const sub = subline(t, me.user.id);
    const selected = t.id === taskId;
    const isOpen = expanded.has(t.id);
    const m = menuFor(t);
    return (
      <li
        key={t.id}
        {...ctx.bind(t)}
        className={cx(
          "overflow-hidden rounded-xl border bg-surface transition-colors",
          selected ? "border-accent-line" : "border-line",
        )}
      >
      <div
        className={cx(
          "grid min-h-[60px] grid-cols-[16px_minmax(0,1fr)_auto_72px_96px] items-center gap-4 px-4 transition-colors hover:bg-surface-2 @max-xl:grid-cols-[16px_minmax(0,1fr)_auto]",
          selected && !isOpen && "!bg-selected",
        )}
      >
        <StatusPill status={t.status} iconOnly label={t.status === "waiting" ? waitingLabel(t, me.user.id) : undefined} />
        <button
          type="button"
          onClick={() => flip(t.id)}
          aria-expanded={isOpen}
          aria-controls={`task-steps-${t.id}`}
          className="flex min-w-0 flex-col items-start gap-0.5 py-3 text-left text-ink"
        >
          <span className="flex w-full min-w-0 items-center gap-1.5">
            <span className="truncate">{t.title}</span>
            <span className="shrink-0 text-muted">
              <ChevronIcon open={isOpen} />
            </span>
          </span>
          <span
            className={cx(
              "truncate text-[13px]",
              "text-muted",
            )}
          >
            {sub.bad ? <span className="text-ink-2">{t.taskTypeName} · </span> : null}
            {sub.text}
          </span>
        </button>
        <HoverCard
          card={<RailCard t={t} />}
          width={280}
          focusable
          className="@max-xl:hidden"
        >
          <span className="block py-2">
            <StepRail segs={railOf(t)} />
          </span>
        </HoverCard>
        <HoverCard
          card={<CostCard t={t} />}
          width={260}
          align="end"
          focusable
          className="text-right @max-xl:hidden"
        >
          <span className="font-mono text-xs text-ink-2">
            {money(t.costUsd)}
          </span>
        </HoverCard>
        <span className="flex items-center justify-end gap-1">
          {t.status === "waiting" && !isOpen ? (
            <button
              type="button"
              onClick={() => flip(t.id, true)}
              className="press flex h-8 items-center rounded-lg border border-line bg-raised px-3 @max-xl:hidden text-[13px] text-ink transition-[background-color,border-color,transform] hover:border-line-strong hover:bg-raised-2 hover:text-ink"
            >
              Review
            </button>
          ) : (
            <span
              className="font-mono text-xs text-muted @max-xl:hidden"
              title={fullDate(t.createdAt)}
            >
              {clock(t.createdAt)}
            </span>
          )}
          <MoreButton
            items={m.items}
            title={m.title}
            label={`More for ${t.title}`}
          />
        </span>
      </div>
      {isOpen ? (
        <div id={`task-steps-${t.id}`}>
          <TaskInline taskId={t.id} canDecide={canDecide} canRun={canRun} />
        </div>
      ) : null}
      </li>
    );
  };

  return (
    <main className="@container mx-auto flex w-full max-w-[880px] flex-1 flex-col gap-8 px-4 pt-6 md:px-8">


      {GROUPS.map((g) => {
        const rows = all.filter((t) => g.match(t, me.user.id));
        if (!rows.length) return null;
        if (g.key === "waiting" || g.key === "others")
          rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const isClosed = !!closed[g.key];
        const settledGroup = SETTLED_GROUPS.has(g.key);
        return (
          <section
            key={g.key}
            aria-labelledby={`grp-${g.key}`}
            className="flex flex-col gap-2"
          >
            <button
              type="button"
              onClick={() => toggle(g.key)}
              aria-expanded={!isClosed}
              className="flex items-baseline gap-2 rounded-md px-1 text-left text-ink transition-colors hover:text-ink"
            >
              <h2 id={`grp-${g.key}`} className="m-0 text-sm font-medium">
                {g.title}
              </h2>
              <span className="font-mono text-xs text-muted">
                {rows.length}
              </span>
              <Icons.DownIcon size={14} />
              <span className="flex-1" />
              {g.note && !isClosed ? (
                <span className="text-[13px] text-muted">{g.note}</span>
              ) : null}
            </button>
            {!isClosed && !settledGroup ? (
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {rows.map(renderRow)}
              </ul>
            ) : null}
            {!isClosed && settledGroup
              ? byDay(rows, (t) => t.createdAt).map(({ bucket, items }) => {
                  const dayKey = `${g.key}:${bucket.key}`;
                  const dayOpen = openDays[dayKey] ?? RECENT.has(bucket.key);
                  return (
                    <div key={dayKey} className="flex flex-col gap-2">
                      <DayHeader bucket={bucket} count={items.length} open={dayOpen} onToggle={() => setOpenDays((d) => ({ ...d, [dayKey]: !dayOpen }))} />
                      {dayOpen ? (
                        <ul className="m-0 flex list-none flex-col gap-2 p-0">
                          {items.map(renderRow)}
                        </ul>
                      ) : null}
                    </div>
                  );
                })
              : null}
          </section>
        );
      })}

      {mayHaveOlder && all.length > 0 ? (
        <div className="flex justify-center">
          <Button
            disabled={older.isFetching}
            onClick={() => (older.data ? void older.fetchNextPage() : setWantOlder(true))}
          >
            {older.isFetching ? <Loader size={12} /> : null}
            Show older tasks
          </Button>
        </div>
      ) : null}
      {all.length === 0 ? (
        <Empty title={tasks.data?.length ? "No tasks match" : "No tasks yet"}>
          {tasks.data?.length
            ? "Try other words."
            : "Start one above. It shows here while it runs."}
        </Empty>
      ) : null}
      {ctx.menu}
      {/* The composer docks at the foot of the list and stays there while the list scrolls. */}
      <NewTaskCard ws={ws.data} />

      {/* Wide screens dock the open task beside the list (WorkspaceLayout); narrow ones open it over the list. */}
      <Drawer
        open={!!taskId && !docked}
        onClose={() => void navigate({ to: `/workspaces/${workspaceId}` })}
        label="Task details"
        width={520}
      >
        {taskId ? (
          <TaskPanel
            key={taskId}
            taskId={taskId}
            onClose={() => void navigate({ to: `/workspaces/${workspaceId}` })}
          />
        ) : null}
      </Drawer>
      <ScheduleDialog
        task={scheduling}
        workspace={ws.data}
        onClose={() => setScheduling(null)}
      />
    </main>
  );
}

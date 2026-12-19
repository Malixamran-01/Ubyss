import type { RunSummaryDto, TaskTotalsDto } from "@ubyss/contract";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api, cursorOf, TASK_PAGE } from "../../../lib/api";
import { clock, money } from "../../../lib/format";
import { Button, cx, Empty, Loader, LoadingScreen, Select, StatusPill } from "../../../ui";
import { railLabel, railOf, StepRail } from "../../../ui/rail";
import { useWorkspace } from "../WorkspaceLayout";

type Group = "done" | "waiting" | "running" | "stopped";
const GROUP: Record<Group, { label: string; bar: string; text: string }> = {
  done: { label: "Done", bar: "bg-chart", text: "text-ink" },
  waiting: {
    label: "Waiting on you",
    bar: "bg-warn-strong",
    text: "text-warn-ink",
  },
  running: { label: "Running", bar: "bg-accent-ink", text: "text-accent-ink" },
  stopped: { label: "Stopped", bar: "bg-bad", text: "text-bad" },
};

const PERIODS = [7, 30, 90] as const;

/**
 * How the period's tasks split by where they stand: one bar, and the count under each part. Counted on the
 * server, so it covers every task in the period, not only the ones loaded in the table below.
 */
function Overview({ totals, days, onDays }: { totals: TaskTotalsDto; days: number; onDays: (d: number) => void }) {
  const counts: Record<Group, number> = { done: totals.done, waiting: totals.waiting, running: totals.running, stopped: totals.stopped };
  const order: Group[] = ["done", "waiting", "running", "stopped"];
  return (
    <section
      aria-label="Overview"
      className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-4 md:p-5"
    >
      <div className="flex flex-wrap items-baseline gap-x-8 gap-y-2">
        <span className="flex items-baseline gap-2">
          <span className="font-mono text-2xl text-ink tabular-nums">
            {totals.tasks}
          </span>
          <span className="text-[13px] text-muted">tasks started</span>
        </span>
        <span className="flex items-baseline gap-2">
          <span className="font-mono text-2xl text-ink tabular-nums">
            {money(totals.spentUsd)}
          </span>
          <span className="text-[13px] text-muted">spent on them</span>
        </span>
        <Select
          className="ml-auto w-36"
          aria-label="Period"
          value={String(days)}
          onChange={(e) => onDays(Number(e.target.value))}
        >
          {PERIODS.map((d) => (
            <option key={d} value={d}>
              Last {d} days
            </option>
          ))}
        </Select>
      </div>
      <div
        className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full"
        role="img"
        aria-label={order
          .map((g) => `${counts[g]} ${GROUP[g].label.toLowerCase()}`)
          .join(", ")}
      >
        {order
          .filter((g) => counts[g] > 0)
          .map((g) => (
            <span
              key={g}
              className={cx(
                "h-full first:rounded-l-full last:rounded-r-full",
                GROUP[g].bar,
              )}
              style={{ flexGrow: counts[g] }}
            />
          ))}
      </div>
      <ul className="m-0 flex list-none flex-wrap gap-x-6 gap-y-2 p-0 text-[13px]">
        {order.map((g) => (
          <li key={g} className="flex items-center gap-2">
            <span
              className={cx("h-2 w-2 rounded-[2px]", GROUP[g].bar)}
              aria-hidden
            />
            <span className="text-ink-2">{GROUP[g].label}</span>
            <span className="font-mono text-xs text-muted">{counts[g]}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What a task cost against its limit: the figure, and a short bar of how much of the limit it used. */
function CostBar({ cost, limit }: { cost: number; limit: number }) {
  const pct = limit > 0 ? Math.min(1, cost / limit) : 0;
  return (
    <span
      className="flex flex-col items-end gap-1"
      title={`${money(cost)} of the ${money(limit)} limit for one task`}
    >
      <span className="font-mono text-[13px] text-ink tabular-nums">
        {money(cost)}
      </span>
      <span
        className="h-1 w-16 overflow-hidden rounded-full bg-line-strong"
        aria-hidden
      >
        <span
          className={cx(
            "block h-full rounded-full",
            pct >= 1 ? "bg-bad" : pct >= 0.8 ? "bg-warn-strong" : "bg-chart",
          )}
          style={{ width: `${Math.max(pct > 0 ? 4 : 0, pct * 100)}%` }}
        />
      </span>
    </span>
  );
}

export function ActivityTab() {
  const { workspaceId } = useWorkspace();
  const [days, setDays] = useState<number>(30);
  const totals = useQuery({
    queryKey: ["tasks", workspaceId, "totals", days],
    queryFn: () => api.taskTotals(workspaceId, days),
  });
  const tasks = useQuery({
    queryKey: ["tasks", workspaceId],
    queryFn: () => api.tasks(workspaceId),
  });
  // The first read holds every task in progress and the newest finished ones; older ones load a page at a time.
  const first = tasks.data ?? [];
  const settled = first.filter((t) => ["succeeded", "failed", "cancelled"].includes(t.status));
  const tail = settled[settled.length - 1];
  const [wantOlder, setWantOlder] = useState(false);
  const older = useInfiniteQuery({
    queryKey: ["tasks", workspaceId, "older", tail ? cursorOf(tail) : ""],
    queryFn: ({ pageParam }) => api.olderTasks(workspaceId, pageParam),
    initialPageParam: tail ? cursorOf(tail) : "",
    getNextPageParam: (last) => (last.length < TASK_PAGE ? undefined : cursorOf(last[last.length - 1]!)),
    enabled: wantOlder && !!tail,
  });
  const seen = new Set<string>();
  const rows = [...first, ...(older.data?.pages.flat() ?? [])].filter((t) => !seen.has(t.id) && !!seen.add(t.id));
  const mayHaveOlder = settled.length >= TASK_PAGE && (!older.data || older.hasNextPage);
  const loadingOlder = older.isFetching;

  return (
    <main className="flex-1 flex flex-col gap-4 px-4 py-5 md:px-8 md:py-6">
      {tasks.isPending ? (
        <LoadingScreen motion="underwater" label="Loading activity" />
      ) : rows.length > 0 ? (
        <>
          {totals.data ? <Overview totals={totals.data} days={days} onDays={setDays} /> : null}
          <div className="overflow-x-auto rounded-xl border border-line bg-surface">
            <table className="w-full min-w-[720px] border-collapse text-[13px]">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="px-4 py-3 font-medium">Task</th>
                  <th className="px-2 py-3 font-medium">Status</th>
                  <th className="px-2 py-3 font-medium">Steps</th>
                  <th className="px-2 py-3 text-right font-medium">
                    Cost of limit
                  </th>
                  <th className="px-4 py-3 text-right font-medium">Started</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => {
                  const segs = railOf(t);
                  return (
                    <tr
                      key={t.id}
                      className="border-t border-line-soft transition-colors hover:bg-raised/40"
                    >
                      <td className="max-w-[360px] truncate px-4 py-3">
                        <Link
                          to={`/workspaces/${workspaceId}/tasks/${t.id}`}
                          className="text-ink no-underline hover:underline"
                        >
                          {t.title}
                        </Link>
                      </td>
                      <td className="px-2 py-3">
                        <StatusPill status={t.status} />
                      </td>
                      <td className="px-2 py-3">
                        <span
                          className="flex items-center gap-2.5"
                          title={railLabel(segs)}
                        >
                          <StepRail segs={segs} />
                          <span className="font-mono text-xs text-muted">
                            {t.stepsDone}/{t.stepsTotal}
                          </span>
                        </span>
                      </td>
                      <td className="px-2 py-3">
                        <CostBar cost={t.costUsd} limit={t.budgetUsd} />
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-xs text-muted">
                        {clock(t.createdAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {mayHaveOlder ? (
            <div className="flex justify-center">
              <Button
                disabled={loadingOlder}
                onClick={() => (wantOlder ? void older.fetchNextPage() : setWantOlder(true))}
              >
                {loadingOlder ? <Loader size={12} /> : null}
                Show older tasks
              </Button>
            </div>
          ) : settled.length >= TASK_PAGE ? (
            <p className="m-0 text-center text-[13px] text-muted">Nothing older</p>
          ) : null}
        </>
      ) : (
        <Empty title="No activity yet">
          Every task this workspace runs is listed here with its cost.
        </Empty>
      )}
    </main>
  );
}

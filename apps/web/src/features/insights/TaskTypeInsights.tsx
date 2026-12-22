import type { TaskTypeInsightDto } from "@ubyss/contract";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { duration, money } from "../../lib/format";
import { cx, ErrorNote, LoadingScreen, SectionTitle } from "../../ui";
import { Mark, type MarkName } from "../../ui/marks";
import { WorkspaceAvatar } from "../../ui/WorkspaceAvatar";

/** Minutes as hours and minutes: 95 → "1 h 35 min". */
const minutesText = (m: number) => {
  const r = Math.round(m);
  if (r < 60) return `${r} min`;
  const h = Math.floor(r / 60);
  return r % 60 ? `${h.toLocaleString()} h ${r % 60} min` : `${h.toLocaleString()} h`;
};
const pct = (r: number | null) => (r === null ? "–" : `${r > 0 && r < 0.01 ? "<1" : Math.round(r * 100)}%`);
const secs = (s: number | null) => (s === null ? "–" : duration(s * 1000));

/** The change against the period before, as plain words; "better" decides the colour of its small mark. */
function Change({ now, before, better, unit }: { now: number | null; before: number | null; better: "up" | "down"; unit: "count" | "points" }) {
  if (now === null || before === null) return <span className="text-xs text-muted">Nothing to compare</span>;
  const diff = unit === "points" ? Math.round((now - before) * 100) : Math.round(now - before);
  if (!diff) return <span className="text-xs text-muted">Same as the period before</span>;
  const good = better === "up" ? diff > 0 : diff < 0;
  return (
    <span className="flex items-center gap-1.5 text-xs text-ink-2">
      <span aria-hidden className={cx("h-1.5 w-1.5 rounded-full", good ? "bg-good" : "bg-bad")} />
      <span className="font-mono">{(diff > 0 ? "+" : "−") + Math.abs(diff).toLocaleString()}</span>
      {unit === "points" ? " points" : ""} on the period before
    </span>
  );
}

function Stat({ label, value, mark, children }: { label: string; value: string; mark: MarkName; children?: React.ReactNode }) {
  return (
    <div className="flex min-w-[180px] flex-1 flex-col gap-1.5 px-5 py-4">
      <span className="flex items-center gap-2 text-[13px] text-ink-2">
        <Mark name={mark} size={16} className="text-muted" />
        {label}
      </span>
      <span className="font-mono text-[22px] leading-8 text-ink">{value}</span>
      {children}
    </div>
  );
}

/** Tasks per day as thin columns, failed ones stacked in red on top. */
function Daily({ t }: { t: TaskTypeInsightDto }) {
  const top = Math.max(1, ...t.daily.map((d) => d.runs));
  return (
    <span className="flex h-6 items-end gap-px" aria-hidden>
      {t.daily.map((d) => (
        <span key={d.day} className="flex w-1 flex-col-reverse overflow-hidden rounded-[1px]" style={{ height: `${Math.max(d.runs ? 12 : 4, (d.runs / top) * 100)}%` }}>
          <span className={d.runs ? "bg-chart" : "bg-line-strong"} style={{ height: `${d.runs ? ((d.runs - d.failed) / d.runs) * 100 : 100}%` }} />
          {d.failed ? <span className="bg-bad" style={{ height: `${(d.failed / d.runs) * 100}%` }} /> : null}
        </span>
      ))}
    </span>
  );
}

/**
 * Production numbers per task type over the period (MVP item 45): tasks, failure rate, run time, cost and the
 * time saved. Test runs from the editor and sub-tasks are left out.
 */
export function TaskTypeInsights({ days }: { days: number }) {
  const q = useQuery({ queryKey: ["insights", "task-types", days], queryFn: () => api.taskTypeInsights(days) });
  if (q.error) return <ErrorNote error={q.error} />;
  if (!q.data) return <LoadingScreen label="Loading task types" motion="thinking" />;
  const d = q.data;
  const period = `last ${days} days`;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap divide-x divide-line-soft rounded-xl border border-line bg-surface max-md:divide-x-0" aria-label={`Totals, ${period}`} role="group">
        <Stat label={`Tasks, ${period}`} value={d.totals.runs.toLocaleString()} mark="tasks">
          <Change now={d.totals.runs} before={d.previous.runs} better="up" unit="count" />
        </Stat>
        <Stat label="Failure rate" value={pct(d.totals.failureRate)} mark="pulse">
          <Change now={d.totals.failureRate} before={d.previous.failureRate} better="down" unit="points" />
        </Stat>
        <Stat label="Median run time" value={secs(d.totals.medianSeconds)} mark="calendar" />
        <Stat label={`Time saved, ${period}`} value={d.totals.savedMinutes ? minutesText(d.totals.savedMinutes) : "–"} mark="people">
          {d.totals.savedMinutes || d.previous.savedMinutes ? (
            <Change now={d.totals.savedMinutes / 60} before={d.previous.savedMinutes / 60} better="up" unit="count" />
          ) : (
            <span className="text-xs text-muted">Set minutes saved in a task type's run settings</span>
          )}
        </Stat>
      </div>

      <section className="flex flex-col gap-3" aria-label="By task type">
        <SectionTitle info="Tasks started in the period, by the task type they ran. Failure rate counts failed and cancelled tasks over finished ones. Run time is from start to finish of the tasks that succeeded. Cost includes sub-tasks.">
          By task type
        </SectionTitle>
        {d.taskTypes.length ? (
          <div className="overflow-x-auto rounded-xl border border-line bg-surface" tabIndex={0} role="region" aria-label="Task types, as a table">
            <table className="w-full min-w-[760px] border-collapse text-[13px]">
              <thead>
                <tr className="text-left text-xs text-muted">
                  <th className="px-4 py-3 font-normal">Task type</th>
                  <th className="px-2 py-3 font-normal">By day</th>
                  <th className="px-2 py-3 text-right font-normal">Tasks</th>
                  <th className="px-2 py-3 text-right font-normal">Failure rate</th>
                  <th className="px-2 py-3 text-right font-normal">Median</th>
                  <th className="px-2 py-3 text-right font-normal">90th</th>
                  <th className="px-2 py-3 text-right font-normal">Cost</th>
                  <th className="px-4 py-3 text-right font-normal">Time saved</th>
                </tr>
              </thead>
              <tbody>
                {d.taskTypes.map((t) => (
                  <tr key={t.taskTypeId} className="border-t border-line-soft">
                    <td className="px-4 py-3">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <WorkspaceAvatar id={t.workspaceId} size={20} />
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-ink">{t.name}</span>
                          <span className="truncate text-xs text-muted">{t.workspaceName}</span>
                        </span>
                      </span>
                    </td>
                    <td className="px-2 py-3">
                      <Daily t={t} />
                    </td>
                    <td className="px-2 py-3 text-right font-mono text-xs">{t.runs.toLocaleString()}</td>
                    <td className="px-2 py-3 text-right">
                      <span className={cx("font-mono text-xs", t.failureRate && t.failureRate >= 0.2 ? "text-bad" : t.failureRate ? "text-warn-ink" : "text-muted")}>{pct(t.failureRate)}</span>
                    </td>
                    <td className="px-2 py-3 text-right font-mono text-xs">{secs(t.medianSeconds)}</td>
                    <td className="px-2 py-3 text-right font-mono text-xs text-muted">{secs(t.p90Seconds)}</td>
                    <td className="px-2 py-3 text-right font-mono text-xs">{money(t.costUsd)}</td>
                    <td className="px-4 py-3 text-right font-mono text-xs" title={t.minutesSaved !== null ? `${t.minutesSaved} min per successful task` : undefined}>
                      {t.savedMinutes !== null ? minutesText(t.savedMinutes) : <span className="text-muted">Not set</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="m-0 text-[13px] text-muted">No tasks in the {period}</p>
        )}
      </section>
    </div>
  );
}

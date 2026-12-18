import type { RunSummaryDto, WorkspaceDetailDto } from "@ubyss/contract";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ago, money } from "../../lib/format";
import { cx, Meter, railOf, StatusPill, StepRail } from "../../ui";
import { useMe } from "../../lib/auth";
import { isMine } from "../../lib/waiting";
import {
  ActivityIcon,
  ApproveIcon,
  GearIcon,
  ListIcon,
  PanelRightIcon,
  ProblemIcon,
  ResultIcon,
  RunningIcon,
  TeamIcon,
  WorkflowIcon,
} from "../../ui/icons";

/** What the right-hand column shows: the workspace overview, the task panel, or nothing. */
export type PanelMode = "overview" | "pane" | "none";

/** The two buttons at the top right of a workspace that open and close the right-hand column. */
export function PanelToggles({ mode, onToggle }: { mode: PanelMode; onToggle: (m: Exclude<PanelMode, "none">) => void }) {
  const button = (m: Exclude<PanelMode, "none">, label: string, icon: ReactNode) => (
    <button
      type="button"
      aria-pressed={mode === m}
      aria-label={label}
      title={label}
      onClick={() => onToggle(m)}
      className={cx(
        "press flex h-8 w-8 items-center justify-center rounded-lg border transition-[background-color,border-color,color,transform]",
        mode === m
          ? "border-line-strong bg-raised-2 text-ink"
          : "border-transparent text-ink-2 hover:bg-raised hover:text-ink",
      )}
    >
      {icon}
    </button>
  );
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Right-hand panel">
      {button("overview", "Workspace overview", <ListIcon />)}
      {button("pane", "Task panel", <PanelRightIcon />)}
    </div>
  );
}

function Section({ title, count, more, children }: { title: string; count?: number; more?: { to: string; label: string }; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1 border-t border-line-soft px-5 py-4 first:border-t-0">
      <h3 className="m-0 mb-1 flex items-baseline gap-2 text-[13px] font-medium text-ink-2">
        {title}
        {count !== undefined ? <span className="font-mono text-xs font-normal text-muted">{count}</span> : null}
      </h3>
      {children}
      {more ? (
        <Link to={more.to} className="mt-1 self-start text-[13px] text-muted no-underline transition-colors hover:text-ink">
          {more.label}
        </Link>
      ) : null}
    </section>
  );
}

function TaskRow({ t, base, right }: { t: RunSummaryDto; base: string; right?: ReactNode }) {
  return (
    <Link
      to={`${base}/tasks/${t.id}`}
      className="-mx-2 flex h-9 items-center gap-2.5 rounded-lg px-2 text-[13px] text-ink no-underline transition-colors hover:bg-raised hover:text-ink"
    >
      <StatusPill status={t.status} iconOnly />
      <span className="min-w-0 flex-1 truncate">{t.title}</span>
      {right}
    </Link>
  );
}

function LinkRow({ to, icon, label, meta }: { to: string; icon: ReactNode; label: string; meta?: ReactNode }) {
  return (
    <Link
      to={to}
      className="-mx-2 flex h-9 items-center gap-2.5 rounded-lg px-2 text-[13px] text-ink no-underline transition-colors hover:bg-raised hover:text-ink"
    >
      <span className="flex w-4 justify-center text-muted">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {meta}
    </Link>
  );
}

const newest = (a: RunSummaryDto, b: RunSummaryDto) => b.createdAt.localeCompare(a.createdAt);

/**
 * The workspace at a glance, beside whatever tab is open: what this month costs, what waits on
 * you, what is running, the latest results, the workflows, and the way to team and settings.
 */
export function WorkspaceOverview({ ws, tasks }: { ws: WorkspaceDetailDto; tasks: RunSummaryDto[] }) {
  const base = `/workspaces/${ws.id}`;
  const me = useMe().user.id;
  const waiting = tasks.filter((t) => t.status === "waiting" && isMine(t, me)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const running = tasks.filter((t) => t.status === "running" || t.status === "queued").sort(newest);
  const results = tasks.filter((t) => t.status === "succeeded").sort(newest);
  const left = Math.max(0, ws.budgetMonthUsd - ws.monthSpendUsd);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1">
      {ws.description ? (
        <section className="px-5 pt-4 pb-1">
          <h3 className="m-0 text-[15px] font-medium text-ink">{ws.name}</h3>
          <p className="m-0 mt-1 text-[13px] text-ink-2">{ws.description}</p>
        </section>
      ) : null}
      <Section title="This month">
        <div className="flex items-baseline justify-between text-[13px]">
          <span className="text-ink-2">Spent</span>
          <span className="font-mono text-xs text-ink-2">
            <span className="text-ink">{money(ws.monthSpendUsd)}</span> of {money(ws.budgetMonthUsd)}
          </span>
        </div>
        <div className="py-1.5">
          <Meter used={ws.monthSpendUsd} of={ws.budgetMonthUsd} />
        </div>
        <dl className="m-0 grid grid-cols-[1fr_auto] gap-y-1 text-[13px]">
          <dt className="text-muted">Left</dt>
          <dd className="m-0 font-mono text-xs text-ink-2">{money(left)}</dd>
          <dt className="text-muted">Limit per task</dt>
          <dd className="m-0 font-mono text-xs text-ink-2">{money(ws.budgetTaskUsd)}</dd>
        </dl>
        <p className="m-0 mt-1 text-xs text-muted">Resets on the 1st. Owners hear about it at 80%</p>
      </Section>

      <Section title="Waiting on you" count={waiting.length} more={waiting.length > 4 ? { to: base, label: "Show all" } : undefined}>
        {waiting.length ? (
          waiting.slice(0, 4).map((t) => (
            <TaskRow key={t.id} t={t} base={base} right={<span className="text-xs text-muted">since {ago(t.createdAt)}</span>} />
          ))
        ) : (
          <p className="m-0 text-[13px] text-muted">Nothing waits on you here</p>
        )}
      </Section>

      {running.length ? (
        <Section title="Running" count={running.length} more={running.length > 4 ? { to: base, label: "Show all" } : undefined}>
          {running.slice(0, 4).map((t) => (
            <TaskRow key={t.id} t={t} base={base} right={<StepRail segs={railOf(t)} max={6} />} />
          ))}
        </Section>
      ) : null}

      <Section title="Latest results" count={results.length} more={results.length > 4 ? { to: `${base}/library`, label: "Open the Library" } : undefined}>
        {results.length ? (
          results.slice(0, 4).map((t) => (
            <TaskRow key={t.id} t={t} base={base} right={<span className="font-mono text-xs text-muted">{money(t.costUsd)}</span>} />
          ))
        ) : (
          <p className="m-0 text-[13px] text-muted">No finished tasks yet</p>
        )}
      </Section>

      <Section title="Workflows" count={ws.taskTypes.length} more={ws.taskTypes.length > 4 ? { to: `${base}/workflows`, label: "Show all" } : undefined}>
        {ws.taskTypes.slice(0, 4).map((t) => (
          <LinkRow
            key={t.id}
            to={`${base}/workflows/${t.id}`}
            icon={<WorkflowIcon />}
            label={t.name}
            meta={<span className="font-mono text-xs text-muted">{t.steps.length} steps</span>}
          />
        ))}
      </Section>

      <Section title="Workspace">
        <LinkRow to={`${base}/team`} icon={<TeamIcon />} label="Team and access" />
        <LinkRow to={`${base}/settings`} icon={<GearIcon size={16} />} label="Settings, rules and triggers" />
        <LinkRow to={`${base}/activity`} icon={<ActivityIcon />} label="Activity" />
      </Section>
    </div>
  );
}

/**
 * The task panel with no task open: a short list of where to go next, the way an empty
 * editor offers its panes. Each entry opens a task in this panel or another view.
 */
export function PaneLauncher({ ws, tasks, onOverview }: { ws: WorkspaceDetailDto; tasks: RunSummaryDto[]; onOverview: () => void }) {
  const base = `/workspaces/${ws.id}`;
  const me = useMe().user.id;
  const waiting = tasks.filter((t) => t.status === "waiting" && isMine(t, me)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const running = tasks.filter((t) => t.status === "running" || t.status === "queued").sort(newest)[0];
  const result = tasks.filter((t) => t.status === "succeeded").sort(newest)[0];
  const stopped = tasks.filter((t) => t.status === "failed").sort(newest)[0];
  const row = "flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-sm text-ink no-underline transition-colors hover:bg-raised hover:text-ink";
  const meta = (text: string) => <span className="max-w-[55%] truncate text-[13px] text-muted">{text}</span>;
  const entries: { key: string; icon: ReactNode; label: string; to?: string; meta?: string; onClick?: () => void }[] = [
    ...(waiting[0]
      ? [{ key: "waiting", icon: <ApproveIcon />, label: "Review the oldest", to: `${base}/tasks/${waiting[0].id}`, meta: `${waiting.length} waiting on you` }]
      : []),
    ...(running ? [{ key: "running", icon: <RunningIcon />, label: "Latest running task", to: `${base}/tasks/${running.id}`, meta: running.title }] : []),
    ...(result ? [{ key: "result", icon: <ResultIcon />, label: "Latest result", to: `${base}/tasks/${result.id}`, meta: result.title }] : []),
    ...(stopped ? [{ key: "stopped", icon: <ProblemIcon />, label: "Last stopped task", to: `${base}/tasks/${stopped.id}`, meta: stopped.title }] : []),
    { key: "overview", icon: <ListIcon />, label: "Workspace overview", onClick: onOverview, meta: "Spend, waiting, results" },
    { key: "workflows", icon: <WorkflowIcon />, label: "Workflows", to: `${base}/workflows`, meta: `${ws.taskTypes.length} in this workspace` },
  ];
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto px-5 py-8">
      <p className="m-0 mb-3 px-3 text-[13px] text-muted">Open a task from the list, or start from here</p>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {entries.map((e) => (
          <li key={e.key}>
            {e.to ? (
              <Link to={e.to} className={row}>
                <span className="flex w-4 justify-center text-ink-2">{e.icon}</span>
                <span className="flex-1">{e.label}</span>
                {e.meta ? meta(e.meta) : null}
              </Link>
            ) : (
              <button type="button" onClick={e.onClick} className={row}>
                <span className="flex w-4 justify-center text-ink-2">{e.icon}</span>
                <span className="flex-1">{e.label}</span>
                {e.meta ? meta(e.meta) : null}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

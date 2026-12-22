import { PreviewButton } from "../../ui/FileViewer";
import { ScrollRow } from "../../ui";
import { WorkspaceAvatar } from "../../ui/WorkspaceAvatar";
import { confirmAction } from "../../ui/confirm";
import type { InboxItemDto } from "@ubyss/contract";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { api, cursorOf, INBOX_PAGE } from "../../lib/api";
import { useCan } from "../../lib/auth";
import { ago, byDay } from "../../lib/format";
import { Button, cx, Empty, Loader, LoadingScreen, PageHeader, Select } from "../../ui";
import {
  ApproveIcon,
  BudgetIcon,
  InboxIcon,
  ProblemIcon,
  QuestionIcon,
  ResultIcon,
} from "../../ui/icons";
import { ApprovalPanel, useDecide } from "./ApprovalActions";
import { plainText } from "../../ui/Prose";
import { QuestionPanel } from "./QuestionPanel";
import { useKept } from "../../lib/kept";

type Filter = "all" | "needs" | "done" | "problems";

const isNeeds = (i: InboxItemDto) =>
  (i.kind === "approval" || i.kind === "question") && !i.resolved;

/** Each kind of item has one mark, in the colour of what it asks: waiting, done or wrong. */
const KIND: Record<string, { icon: ReactNode; tone: string; word: string }> = {
  approval: {
    icon: <ApproveIcon size={20} />,
    tone: "text-warn-ink",
    word: "Approval",
  },
  question: {
    icon: <QuestionIcon size={20} />,
    tone: "text-warn-ink",
    word: "Question",
  },
  result: { icon: <ResultIcon size={20} />, tone: "text-good", word: "Done" },
  problem: {
    icon: <ProblemIcon size={20} />,
    tone: "text-bad",
    word: "Problem",
  },
  budget: {
    icon: <BudgetIcon size={20} />,
    tone: "text-warn-ink",
    word: "Budget",
  },
};

/** "Approve the brief: Heat pumps" → the task, and what it wants. */
function split(item: InboxItemDto) {
  const at = item.title.indexOf(": ");
  if (at < 0) return { ask: null, task: item.title };
  return { ask: item.title.slice(0, at), task: item.title.slice(at + 2) };
}

/** Pictures, video and sound a waiting task has made, small, so they can be judged from here. */
function MadeSoFar({ runId }: { runId: string }) {
  const task = useQuery({ queryKey: ["task", runId], queryFn: () => api.task(runId), staleTime: 30_000 });
  const latest = new Map<string, NonNullable<typeof task.data>["steps"][number]>();
  for (const s of task.data?.steps ?? []) if (s.status !== "superseded") latest.set(s.key, s);
  const files = [...latest.values()].reverse().flatMap((s) => s.files ?? []);
  if (!files.length) return null;
  return (
    <ul className="m-0 ml-[68px] flex list-none flex-wrap gap-2 p-0" aria-label="Made so far">
      {files.slice(0, 6).map((f) => (
        <li key={f.id}>
          <PreviewButton file={f} className="block overflow-hidden rounded-lg border border-line bg-sunken">
            {f.kind === "image" ? (
              <img src={f.url} alt={f.name} loading="lazy" className="block size-24 object-cover" />
            ) : (
              <span className="grid size-24 place-items-center px-2 text-center text-xs text-muted">{f.kind === "video" ? "Video" : f.kind === "audio" ? "Sound" : "File"}</span>
            )}
          </PreviewButton>
        </li>
      ))}
    </ul>
  );
}

function Row({ item, first }: { item: InboxItemDto; first: boolean }) {
  const qc = useQueryClient();
  const [changing, setChanging] = useState(false);
  const canDecide = useCan("approval:decide");
  const decide = useDecide(item.approvalId ?? "", item.runId);
  // A rule asking before a step uses something is allowed or not; there is nothing to change.
  const run = useQuery({
    queryKey: ["task", item.runId],
    queryFn: () => api.task(item.runId!),
    staleTime: 30_000,
    enabled: item.kind === "approval" && !item.resolved && !!item.runId,
  });
  const permission = !!run.data?.steps.some((s) => s.permission?.approvalId === item.approvalId);
  const read = useMutation({
    mutationFn: () => api.markRead(item.id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["inbox"] }),
  });
  const taskLink =
    item.runId && item.workspaceId
      ? `/workspaces/${item.workspaceId}/tasks/${item.runId}`
      : null;
  const unread = !item.readAt && !item.resolved;
  const kind = KIND[item.kind] ?? KIND.result!;
  const { ask, task } = split(item);
  const metaTone =
    item.kind === "problem"
      ? "text-bad"
      : item.kind === "budget"
        ? "text-warn-ink"
        : "text-muted";
  const openLink = (label: string, to: string | null) =>
    to ? (
      <Link
        to={to}
        onClick={() => unread && read.mutate()}
        className="flex h-[34px] items-center rounded-lg border border-line-strong px-3 text-[13px] font-semibold text-ink no-underline hover:bg-sunken"
      >
        {label}
      </Link>
    ) : null;

  return (
    <div
      role="listitem"
      className={cx(
        "flex flex-col gap-3 px-[18px] py-3.5",
        !first && "border-t border-line-soft",
      )}
    >
      <div className="flex flex-wrap items-center gap-3.5">
        <span
          className={cx(
            "h-2 w-2 shrink-0 rounded-full",
            unread ? "bg-accent" : "bg-transparent",
          )}
          aria-hidden
        />
        {unread ? <span className="sr-only">Unread: </span> : null}
        <span
          className={cx(
            "grid w-6 shrink-0 place-items-center",
            kind.tone,
            item.resolved && "opacity-70",
          )}
          title={kind.word}
        >
          {kind.icon}
          <span className="sr-only">{kind.word}: </span>
        </span>
        <span className="flex min-w-[240px] flex-1 flex-col gap-1">
          {/* A settled item reads quieter by colour, never by fading the row: faded small text falls below 4.5:1. */}
          <span className={cx("text-sm font-medium", item.resolved ? "text-ink-2" : "text-ink")}>{task}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
            {item.workspaceId ? (
              <span className="inline-flex items-center gap-1.5">
                <WorkspaceAvatar id={item.workspaceId} size={16} />
                {item.workspaceName}
              </span>
            ) : null}
            {ask ? (
              <span
                className={metaTone === "text-muted" ? "text-ink-2" : metaTone}
              >
                {ask}
              </span>
            ) : null}
            <span
              className="font-mono"
              title={new Date(item.createdAt).toLocaleString()}
            >
              {ago(item.createdAt)}
            </span>
          </span>
        </span>
        {item.kind === "question" && !item.resolved ? (
          openLink("Open", taskLink)
        ) : isNeeds(item) && item.approvalId && canDecide && permission ? (
          <>
            {openLink("Open", taskLink)}
            <Button
              size="sm"
              className="!h-[34px]"
              disabled={decide.isPending}
              onClick={() => {
                void confirmAction({
                  title: "Don't allow it?",
                  body: "This step fails, and the task stops unless a step catches the failure.",
                  confirm: "Don't allow",
                  danger: true,
                }).then((ok) => ok && decide.mutate({ decision: "reject" }));
              }}
            >
              Don't allow
            </Button>
            <Button
              variant="primary"
              size="sm"
              className="!h-[34px]"
              disabled={decide.isPending}
              onClick={() => decide.mutate({ decision: "approve" })}
            >
              Allow
            </Button>
          </>
        ) : isNeeds(item) && item.approvalId && canDecide ? (
          <>
            {openLink("Open", taskLink)}
            <Button
              size="sm"
              className="!h-[34px]"
              onClick={() => setChanging((c) => !c)}
              aria-expanded={changing}
            >
              Changes
            </Button>
            <Button
              variant="success"
              size="sm"
              className="!h-[34px]"
              disabled={decide.isPending}
              onClick={() => decide.mutate({ decision: "approve" })}
            >
              Approve
            </Button>
          </>
        ) : item.kind === "budget" ? (
          openLink(
            "Adjust",
            item.workspaceId ? `/workspaces/${item.workspaceId}/team` : null,
          )
        ) : (
          openLink("Open", taskLink)
        )}
      </div>
      {isNeeds(item) && item.body ? (
        <p className="m-0 ml-[68px] line-clamp-2 border-l-2 border-line-strong pl-3 text-[13px] leading-5 text-ink-2">
          {plainText(item.body)}
        </p>
      ) : null}
      {item.kind === "approval" && !item.resolved && item.runId ? <MadeSoFar runId={item.runId} /> : null}
      {item.kind === "question" && !item.resolved && item.approvalId ? (
        <div className="ml-[68px]">
          <QuestionPanel
            approvalId={item.approvalId}
            runId={item.runId}
            canAnswer={canDecide}
            layout="row"
          />
        </div>
      ) : null}
      {changing && item.approvalId ? (
        <div className="ml-[68px]">
          <ApprovalPanel
            approvalId={item.approvalId}
            runId={item.runId}
            layout="row"
          />
        </div>
      ) : null}
    </div>
  );
}

const VIEW = { all: undefined, needs: "needs", done: "done", problems: "problems" } as const;

/**
 * The inbox is read a page at a time (newest first) and split by day, so it never turns into one
 * endless list: the header and tabs stay pinned, and "Show older" is the only way further back.
 */
export function InboxPage() {
  const qc = useQueryClient();
  const workspaces = useQuery({
    queryKey: ["workspaces"],
    queryFn: api.workspaces,
  });
  const [filter, setFilter] = useKept<Filter>("inbox:filter", "all");
  const [ws, setWs] = useKept("inbox:workspace", "");
  const counts = useQuery({
    queryKey: ["inbox", "counts", ws],
    queryFn: () => api.inboxCounts(ws || undefined),
  });
  const pages = useInfiniteQuery({
    queryKey: ["inbox", "page", filter, ws],
    queryFn: ({ pageParam }) =>
      api.inboxPage({
        ...(VIEW[filter] ? { view: VIEW[filter] } : {}),
        ...(ws ? { workspaceId: ws } : {}),
        ...(pageParam ? { before: pageParam } : {}),
      }),
    initialPageParam: "",
    getNextPageParam: (last) =>
      last.length < INBOX_PAGE ? undefined : cursorOf(last[last.length - 1]!),
  });
  // A page read again after new items arrived can repeat one from the next page: show it once.
  const seen = new Set<string>();
  const items = (pages.data?.pages.flat() ?? []).filter(
    (i) => !seen.has(i.id) && !!seen.add(i.id),
  );
  const markAll = useMutation({
    mutationFn: () => api.markAllRead(ws || undefined),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["inbox"] }),
  });
  const n = counts.data;

  const tabs: { key: Filter; label: string; icon: ReactNode; count?: number }[] = [
    { key: "all", label: "All", icon: <InboxIcon />, count: n?.all },
    { key: "needs", label: "Needs you", icon: <ApproveIcon />, count: n?.needs },
    { key: "done", label: "Done", icon: <ResultIcon />, count: n?.done },
    { key: "problems", label: "Problems", icon: <ProblemIcon />, count: n?.problems },
  ];

  return (
    <main className="flex-1 mx-auto flex w-full max-w-[1040px] flex-col gap-6 px-4 pb-8 md:px-9">
      {/* Pinned: the title, filters and tabs stay in reach however far down the list goes. */}
      <div className="sticky top-14 z-10 -mx-4 flex flex-col gap-4 bg-bg px-4 pt-5 md:top-0 md:-mx-9 md:px-9 md:pt-7">
        <PageHeader
          title="Inbox"
          actions={
            <>
              <label htmlFor="inbox-ws" className="sr-only">
                Workspace
              </label>
              <Select
                id="inbox-ws"
                value={ws}
                onChange={(e) => setWs(e.target.value)}
              >
                <option value="">All workspaces</option>
                {workspaces.data?.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </Select>
              <Button
                disabled={!n?.unread || markAll.isPending}
                onClick={() => markAll.mutate()}
                title={n?.unread ? `Marks ${n.unread} unread notes read. Approvals and questions stay until answered` : undefined}
              >
                Mark all read
              </Button>
            </>
          }
        />
        <ScrollRow aria-label="Filter" active={filter} className="gap-3 border-b border-line sm:gap-6">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-current={filter === t.key ? "page" : undefined}
              onClick={() => setFilter(t.key)}
              className={cx(
                "group flex shrink-0 items-center gap-1 border-b-2 px-0.5 py-2.5 text-sm whitespace-nowrap transition-colors sm:gap-2",
                filter === t.key
                  ? "border-chart text-ink"
                  : "border-transparent text-ink-2 hover:text-ink",
              )}
            >
              <span
                className={
                  filter === t.key
                    ? "text-accent-ink"
                    : "text-muted group-hover:text-ink-2"
                }
              >
                {t.icon}
              </span>
              {t.label}
              <span className="font-mono text-xs text-muted">
                {t.count ?? ""}
              </span>
            </button>
          ))}
        </ScrollRow>
      </div>
      {pages.isPending ? (
        <LoadingScreen motion="delivery" label="Loading inbox" />
      ) : items.length > 0 ? (
        <>
          {byDay(items, (i) => i.createdAt).map(({ bucket, items: rows }) => (
            <section key={bucket.key} aria-labelledby={`inbox-day-${bucket.key}`} className="flex flex-col gap-2">
              <h2 id={`inbox-day-${bucket.key}`} className="m-0 px-1 text-sm font-medium text-ink-2">
                {bucket.label}
              </h2>
              <div
                role="list"
                className="overflow-hidden rounded-[14px] border border-line bg-surface"
              >
                {rows.map((i, k) => (
                  <Row key={i.id} item={i} first={k === 0} />
                ))}
              </div>
            </section>
          ))}
          <div className="flex justify-center">
            {pages.hasNextPage ? (
              <Button
                disabled={pages.isFetchingNextPage}
                onClick={() => void pages.fetchNextPage()}
              >
                {pages.isFetchingNextPage ? <Loader size={12} /> : null}
                Show older
              </Button>
            ) : (
              <p className="m-0 text-[13px] text-muted">Nothing older</p>
            )}
          </div>
        </>
      ) : (
        <Empty title="Nothing here">
          Approvals, results and problems show up here as soon as they happen.
        </Empty>
      )}
    </main>
  );
}

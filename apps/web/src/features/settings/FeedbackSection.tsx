import type { FeedbackDto } from "@ubyss/contract";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../lib/api";
import { ago } from "../../lib/format";
import { Button, ChoiceMenu, cx, ErrorNote, LoadingScreen, Info } from "../../ui";
import { ChevronIcon, ChatIcon, WarnIcon } from "../../ui/icons";

type Show = "open" | "feedback" | "errors" | "all";
const SHOW: Record<Show, { label: string; kind?: "feedback" | "errors"; all?: boolean }> = {
  open: { label: "Open" },
  feedback: { label: "Feedback", kind: "feedback" },
  errors: { label: "Errors", kind: "errors" },
  all: { label: "Everything, dealt with too", all: true },
};
const KIND: Record<FeedbackDto["kind"], string> = { feedback: "Feedback", app_error: "App error", server_error: "Server error" };

/** What people sent from "Send feedback" and the errors the app and server caught, for owners (ACC-008). */
export function FeedbackSection() {
  const qc = useQueryClient();
  const [show, setShow] = useState<Show>("open");
  const opts = SHOW[show];
  const list = useInfiniteQuery({
    queryKey: ["feedback", show],
    queryFn: ({ pageParam }) => api.feedback({ ...opts, ...(pageParam ? { before: pageParam } : {}) }),
    initialPageParam: "",
    getNextPageParam: (last) => (last.length === 50 ? `${last[49]!.createdAt}|${last[49]!.id}` : undefined),
  });
  const resolve = useMutation({
    mutationFn: (v: { id: string; resolved: boolean }) => api.resolveFeedback(v.id, v.resolved),
    onSettled: () => qc.invalidateQueries({ queryKey: ["feedback"] }),
  });
  const items = list.data?.pages.flat() ?? [];

  return (
    <section className="flex max-w-[860px] flex-1 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Info label="About feedback">
          Sent from "Send feedback" in the account menu, and errors the app and server caught. Repeats of one error count
          on one entry.
        </Info>
        <ChoiceMenu<Show>
          label="Show"
          value={show}
          onChange={setShow}
          options={(Object.keys(SHOW) as Show[]).map((k) => ({ value: k, label: SHOW[k].label }))}
        />
      </div>
      <ErrorNote error={list.error ?? resolve.error} />
      {list.isLoading ? (
        <LoadingScreen motion="bounce" label="Loading feedback" />
      ) : items.length === 0 ? (
        <p className="m-0 rounded-xl border border-line bg-surface px-4 py-6 text-center text-sm text-muted">
          {show === "open" ? "Nothing open. New feedback and errors show here" : "Nothing here"}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {items.map((f) => (
            <Entry key={f.id} f={f} onResolve={(resolved) => resolve.mutate({ id: f.id, resolved })} busy={resolve.isPending} />
          ))}
        </ul>
      )}
      {list.hasNextPage ? (
        <Button className="self-start" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
          {list.isFetchingNextPage ? "Loading…" : "Show older"}
        </Button>
      ) : null}
    </section>
  );
}

function Entry({ f, onResolve, busy }: { f: FeedbackDto; onResolve: (resolved: boolean) => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const isError = f.kind !== "feedback";
  const detail = Object.entries(f.detail).filter(([k]) => k !== "stack");
  const stack = typeof f.detail.stack === "string" ? f.detail.stack : null;
  return (
    <li className={cx("rounded-xl border border-line bg-surface", f.resolvedAt && "opacity-70")}>
      <div className="flex items-start gap-3 px-4 py-3">
        <span className={cx("mt-0.5", isError ? "text-bad" : "text-ink-2")} aria-hidden>
          {isError ? <WarnIcon size={16} /> : <ChatIcon size={16} />}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <p className={cx("m-0 text-sm text-ink", isError ? "font-mono text-[13px] break-words" : "whitespace-pre-wrap")}>{f.message}</p>
          <p className="m-0 text-xs text-muted">
            {KIND[f.kind]}
            {f.from ? ` · ${f.from.name}` : ""}
            {f.page ? ` · ${f.page}` : ""}
            {" · "}
            <time dateTime={f.lastSeenAt} title={new Date(f.lastSeenAt).toLocaleString()}>{ago(f.lastSeenAt)}</time>
            {f.count > 1 ? <span className="font-mono tabular-nums"> · {f.count} times since {new Date(f.createdAt).toLocaleDateString()}</span> : null}
            {f.resolvedAt ? " · Dealt with" : ""}
          </p>
          {detail.length || stack ? (
            <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1 self-start text-xs text-ink-2 hover:text-ink">
              <ChevronIcon open={open} /> Details
            </button>
          ) : null}
          {open ? (
            <div className="flex flex-col gap-2 pt-1">
              {detail.length ? (
                <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
                  {detail.map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted">{k}</dt>
                      <dd className="m-0 break-all font-mono text-ink-2">{String(v)}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {stack ? <pre className="m-0 max-h-60 overflow-auto rounded-lg bg-raised p-3 font-mono text-[11px] text-ink-2">{stack}</pre> : null}
              {f.from ? <a className="self-start text-xs text-accent-ink" href={`mailto:${f.from.email}`}>Reply to {f.from.email}</a> : null}
            </div>
          ) : null}
        </div>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onResolve(!f.resolvedAt)}>
          {f.resolvedAt ? "Open again" : "Dealt with"}
        </Button>
      </div>
    </li>
  );
}

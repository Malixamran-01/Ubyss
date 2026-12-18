import { WorkspaceAvatar } from "../ui/WorkspaceAvatar";
import { openFeedback } from "../lib/feedback";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { SearchTaskHitDto } from "@ubyss/contract";
import { api } from "../lib/api";
import { ago } from "../lib/format";
import { setTheme } from "../lib/theme";
import { cx, Loader, StatusPill, useScrollLock } from "../ui";
import { HomeIcon, SearchIcon, WorkflowIcon } from "../ui/icons";

/** Matched words in a snippet arrive between these two characters (see the server's search). */
const MARK_START = "\u0002";
const MARK_END = "\u0003";
/** Wait this long after the last key before asking the server, so a fast typist sends one request. */
const DEBOUNCE_MS = 140;

interface Item {
  id: string;
  group: "Tasks" | "Workflows" | "Workspaces" | "Go to" | "Actions";
  label: ReactNode;
  /** Plain text for screen readers. */
  text: string;
  meta?: ReactNode;
  snippet?: ReactNode;
  icon?: ReactNode;
  run: () => void;
}

/**
 * Search everything from one place (Ctrl+K or the sidebar): tasks by title, brief and result
 * across every workspace you can see, workflows, workspaces, pages and actions.
 */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const workspaces = useQuery({ queryKey: ["workspaces"], queryFn: api.workspaces, enabled: open });
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  const q = query.trim();
  const remote = debounced.length >= 2 && open;
  // An older request is cancelled when a newer query goes out, and the last answer stays on
  // screen while the next one loads, so the list never flickers empty between keys.
  const found = useQuery({
    queryKey: ["search", debounced],
    queryFn: ({ signal }) => api.search(debounced, signal),
    enabled: remote,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });

  const items = useMemo<Item[]>(() => {
    const go = (to: string) => () => void navigate({ to });
    const terms = words(q);
    const matches = (text: string) => !terms.length || terms.every((t) => text.toLowerCase().includes(t));
    const out: Item[] = [];

    if (q.length >= 2 && found.data) {
      for (const t of found.data.tasks)
        out.push({
          id: `task-${t.id}`,
          group: "Tasks",
          text: t.title,
          label: <Highlight text={t.title} terms={terms} />,
          meta: <TaskMeta t={t} />,
          snippet: t.snippet && !repeatsTitle(t.snippet, t.title) ? <Snippet text={t.snippet} /> : undefined,
          icon: <StatusPill status={t.status} iconOnly />,
          run: go(`/workspaces/${t.workspaceId}/tasks/${t.id}`),
        });
      for (const w of found.data.workflows)
        out.push({
          id: `wf-${w.id}`,
          group: "Workflows",
          text: w.name,
          label: <Highlight text={w.name} terms={terms} />,
          meta: <span className="max-w-[160px] truncate">{w.workspaceName}</span>,
          icon: <WorkflowIcon />,
          run: go(`/workspaces/${w.workspaceId}/workflows/${w.id}`),
        });
    }

    for (const w of workspaces.data ?? [])
      if (matches(`${w.name} ${w.description}`))
        out.push({
          id: `ws-${w.id}`,
          group: "Workspaces",
          text: w.name,
          label: <Highlight text={w.name} terms={terms} />,
          icon: <WorkspaceAvatar id={w.id} />,
          run: go(`/workspaces/${w.id}`),
        });

    const pages: [string, string, string][] = [
      ["home", "Home", "/"],
      ["inbox", "Waiting on you", "/inbox"],
      ["connections", "Connections", "/connections"],
      ["insights", "Spend and activity", "/insights"],
      ["settings", "Settings", "/settings"],
    ];
    for (const [id, label, to] of pages)
      if (matches(label)) out.push({ id, group: "Go to", text: label, label: <Highlight text={label} terms={terms} />, icon: <HomeIcon />, run: go(to) });

    const actions: [string, string, () => void][] = [
      ["new-ws", "Create a workspace", go("/workspaces/new")],
      ["add-conn", "Add a connection", go("/connections")],
      ["feedback", "Send feedback", openFeedback],
      ["light", "Use light theme", () => setTheme("light")],
      ["dark", "Use dark theme", () => setTheme("dark")],
      ["system", "Match system theme", () => setTheme("system")],
    ];
    for (const [id, label, run] of actions)
      if (matches(label)) out.push({ id, group: "Actions", text: label, label: <Highlight text={label} terms={terms} />, run });

    // With nothing typed, keep the list short: workspaces and pages, not every action.
    return q ? out : out.filter((i) => i.group !== "Actions");
  }, [q, found.data, workspaces.data, navigate]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setDebounced("");
      setIndex(0);
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [open]);
  useEffect(() => setIndex(0), [found.data]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);
  useScrollLock(open);

  if (!open) return null;
  const choose = (i: Item | undefined) => {
    if (!i) return;
    i.run();
    onClose();
  };
  const searching = remote && (found.isFetching || debounced !== q);
  const waitingFirst = q.length >= 2 && !found.data;

  return (
    <div className="fixed inset-x-0 bottom-0 top-[var(--bar-h)] z-50 flex items-start justify-center bg-black/40 px-4 pt-[10vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-[min(640px,80vh)] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border border-line-strong bg-surface shadow-2xl"
      >
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4 text-muted">
          <SearchIcon />
          <input
            ref={input}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(items[index]);
              } else if (e.key === "Escape") {
                onClose();
              }
            }}
            placeholder="Search tasks, results and workflows"
            aria-label="Search tasks, results, workflows and pages"
            role="combobox"
            aria-expanded={items.length > 0}
            aria-autocomplete="list"
            aria-controls="palette-results"
            aria-activedescendant={items[index] ? `cmd-${items[index].id}` : undefined}
            className="h-full min-w-0 flex-1 border-0 bg-transparent text-[15px] text-ink outline-none placeholder:text-muted"
          />
          {searching ? <Loader size={14} label="Searching" /> : null}
        </div>

        <ul
          ref={list}
          id="palette-results"
          role="listbox"
          aria-label="Results"
          tabIndex={-1}
          className="m-0 min-h-0 flex-1 list-none overflow-y-auto overscroll-contain p-2"
        >
          {items.map((item, i) => (
            <Fragment key={item.id}>
              {i === 0 || items[i - 1]!.group !== item.group ? (
                <li role="presentation" className="px-3 pt-3 pb-1 text-xs text-muted first:pt-1">
                  {item.group}
                </li>
              ) : null}
              <li
                id={`cmd-${item.id}`}
                role="option"
                aria-selected={i === index}
                aria-label={item.text}
                data-index={i}
                onMouseMove={() => i !== index && setIndex(i)}
                onClick={() => choose(item)}
                className={cx("flex cursor-pointer gap-3 rounded-lg px-3 py-2 transition-colors", i === index ? "bg-raised" : "bg-transparent")}
              >
                <span className="flex h-5 w-4 shrink-0 items-center justify-center text-muted">{item.icon}</span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex min-w-0 items-baseline gap-3">
                    <span className="min-w-0 flex-1 truncate text-sm text-ink">{item.label}</span>
                    {item.meta ? <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted">{item.meta}</span> : null}
                  </span>
                  {item.snippet ? <span className="line-clamp-2 text-[13px] leading-5 text-ink-2">{item.snippet}</span> : null}
                </span>
              </li>
            </Fragment>
          ))}
          {waitingFirst && items.length === 0 ? <li className="px-3 py-6 text-center text-sm text-muted">Searching every workspace</li> : null}
          {!waitingFirst && items.length === 0 ? (
            <li className="px-3 py-6 text-center text-sm text-muted">
              {q.length >= 2 ? `Nothing matches “${q}” in titles, briefs or results` : "Nothing matches"}
            </li>
          ) : null}
        </ul>

        <div className="flex h-10 shrink-0 items-center gap-4 border-t border-line px-4 text-xs text-muted">
          <span className="flex items-center gap-1">
            <Key>↑</Key>
            <Key>↓</Key>
            <span className="ml-0.5">to move</span>
          </span>
          <span className="flex items-center gap-1.5">
            <Key>Enter</Key> to open
          </span>
          <span className="flex items-center gap-1.5 max-sm:hidden">
            <Key>Esc</Key> to close
          </span>
          <span className="ml-auto truncate max-sm:hidden">
            {q.length === 1 ? "Type one more letter to search tasks" : "Searches every workspace you can see"}
          </span>
        </div>
      </div>
    </div>
  );
}

function TaskMeta({ t }: { t: SearchTaskHitDto }) {
  return (
    <>
      <span className="max-w-[160px] truncate">{t.workspaceName}</span>
      <span aria-hidden>·</span>
      <span className="font-mono" title={new Date(t.createdAt).toLocaleString()}>
        {ago(t.createdAt)}
      </span>
    </>
  );
}

function Key({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line-strong bg-raised px-1.5 font-mono text-[11px] leading-[18px] text-ink-2">{children}</kbd>;
}

/** The server marks matched words; they show in the primary text colour. */
function Snippet({ text }: { text: string }) {
  const parts = text.split(new RegExp(`(${MARK_START}[^${MARK_END}]*${MARK_END})`, "g"));
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith(MARK_START) ? (
          <mark key={i} className="bg-transparent font-medium text-ink">
            {p.slice(1, -1)}
          </mark>
        ) : (
          <Fragment key={i}>{p}</Fragment>
        ),
      )}
    </>
  );
}

/** A snippet that only repeats the title (a brief that is the title) adds nothing. */
function repeatsTitle(snippet: string, title: string): boolean {
  const plain = (s: string) => s.replace(/[\u0002\u0003]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().toLowerCase();
  const a = plain(snippet);
  const b = plain(title);
  return !a || b.includes(a) || (a.includes(b) && a.length - b.length < 12);
}

/** Words the person typed, read the way the server reads them: letters and digits. */
function words(q: string): string[] {
  return [...new Set(q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
}

/** Marks the start of each word that begins with one of the typed words. */
function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>;
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length);
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${escaped.join("|")})`, "giu");
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      <mark key={m.index} className="bg-transparent text-accent-ink">
        {m[0]}
      </mark>,
    );
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

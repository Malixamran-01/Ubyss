import type { ChatMessageDto } from "@ubyss/contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { Button, Loader, LoadingScreen, StatusGlyph } from "../../ui";
import { Prose } from "../../ui/Prose";
import { Shell } from "./FormPage";

/**
 * An embedded chat (MVP item 30), on its own page or in a site's frame. The conversation lives on the server; this
 * browser keeps its id and secret, so a reload picks it up again. Replies stream in as server-sent events.
 */
type Session = { sessionId: string; secret: string };
const keyOf = (token: string) => `ubyss-chat:${token.slice(0, 16)}`;

function kept(token: string): Session | null {
  try {
    const v = JSON.parse(localStorage.getItem(keyOf(token)) ?? "null") as Session | null;
    return v?.sessionId && v.secret ? v : null;
  } catch {
    return null;
  }
}

/** Follow a conversation's stream until no reply is pending. */
async function follow(token: string, s: Session, onMessages: (m: ChatMessageDto[]) => void, signal: AbortSignal) {
  const res = await fetch(`/v1/chats/${encodeURIComponent(token)}/sessions/${s.sessionId}/stream`, { headers: { "x-chat-secret": s.secret }, signal });
  if (!res.ok || !res.body) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += value;
    let cut: number;
    while ((cut = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, cut);
      buf = buf.slice(cut + 2);
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (event === "messages" && data) onMessages(JSON.parse(data) as ChatMessageDto[]);
      if (event === "idle") return;
    }
  }
}

export function ChatPage({ token }: { token: string }) {
  const framed = window.self !== window.top;
  const info = useQuery({ queryKey: ["chat", token], queryFn: () => api.chat(token), retry: false });
  const [session, setSession] = useState<Session | null>(() => kept(token));
  const [messages, setMessages] = useState<ChatMessageDto[]>([]);
  const [text, setText] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const stream = useRef<AbortController | null>(null);

  const watch = useCallback(
    (s: Session) => {
      stream.current?.abort();
      const ac = new AbortController();
      stream.current = ac;
      void follow(token, s, setMessages, ac.signal).catch(() => undefined);
    },
    [token],
  );

  // A kept conversation: load it, and follow any reply still on its way.
  useEffect(() => {
    if (!session) return;
    api
      .chatMessages(token, session.sessionId, session.secret)
      .then((m) => {
        setMessages(m);
        if (m.some((x) => x.status === "pending")) watch(session);
      })
      .catch(() => {
        localStorage.removeItem(keyOf(token));
        setSession(null);
      });
    return () => stream.current?.abort();
  }, [session, token, watch]);

  useEffect(() => {
    list.current?.lastElementChild?.scrollIntoView({ block: "end" });
  }, [messages]);

  const send = useMutation({
    mutationFn: async (body: string) => {
      let s = session;
      if (!s) {
        s = await api.openChat(token);
        localStorage.setItem(keyOf(token), JSON.stringify(s));
        setSession(s);
      }
      return { s, m: await api.sendChat(token, s.sessionId, s.secret, body) };
    },
    onSuccess: ({ s, m }) => {
      setMessages(m);
      setText("");
      watch(s);
    },
  });

  if (info.isLoading) return <LoadingScreen motion="signal" label="Opening chat" />;
  if (!info.data) {
    return (
      <Shell>
        <h1 className="m-0 text-lg font-medium">This chat is not available</h1>
        <p className="m-0 text-[13px] text-ink-2">It may be turned off, or the address cut short</p>
      </Shell>
    );
  }
  const pending = messages.some((m) => m.status === "pending");
  const submit = () => {
    if (text.trim() && !pending && !send.isPending) send.mutate(text.trim());
  };
  const restart = () => {
    stream.current?.abort();
    localStorage.removeItem(keyOf(token));
    setSession(null);
    setMessages([]);
  };

  return (
    <main className={framed ? "flex h-dvh flex-col bg-surface text-ink" : "grid min-h-dvh place-items-center bg-bg px-4 py-6 text-ink"}>
      <section
        aria-label={info.data.title}
        className={framed ? "flex min-h-0 flex-1 flex-col" : "flex h-[min(720px,90dvh)] w-full max-w-[480px] flex-col overflow-hidden rounded-2xl border border-line bg-surface"}
      >
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line px-4">
          <h1 className="m-0 truncate text-[14px] font-medium">{info.data.title}</h1>
          {messages.length ? (
            <button type="button" onClick={restart} className="text-xs text-ink-2 transition-colors hover:text-ink">
              New conversation
            </button>
          ) : null}
        </header>
        <ol ref={list} aria-live="polite" className="m-0 flex min-h-0 flex-1 list-none flex-col gap-3 overflow-y-auto p-4">
          {info.data.greeting ? (
            <li className="max-w-[85%] self-start rounded-xl bg-raised px-3 py-2 text-[13px]">
              <Prose text={info.data.greeting} />
            </li>
          ) : null}
          {messages.map((m) =>
            m.role === "user" ? (
              <li key={m.id} className="max-w-[85%] self-end whitespace-pre-wrap rounded-xl border border-accent-line bg-selected px-3 py-2 text-[13px]">
                {m.text}
              </li>
            ) : m.status === "pending" ? (
              <li key={m.id} className="flex items-center gap-2 self-start px-1 text-[13px] text-ink-2">
                <Loader size={14} label="Answering" /> Answering
              </li>
            ) : m.status === "failed" ? (
              <li key={m.id} className="flex items-center gap-1.5 self-start px-1 text-[13px] text-ink">
                <span className="text-bad">
                  <StatusGlyph glyph="fail" size={12} />
                </span>
                {m.text}
              </li>
            ) : (
              <li key={m.id} className="max-w-[85%] self-start rounded-xl bg-raised px-3 py-2 text-[13px]">
                <Prose text={m.text} />
              </li>
            ),
          )}
        </ol>
        <form
          className="flex shrink-0 items-end gap-2 border-t border-line p-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <textarea
            aria-label="Message"
            rows={1}
            value={text}
            maxLength={4000}
            placeholder="Write a message"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            className="max-h-32 min-h-9 flex-1 resize-none rounded-lg border border-line-strong bg-raised px-2.5 py-2 text-[13px] text-ink outline-none placeholder:text-muted focus:border-accent-ink"
          />
          <Button type="submit" variant="primary" disabled={!text.trim() || pending || send.isPending}>
            Send
          </Button>
        </form>
        {send.error ? (
          <p className="m-0 flex items-center gap-1.5 px-3 pb-3 text-xs text-ink">
            <span className="text-bad">
              <StatusGlyph glyph="fail" size={12} />
            </span>
            {send.error instanceof Error ? send.error.message : "Not sent"}
          </p>
        ) : null}
      </section>
    </main>
  );
}

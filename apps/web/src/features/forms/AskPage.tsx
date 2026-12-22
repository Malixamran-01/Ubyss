import { fieldProblem } from "@ubyss/contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../../lib/api";
import { Button, LoadingScreen, PlainErrorText, StatusGlyph } from "../../ui";
import { Prose } from "../../ui/Prose";
import { BriefInput } from "../workspaces/tasks/BriefInput";
import { Shell } from "./FormPage";

/**
 * The reply page of an ask step (MVP item 31), for anyone with its one-time link: the question, and an answer in
 * words, by choosing, or in fields. It takes one answer, until its deadline.
 */
export function AskPage({ token }: { token: string }) {
  const id = useId();
  const ask = useQuery({ queryKey: ["ask", token], queryFn: () => api.ask(token), retry: false });
  const [text, setText] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [tried, setTried] = useState(false);
  const send = useMutation({ mutationFn: (body: { answer?: string; answers?: Record<string, string> }) => api.answerAsk(token, body) });

  if (ask.isLoading) return <LoadingScreen motion="peek" label="Opening question" />;
  if (!ask.data) {
    return (
      <Shell>
        <h1 className="m-0 text-lg font-medium">This link does not work</h1>
        <p className="m-0 text-[13px] text-ink-2">It may be mistyped or cut short</p>
      </Shell>
    );
  }
  const a = ask.data;
  if (send.isSuccess || a.closed) {
    const answered = send.isSuccess || a.closed === "answered";
    return (
      <Shell>
        <span className="flex items-center gap-2">
          <span className={answered ? "text-good" : "text-muted"}>
            <StatusGlyph glyph={answered ? "done" : "off"} size={16} />
          </span>
          <span className="text-[13px] text-ink">{send.isSuccess ? "Answer sent" : answered ? "Already answered" : "The time to answer has passed"}</span>
        </span>
        <p className="m-0 text-[13px] text-ink-2">{a.workspace} has it from here</p>
      </Shell>
    );
  }
  const problems = a.reply === "form" ? a.fields.map((f) => {
    const v = answers[f.key] ?? "";
    if (!v.trim()) return f.required ? `${f.label}: needed` : null;
    return fieldProblem(f, v);
  }).filter(Boolean) : [];

  return (
    <Shell>
      <header className="flex flex-col gap-2">
        <span className="text-xs text-muted">
          A question from {a.workspace} · answer by{" "}
          <time dateTime={a.deadline} className="font-mono tabular-nums">
            {new Date(a.deadline).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
          </time>
        </span>
        <Prose text={a.question} />
      </header>
      {a.reply === "choice" ? (
        <div className="flex flex-wrap gap-2">
          {a.choices.map((c, i) => (
            <Button key={c} variant={i === 0 ? "primary" : "secondary"} disabled={send.isPending} onClick={() => send.mutate({ answer: c })}>
              {c}
            </Button>
          ))}
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setTried(true);
            if (a.reply === "form") {
              if (!problems.length) send.mutate({ answers });
            } else if (text.trim()) send.mutate({ answer: text });
          }}
        >
          {a.reply === "form" ? (
            a.fields.map((f) => (
              <div key={f.key} className="flex flex-col gap-1.5">
                <label htmlFor={`${id}-${f.key}`} className="text-[13px] text-ink-2">
                  {f.label}
                  {f.required ? null : <span className="text-muted"> · optional</span>}
                </label>
                <BriefInput id={`${id}-${f.key}`} field={f} value={answers[f.key] ?? ""} onChange={(v) => setAnswers((x) => ({ ...x, [f.key]: v }))} />
              </div>
            ))
          ) : (
            <textarea
              aria-label="Your answer"
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              className="w-full resize-y rounded-lg border border-line bg-surface px-2.5 py-2 text-[13px] text-ink outline-none hover:border-line-strong focus:border-accent-ink"
            />
          )}
          {tried && problems.length ? (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {problems.map((p) => (
                <li key={p} className="flex items-center gap-1.5 text-xs text-ink">
                  <span className="text-bad">
                    <StatusGlyph glyph="fail" size={12} />
                  </span>
                  {p!.replace(/\.$/, "")}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={send.isPending || (a.reply === "text" && !text.trim())}>
              {send.isPending ? "Sending…" : "Send answer"}
            </Button>
          </div>
        </form>
      )}
      {send.error ? <PlainErrorText raw={send.error} /> : null}
    </Shell>
  );
}

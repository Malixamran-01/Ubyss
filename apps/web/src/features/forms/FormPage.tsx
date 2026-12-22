import { fieldProblem, type InputField } from "@ubyss/contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { api } from "../../lib/api";
import { Button, Info, LoadingScreen, PlainErrorText, StatusGlyph } from "../../ui";
import { Prose } from "../../ui/Prose";
import { BriefInput } from "../workspaces/tasks/BriefInput";

/**
 * A hosted form (MVP item 29), open to anyone with its address: the task type's brief fields, one page at a time,
 * checked as they go with the same rules the server uses, then a finish page or the form's own address.
 */
export function FormPage({ token }: { token: string }) {
  const form = useQuery({ queryKey: ["public-form", token], queryFn: () => api.form(token), retry: false, staleTime: Infinity });
  const [page, setPage] = useState(1);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<Set<string>>(new Set());
  const send = useMutation({
    mutationFn: () => api.sendForm(token, answers),
    onSuccess: (done) => {
      if (done.redirect) window.location.assign(done.redirect);
    },
  });

  if (form.isLoading) return <LoadingScreen motion="peek" label="Opening form" />;
  if (!form.data) {
    return (
      <Shell>
        <h1 className="m-0 text-lg font-medium">This form is closed</h1>
        <p className="m-0 text-[13px] text-ink-2">The address may be old, or its owner turned it off</p>
      </Shell>
    );
  }
  const f = form.data;
  if (send.data && !send.data.redirect) {
    return (
      <Shell>
        <span className="flex items-center gap-2 text-good">
          <StatusGlyph glyph="done" size={16} />
          <span className="text-[13px] text-ink">Sent</span>
        </span>
        <Prose text={send.data.finish} />
      </Shell>
    );
  }
  const onPage = f.fields.filter((x) => (x.page ?? 1) === page);
  const problem = (x: InputField): string | null => {
    const v = answers[x.key] ?? "";
    if (!v.trim()) return x.required && !x.default ? "Needed" : null;
    return fieldProblem(x, v)?.replace(`${x.label} `, "").replace(/^must/, "Must").replace(/\.$/, "") ?? null;
  };
  const pageOk = onPage.every((x) => !problem(x));
  const last = page >= f.pages;
  const next = () => {
    setShown((s) => new Set([...s, ...onPage.map((x) => x.key)]));
    if (!pageOk) return;
    if (last) send.mutate();
    else setPage(page + 1);
  };

  return (
    <Shell>
      <header className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <h1 className="m-0 text-lg font-medium">{f.title}</h1>
          {f.pages > 1 ? (
            <span className="font-mono text-xs tabular-nums text-muted">
              {page} of {f.pages}
            </span>
          ) : null}
        </div>
        {page === 1 && f.intro ? <Prose text={f.intro} /> : null}
      </header>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          next();
        }}
      >
        {onPage.map((x) => (
          <FormField
            key={x.key}
            field={x}
            token={token}
            value={answers[x.key] ?? ""}
            error={shown.has(x.key) ? problem(x) : null}
            onChange={(v) => setAnswers((a) => ({ ...a, [x.key]: v }))}
          />
        ))}
        {send.error ? <PlainErrorText raw={send.error} /> : null}
        <div className="flex items-center gap-2 pt-1">
          {page > 1 ? (
            <Button type="button" variant="ghost" onClick={() => setPage(page - 1)}>
              Back
            </Button>
          ) : null}
          <span className="flex-1" />
          <Button type="submit" variant="primary" disabled={send.isPending}>
            {last ? (send.isPending ? "Sending…" : "Send") : "Next"}
          </Button>
        </div>
      </form>
    </Shell>
  );
}

function FormField({ field, token, value, error, onChange }: { field: InputField; token: string; value: string; error: string | null; onChange: (v: string) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const upload = useMutation({
    mutationFn: (file: File) => api.formUpload(token, file),
    onSuccess: (r, file) => {
      setName(file.name);
      onChange(r.link);
    },
  });
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="flex items-center gap-1.5 text-[13px] text-ink-2">
        {field.label}
        {field.required && !field.default ? null : <span className="text-muted">· optional</span>}
        {field.help ? <Info label={`About ${field.label}`}>{field.help}</Info> : null}
      </label>
      {field.type === "file" ? (
        <div className="flex items-center gap-2">
          <input
            id={id}
            type="file"
            className="text-[13px] text-ink-2 file:mr-3 file:h-8 file:rounded-lg file:border file:border-line file:bg-raised file:px-3 file:text-[13px] file:text-ink"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) upload.mutate(file);
            }}
          />
          {upload.isPending ? <span className="text-xs text-muted">Uploading…</span> : name ? <span className="truncate text-xs text-muted">{name}</span> : null}
        </div>
      ) : (
        <BriefInput id={id} field={field} value={value} onChange={onChange} invalid={!!error} />
      )}
      {upload.error ? <PlainErrorText raw={upload.error} compact /> : null}
      {error ? (
        <span className="flex items-center gap-1.5 text-xs text-ink">
          <span className="text-bad">
            <StatusGlyph glyph="fail" size={12} />
          </span>
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-dvh bg-bg px-4 py-10 text-ink sm:py-16">
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-6 rounded-2xl border border-line bg-surface p-6 sm:p-8">{children}</div>
    </main>
  );
}

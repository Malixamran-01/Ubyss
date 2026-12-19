import type { PermissionName } from "@ubyss/contract";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../../lib/api";
import { useMe } from "../../lib/auth";
import { usePageTitle } from "../../lib/page-title";
import { Button, cx, ErrorNote, Input, LoadingScreen } from "../../ui";
import { AgentIcon, CheckIcon, CloseIcon } from "../../ui/icons";
import { SCOPES } from "../settings/SettingsPage";

/** "ABCDEFGH" or "abcd-efgh" as the agent shows it: "ABCD-EFGH". */
const shown = (code: string) => {
  const c = code.replace(/[^A-Za-z]/g, "").toUpperCase();
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
};

/** The code as two keycaps, to compare at a glance with the one the agent shows. */
function CodeCaps({ code }: { code: string }) {
  const [a, b] = shown(code).split("-");
  const cap = "rounded-md border border-b-2 border-line-strong bg-raised px-2.5 py-1 font-mono text-[18px] tracking-[0.12em] text-ink";
  return (
    <span className="inline-flex items-center gap-2" aria-label={`Code ${shown(code)}`}>
      <kbd className={cap}>{a}</kbd>
      {b ? (
        <>
          <span className="text-muted" aria-hidden>
            –
          </span>
          <kbd className={cap}>{b}</kbd>
        </>
      ) : null}
    </span>
  );
}

/** One quiet card in the middle of the page, the way a sign-in asks. */
function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-[calc(var(--app-h)-0px)] items-start justify-center px-4 py-10 md:py-16">
      <section className="flex w-full max-w-[480px] flex-col rounded-2xl border border-line bg-surface">{children}</section>
    </main>
  );
}

/**
 * Where a person approves an agent that asked to connect (the Ubyss plugin in Claude Code, Codex and others):
 * the agent shows a code and a link here, the person checks what it may do, and the agent receives its own
 * access token. No one copies a token by hand.
 */
export function ConnectAgentPage() {
  usePageTitle("Connect an agent");
  const me = useMe();
  const fromLink = new URLSearchParams(location.search).get("code") ?? "";
  const [typed, setTyped] = useState(fromLink);
  const [code, setCode] = useState(fromLink);
  const ask = useQuery({ queryKey: ["device", code], queryFn: () => api.deviceRequest(code), enabled: !!code, retry: false });
  const [kept, setKept] = useState<PermissionName[] | null>(null);
  const scopes = kept ?? ask.data?.scopes.filter((s) => s.allowed).map((s) => s.scope) ?? [];
  const decide = useMutation({ mutationFn: (allow: boolean) => api.decideDevice(code, { allow, scopes }) });
  const enterAnother = () => {
    setCode("");
    setTyped("");
    decide.reset();
    history.replaceState(null, "", "/connect");
  };

  // No code yet, or the one in the link no longer works: type the one the agent shows.
  if (!code || ask.error) {
    return (
      <Frame>
        <form
          className="flex flex-col gap-5 p-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) setCode(typed.trim());
          }}
        >
          <div className="flex flex-col gap-1.5">
            <h1 className="m-0 text-[20px] font-medium tracking-[-0.01em]">Connect an agent</h1>
            <p className="m-0 text-sm text-ink-2">
              Enter the code your agent shows, such as Claude Code with the Ubyss plugin. It connects as you, {me.user.name}, in{" "}
              {me.org.name.replace(/\.$/, "")}.
            </p>
          </div>
          {ask.error ? <ErrorNote error={ask.error} /> : null}
          <label className="flex flex-col gap-1.5" htmlFor="device-code">
            <span className="text-sm font-medium text-ink">Code</span>
            <Input
              id="device-code"
              value={typed}
              onChange={(e) => setTyped(shown(e.target.value))}
              placeholder="ABCD-EFGH"
              className="h-11 font-mono text-[16px] tracking-[0.12em] uppercase"
              autoComplete="off"
              spellCheck={false}
              maxLength={9}
              autoFocus
              required
            />
          </label>
          <Button type="submit" variant="primary" size="lg">
            Continue
          </Button>
        </form>
      </Frame>
    );
  }

  if (ask.isLoading || !ask.data) {
    return (
      <Frame>
        <div className="py-10">
          <LoadingScreen motion="plug" label="Checking the code" />
        </div>
      </Frame>
    );
  }

  const client = ask.data.clientName;

  if (decide.isSuccess) {
    const allowed = decide.variables;
    return (
      <Frame>
        <div className="flex flex-col gap-4 p-6">
          <span className={cx("flex h-9 w-9 items-center justify-center rounded-lg bg-raised", allowed ? "text-good" : "text-ink-2")} aria-hidden>
            {allowed ? <CheckIcon size={16} /> : <CloseIcon size={16} />}
          </span>
          <div className="flex flex-col gap-1.5">
            <h1 className="m-0 text-[20px] font-medium tracking-[-0.01em]">{allowed ? `${client} is connected` : "Not connected"}</h1>
            <p className="m-0 text-sm text-ink-2">
              {allowed
                ? `Go back to ${client.split(" on ")[0]}: it picks this up by itself within a few seconds. You can close this page.`
                : "The agent gets nothing. You can close this page."}
            </p>
          </div>
          {allowed ? (
            <p className="m-0 border-t border-line-soft pt-4 text-xs text-muted">
              Its token lasts {ask.data.tokenDays} days. Remove it any time in{" "}
              <Link to="/settings" className="text-accent-ink">
                Settings, Access tokens
              </Link>
              .
            </p>
          ) : null}
        </div>
      </Frame>
    );
  }

  return (
    <Frame>
      <header className="flex flex-col gap-4 border-b border-line-soft p-6">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-raised text-ink-2" aria-hidden>
          <AgentIcon size={16} />
        </span>
        <div className="flex flex-col gap-1.5">
          <h1 className="m-0 text-[20px] font-medium tracking-[-0.01em]">Allow {client} to use Ubyss?</h1>
          <p className="m-0 text-sm text-ink-2">
            It acts as you, {me.user.name}, in {me.org.name.replace(/\.$/, "")}, and can never do more than you can.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <CodeCaps code={code} />
          <p className="m-0 text-xs text-muted">Allow only if this matches the code your agent shows, and you asked it to connect just now.</p>
        </div>
      </header>

      <fieldset className="m-0 flex flex-col border-0 p-0">
        <legend className="px-6 pt-5 pb-2 text-sm font-medium text-ink">What it may do</legend>
        <ul className="m-0 flex list-none flex-col px-3 pb-3">
          {ask.data.scopes.map(({ scope, allowed }) => {
            const s = SCOPES.find((x) => x.value === scope);
            const on = scopes.includes(scope);
            return (
              <li key={scope}>
                <label
                  className={cx(
                    "flex min-h-10 items-start gap-3 rounded-lg px-3 py-2.5 transition-colors duration-150",
                    allowed ? "cursor-pointer hover:bg-raised" : "cursor-not-allowed",
                  )}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5 shrink-0"
                    disabled={!allowed || decide.isPending}
                    checked={on}
                    onChange={(e) => setKept(e.target.checked ? [...scopes, scope] : scopes.filter((x) => x !== scope))}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className={cx("text-sm", allowed ? "text-ink" : "text-muted")}>{s?.label ?? scope}</span>
                    {!allowed ? (
                      <span className="text-xs text-muted">Your role cannot give this</span>
                    ) : s?.help ? (
                      <span className="text-xs text-muted">{s.help}</span>
                    ) : null}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>

      <footer className="flex flex-col gap-4 border-t border-line-soft p-6">
        <p className="m-0 text-xs text-muted">
          It gets its own access token for {ask.data.tokenDays} days. You can remove it any time in Settings, Access tokens.
        </p>
        <ErrorNote error={decide.error} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={enterAnother} className="text-sm text-ink-2 transition-colors duration-150 hover:text-ink">
            Use another code
          </button>
          <div className="flex gap-2">
            <Button disabled={decide.isPending} onClick={() => decide.mutate(false)}>
              Don’t allow
            </Button>
            <Button variant="primary" disabled={decide.isPending || !scopes.length} onClick={() => decide.mutate(true)}>
              {decide.isPending ? "Allowing…" : "Allow"}
            </Button>
          </div>
        </div>
      </footer>
    </Frame>
  );
}

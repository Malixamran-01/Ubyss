import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { InvitePage, ResetPasswordPage, SetupPage, SignInPage } from "../features/auth/AuthScreens";
import { api, setSignedOutHandler } from "../lib/api";
import { authKey } from "../lib/auth";
import { realtime } from "../lib/realtime";
import { ErrorNote, Loader } from "../ui";
import { AppShell } from "./AppShell";
import { FormPage } from "../features/forms/FormPage";
import { AskPage } from "../features/forms/AskPage";
import { ChatPage } from "../features/forms/ChatPage";

/** Shows setup, sign-in or an invite until someone is signed in, then the app. */
export function AuthGate() {
  const qc = useQueryClient();
  const state = useQuery({ queryKey: authKey, queryFn: api.authState, staleTime: 60_000 });
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  useEffect(() => {
    setSignedOutHandler(() => void qc.invalidateQueries({ queryKey: authKey }));
  }, [qc]);

  // Live updates need a session, so the socket follows sign-in and sign-out.
  const signedIn = !!state.data?.me;
  useEffect(() => {
    if (signedIn) realtime.start();
    else realtime.stop();
  }, [signedIn]);

  // A hosted form is for anyone with its address, signed in or not (MVP item 29).
  const formToken = /^\/f\/([^/]+)/.exec(pathname)?.[1];
  if (formToken) return <FormPage token={decodeURIComponent(formToken)} />;
  // An ask step's reply link, the same for anyone (MVP item 31).
  const askToken = /^\/r\/([^/]+)/.exec(pathname)?.[1];
  if (askToken) return <AskPage token={decodeURIComponent(askToken)} />;
  // An embedded chat, on its own page or in a site's frame (MVP item 30).
  const chatToken = /^\/c\/([^/]+)$/.exec(pathname)?.[1];
  if (chatToken) return <ChatPage token={decodeURIComponent(chatToken)} />;
  if (state.isLoading) return (
    <main className="grid min-h-[calc(100dvh-var(--bar-h))] place-items-center text-ink">
      <Loader size={112} motion="peek" label="Starting Ubyss" />
    </main>
  );
  if (state.error || !state.data) {
    return (
      <main className="mx-auto max-w-md px-4 py-20">
        <ErrorNote error={state.error ?? new Error("Could not reach the server.")} />
      </main>
    );
  }
  // A reset link opens its page whether or not someone is signed in on this browser.
  const reset = /^\/reset\/([^/]+)/.exec(pathname)?.[1];
  if (reset) return <ResetPasswordPage token={decodeURIComponent(reset)} />;
  const invite = /^\/invite\/([^/]+)/.exec(pathname)?.[1];
  if (invite) return <InvitePage token={decodeURIComponent(invite)} state={state.data} />;
  if (state.data.setupRequired) return <SetupPage state={state.data} />;
  if (!state.data.me) return <SignInPage state={state.data} />;
  return <AppShell />;
}

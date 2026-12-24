import type { AuthStateDto, MfaChallengeDto } from "@ubyss/contract";
import { usePageTitle } from "../../lib/page-title";
import { Brand, useBrand } from "../../ui/brand";
import { browserSupportsWebAuthn, startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, useEffect, type ReactNode } from "react";
import { api } from "../../lib/api";
import { Button, ErrorNote, Field, Input } from "../../ui";

/** Centered card on the warm background, with the Ubyss mark. */
function AuthCard({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children: ReactNode }) {
  const brand = useBrand();
  return (
    <main className="flex min-h-[var(--app-h)] items-center justify-center bg-bg px-4 py-10">
      <div className="flex w-full max-w-[420px] flex-col gap-6">
        <Brand height={36} className="justify-center" />
        <section className="flex flex-col gap-5 rounded-2xl border border-line bg-surface p-7">
          <header className="flex flex-col gap-1.5">
            <h1 className="m-0 text-[22px] font-medium tracking-[-0.01em]">{title}</h1>
            {subtitle ? <p className="m-0 text-sm text-muted">{subtitle}</p> : null}
          </header>
          {children}
        </section>
        {brand && brand.name !== "Ubyss" && brand.poweredBy ? <p className="m-0 text-center text-xs text-muted">Powered by Ubyss</p> : null}
      </div>
    </main>
  );
}

const useRefreshAuth = () => {
  const qc = useQueryClient();
  return () => qc.invalidateQueries();
};

export function SetupPage({ state }: { state: AuthStateDto }) {
  usePageTitle("Set up");
  const refresh = useRefreshAuth();
  const [form, setForm] = useState({ name: "", email: "", password: "", orgName: "", setupCode: "" });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const setup = useMutation({
    mutationFn: () => {
      const { setupCode, orgName, ...rest } = form;
      return api.setup({ ...rest, ...(orgName.trim() ? { orgName } : {}), ...(state.setupCodeRequired ? { setupCode } : {}) });
    },
    onSuccess: refresh,
  });

  return (
    <AuthCard title="Set up Ubyss" subtitle="Create the owner account for this instance. You can invite your team afterwards.">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setup.mutate();
        }}
      >
        <Field label="Your name" htmlFor="setup-name">
          <Input id="setup-name" autoComplete="name" value={form.name} onChange={set("name")} required />
        </Field>
        <Field label="Email" htmlFor="setup-email">
          <Input id="setup-email" type="email" autoComplete="email" value={form.email} onChange={set("email")} required />
        </Field>
        <Field label="Password" htmlFor="setup-password" help="At least 10 characters.">
          <Input id="setup-password" type="password" autoComplete="new-password" minLength={10} value={form.password} onChange={set("password")} required />
        </Field>
        <Field label="Organisation name (optional)" htmlFor="setup-org">
          <Input id="setup-org" placeholder="My organisation" value={form.orgName} onChange={set("orgName")} />
        </Field>
        {state.setupCodeRequired ? (
          <Field label="Setup code" htmlFor="setup-code" help="Printed in the server log. It proves you run this server.">
            <Input id="setup-code" inputMode="numeric" className="font-mono" value={form.setupCode} onChange={set("setupCode")} required />
          </Field>
        ) : null}
        <ErrorNote error={setup.error} />
        <Button type="submit" variant="primary" size="lg" disabled={setup.isPending}>
          {setup.isPending ? "Creating…" : "Create owner account"}
        </Button>
      </form>
    </AuthCard>
  );
}

function Providers({ state }: { state: AuthStateDto }) {
  if (state.providers.length === 0) return null;
  return (
    <>
      <div className="flex flex-col gap-2">
        {state.providers.map((p) => (
          <a
            key={p.id}
            href={p.startUrl}
            className="flex h-10 items-center justify-center rounded-[9px] border border-line-strong bg-surface text-sm font-semibold text-ink no-underline hover:bg-sunken hover:text-ink"
          >
            Continue with {p.name}
          </a>
        ))}
      </div>
      <div className="flex items-center gap-3 text-xs text-muted">
        <span className="h-px flex-1 bg-line" />
        or with email
        <span className="h-px flex-1 bg-line" />
      </div>
    </>
  );
}

export function SignInPage({ state }: { state: AuthStateDto }) {
  usePageTitle("Sign in");
  const refresh = useRefreshAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [second, setSecond] = useState<MfaChallengeDto | null>(null);
  const [joining,setJoining]=useState(false);
  const [forgot, setForgot] = useState(false);
  const providerError = new URLSearchParams(location.search).get("error");
  const signIn = useMutation({
    mutationFn: () => api.signIn({ email, password }),
    onSuccess: async (r) => {
      if ("mfaRequired" in r) setSecond(r.mfaRequired);
      else await refresh();
    },
  });
  const passkey = useMutation({
    mutationFn: async () => {
      const { challengeId, options } = await api.passkeySignInOptions();
      const response = await startAuthentication({ optionsJSON: options as PublicKeyCredentialRequestOptionsJSON });
      return api.passkeySignIn({ challengeId, response });
    },
    onSuccess: refresh,
  });

  if (second) return <SecondStep challenge={second} onBack={() => setSecond(null)} onDone={refresh} />;
  if (joining && state.cloudSignup) return <CloudSignup initial={email} back={()=>setJoining(false)}/>;
  if (forgot) return <ForgotPassword state={state} email={email} onBack={() => setForgot(false)} />;

  return (
    <AuthCard title="Sign in" subtitle="Welcome back.">
      {providerError ? <ErrorNote error={new Error(providerError)} /> : null}
      <Providers state={state} />
      {browserSupportsWebAuthn() && (
        <>
          <Button size="lg" disabled={passkey.isPending} onClick={() => passkey.mutate()}>
            {passkey.isPending ? "Waiting for your passkey…" : "Sign in with a passkey"}
          </Button>
          <ErrorNote error={passkey.error && !isCancel(passkey.error) ? passkey.error : null} />
          <div className="flex items-center gap-3 text-xs text-muted" aria-hidden>
            <span className="h-px flex-1 bg-line" />
            or
            <span className="h-px flex-1 bg-line" />
          </div>
        </>
      )}
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          signIn.mutate();
        }}
      >
        <Field label="Email" htmlFor="signin-email">
          <Input id="signin-email" type="email" autoComplete="username webauthn" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <Field
          label="Password"
          htmlFor="signin-password"
          help={
            <button type="button" onClick={() => setForgot(true)} className="text-accent-ink hover:underline">
              Forgot your password?
            </button>
          }
        >
          <Input id="signin-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <ErrorNote error={signIn.error} />
        <Button type="submit" variant="primary" size="lg" disabled={signIn.isPending}>
          {signIn.isPending ? "Signing in…" : "Sign in"}
        </Button>
      </form>
      {state.cloudSignup ? <Button variant="quiet" onClick={()=>setJoining(true)}>Create a Cloud organisation</Button> :
        <p className="m-0 text-center text-xs text-muted">{state.registration==="closed"?"Registration is closed. Existing members can still sign in.":state.registration==="invite_only"?"Registration is by invitation only.":state.edition==="cloud"&&state.providers.length?"Use a sign-in provider or an invitation to join.":"New here? Ask an owner for an invite link."}</p>}
    </AuthCard>
  );
}

/** "Forgot password": emails a link when the server can send email; otherwise says who can make one. */
function ResendCode({send}:{send:()=>Promise<unknown>}){
  const [seconds,setSeconds]=useState(60);
  const retry=useMutation({mutationFn:send,onSuccess:()=>setSeconds(60)});
  useEffect(()=>{
    if(!seconds)return;
    const timer=setTimeout(()=>setSeconds(n=>n-1),1000);
    return ()=>clearTimeout(timer);
  },[seconds]);
  return <div>
    <Button type="button" variant="quiet" disabled={seconds>0||retry.isPending} onClick={()=>retry.mutate()}>
      {seconds?"Resend code in "+seconds+"s":"Resend code"}
    </Button>
    <ErrorNote error={retry.error}/>
  </div>;
}

function CloudSignup({initial,back}:{initial:string;back:()=>void}){
  const refresh=useRefreshAuth();
  const [form,setForm]=useState({email:initial,name:"",orgName:"",password:"",code:""});
  const send=useMutation({mutationFn:()=>api.signupCode(form.email)});
  const join=useMutation({mutationFn:()=>api.signup(form),onSuccess:refresh});
  const fields = [
    ["code","Verification code","text"],["name","Your name","text"],
    ["orgName","Organisation name","text"],["password","Password","password"]
  ] as const;
  return <AuthCard title="Create a Cloud organisation">
    <form className="flex flex-col gap-4" onSubmit={e=>{e.preventDefault();if(send.isSuccess)join.mutate();else send.mutate();}}>
      <Field label="Email" htmlFor="join-email"><Input type="email" id="join-email" required readOnly={send.isSuccess}
        value={form.email} onChange={e=>setForm({...form,email:e.target.value})}/></Field>
      {send.isSuccess&&<>
        <p className="m-0 text-sm text-ink-2">Check your email for a code. It expires in 20 minutes. If you already have an account, sign in.</p>
        <ResendCode send={()=>api.signupCode(form.email)}/>
        {fields.map(([key,label,type])=><Field key={key} htmlFor={"join-"+key} label={label}>
          <Input id={"join-"+key} required type={type} autoComplete={key==="password"?"new-password":key==="code"?"one-time-code":"off"}
            value={form[key]} onChange={e=>setForm({...form,[key]:e.target.value})}/>
        </Field>)}
      </>}
      <ErrorNote error={send.error??join.error}/>
      <Button type="submit" variant="primary" busy={send.isPending||join.isPending}>{send.isSuccess?"Create organisation":"Email me a code"}</Button>
      <Button variant="quiet" onClick={back}>Back to sign-in</Button>
    </form>
  </AuthCard>;
}

function ForgotPassword({ state, email: initial, onBack }: { state: AuthStateDto; email: string; onBack: () => void }) {
  usePageTitle("Reset your password");
  const [email, setEmail] = useState(initial);
  const send = useMutation({ mutationFn: () => api.requestPasswordReset(email) });
  if (!state.passwordResetByEmail) {
    return (
      <AuthCard title="Reset your password" subtitle="This server does not send email.">
        <p className="m-0 text-sm text-ink-2">
          Ask an owner of your organisation for a reset link. They create one in Settings, Members, from the ⋯ menu beside
          your name. It works once, for a day.
        </p>
        <Button size="lg" onClick={onBack}>Back to sign in</Button>
      </AuthCard>
    );
  }
  if (send.isSuccess) {
    return (
      <AuthCard title="Check your email" subtitle={email}>
        <p className="m-0 text-sm text-ink-2">
          If this address has an account, a link to choose a new password is on its way. It works once, for 30 minutes.
          Nothing arrived? Check spam, or ask an owner of your organisation for a link.
        </p>
        <Button size="lg" onClick={onBack}>Back to sign in</Button>
      </AuthCard>
    );
  }
  return (
    <AuthCard title="Reset your password" subtitle="We will email you a link to choose a new one.">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          send.mutate();
        }}
      >
        <Field label="Email" htmlFor="forgot-email">
          <Input id="forgot-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <ErrorNote error={send.error} />
        <Button type="submit" variant="primary" size="lg" disabled={send.isPending}>
          {send.isPending ? "Sending…" : "Email me a link"}
        </Button>
        <Button size="lg" onClick={onBack}>Back to sign in</Button>
      </form>
    </AuthCard>
  );
}

/** The page a reset link opens: choose a new password, then sign in with it. */
export function ResetPasswordPage({ token }: { token: string }) {
  usePageTitle("Choose a new password");
  const qc = useQueryClient();
  const link = useQuery({ queryKey: ["password-reset", token], queryFn: () => api.checkPasswordReset(token), retry: false });
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const save = useMutation({ mutationFn: () => api.completePasswordReset(token, password) });
  const toSignIn = () => {
    history.replaceState(null, "", "/");
    void qc.invalidateQueries();
  };
  if (link.isLoading) return null;
  if (link.error) {
    return (
      <AuthCard title="This link has expired" subtitle="Reset links work once and expire.">
        <Button size="lg" variant="primary" onClick={toSignIn}>Ask for a new one</Button>
      </AuthCard>
    );
  }
  if (save.isSuccess) {
    return (
      <AuthCard title="Password changed" subtitle={save.data.email}>
        <p className="m-0 text-sm text-ink-2">You are signed out everywhere. Sign in with the new password.</p>
        <Button size="lg" variant="primary" onClick={toSignIn}>Sign in</Button>
      </AuthCard>
    );
  }
  const mismatch = !!again && again !== password;
  return (
    <AuthCard title="Choose a new password" subtitle={link.data?.email}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!mismatch) save.mutate();
        }}
      >
        <input type="email" autoComplete="username" value={link.data?.email ?? ""} readOnly hidden />
        <Field label="New password" htmlFor="reset-password" help="At least 10 characters.">
          <Input id="reset-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} autoFocus />
        </Field>
        <Field label="The same again" htmlFor="reset-again" help={mismatch ? "The two passwords are different" : undefined}>
          <Input id="reset-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required />
        </Field>
        <ErrorNote error={save.error} />
        <Button type="submit" variant="primary" size="lg" disabled={save.isPending || mismatch}>
          {save.isPending ? "Saving…" : "Set the new password"}
        </Button>
      </form>
    </AuthCard>
  );
}

/** A closed or cancelled passkey prompt is not an error worth showing. */
const isCancel = (err: unknown) => err instanceof Error && (err.name === "NotAllowedError" || err.name === "AbortError");

function SecondStep({ challenge, onBack, onDone }: { challenge: MfaChallengeDto; onBack: () => void; onDone: () => Promise<unknown> }) {
  const hasTotp = challenge.methods.includes("totp");
  const hasPasskey = challenge.methods.includes("passkey") && !!challenge.passkeyOptions && browserSupportsWebAuthn();
  const [mode, setMode] = useState<"totp" | "recovery">("totp");
  const [code, setCode] = useState("");
  const submit = useMutation({
    mutationFn: () => api.completeSignIn({ ticket: challenge.ticket, ...(mode === "totp" ? { code } : { recoveryCode: code }) }),
    onSuccess: onDone,
  });
  const passkey = useMutation({
    mutationFn: async () => {
      const response = await startAuthentication({ optionsJSON: challenge.passkeyOptions as PublicKeyCredentialRequestOptionsJSON });
      return api.completeSignIn({ ticket: challenge.ticket, passkey: response });
    },
    onSuccess: onDone,
  });

  return (
    <AuthCard title="One more step" subtitle={hasTotp ? "Enter the code from your authenticator app." : "Confirm it is you with your passkey."}>
      {hasPasskey && (
        <Button variant={hasTotp ? "secondary" : "primary"} size="lg" disabled={passkey.isPending} onClick={() => passkey.mutate()}>
          {passkey.isPending ? "Waiting for your passkey…" : "Use a passkey"}
        </Button>
      )}
      <ErrorNote error={passkey.error && !isCancel(passkey.error) ? passkey.error : null} />
      {hasTotp && (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit.mutate();
          }}
        >
          <Field label={mode === "totp" ? "Six-digit code" : "Recovery code"} htmlFor="mfa-code">
            <Input
              id="mfa-code"
              value={code}
              onChange={(e) => setCode(mode === "totp" ? e.target.value.replace(/\D/g, "").slice(0, 6) : e.target.value)}
              inputMode={mode === "totp" ? "numeric" : "text"}
              autoComplete="one-time-code"
              placeholder={mode === "totp" ? "123456" : "abcde-fghij"}
              required
              autoFocus
              className="font-mono tracking-widest"
            />
          </Field>
          <ErrorNote error={submit.error} />
          <Button type="submit" variant="primary" size="lg" disabled={submit.isPending || (mode === "totp" && code.length !== 6)}>
            {submit.isPending ? "Checking…" : "Continue"}
          </Button>
          <button
            type="button"
            className="self-start text-xs font-semibold text-accent-ink hover:underline"
            onClick={() => {
              setMode(mode === "totp" ? "recovery" : "totp");
              setCode("");
            }}
          >
            {mode === "totp" ? "Lost your phone? Use a recovery code" : "Use the authenticator app instead"}
          </button>
        </form>
      )}
      <button type="button" className="self-center text-xs text-muted hover:underline" onClick={onBack}>
        Back to sign-in
      </button>
    </AuthCard>
  );
}

export function InvitePage({ token, state }: { token: string; state: AuthStateDto }) {
  usePageTitle("Join");
  const refresh = useRefreshAuth();
  const info = useQuery({ queryKey: ["invite", token], queryFn: () => api.inviteInfo(token), retry: false });
  const [form, setForm] = useState({ name: "", email: "", password: "", code:"" });
  const send=useMutation({mutationFn:()=>api.signupCode(info.data!.email!,token)});
  const accept = useMutation({
    mutationFn: () => api.acceptInvite(token, state.me ? {} : { ...form, email: form.email || info.data?.email || "" }),
    onSuccess: async () => {
      history.replaceState(null, "", "/");
      await refresh();
    },
  });

  if(state.registration==="closed")return <AuthCard title="Registration is closed"><a href="/sign-in">Go to sign-in</a></AuthCard>;
  if (info.isLoading) return <AuthCard title="Opening your invite…">{null}</AuthCard>;
  if (info.error || !info.data) {
    return (
      <AuthCard title="This invite does not work" subtitle="It may have expired, been used, or been revoked. Ask for a new link.">
        <a href="/" className="text-sm font-semibold">
          Go to sign-in
        </a>
      </AuthCard>
    );
  }
  const { orgName, role, email } = info.data;
  const subtitle = (
    <>
      You are invited to <strong className="text-ink">{orgName}</strong> as {role === "owner" || role === "editor" ? "an" : "a"} <strong className="text-ink">{role}</strong>.
    </>
  );

  if (state.me) {
    if(state.edition==="cloud" && email!==state.me.user.email)return <AuthCard title="Use the invited account" subtitle={subtitle}>
      <p className="text-sm text-ink-2">Sign out and open this invitation with {email}.</p>
      <a href="/">Back to Ubyss</a>
    </AuthCard>;
    return (
      <AuthCard title="Join the organisation" subtitle={subtitle}>
        <p className="m-0 text-sm text-muted">You are signed in as {state.me.user.email}.</p>
        <ErrorNote error={accept.error} />
        <Button variant="primary" size="lg" disabled={accept.isPending} onClick={() => accept.mutate()}>
          Join {orgName}
        </Button>
      </AuthCard>
    );
  }

  if(state.edition==="cloud" && (!email||!state.inviteEmail))return <AuthCard title="Join the organisation" subtitle={subtitle}>
    <Providers state={state}/>
    <p className="text-sm text-ink-2">{!email?"Ask the owner for an invitation addressed to your email.":"Email verification is unavailable. Use a sign-in provider or contact the owner."}</p>
    <a href="/sign-in">Go to sign-in</a>
  </AuthCard>;
  if(state.edition==="cloud"&&!send.isSuccess)return <AuthCard title="Verify your email" subtitle={subtitle}>
    <Providers state={state}/>
    <p className="text-sm text-ink-2">Send a code to {email} to create your account.</p>
    <ErrorNote error={send.error}/>
    <Button variant="primary" busy={send.isPending} onClick={()=>send.mutate()}>Email me a code</Button>
    <a href="/sign-in">Sign in to an existing account</a>
  </AuthCard>;
  return (
    <AuthCard title="Create your account" subtitle={subtitle}>
      <Providers state={state} />
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          accept.mutate();
        }}
      >
        {state.edition==="cloud"&&<>
          <Field label="Verification code" htmlFor="inv-code" help="The code expires in 20 minutes.">
            <Input id="inv-code" autoComplete="one-time-code" value={form.code} required onChange={e=>setForm({...form,code:e.target.value})}/>
          </Field>
          <ResendCode send={()=>api.signupCode(email!,token)}/>
        </>}
        <Field label="Your name" htmlFor="inv-name">
          <Input id="inv-name" autoComplete="name" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} required />
        </Field>
        <Field label="Email" htmlFor="inv-email">
          <Input
            id="inv-email"
            type="email"
            autoComplete="email"
            value={email ?? form.email}
            readOnly={!!email}
            onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
            required
          />
        </Field>
        <Field label="Password" htmlFor="inv-password" help="At least 10 characters.">
          <Input id="inv-password" type="password" autoComplete="new-password" minLength={10} value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} required />
        </Field>
        <ErrorNote error={accept.error} />
        <Button type="submit" variant="primary" size="lg" disabled={accept.isPending}>
          {accept.isPending ? "Joining…" : `Join ${orgName}`}
        </Button>
      </form>
      <p className="m-0 text-center text-xs text-muted">
        Already have an account? <a href="/sign-in">Sign in</a>, then open this link again.
      </p>
    </AuthCard>
  );
}

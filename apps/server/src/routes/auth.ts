import { UbyssError, isPermission, SESSION_DAYS, type Ubyss, type Principal } from "@ubyss/core";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { LEGACY_SESSION_COOKIE, param, principal, RateLimiter, SESSION_COOKIE } from "../auth/guard";
import type { IdentityProviders } from "../auth/oidc";
import type { SamlSignIn } from "../auth/saml";
import {Billing,Paddle,command} from "../billing";

export interface AuthRouteOptions {
  ubyss: Ubyss;
  providers: IdentityProviders;
  saml: SamlSignIn | null;
  secureCookies: boolean;
  /** Required to set up an instance that listens beyond localhost. */
  setupCode: string | null;
}

const PUBLIC = { guard: { auth: "public" as const } };
const USER = { guard: { auth: "user" as const } };

export function authRoutes(app: FastifyInstance, opts: AuthRouteOptions) {
  const { ubyss, providers, saml } = opts;
  const limiter = new RateLimiter(10, 5 * 60_000);
  const env=process.env;
  const billing=ubyss.plans.edition==="cloud"&&env.UBYSS_PADDLE_KEY
    ? new Billing(ubyss.db,new Paddle(env)):null;
  if(billing){
    let running:Promise<void>|undefined;
    const timer=setInterval(()=>{
      if(!running)running=billing.tick().catch(()=>app.log.error("Billing reconciliation failed")).finally(()=>{running=undefined;});
    },5000);
    timer.unref();
    app.addHook("onClose",async()=>{clearInterval(timer);await running;});
  }
  const owner={guard:{auth:"user" as const,perm:"org:manage" as const}};
  const billingOwner=(req:FastifyRequest)=>{
    const actor=principal(req);
    if(actor.via!=="session"||actor.role!=="owner")throw new UbyssError(403,"Sign in as the organisation owner");
    return actor;
  };
  const billingLimit=new RateLimiter(20,60000);
  // Read subscription status for the signed-in organisation owner.
  app.get("/v1/org/billing",{config:owner},async(req,reply)=>{
    const actor=billingOwner(req);
    reply.header("Cache-Control","no-store");
    return billing?billing.view(actor):{enabled:false};
  });
  // Start checkout, review a quote or manage this organisation's subscription.
  app.post("/v1/org/billing",{config:owner},async(req,reply)=>{
    const actor=billingOwner(req);
    if(!billing)throw new UbyssError(404,"Billing is unavailable");
    billingLimit.check(actor.orgId);
    reply.header("Cache-Control","no-store");
    const body=command.extend({expectedOrg:z.string().uuid()}).parse(req.body);
    if(body.expectedOrg!==actor.orgId)throw new UbyssError(409,"Organisation changed","Reopen settings before managing billing.");
    return billing.execute(actor,body);
  });
  app.register(async scope=>{
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("application/json",{parseAs:"buffer",bodyLimit:524288},(_req,body,done)=>done(null,body));
    // Accept an authenticated Paddle event for asynchronous reconciliation.
    scope.post("/v1/billing/paddle",{config:PUBLIC},async(req)=>{
      if(!billing)throw new UbyssError(404,"Billing is unavailable");
      await billing.receive(req.body as Buffer,String(req.headers["paddle-signature"]??""));
      return {ok:true};
    });
  });
  const meta = (req: FastifyRequest) => ({ userAgent: req.headers["user-agent"], ip: req.ip });

  const setCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: opts.secureCookies,
      maxAge: SESSION_DAYS * 86_400,
    });

  const signedIn = async (reply: FastifyReply, session: { token: string; principal: Principal }) => {
    setCookie(reply, session.token);
    return ubyss.accounts.me(session.principal);
  };

  app.get("/v1/auth/state", { config: PUBLIC }, async (req) => ({
    edition: ubyss.plans.edition,
    cloudSignup: ubyss.accounts.cloudSignup,
    registration: ubyss.accounts.registration.mode,
    inviteEmail: ubyss.accounts.inviteEmail,
    setupRequired: await ubyss.accounts.setupRequired(),
    setupCodeRequired: !!opts.setupCode,
    providers: [...providers.list(), ...(saml ? [saml.provider()] : [])],
    passwordResetByEmail: ubyss.passwordResets.emailEnabled,
    me: req.principal ? await ubyss.accounts.me(req.principal) : null,
  }));

  app.post("/v1/auth/setup", { config: PUBLIC }, async (req, reply) => {
    limiter.check(`setup:${req.ip}`);
    const body = z
      .object({ name: z.string(), email: z.string(), password: z.string(), orgName: z.string().optional(), setupCode: z.string().optional() })
      .parse(req.body);
    if (opts.setupCode && body.setupCode?.trim() !== opts.setupCode) {
      throw new UbyssError(403, "Setup code needed", "Enter the setup code printed in the server log.");
    }
    return signedIn(reply, await ubyss.accounts.setup(body, meta(req)));
  });

  // Request a verification code for Cloud registration or an email-bound invitation.
  app.post("/v1/auth/signup/code", { config: PUBLIC }, async req => {
    limiter.check(`signup-code:${req.ip}`);
    const {email,invite}=z.object({email:z.string().trim().max(254).email(),invite:z.string().min(1).max(128).optional()}).parse(req.body);
    await ubyss.accounts.requestSignup(email,req.ip,invite);
    return {ok:true};
  });
  // Create an independent Cloud organisation with a verified email.
  app.post("/v1/auth/signup", { config: PUBLIC }, async (req,reply) => {
    limiter.check(`signup:${req.ip}`);
    const body=z.object({email:z.string().trim().max(254).email(),name:z.string().trim().min(1).max(100),
      orgName:z.string().trim().min(1).max(120),password:z.string().max(1024),code:z.string().trim().max(64)}).parse(req.body);
    return signedIn(reply,await ubyss.accounts.signup(body,meta(req)));
  });
  // Read the current organisation's edition, effective allowances and measured usage.
  app.get("/v1/org/plan", {config:{guard:{auth:"user" as const,perm:"org:manage" as const}}}, async req =>
    ubyss.plans.report(principal(req).orgId));
  // Restore missing admissions in the current usage period without duplicating recorded runs.
  app.post("/v1/org/plan/reconcile", {config:{guard:{auth:"user" as const,perm:"org:manage" as const}}}, async req =>
    ({restored:await ubyss.plans.reconcile(principal(req).orgId)}));

  app.post("/v1/auth/sign-in", { config: PUBLIC }, async (req, reply) => {
    const body = z.object({ email: z.string(), password: z.string() }).parse(req.body);
    limiter.check(`sign-in:${req.ip}:${body.email.toLowerCase()}`);
    const result = await ubyss.accounts.signIn(body, meta(req));
    // With a second factor on, no cookie yet: the client finishes with /v1/auth/mfa (ACC-002).
    if ("mfaRequired" in result) return result;
    return signedIn(reply, result);
  });

  app.post("/v1/auth/mfa", { config: PUBLIC }, async (req, reply) => {
    const body = z
      .object({ ticket: z.string().max(200), code: z.string().max(20).optional(), recoveryCode: z.string().max(40).optional(), passkey: z.unknown().optional() })
      .parse(req.body);
    limiter.check(`mfa:${req.ip}`);
    return signedIn(reply, await ubyss.accounts.completeSignIn(body, meta(req)));
  });

  // Passwordless sign-in with a passkey (ACC-002).
  app.post("/v1/auth/passkey/options", { config: PUBLIC }, async (req) => {
    limiter.check(`passkey:${req.ip}`);
    return ubyss.mfa.passkeySignInOptions();
  });
  app.post("/v1/auth/passkey", { config: PUBLIC }, async (req, reply) => {
    const body = z.object({ challengeId: z.string().uuid(), response: z.record(z.string(), z.unknown()) }).parse(req.body);
    return signedIn(reply, await ubyss.accounts.signInWithPasskey(body, meta(req)));
  });

  // Emails a single-use link to choose a new password. Answers the same whether or not the address has an account.
  app.post("/v1/auth/password-reset", { config: PUBLIC }, async (req, reply) => {
    const body = z.object({ email: z.string().max(320) }).parse(req.body);
    limiter.check(`reset:${req.ip}`);
    limiter.check(`reset:${body.email.trim().toLowerCase()}`);
    await ubyss.passwordResets.request(body.email);
    return reply.code(202).send({ sent: true });
  });

  // Whether a password reset link still works, and whose password it sets.
  app.get("/v1/auth/password-reset/:token", { config: PUBLIC }, async (req) => {
    limiter.check(`reset-check:${req.ip}`);
    return ubyss.passwordResets.check(param("token")(req)!);
  });

  // Sets a new password from a reset link, then signs the person out everywhere.
  app.post("/v1/auth/password-reset/:token", { config: PUBLIC }, async (req) => {
    limiter.check(`reset-use:${req.ip}`);
    return ubyss.passwordResets.complete(param("token")(req)!, z.object({ password: z.string() }).parse(req.body).password);
  });

  // An agent (such as the Ubyss plugin) asks to connect; a person approves the code it shows on /connect (RFC 8628).
  app.post("/v1/auth/device", { config: PUBLIC }, async (req, reply) => {
    limiter.check(`device:${req.ip}`);
    const body = z.object({ clientName: z.string().max(60).optional(), scopes: z.array(z.string()).max(20).optional() }).parse(req.body ?? {});
    return reply.code(201).send(await ubyss.agentConnects.start(body));
  });

  // The agent asks whether its code was approved; the token is given once. status is pending, slow_down, denied, expired or approved.
  // A phone that scanned its pairing code asks the same way, and may add its name.
  app.post("/v1/auth/device/token", { config: PUBLIC }, async (req) => {
    const body = z.object({ deviceCode: z.string().max(200), name: z.string().max(60).optional() }).parse(req.body);
    return ubyss.agentConnects.poll(body.deviceCode, body.name);
  });

  // What a code from an agent asks to do, for the approval page.
  app.get("/v1/device/:code", { config: USER }, async (req) => ubyss.agentConnects.describe(principal(req), param("code")(req)!));

  // Allow a code from an agent (with the scopes kept) or turn it down. Only from a signed-in browser.
  app.post("/v1/device/:code", { config: USER }, async (req, reply) => {
    limiter.check(`device-decide:${principal(req).userId}`);
    await ubyss.agentConnects.decide(principal(req), param("code")(req)!, z.object({ allow: z.boolean(), scopes: z.array(z.string()).max(20).optional() }).parse(req.body));
    return reply.code(204).send();
  });

  app.post("/v1/auth/sign-out", { config: PUBLIC }, async (req, reply) => {
    if (req.sessionToken) await ubyss.accounts.signOut(req.sessionToken);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    reply.clearCookie(LEGACY_SESSION_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  app.get("/v1/auth/invites/:token", { config: PUBLIC }, async (req) => ubyss.accounts.inviteInfo(param("token")(req)!));

  app.post("/v1/auth/invites/:token/accept", { config: PUBLIC }, async (req, reply) => {
    limiter.check(`invite:${req.ip}`);
    const body = z.object({ name: z.string().optional(), email: z.string().optional(), password: z.string().optional(),code:z.string().max(64).optional() }).parse(req.body ?? {});
    return signedIn(reply, await ubyss.accounts.acceptInvite(param("token")(req)!, body, req.principal?.via === "session" ? req.principal : null, meta(req)));
  });

  // Outside identity providers. Errors come back to the sign-in page as a message.
  app.get("/v1/auth/oidc/:provider/start", { config: PUBLIC }, async (req, reply) => {
    try {
      return reply.redirect(await providers.start(param("provider")(req)!));
    } catch (err) {
      return reply.redirect(`/sign-in?error=${encodeURIComponent(err instanceof Error ? err.message : String(err))}`);
    }
  });

  app.get("/v1/auth/oidc/:provider/callback", { config: PUBLIC }, async (req, reply) => {
    try {
      const identity = await providers.finish(param("provider")(req)!, req.query as Record<string, string>);
      setCookie(reply, (await ubyss.accounts.signInWithIdentity(identity, meta(req))).token);
      return reply.redirect("/");
    } catch (err) {
      const message = err instanceof UbyssError ? (err.detail ?? err.title) : err instanceof Error ? err.message : String(err);
      return reply.redirect(`/sign-in?error=${encodeURIComponent(message)}`);
    }
  });

  // SAML (ACC-001). The IdP posts its reply as a form from its own site, so only this
  // route takes form bodies; everywhere else a cross-site form still cannot sign anyone in.
  // Its own limits: a sign-in is two requests, and a whole office may share one IP.
  const samlLimiter = new RateLimiter(60, 5 * 60_000);
  const failed = (reply: FastifyReply, err: unknown) => {
    const message = err instanceof UbyssError ? (err.detail ?? err.title) : err instanceof Error ? err.message : String(err);
    return reply.code(303).redirect(`/sign-in?error=${encodeURIComponent(message)}`);
  };
  app.get("/v1/auth/saml/metadata", { config: PUBLIC }, async (_req, reply) => {
    if (!saml) throw new UbyssError(404, "SAML is not set up on this instance");
    return reply.type("application/samlmetadata+xml").send(saml.metadata());
  });
  app.get("/v1/auth/saml/start", { config: PUBLIC }, async (req, reply) => {
    try {
      if (!saml) throw new Error("SAML sign-in is not set up on this instance.");
      samlLimiter.check(`saml-start:${req.ip}`);
      return reply.redirect(await saml.start());
    } catch (err) {
      return failed(reply, err);
    }
  });
  void app.register(async (scope) => {
    scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 512 * 1024 }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    });
    scope.post("/v1/auth/saml/acs", { config: PUBLIC }, async (req, reply) => {
      try {
        if (!saml) throw new Error("SAML sign-in is not set up on this instance.");
        samlLimiter.check(`saml-acs:${req.ip}`);
        const identity = await saml.finish((req.body ?? {}) as { SAMLResponse?: string });
        setCookie(reply, (await ubyss.accounts.signInWithIdentity(identity, meta(req))).token);
        // 303 so the browser follows with a GET, which carries the new (SameSite=Lax) cookie.
        return reply.code(303).redirect("/");
      } catch (err) {
        return failed(reply, err);
      }
    });
  });

  // Owners see how single sign-on is set up, to hand the right values to the IdP.
  app.get("/v1/org/sso", { config: { guard: { auth: "user" as const, perm: "org:manage" as const } } }, async () => ({
    saml: saml ? saml.summary() : null,
    oidc: providers.list().map((p) => ({ id: p.id, name: p.name, callbackUrl: providers.callbackUrl(p.id) })),
  }));

  // ------------------------------------------------------- the caller's account
  app.get("/v1/me", { config: USER }, async (req) => ubyss.accounts.me(principal(req)));

  app.patch("/v1/me", { config: USER }, async (req) => {
    await ubyss.accounts.updateProfile(principal(req), z.object({ name: z.string().optional() }).parse(req.body));
    return ubyss.accounts.me(principal(req));
  });

  app.post("/v1/me/password", { config: USER }, async (req, reply) => {
    limiter.check(`password:${principal(req).userId}`);
    await ubyss.accounts.changePassword(principal(req), z.object({ current: z.string().optional(), next: z.string() }).parse(req.body));
    return reply.code(204).send();
  });

  // Second factors (ACC-002). Only a browser session may change them, never an access token.
  const self = (req: FastifyRequest) => {
    const p = principal(req);
    if (p.via !== "session") throw new UbyssError(403, "Not allowed", "Sign-in methods can only be changed from a signed-in browser.");
    return p;
  };
  const mfa = ubyss.mfa;
  app.get("/v1/me/security", { config: USER }, async (req) => mfa.security(self(req).userId));
  app.post("/v1/me/totp/setup", { config: USER }, async (req) => {
    const me = await ubyss.accounts.me(self(req));
    return mfa.totpSetup(me.user.id, me.user.email);
  });
  app.post("/v1/me/totp/enable", { config: USER }, async (req) => {
    limiter.check(`totp:${principal(req).userId}`);
    return mfa.totpEnable(self(req).userId, z.object({ code: z.string().max(20) }).parse(req.body).code);
  });
  app.post("/v1/me/totp/disable", { config: USER }, async (req, reply) => {
    limiter.check(`totp:${principal(req).userId}`);
    const body = z.object({ code: z.string().max(20).optional(), recoveryCode: z.string().max(40).optional() }).parse(req.body);
    await mfa.totpDisable(self(req).userId, { ...(body.code ? { code: body.code } : {}), ...(body.recoveryCode ? { recoveryCode: body.recoveryCode } : {}) });
    return reply.code(204).send();
  });
  app.post("/v1/me/recovery-codes", { config: USER }, async (req) => {
    limiter.check(`totp:${principal(req).userId}`);
    return mfa.regenerateRecoveryCodes(self(req).userId, z.object({ code: z.string().max(20) }).parse(req.body));
  });
  app.post("/v1/me/passkeys/options", { config: USER }, async (req) => {
    const me = await ubyss.accounts.me(self(req));
    return mfa.passkeyRegistrationOptions(me.user);
  });
  app.post("/v1/me/passkeys", { config: USER }, async (req, reply) => {
    const body = z.object({ challengeId: z.string().uuid(), response: z.record(z.string(), z.unknown()), name: z.string().max(80).optional() }).parse(req.body);
    return reply.code(201).send(await mfa.passkeyRegister(self(req).userId, body as unknown as Parameters<typeof mfa.passkeyRegister>[1]));
  });
  app.patch("/v1/me/passkeys/:id", { config: USER }, async (req) => mfa.renamePasskey(self(req).userId, param("id")(req)!, z.object({ name: z.string().max(80) }).parse(req.body).name));
  app.delete("/v1/me/passkeys/:id", { config: USER }, async (req, reply) => {
    await mfa.removePasskey(self(req).userId, param("id")(req)!);
    return reply.code(204).send();
  });

  app.post("/v1/orgs", { config: USER }, async (req, reply) => {
    const org = await ubyss.accounts.createOrg(principal(req), z.object({ name: z.string() }).parse(req.body).name);
    return reply.code(201).send(org);
  });

  app.post("/v1/auth/switch-org", { config: USER }, async (req) => {
    if (!req.sessionToken) throw new UbyssError(400, "Only browser sessions can switch organisation");
    const next = await ubyss.accounts.switchOrg(req.sessionToken, principal(req), z.object({ orgId: z.string().uuid() }).parse(req.body).orgId);
    return ubyss.accounts.me(next);
  });

  // -------------------------------------------------------- access tokens
  app.get("/v1/tokens", { config: USER }, async (req) => ubyss.accounts.tokens(principal(req)));

  app.post("/v1/tokens", { config: USER }, async (req, reply) => {
    const body = z
      .object({ name: z.string(), scopes: z.array(z.string()).refine((s) => s.every(isPermission), "Unknown scope."), expiresInDays: z.number().int().nullable().optional() })
      .parse(req.body);
    return reply.code(201).send(await ubyss.accounts.createToken(principal(req), body));
  });

  app.delete("/v1/tokens/:id", { config: USER }, async (req, reply) => {
    await ubyss.accounts.revokeToken(principal(req), z.string().uuid().parse(param("id")(req)));
    return reply.code(204).send();
  });
}

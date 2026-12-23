import { createHmac, timingSafeEqual } from "node:crypto";
import type { BrandDto } from "@ubyss/contract";
import { EMBED_SESSION_HOURS, gitSettingsSchema, secretStoreInputSchema, secretStorePatchSchema, UbyssError, type Ubyss } from "@ubyss/core";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { param, principal, RateLimiter, SESSION_COOKIE } from "../auth/guard";

const uuid = z.string().uuid();
const MANAGE = { config: { guard: { auth: "user" as const, perm: "org:manage" as const } } };
const CONN_READ = { config: { guard: { auth: "user" as const, perm: "connection:read" as const } } };
const CONN_MANAGE = { config: { guard: { auth: "user" as const, perm: "connection:manage" as const } } };

const sharingSchema = z.object({
  access: z.enum(["org", "restricted"]),
  shares: z.array(z.object({ kind: z.enum(["user", "workspace"]), id: z.string().uuid(), level: z.enum(["use", "edit"]) })).max(500).default([]),
});

/**
 * Where to send someone after an embedded sign-in: a path on this server only. Backslashes, control characters and
 * anything a browser would read as another host fall back to "/".
 */
export function safePath(to: string | undefined): string {
  if (!to || !to.startsWith("/") || /[\\\s\u0000-\u001f\u007f]/.test(to) || to.startsWith("//")) return "/";
  try {
    const base = new URL("https://ubyss.invalid/");
    const u = new URL(to, base);
    return u.origin === base.origin ? `${u.pathname}${u.search}` : "/";
  } catch {
    return "/";
  }
}

/** At most this long between a sign-in token's issue and expiry. */
const EMBED_MAX_SECONDS = 600;

/**
 * Check a sign-in token the embedding product's server made (HS256, signed with UBYSS_EMBED_SECRET). Returns its
 * claims, or throws. Each token works once.
 */
export function verifyEmbedToken(token: string, secret: string, now = Date.now()): { email: string; sub?: string; name?: string; role?: string; org?: string; once: string; exp: number } {
  const parts = token.split(".");
  if (parts.length !== 3) throw new UbyssError(401, "Sign-in failed", "That sign-in link is not valid.");
  const [h, b, sig] = parts as [string, string, string];
  let header: { alg?: string };
  let claims: { email?: unknown; sub?: unknown; name?: unknown; role?: unknown; org?: unknown; exp?: unknown; iat?: unknown; jti?: unknown; aud?: unknown };
  try {
    header = JSON.parse(Buffer.from(h, "base64url").toString());
    claims = JSON.parse(Buffer.from(b, "base64url").toString());
  } catch {
    throw new UbyssError(401, "Sign-in failed", "That sign-in link is not valid.");
  }
  if (header.alg !== "HS256") throw new UbyssError(401, "Sign-in failed", "Sign-in tokens must be signed with HS256.");
  const want = createHmac("sha256", secret).update(`${h}.${b}`).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new UbyssError(401, "Sign-in failed", "That sign-in link's signature is wrong.");
  const t = Math.floor(now / 1000);
  if (typeof claims.exp !== "number" || claims.exp < t) throw new UbyssError(401, "Sign-in failed", "That sign-in link has expired.");
  if (typeof claims.iat !== "number" || claims.exp - claims.iat > EMBED_MAX_SECONDS || claims.iat > t + 60) throw new UbyssError(401, "Sign-in failed", "Sign-in links may last 10 minutes at most.");
  if (claims.aud !== undefined && claims.aud !== "ubyss") throw new UbyssError(401, "Sign-in failed", "That sign-in link is for something else.");
  if (typeof claims.email !== "string" || !/^[^@\s]+@[^@\s]+$/.test(claims.email)) throw new UbyssError(401, "Sign-in failed", "The sign-in link names no email address.");
  // Which token this is, for the once-only list every process shares.
  const once = typeof claims.jti === "string" && claims.jti ? claims.jti.slice(0, 200) : sig;
  return {
    once,
    exp: claims.exp,
    email: claims.email,
    ...(typeof claims.sub === "string" && claims.sub.trim() ? { sub: claims.sub } : {}),
    ...(typeof claims.name === "string" ? { name: claims.name } : {}),
    ...(typeof claims.role === "string" ? { role: claims.role } : {}),
    ...(typeof claims.org === "string" ? { org: claims.org } : {}),
  };
}

/** Phase 8: secret stores, sharing per connection, the security check, Git environments, the brand and embedding. */
export function adminRoutes(app: FastifyInstance, ubyss: Ubyss, opts: { brand: Omit<BrandDto, "embedOrigins">; embedOrigins: string[]; embedSecret: string | null; secureCookies: boolean }) {
  // Outside secret stores the organisation reads keys from; editors see them to point connections at them.
  app.get("/v1/secret-stores", CONN_MANAGE, async (req) => ubyss.secretStores.list(principal(req)));
  // Add a secret store: HashiCorp Vault, AWS Secrets Manager, Azure Key Vault, Google Cloud Secret Manager, Infisical or 1Password Connect.
  app.post("/v1/secret-stores", MANAGE, async (req, reply) => reply.code(201).send(await ubyss.secretStores.create(principal(req), secretStoreInputSchema.parse(req.body))));
  // Change a secret store's name, settings or sign-in secret.
  app.patch("/v1/secret-stores/:id", MANAGE, async (req) => ubyss.secretStores.update(principal(req), uuid.parse(param("id")(req)), secretStorePatchSchema.parse(req.body)));
  // Delete a secret store that nothing reads from.
  app.delete("/v1/secret-stores/:id", MANAGE, async (req, reply) => {
    await ubyss.secretStores.remove(principal(req), uuid.parse(param("id")(req)));
    return reply.code(204).send();
  });
  // Sign in to a secret store and list the names it holds: tests the settings and fills the picker.
  app.post("/v1/secret-stores/:id/names", CONN_MANAGE, async (req) => ubyss.secretStores.names(principal(req), uuid.parse(param("id")(req))));

  // Who may use and change a connection: everyone in the organisation, or the people and workspaces it is shared with.
  app.get("/v1/connections/:id/sharing", CONN_READ, async (req) => ubyss.connections.sharing(principal(req), uuid.parse(param("id")(req))));
  // Open a connection to the organisation, or restrict it to people and workspaces, to use or to edit.
  app.put("/v1/connections/:id/sharing", CONN_MANAGE, async (req) => ubyss.connections.setSharing(principal(req), uuid.parse(param("id")(req)), sharingSchema.parse(req.body)));

  // The security check: risky connections, open webhooks, wide tokens, unused credentials and the server's settings.
  app.get("/v1/security/check", MANAGE, async (req) => ubyss.securityCheck.run(principal(req)));

  // The Git repository the organisation's workspaces are kept in, and whether this instance is read-only.
  app.get("/v1/git/settings", MANAGE, async (req) => ubyss.git.settings(principal(req)));
  // Set the repository, branch, token, author, and whether task types here change only through Git.
  app.put("/v1/git/settings", MANAGE, async (req) => ubyss.git.setSettings(principal(req), gitSettingsSchema.parse(req.body)));
  // What pushing and pulling would change, and files changed on both sides.
  app.get("/v1/git/status", MANAGE, async (req) => ubyss.git.status(principal(req)));
  // Commit this instance's workspaces and task types and push them to the branch.
  app.post("/v1/git/push", MANAGE, async (req) =>
    ubyss.git.push(principal(req), z.object({ message: z.string().max(500).optional(), paths: z.array(z.string().max(300)).max(2000).optional(), force: z.boolean().optional() }).parse(req.body ?? {})),
  );
  // Bring the branch's workspaces and task types into this instance.
  app.post("/v1/git/pull", MANAGE, async (req) => ubyss.git.pull(principal(req), z.object({ force: z.boolean().optional() }).parse(req.body ?? {})));

  // The name, logo and accent this server shows, before anyone signs in.
  app.get("/v1/brand", { config: { guard: { auth: "public" as const } } }, async (_req, reply) => {
    reply.header("cache-control", "public, max-age=300");
    return { ...opts.brand, embedOrigins: opts.embedOrigins } satisfies BrandDto;
  });

  // Sign in from a product that embeds Ubyss: its server signs who the person is with UBYSS_EMBED_SECRET.
  // A form POST keeps the token out of addresses and logs; a GET link also works.
  const embedTries = new RateLimiter(60, 60_000);
  const embed = async (req: FastifyRequest, reply: FastifyReply, input: unknown) => {
    if (!opts.embedSecret) throw new UbyssError(404, "Embedding is off", "The server admin turns it on with UBYSS_EMBED_SECRET.");
    embedTries.check(req.ip);
    const q = z.object({ token: z.string().max(8000), to: z.string().max(500).optional() }).parse(input);
    const claims = verifyEmbedToken(q.token, opts.embedSecret);
    if (!(await ubyss.accounts.useEmbedToken(claims.once, claims.exp))) throw new UbyssError(401, "Sign-in failed", "That sign-in link was already used.");
    const session = await ubyss.accounts.signInEmbedded(
      { email: claims.email, ...(claims.sub ? { subject: claims.sub } : {}), ...(claims.name ? { name: claims.name } : {}), ...(claims.role ? { role: claims.role } : {}), ...(claims.org ? { orgId: claims.org } : {}) },
      { userAgent: req.headers["user-agent"], ip: req.ip },
    );
    // In a frame on another site the cookie must be third-party: SameSite=None and Partitioned (CHIPS) over https.
    void reply.setCookie(SESSION_COOKIE, session.token, {
      path: "/",
      httpOnly: true,
      ...(opts.secureCookies ? { sameSite: "none" as const, secure: true, partitioned: true } : { sameSite: "lax" as const, secure: false }),
      maxAge: EMBED_SESSION_HOURS * 3600,
    });
    const to = safePath(q.to);
    return reply.redirect(`${to}${to.includes("?") ? "&" : "?"}embed=1`);
  };
  // Sign in a person a product that embeds Ubyss vouches for: ?token= (a JWT signed with UBYSS_EMBED_SECRET) and ?to= (a path).
  app.get("/v1/auth/embed", { config: { guard: { auth: "public" as const } } }, async (req, reply) => embed(req, reply, req.query));
  // The same sign-in as a form POST (application/x-www-form-urlencoded or JSON), so the token stays out of logs.
  void app.register(async (scope) => {
    // Form bodies are read here only, so no other route starts accepting cross-site form posts.
    scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 16_384 }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    });
    // The same embedded sign-in as a form POST with token and to, so the token stays out of addresses and logs.
    scope.post("/v1/auth/embed", { config: { guard: { auth: "public" as const } } }, async (req, reply) => embed(req, reply, req.body));
  });
}

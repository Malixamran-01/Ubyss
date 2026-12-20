import { variableInputSchema, VARIABLE_KEY } from "@ubyss/contract";
import { isRole, parseListCursor, UbyssError, type Ubyss } from "@ubyss/core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { param, principal, RateLimiter } from "../auth/guard";

const role = z.string().refine(isRole, "Unknown role.");
const uuid = z.string().uuid();

/** Members, invites and per-workspace role overrides (ACC-003, ACC-004). */
export function orgRoutes(app: FastifyInstance, ubyss: Ubyss, publicUrl: string) {
  const a = ubyss.accounts;
  const limiter = new RateLimiter(10, 10 * 60_000);
  const errorLimiter = new RateLimiter(30, 5 * 60_000);

  app.get("/v1/org/members", { config: { guard: { auth: "user" } } }, async (req) => a.members(principal(req)));

  const varKey = (req: Parameters<ReturnType<typeof param>>[0]) => z.string().regex(VARIABLE_KEY, "A name starts with a letter and has only lower-case letters, digits and _.").parse(param("key")(req));
  // The organisation's variables, read in workflows as {{vars.key}}; secrets come back without their value.
  app.get("/v1/variables", { config: { guard: { auth: "user", perm: "workspace:edit" } } }, async (req) => ubyss.variables.listOrg(principal(req)));
  // Add or change an organisation variable. An empty value keeps a secret's sealed value.
  app.put("/v1/variables/:key", { config: { guard: { auth: "user", perm: "org:manage" } } }, async (req) => {
    return ubyss.variables.set(principal(req), null, varKey(req), variableInputSchema.parse(req.body));
  });
  // Remove an organisation variable; workflows that read it are refused when next saved.
  app.delete("/v1/variables/:key", { config: { guard: { auth: "user", perm: "org:manage" } } }, async (req, reply) => {
    await ubyss.variables.remove(principal(req), null, varKey(req));
    return reply.code(204).send();
  });

  app.patch("/v1/org/members/:userId", { config: { guard: { auth: "user", perm: "member:manage" } } }, async (req) => {
    await a.setMemberRole(principal(req), uuid.parse(param("userId")(req)), z.object({ role }).parse(req.body).role);
    return a.members(principal(req));
  });

  app.delete("/v1/org/members/:userId", { config: { guard: { auth: "user", perm: "member:manage" } } }, async (req, reply) => {
    await a.removeMember(principal(req), uuid.parse(param("userId")(req)));
    return reply.code(204).send();
  });

  // A link a member can use once to choose a new password, for an owner to hand over (no email needed).
  app.post("/v1/org/members/:userId/password-reset", { config: { guard: { auth: "user", perm: "member:manage" } } }, async (req, reply) =>
    reply.code(201).send(await ubyss.passwordResets.createFor(principal(req), uuid.parse(param("userId")(req)))),
  );

  // Send feedback from the app; owners read it in Settings.
  app.post("/v1/feedback", { config: { guard: { auth: "user" } } }, async (req, reply) => {
    const body = z.object({ message: z.string().max(4000), page: z.string().max(500).nullable().optional(), detail: z.record(z.string(), z.unknown()).optional() }).parse(req.body);
    limiter.check(`feedback:${principal(req).userId}`);
    return reply.code(201).send(await ubyss.feedback.send(principal(req), body));
  });

  // An error the app caught in the browser. Repeats of one error count on one entry.
  app.post("/v1/feedback/errors", { config: { guard: { auth: "user" } } }, async (req, reply) => {
    const body = z.object({ message: z.string().max(4000), stack: z.string().max(20000).optional(), page: z.string().max(500).optional(), detail: z.record(z.string(), z.unknown()).optional() }).parse(req.body);
    errorLimiter.check(`errors:${principal(req).userId}`);
    await ubyss.feedback.appError(principal(req), body);
    return reply.code(202).send({ ok: true });
  });

  // Feedback and errors, newest first; open ones unless all=true. kind is feedback or errors.
  app.get("/v1/feedback", { config: { guard: { auth: "user", perm: "org:manage" } } }, async (req) => {
    const q = z.object({
      kind: z.enum(["feedback", "errors"]).optional(),
      all: z.enum(["true", "false"]).optional(),
      limit: z.coerce.number().int().min(1).max(100).optional(),
      before: z.string().max(80).optional(),
    }).parse(req.query);
    const before = q.before ? parseListCursor(q.before) : undefined;
    if (q.before && !before) throw new UbyssError(422, "The request is not valid", "before is not a list cursor");
    return ubyss.feedback.list(principal(req), { ...(q.kind ? { kind: q.kind } : {}), all: q.all === "true", ...(q.limit ? { limit: q.limit } : {}), ...(before ? { before } : {}) });
  });

  // Mark feedback or an error as dealt with, or open again.
  app.patch("/v1/feedback/:feedbackId", { config: { guard: { auth: "user", perm: "org:manage" } } }, async (req, reply) => {
    await ubyss.feedback.resolve(principal(req), uuid.parse(param("feedbackId")(req)), z.object({ resolved: z.boolean() }).parse(req.body).resolved);
    return reply.code(204).send();
  });

  app.get("/v1/org/invites", { config: { guard: { auth: "user", perm: "member:manage" } } }, async (req) => a.invites(principal(req)));

  app.post("/v1/org/invites", { config: { guard: { auth: "user", perm: "member:manage" } } }, async (req, reply) => {
    const body = z.object({ email: z.string().nullable().optional(), role }).parse(req.body);
    const { token, invite } = await a.createInvite(principal(req), body);
    // The link is shown once; only its hash is stored.
    return reply.code(201).send({ invite, link: `${publicUrl}/invite/${token}` });
  });

  app.delete("/v1/org/invites/:id", { config: { guard: { auth: "user", perm: "member:manage" } } }, async (req, reply) => {
    await a.revokeInvite(principal(req), uuid.parse(param("id")(req)));
    return reply.code(204).send();
  });

  const ws = (req: Parameters<ReturnType<typeof param>>[0]) => uuid.parse(param("id")(req));

  app.get("/v1/workspaces/:id/members", { config: { guard: { auth: "user", perm: "workspace:read", workspace: ws } } }, async (req) =>
    a.workspaceMembers(principal(req), ws(req)),
  );

  app.put("/v1/workspaces/:id/members/:userId", { config: { guard: { auth: "user", perm: "member:manage" } } }, async (req) => {
    const body = z.object({ role: role.nullable() }).parse(req.body);
    // Overrides change who may do what in a workspace, so only member managers set them.
    await ubyss.access.ensure(ubyss.db, principal(req), "workspace:read", ws(req));
    await a.setWorkspaceRole(principal(req), ws(req), uuid.parse(param("userId")(req)), body.role as never);
    return a.workspaceMembers(principal(req), ws(req));
  });
}

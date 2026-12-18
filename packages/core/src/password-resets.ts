import { randomBytes } from "node:crypto";
import { newId } from "@ubyss/contract";
import { iso, type Db, type Queryable } from "@ubyss/db";
import type { Principal } from "./access";
import { checkPassword, hashPassword, sha256 } from "./accounts";
import { audit } from "./connections";
import { UbyssError, invalid, notFound } from "./errors";
import type { Mailer } from "./notifications";

/** An emailed link works for 30 minutes; a link an owner hands over by hand for a day. */
const EMAIL_MINUTES = 30;
const OWNER_MINUTES = 24 * 60;

export interface PasswordResetLink {
  url: string;
  expiresAt: string;
}

/**
 * Password resets (ACC-007), as OWASP's forgotten-password guidance sets out: a random single-use token, stored
 * only as a hash, that expires soon; the same answer whether or not the address has an account; every session
 * signed out once the password changes. A second factor still applies at the next sign-in. Where the server has
 * no email, an owner of the person's organisation creates the link and hands it over themselves.
 */
export class PasswordResets {
  constructor(
    private readonly db: Db,
    private readonly opts: { mailer?: Mailer | undefined; publicUrl: string },
  ) {}

  get emailEnabled() {
    return !!this.opts.mailer;
  }

  private async issue(userId: string, createdBy: string | null, minutes: number): Promise<PasswordResetLink> {
    const token = `rst_${randomBytes(32).toString("base64url")}`;
    const [row] = await this.db.query<{ expires_at: Date }>(
      `insert into password_resets (id, user_id, token_hash, created_by, expires_at)
       values ($1, $2, $3, $4, now() + make_interval(mins => $5)) returning expires_at`,
      [newId(), userId, sha256(token), createdBy, minutes],
    );
    return { url: `${this.opts.publicUrl.replace(/\/$/, "")}/reset/${token}`, expiresAt: iso(row!.expires_at)! };
  }

  /** "Forgot password": emails a link if the address has an account with a password. Says nothing either way. */
  async request(email: string): Promise<void> {
    const mailer = this.opts.mailer;
    if (!mailer) throw new UbyssError(409, "Email is not set up", "This server cannot send email. Ask an owner of your organisation for a reset link.");
    const [user] = await this.db.query<{ id: string; email: string; name: string }>(
      `select id, email, name from users where email = $1 and disabled_at is null`,
      [email.trim().toLowerCase()],
    );
    if (!user) return;
    const link = await this.issue(user.id, null, EMAIL_MINUTES);
    await auditEverywhere(this.db, user.id, "user.password_reset_requested");
    await mailer.send({
      to: user.email,
      subject: "Reset your Ubyss password",
      text: `Hi ${user.name},\n\nOpen this link to choose a new password. It works once, for ${EMAIL_MINUTES} minutes:\n${link.url}\n\nIf you did not ask for this, ignore this email; your password stays as it is.`,
      html: `<p>Hi ${escapeHtml(user.name)},</p><p>Open this link to choose a new password. It works once, for ${EMAIL_MINUTES} minutes:</p><p><a href="${link.url}">Choose a new password</a></p><p>If you did not ask for this, ignore this email; your password stays as it is.</p>`,
    });
  }

  /** An owner creates a link for a member of their organisation, to hand over themselves. */
  async createFor(p: Principal, userId: string): Promise<PasswordResetLink> {
    const [m] = await this.db.query<{ role: string }>(`select role from memberships where org_id = $1 and user_id = $2`, [p.orgId, userId]);
    if (!m) throw notFound("Member");
    if (m.role === "owner" && p.role !== "owner") throw new UbyssError(403, "Not allowed", "Only owners can reset an owner's password.");
    const link = await this.issue(userId, p.userId, OWNER_MINUTES);
    await audit(this.db, p, "user.password_reset_link_created", userId, { expiresAt: link.expiresAt });
    return link;
  }

  private async live(token: string) {
    const [row] = await this.db.query<{ id: string; user_id: string; email: string }>(
      `select r.id, r.user_id, u.email from password_resets r join users u on u.id = r.user_id
       where r.token_hash = $1 and r.used_at is null and r.expires_at > now() and u.disabled_at is null`,
      [sha256(token)],
    );
    if (!row) throw new UbyssError(410, "This link has expired", "Reset links work once and expire. Ask for a new one.");
    return row;
  }

  /** Whether a link still works, and for which address, so the page can say whose password it sets. */
  async check(token: string): Promise<{ email: string }> {
    return { email: (await this.live(token)).email };
  }

  /** Sets the new password, uses up every open link for the person and signs them out everywhere. */
  async complete(token: string, password: string): Promise<{ email: string }> {
    const errors = checkPassword(password);
    if (errors.length) throw invalid(errors);
    const row = await this.live(token);
    const hash = await hashPassword(password);
    await this.db.tx(async (q) => {
      const used = await q.query(`update password_resets set used_at = now() where id = $1 and used_at is null returning id`, [row.id]);
      if (!used.length) throw new UbyssError(410, "This link has expired", "Reset links work once and expire. Ask for a new one.");
      await q.query(`update password_resets set used_at = now() where user_id = $1 and used_at is null`, [row.user_id]);
      await q.query(`update users set password_hash = $2 where id = $1`, [row.user_id, hash]);
      await q.query(`delete from sessions where user_id = $1`, [row.user_id]);
      await auditEverywhere(q, row.user_id, "user.password_reset");
    });
    return { email: row.email };
  }
}

/** A reset is the person's own act: it goes in the audit log of every organisation they belong to. */
async function auditEverywhere(q: Queryable, userId: string, action: string) {
  const orgs = await q.query<{ org_id: string }>(`select org_id from memberships where user_id = $1`, [userId]);
  for (const o of orgs) await audit(q, { orgId: o.org_id, userId }, action, userId, {});
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

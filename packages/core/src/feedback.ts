import { newId, type FeedbackDto } from "@ubyss/contract";
import { iso, json, type Db } from "@ubyss/db";
import type { Principal } from "./access";
import { sha256 } from "./accounts";
import { audit } from "./connections";
import type { ListCursor } from "./dto";
import { invalid, notFound } from "./errors";
import type { Mailer } from "./notifications";

type Kind = FeedbackDto["kind"];

interface Row {
  id: string;
  kind: Kind;
  message: string;
  page: string | null;
  detail: Record<string, unknown>;
  count: number;
  created_at: Date;
  last_seen_at: Date;
  resolved_at: Date | null;
  user_name: string | null;
  user_email: string | null;
}

const MAX_MESSAGE = 4000;
const MAX_STACK = 8000;
/** The same error from the same organisation within this window adds to one entry instead of a new one. */
const SAME_ERROR_HOURS = 24;

const clip = (s: unknown, n: number) => (typeof s === "string" ? s.slice(0, n) : null);

/**
 * Feedback and error reports (ACC-008), kept in Ubyss itself so a small team needs no outside service: people
 * send feedback from the app, the app reports errors it catches, and the server records the ones it answers
 * with a 500. Repeats of one error are counted on one entry. Owners read them in Settings, Feedback.
 */
export class Feedback {
  constructor(
    private readonly db: Db,
    private readonly opts: { mailer?: Mailer | undefined; publicUrl: string },
  ) {}

  /** "Send feedback". Owners of the organisation get an email too, when the server can send one. */
  async send(p: Principal, input: { message: string; page?: string | null; detail?: Record<string, unknown> }): Promise<{ id: string }> {
    const message = input.message?.trim();
    if (!message) throw invalid(["Write what happened or what you would like."]);
    const id = newId();
    const detail = input.detail ? pick(input.detail) : {};
    await this.db.query(
      `insert into feedback (id, org_id, user_id, kind, message, page, detail) values ($1, $2, $3, 'feedback', $4, $5, $6::jsonb)`,
      [id, p.orgId, p.userId, message.slice(0, MAX_MESSAGE), clip(input.page, 500), json(detail)],
    );
    await audit(this.db, p, "feedback.sent", id, {});
    void this.tellOwners(p, message).catch(() => undefined);
    return { id };
  }

  /** An error the app caught in someone's browser. */
  async appError(p: Principal, input: { message: string; stack?: string; page?: string; detail?: Record<string, unknown> }): Promise<void> {
    await this.record(p.orgId, p.userId, "app_error", input.message, input.page ?? null, { ...pick(input.detail ?? {}), stack: clip(input.stack, MAX_STACK) }, input.stack);
  }

  /** An error the server answered with a 500. Only kept when it happened on a request from an organisation. */
  async serverError(p: Principal | null, input: { message: string; stack?: string; method: string; url: string }): Promise<void> {
    if (!p) return;
    await this.record(p.orgId, p.userId, "server_error", input.message, `${input.method} ${input.url.split("?")[0]}`, { stack: clip(input.stack, MAX_STACK) }, input.stack);
  }

  private async record(orgId: string, userId: string | null, kind: Kind, message: string, page: string | null, detail: Record<string, unknown>, stack?: string) {
    const text = String(message ?? "").trim().slice(0, MAX_MESSAGE) || "Unknown error";
    // One entry per error and place in the code: the message and the first line of the stack that names a file.
    const where = (stack ?? "").split("\n").find((l) => /\.(m?[jt]sx?)\b/.test(l))?.trim().replace(/\?[^:)]*/, "") ?? "";
    const fingerprint = sha256(`${orgId}|${kind}|${text.replace(/\d+/g, "#")}|${where}`);
    const bumped = await this.db.query(
      `update feedback set count = count + 1, last_seen_at = now(), resolved_at = null
        where id = (select id from feedback where fingerprint = $1 and last_seen_at > now() - make_interval(hours => $2)
                    order by last_seen_at desc limit 1)
        returning id`,
      [fingerprint, SAME_ERROR_HOURS],
    );
    if (bumped.length) return;
    await this.db.query(
      `insert into feedback (id, org_id, user_id, kind, message, page, detail, fingerprint) values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [newId(), orgId, userId, kind, text, clip(page, 500), json(detail), fingerprint],
    );
  }

  /** Newest first, a page at a time. Open ones only unless asked for everything. */
  async list(p: Principal, opts: { limit?: number; before?: ListCursor; kind?: "feedback" | "errors"; all?: boolean } = {}): Promise<FeedbackDto[]> {
    const params: unknown[] = [p.orgId, opts.limit ?? 50];
    const where = ["f.org_id = $1"];
    if (!opts.all) where.push("f.resolved_at is null");
    if (opts.kind === "feedback") where.push("f.kind = 'feedback'");
    if (opts.kind === "errors") where.push("f.kind <> 'feedback'");
    const at = `date_trunc('milliseconds', f.created_at)`;
    if (opts.before) {
      params.push(opts.before.at, opts.before.id);
      where.push(`(${at}, f.id) < ($3::timestamptz, $4::uuid)`);
    }
    const rows = await this.db.query<Row>(
      `select f.*, u.name as user_name, u.email as user_email from feedback f left join users u on u.id = f.user_id
        where ${where.join(" and ")} order by ${at} desc, f.id desc limit $2`,
      params,
    );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      message: r.message,
      page: r.page,
      detail: r.detail ?? {},
      count: r.count,
      from: r.user_email ? { name: r.user_name ?? "", email: r.user_email } : null,
      createdAt: iso(r.created_at)!,
      lastSeenAt: iso(r.last_seen_at)!,
      resolvedAt: iso(r.resolved_at),
    }));
  }

  /** Marks one as dealt with, or open again. */
  async resolve(p: Principal, id: string, resolved: boolean): Promise<void> {
    const rows = await this.db.query(
      `update feedback set resolved_at = ${resolved ? "now()" : "null"} where id = $1 and org_id = $2 returning id`,
      [id, p.orgId],
    );
    if (!rows.length) throw notFound("Feedback");
    await audit(this.db, p, resolved ? "feedback.resolved" : "feedback.reopened", id, {});
  }

  private async tellOwners(p: Principal, message: string) {
    const mailer = this.opts.mailer;
    if (!mailer) return;
    const [sender] = await this.db.query<{ name: string; email: string }>(`select name, email from users where id = $1`, [p.userId]);
    const owners = await this.db.query<{ email: string }>(
      `select u.email from memberships m join users u on u.id = m.user_id
        where m.org_id = $1 and m.role = 'owner' and u.id <> $2 and u.disabled_at is null`,
      [p.orgId, p.userId],
    );
    const link = `${this.opts.publicUrl.replace(/\/$/, "")}/settings?tab=feedback`;
    for (const o of owners) {
      await mailer.send({
        to: o.email,
        subject: `Feedback from ${sender?.name ?? "someone"}`,
        text: `${sender?.name ?? "Someone"} (${sender?.email ?? ""}) sent feedback:\n\n${message}\n\nRead and resolve it in Ubyss: ${link}`,
        html: `<p>${esc(sender?.name ?? "Someone")} (${esc(sender?.email ?? "")}) sent feedback:</p><blockquote>${esc(message).replace(/\n/g, "<br>")}</blockquote><p><a href="${link}">Read and resolve it in Ubyss</a></p>`,
      });
    }
  }
}

/** Only small, plain facts travel in detail: strings, numbers and booleans, clipped. */
function pick(detail: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(detail).slice(0, 20)) {
    if (typeof v === "string") out[k.slice(0, 40)] = v.slice(0, 500);
    else if (typeof v === "number" || typeof v === "boolean") out[k.slice(0, 40)] = v;
  }
  return out;
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { fieldProblem, newId, type AskView, type InputField } from "@ubyss/contract";
import { json, type Db } from "@ubyss/db";
import { KEY_SALT } from "./legacy";
import { UbyssError, invalid, notFound } from "./errors";
import type { Mailer } from "./notifications";

/**
 * The ask step's other half (MVP item 31): each question gets a one-time link, signed so nothing has to be kept for
 * it, sent by email or to a workspace channel. The reply page reads the question by its link and answers it; the
 * link is the permission, and it stops working once answered or past its deadline.
 */

export interface AskToSend {
  orgId: string;
  workspaceId: string;
  stepId: string;
  via: "email" | "channel";
  to: string;
  channelId?: string;
  question: string;
  deadline: Date;
}


interface AskRow {
  id: string;
  run_id: string;
  status: string;
  retry_at: Date | null;
  input: { question?: string; reply?: AskView["reply"]; choices?: string[]; fields?: InputField[] } | null;
  workspace: string;
}

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

export class Asks {
  private readonly key: Buffer;
  constructor(
    private readonly db: Db,
    masterKey: Buffer | string,
    private readonly publicUrl: string,
    private readonly mailer: () => Mailer | undefined,
    private readonly answered: (stepId: string, output: string) => Promise<void>,
  ) {
    this.key = Buffer.from(hkdfSync("sha256", masterKey, KEY_SALT, "ask-links", 32));
  }

  private sign(stepId: string): string {
    return createHmac("sha256", this.key).update(stepId).digest("base64url").slice(0, 32);
  }

  link(stepId: string): string {
    return `${this.publicUrl}/r/${stepId}.${this.sign(stepId)}`;
  }

  private stepOf(token: string): string {
    const [id, sig] = token.split(".");
    if (!id || !sig || !/^[0-9a-f-]{36}$/i.test(id)) throw notFound("Question");
    const want = Buffer.from(this.sign(id));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !timingSafeEqual(want, got)) throw notFound("Question");
    return id;
  }

  /** Send the question; returns who it went to, for the step's label. */
  async send(ask: AskToSend): Promise<string> {
    const link = this.link(ask.stepId);
    const [ws] = await this.db.query<{ name: string }>(`select name from workspaces where id = $1`, [ask.workspaceId]);
    const from = ws?.name ?? "Ubyss";
    const when = ask.deadline.toUTCString().replace(/:\d\d GMT$/, " UTC");
    if (ask.via === "channel") {
      const [ch] = await this.db.query<{ id: string; name: string }>(`select id, name from channels where id = $1 and workspace_id = $2 and enabled`, [ask.channelId ?? null, ask.workspaceId]);
      if (!ch) throw invalid(["The channel to ask in is gone or turned off."]);
      const message = { title: `A question from ${from}`, text: ask.question, link: { label: "Answer", url: link } };
      await this.db.query(
        `insert into channel_messages (id, org_id, channel_id, direction, status, text, payload, next_try_at) values ($1, $2, $3, 'out', 'sending', $4, $5::jsonb, now())`,
        [newId(), ask.orgId, ch.id, message.title, json(message)],
      );
      return ch.name;
    }
    const to = ask.to.split(",").map((x) => x.trim()).filter(Boolean);
    if (!to.length || to.length > 10 || to.some((x) => !EMAIL.test(x))) throw invalid([`Ask needs one to ten email addresses; it got "${ask.to.slice(0, 200)}".`]);
    const mailer = this.mailer();
    if (!mailer) throw invalid(["This server sends no email (SMTP is not set up). Ask through a channel instead."]);
    const text = `${ask.question}\n\nAnswer here: ${link}\n\nThe link works once, until ${when}.`;
    const html = `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;color:#111">${escape(ask.question).replace(/\n/g, "<br>")}<p><a href="${link}">Answer</a></p><p style="color:#666;font-size:12px">The link works once, until ${escape(when)}.</p></div>`;
    for (const address of to) await mailer.send({ to: address, subject: `A question from ${from}`, text, html });
    return to.join(", ");
  }

  private async row(token: string): Promise<AskRow> {
    const id = this.stepOf(token);
    const [r] = await this.db.query<AskRow>(
      `select s.id, s.run_id, s.status, s.retry_at, s.input, w.name as workspace from run_steps s join runs r on r.id = s.run_id join workspaces w on w.id = r.workspace_id
        where s.id = $1 and s.kind = 'ask'`,
      [id],
    );
    if (!r) throw notFound("Question");
    return r;
  }

  private closed(r: AskRow): AskView["closed"] {
    if (r.status !== "waiting") return "answered";
    if (r.retry_at && r.retry_at.getTime() <= Date.now()) return "expired";
    return null;
  }

  /** What the reply page shows. */
  async view(token: string): Promise<AskView> {
    const r = await this.row(token);
    const i = r.input ?? {};
    return {
      question: i.question ?? "",
      reply: i.reply ?? "text",
      choices: i.choices ?? [],
      fields: i.fields ?? [],
      workspace: r.workspace,
      deadline: (r.retry_at ?? new Date()).toISOString(),
      closed: this.closed(r),
    };
  }

  /** Take the answer: words, a choice, or fields (kept as JSON), checked like the page checks them. */
  async answer(token: string, body: { answer?: string; answers?: Record<string, string> }): Promise<void> {
    const r = await this.row(token);
    const shut = this.closed(r);
    if (shut) throw new UbyssError(410, shut === "answered" ? "Already answered" : "Too late", shut === "answered" ? "Someone already answered this question." : "The time to answer has passed.");
    const i = r.input ?? {};
    let output: string;
    if (i.reply === "form") {
      const fields = i.fields ?? [];
      const answers: Record<string, string> = {};
      const problems: string[] = [];
      for (const f of fields) {
        const v = String(body.answers?.[f.key] ?? "").slice(0, 20_000);
        if (!v.trim()) {
          if (f.required) problems.push(`${f.label} is needed.`);
          continue;
        }
        const p = fieldProblem(f, v);
        if (p) problems.push(p);
        answers[f.key] = v;
      }
      if (problems.length) throw invalid(problems, "Some answers need another look");
      output = JSON.stringify(answers);
    } else {
      output = String(body.answer ?? "").trim().slice(0, 20_000);
      if (!output) throw invalid(["Write an answer first."]);
      if (i.reply === "choice" && !(i.choices ?? []).includes(output)) throw invalid([`Choose one of: ${(i.choices ?? []).join(", ")}.`]);
    }
    await this.answered(r.id, output);
  }
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

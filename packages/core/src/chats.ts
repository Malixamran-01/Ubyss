import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { newId, type ChatMessageDto, type PublicChatDto } from "@ubyss/contract";
import type { Db } from "@ubyss/db";
import type { EditorAssistant } from "./assistant";
import { UbyssError, invalid, notFound } from "./errors";
import type { Triggers } from "./triggers";

/**
 * An embeddable chat (MVP item 30). A chat trigger has a public address; each visitor gets a conversation kept on
 * the server, with a secret only their browser holds. A message either starts the trigger's task (the reply is
 * the task's result) or, with a role chosen, is answered by that model directly with the conversation so far.
 */

interface MessageRow {
  id: string;
  role: "user" | "assistant";
  text: string;
  status: "pending" | "done" | "failed";
  run_id: string | null;
  error: string | null;
  created_at: Date;
}

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const HISTORY = 12;
const SYSTEM = (title: string) =>
  `You answer visitors in a chat called "${title}". Be brief, plain and correct. Say when you do not know. Never claim to be a person.`;

export class Chats {
  constructor(
    private readonly db: Db,
    private readonly triggers: Triggers,
    private readonly assistant: EditorAssistant,
  ) {}

  /** What the chat page shows before anyone writes. */
  async info(token: string): Promise<PublicChatDto> {
    const row = await this.triggers.chatRow(token);
    return { title: row.chat.title, greeting: row.chat.greeting ?? "" };
  }

  /** The sites that may show this chat in a frame, for the page's frame-ancestors. Null: not a chat. */
  async origins(token: string): Promise<string[] | null> {
    try {
      return (await this.triggers.chatRow(token)).chat.origins;
    } catch {
      return null;
    }
  }

  /** A new conversation. The secret is shown once; only its hash is kept. */
  async open(token: string): Promise<{ sessionId: string; secret: string }> {
    const row = await this.triggers.chatRow(token);
    const sessionId = newId();
    const secret = randomBytes(24).toString("base64url");
    await this.db.query(`insert into chat_sessions (id, trigger_id, secret_hash) values ($1, $2, $3)`, [sessionId, row.id, sha(secret)]);
    return { sessionId, secret };
  }

  private async session(token: string, sessionId: string, secret: string) {
    const row = await this.triggers.chatRow(token);
    const [s] = await this.db.query<{ id: string; secret_hash: string }>(`select id, secret_hash from chat_sessions where id = $1 and trigger_id = $2`, [sessionId, row.id]);
    if (!s || !secret) throw notFound("Conversation");
    const want = Buffer.from(s.secret_hash);
    const got = Buffer.from(sha(secret));
    if (!timingSafeEqual(want, got)) throw notFound("Conversation");
    return row;
  }

  /** The conversation, with finished tasks' results filled into their replies. */
  async messages(token: string, sessionId: string, secret: string): Promise<ChatMessageDto[]> {
    await this.session(token, sessionId, secret);
    await this.settle(sessionId);
    const rows = await this.db.query<MessageRow>(`select * from chat_messages where session_id = $1 order by created_at, id`, [sessionId]);
    return rows.map((r) => ({ id: r.id, role: r.role, text: r.status === "failed" ? (r.error ?? "No answer this time") : r.text, status: r.status, at: r.created_at.toISOString() }));
  }

  /** Replies waiting on a task: the task's result once it ends. */
  private async settle(sessionId: string): Promise<void> {
    const waiting = await this.db.query<{ id: string; status: string; output: string | null }>(
      `select m.id, r.status, r.output from chat_messages m join runs r on r.id = m.run_id where m.session_id = $1 and m.status = 'pending'`,
      [sessionId],
    );
    for (const w of waiting) {
      if (w.status === "succeeded") await this.db.query(`update chat_messages set status = 'done', text = $2 where id = $1 and status = 'pending'`, [w.id, (w.output ?? "").trim() || "Done"]);
      else if (w.status === "failed" || w.status === "cancelled")
        await this.db.query(`update chat_messages set status = 'failed', error = 'No answer this time. Try again' where id = $1 and status = 'pending'`, [w.id]);
    }
  }

  /** A visitor's message. The reply comes later: read it with messages, or follow the stream. */
  async send(token: string, sessionId: string, secret: string, text: string): Promise<ChatMessageDto[]> {
    const row = await this.session(token, sessionId, secret);
    const message = text.trim().slice(0, 4_000);
    if (!message) throw invalid(["Write a message first."]);
    const [busy] = await this.db.query<{ id: string }>(`select id from chat_messages where session_id = $1 and status = 'pending' limit 1`, [sessionId]);
    if (busy) throw new UbyssError(409, "Still answering", "Wait for the answer before writing again.");
    const [{ n }] = (await this.db.query<{ n: string }>(`select count(*) as n from chat_messages where session_id = $1`, [sessionId])) as [{ n: string }];
    if (Number(n) >= 400) throw invalid(["This conversation is full. Start a new one."]);
    const past = await this.db.query<MessageRow>(
      `select * from (select * from chat_messages where session_id = $1 and status = 'done' order by created_at desc limit ${HISTORY}) m order by created_at`,
      [sessionId],
    );
    const userId = newId();
    const replyId = newId();
    // One answer pending per conversation, held by a unique index, so two quick messages can't both go through.
    await this.db
      .tx(async (q) => {
        await q.query(`insert into chat_messages (id, session_id, role, text, status) values ($1, $2, 'user', $3, 'done')`, [userId, sessionId, message]);
        await q.query(`insert into chat_messages (id, session_id, role, text, status, created_at) values ($1, $2, 'assistant', '', 'pending', now() + interval '1 millisecond')`, [replyId, sessionId]);
        await q.query(`update chat_sessions set last_at = now() where id = $1`, [sessionId]);
      })
      .catch((err: { code?: string }) => {
        if (err?.code === "23505") throw new UbyssError(409, "Still answering", "Wait for the answer before writing again.");
        throw err;
      });
    const fail = (error: string) => this.db.query(`update chat_messages set status = 'failed', error = $2 where id = $1`, [replyId, error.slice(0, 500)]);
    const roleKey = row.chat.roleKey;
    if (roleKey) {
      // A role answers directly, under the workspace's rules and budget, as the person who made the chat.
      const actor = { orgId: row.org_id, userId: row.created_by };
      void this.assistant
        .call(actor, row.workspace_id, roleKey, SYSTEM(row.chat.title), [...past.map((m) => ({ role: m.role, content: m.text })), { role: "user" as const, content: message }], 1_000, "text")
        .then((r) => this.db.query(`update chat_messages set status = 'done', text = $2 where id = $1`, [replyId, r.text.trim() || "…"]))
        .catch(() => fail("No answer this time. Try again"));
    } else {
      const history = past.map((m) => `${m.role === "user" ? "Visitor" : "Reply"}: ${m.text}`).join("\n\n");
      const started = await this.triggers.chatEvent(row, { message, history, session: sessionId }).catch(() => ({ runId: null, reason: "The chat could not start a task" }));
      // Both sides of the exchange belong to the task, so its retention clears them too (MVP item 44).
      if (started.runId) await this.db.query(`update chat_messages set run_id = $2 where id = $1 or id = $3`, [replyId, started.runId, userId]);
      else await fail(started.reason?.includes("hour") ? "Too many messages right now. Try again later" : "No answer this time. Try again");
    }
    return this.messages(token, sessionId, secret);
  }
}

import { NodeCallError } from "@ubyss/contract";
import { defineModule, statusForError } from "@ubyss/module-sdk";
import nodemailer from "nodemailer";
import { addressOf, newWords, render } from "./index";

const root = "https://gmail.googleapis.com/gmail/v1/users/me";
type Part = { mimeType?: string; filename?: string; headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: Part[] };
type Message = { id: string; threadId: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: Part };
type History = { history?: { messagesAdded?: { message: { id: string; labelIds?: string[] } }[] }[]; historyId: string; nextPageToken?: string };

/** A new message in the inbox, as a trigger event (MVP item 32). */
export function mailEvent(m: Message) {
  const from = header(m, "from");
  const address = addressOf(from);
  return {
    id: m.id,
    type: "email.received",
    subject: m.threadId,
    summary: header(m, "subject") || "(no subject)",
    link: "https://mail.google.com/mail/u/0/#inbox/" + m.id,
    ...(address ? { actor: { id: address, name: from.replace(/<[^>]*>/, "").replace(/"/g, "").trim() || address } } : {}),
    data: { from, to: header(m, "to"), subject: header(m, "subject"), date: header(m, "date"), snippet: m.snippet ?? "", text: plain(m.payload).slice(0, 20000), threadId: m.threadId, labels: m.labelIds ?? [] },
  };
}
function header(m: Message, name: string) {
  return m.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value.trim() ?? "";
}
function plain(p?: Part): string {
  if (!p || p.filename) return "";
  if (p.mimeType === "text/plain" && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8");
  return p.parts?.map(plain).find(Boolean) ?? "";
}

// Only an explicit decision in the signed-in user's own Sent mail, replying directly
// to the original Gmail message, can approve. Never trust an inbound From header alone.
export function decisionInThread(messages: Message[], originalId: string, key: string, mailbox: string) {
  const original = messages.find(m => m.id === originalId);
  if (!original || !original.labelIds?.includes("SENT") || !header(original, "subject").includes("[ref:" + key + "]")) return null;
  const parent = header(original, "message-id");
  if (!parent) return null;
  for (const m of messages) {
    if (m.id === originalId || m.threadId !== original.threadId || !m.labelIds?.includes("SENT") ||
        m.labelIds.some(l => ["DRAFT","SPAM","TRASH"].includes(l)) ||
        header(m, "in-reply-to") !== parent || addressOf(header(m, "from")) !== mailbox ||
        addressOf(header(m, "to")) !== mailbox || header(m, "auto-submitted") || header(m, "x-autoreply")) continue;
    const text = newWords(plain(m.payload));
    if (!/^(?:okay|ok|approve|approved|reject|rejected|no)[.!]*$/i.test(text)) continue;
    return { kind: "message" as const, messageId: m.id, address: mailbox, from: { id: mailbox, email: mailbox },
      thread: m.threadId, replyKey: key, text, direct: true };
  }
  return null;
}

export const gmail = defineModule({
  manifest: {
    id: "ubyss/gmail", version: "1.0.0", name: "Gmail",
    description: "Send workflow emails, receive approvals, and start tasks from new mail in your Google mailbox.",
    ports: ["tool@1", "channel@1", "trigger@1"], docks: ["protocol"], config: [],
    permissions: { egress: ["gmail.googleapis.com"], secrets: [] }, reference: true,
  },
  create(ctx) {
    const api = async <T>(path: string, signal?: AbortSignal, body?: unknown): Promise<T> => {
      if (!ctx.secrets.token) throw new NodeCallError("auth", "Sign in with Google first.", false);
      const res = await ctx.fetch(root + path, {
        headers: { Authorization: "Bearer " + ctx.secrets.token, "Content-Type": "application/json" },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), redirect: "error",
        signal: signal ?? AbortSignal.timeout(15000),
      });
      if (res.status === 401 || res.status === 403) throw new NodeCallError("auth", "Check Gmail API access and reconnect Google.", false);
      if (res.status === 404 && path.startsWith("/history")) throw new NodeCallError("not_found", "Gmail no longer has that history.", false);
      if (!res.ok) throw new NodeCallError("unavailable", "Gmail returned HTTP " + res.status, !body && res.status >= 500);
      return await res.json() as T;
    };
    let mailbox: string | undefined;
    async function account(signal?: AbortSignal) {
      mailbox ??= (await api<{emailAddress: string}>("/profile", signal)).emailAddress.toLowerCase();
      return mailbox;
    }
    const mime = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" });
    async function send(to: string, subject: string, text: string, signal?: AbortSignal) {
      if (!/^[^\s<>@,;:"]+@[^\s<>@,;:"]+\.[^\s<>@,;:"]+$/.test(to) || !subject.trim() || /[\r\n]/.test(subject) || !text.trim())
        throw new NodeCallError("invalid_request", "Provide one recipient, a single-line subject and a message.", false);
      const message = await mime.sendMail({ from: await account(signal), to, subject, text,
        headers: { "Auto-Submitted": "auto-generated" }, disableFileAccess: true, disableUrlAccess: true });
      const result = await api<Message>("/messages/send", signal, { raw: message.message.toString("base64url") });
      return { id: result.id, thread: result.threadId };
    }
    return {
      ports: {
        // New mail (MVP item 32): Gmail's history since the last check, so nothing is read twice or missed.
        trigger: {
          receiveMode: "poll",
          eventTypes: () => [{ type: "email.received", label: "New email", description: "A new message arrives in the inbox",
            sample: mailEvent({ id: "18c2f0a1b2c3d4e5", threadId: "18c2f0a1b2c3d4e5", labelIds: ["INBOX", "UNREAD"], snippet: "Hi, could you send the invoice for November?",
              payload: { mimeType: "text/plain", headers: [{ name: "From", value: "Ada Lovelace <ada@example.com>" }, { name: "To", value: "you@example.com" }, { name: "Subject", value: "Invoice for November" }, { name: "Date", value: "Mon, 14 Dec 2026 09:12:00 +0000" }],
                body: { data: Buffer.from("Hi, could you send the invoice for November?").toString("base64url") } } }) }],
          async poll(cursor, opts) {
            const signal = opts?.signal;
            const now = async () => (await api<{ historyId: string }>("/profile", signal)).historyId;
            if (!cursor) return { events: [], cursor: await now() };
            const ids: string[] = [];
            let next = cursor;
            let page: string | undefined;
            try {
              do {
                const h = await api<History>("/history?historyTypes=messageAdded&labelId=INBOX&maxResults=100&startHistoryId=" + encodeURIComponent(cursor) + (page ? "&pageToken=" + encodeURIComponent(page) : ""), signal);
                for (const entry of h.history ?? []) for (const a of entry.messagesAdded ?? []) {
                  const labels = a.message.labelIds ?? [];
                  if (labels.includes("INBOX") && !labels.some(l => ["SENT", "DRAFT", "SPAM"].includes(l)) && !ids.includes(a.message.id)) ids.push(a.message.id);
                }
                next = h.historyId;
                page = h.nextPageToken;
              } while (page && ids.length < 100);
            } catch (err) {
              // Too far back for Gmail's history: start again from now rather than replay the mailbox.
              if (err instanceof NodeCallError && err.code === "not_found") return { events: [], cursor: await now() };
              throw err;
            }
            const events = [];
            for (const id of ids.slice(0, 50)) {
              const m = await api<Message>("/messages/" + encodeURIComponent(id) + "?format=full", signal).catch(() => null);
              if (m) events.push(mailEvent(m));
            }
            return { events, cursor: next };
          },
        },
        tool: {
          async listTools() {
            return [{ name: "send_email", label: "Send an email", description: "Send a plain-text email from your connected Gmail account.", sensitive: true,
              fields: [{ key: "to", label: "To", type: "text", required: true, help: "One address" }, { key: "subject", label: "Subject", type: "text", required: true }, { key: "text", label: "Message", type: "longtext", required: true }],
              inputSchema: { type: "object", additionalProperties: false, required: ["to","subject","text"],
                properties: { to: { type: "string" }, subject: { type: "string" }, text: { type: "string" } } } }];
          },
          async call(name, args, call) {
            if (name !== "send_email" || typeof args.to !== "string" || typeof args.subject !== "string" || typeof args.text !== "string")
              throw new NodeCallError("invalid_request", "Expected send_email with to, subject and text.", false);
            return { data: await send(args.to, args.subject, args.text, call.signal) };
          },
        },
        channel: {
          receiveMode: "poll", identifiesByEmail: true,
          async listAddresses() { return [{ id: await account() }]; },
          async send(address, message, opts) {
            const owner = await account(opts?.signal);
            if (address.trim().toLowerCase() !== owner) throw new NodeCallError("invalid_request", "Choose your connected Gmail address.", false);
            const { buttons, hint, ...content } = message;
            const mail = render(content);
            const tag = message.replyKey ? " [ref:" + message.replyKey + "]" : "";
            const instructions = buttons?.length ? '\n\nReply with "okay" or "reject" on its own line, or open the task in Ubyss.'
              : hint ? "\n\nOpen the task in Ubyss to answer." : "";
            return send(owner, mail.subject.replace(/[\r\n]+/g, " ") + tag, mail.text + instructions, opts?.signal);
          },
          async receive() { throw new NodeCallError("auth", "Gmail only accepts replies through Google.", false); },
          async approvalReply(thread, messageId, key, signal) {
            const owner = await account(signal);
            const result = await api<{messages: Message[]}>("/threads/" + encodeURIComponent(thread) + "?format=full", signal);
            return decisionInThread(result.messages, messageId, key, owner);
          },
        },
      },
      async health() {
        try { return { status: "working", detail: "Connected to " + await account() }; }
        catch (error) { return statusForError(error); }
      },
    };
  },
});

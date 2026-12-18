import { NodeCallError } from "@ubyss/contract";
import { defineModule, statusForError } from "@ubyss/module-sdk";
import nodemailer from "nodemailer";
import { addressOf, newWords, render } from "./index";

const root = "https://gmail.googleapis.com/gmail/v1/users/me";
type Part = { mimeType?: string; filename?: string; headers?: { name: string; value: string }[]; body?: { data?: string }; parts?: Part[] };
type Message = { id: string; threadId: string; labelIds?: string[]; payload?: Part };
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
    description: "Send workflow emails and receive approvals in your Google mailbox.",
    ports: ["tool@1", "channel@1"], docks: ["protocol"], config: [],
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
        tool: {
          async listTools() {
            return [{ name: "send_email", description: "Send a plain-text email from your connected Gmail account.", sensitive: true,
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

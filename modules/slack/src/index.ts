import { createHmac, timingSafeEqual } from "node:crypto";
import { NodeCallError, schemaOfFields, type ChannelEvent, type OutgoingMessage, type ToolField } from "@ubyss/contract";
import { defineModule, requireString, statusForError } from "@ubyss/module-sdk";

/**
 * Channel for Slack. A Slack app with a bot token posts results and
 * approvals (with Approve and Reject buttons) to channels, and Slack sends
 * messages, mentions and button presses to Ubyss's webhook address, signed
 * with the app's signing secret.
 *
 * The app needs the bot scopes chat:write, channels:read, groups:read,
 * im:history, channels:history, app_mentions:read and users:read; Event
 * Subscriptions and Interactivity both pointed at Ubyss's address.
 */

const API = "https://slack.com/api";
const SECTION_LIMIT = 2_900;
/** Slack signs requests with a timestamp; older ones are refused so a recorded request cannot be replayed. */
const MAX_AGE_S = 5 * 60;

const escape = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

/** Check Slack's v0 signature over the raw body. */
export function verifySlack(secret: string, headers: Record<string, string>, body: string, nowS = Math.floor(Date.now() / 1000)): boolean {
  const ts = headers["x-slack-request-timestamp"] ?? "";
  const sig = headers["x-slack-signature"] ?? "";
  if (!/^\d+$/.test(ts) || Math.abs(nowS - Number(ts)) > MAX_AGE_S || !sig.startsWith("v0=")) return false;
  const expected = Buffer.from(`v0=${createHmac("sha256", secret).update(`v0:${ts}:${body}`).digest("hex")}`);
  const given = Buffer.from(sig);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The message as Slack blocks: the title and body, files, the hint, then the buttons and the link. */
export function toBlocks(m: OutgoingMessage): unknown[] {
  const blocks: unknown[] = [];
  const head = m.title ? `*${escape(m.title)}*` : "";
  const room = SECTION_LIMIT - head.length - 2;
  const body = escape(m.text.length > room ? `${m.text.slice(0, room - 1)}…` : m.text);
  const text = [head, body].filter(Boolean).join("\n");
  if (text) blocks.push({ type: "section", text: { type: "mrkdwn", text } });
  if (m.files?.length) blocks.push({ type: "section", text: { type: "mrkdwn", text: m.files.map((f) => `<${f.url}|${escape(f.name)}>`).join("\n").slice(0, SECTION_LIMIT) } });
  if (m.hint) blocks.push({ type: "context", elements: [{ type: "mrkdwn", text: escape(m.hint) }] });
  const elements: unknown[] = (m.buttons ?? []).map((b) => ({
    type: "button",
    text: { type: "plain_text", text: b.label.slice(0, 75) },
    action_id: b.id.slice(0, 255),
    value: b.id.slice(0, 2000),
    ...(b.style ? { style: b.style } : {}),
  }));
  if (m.link) elements.push({ type: "button", text: { type: "plain_text", text: m.link.label.slice(0, 75) }, action_id: "open-link", url: m.link.url });
  if (elements.length) blocks.push({ type: "actions", elements });
  return blocks;
}

interface SlackEvent {
  type: string;
  subtype?: string;
  bot_id?: string;
  user?: string;
  text?: string;
  channel?: string;
  channel_type?: string;
  ts?: string;
  thread_ts?: string;
}

/** Read an Events API body or an interactivity payload into channel events. */
export function readSlack(body: string, contentType: string): { events: ChannelEvent[]; challenge?: string } {
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const payload = new URLSearchParams(body).get("payload");
    if (!payload) return { events: [] };
    const p = JSON.parse(payload) as {
      type: string;
      user?: { id: string; name?: string; username?: string };
      channel?: { id: string };
      container?: { channel_id?: string; message_ts?: string };
      message?: { ts?: string; thread_ts?: string };
      actions?: { action_id?: string; value?: string }[];
      response_url?: string;
    };
    if (p.type !== "block_actions" || !p.user) return { events: [] };
    const action = p.actions?.find((a) => a.value && a.action_id !== "open-link");
    const address = p.channel?.id ?? p.container?.channel_id;
    if (!action?.value || !address) return { events: [] };
    return {
      events: [
        {
          kind: "button",
          address,
          from: { id: p.user.id, name: p.user.name ?? p.user.username ?? p.user.id },
          buttonId: action.value,
          ...(p.message?.ts ?? p.container?.message_ts ? { messageId: p.message?.ts ?? p.container?.message_ts } : {}),
          ...(p.message?.thread_ts ? { thread: p.message.thread_ts } : {}),
          ...(p.response_url ? { ack: p.response_url } : {}),
        },
      ],
    };
  }
  const data = JSON.parse(body) as { type: string; challenge?: string; event?: SlackEvent };
  if (data.type === "url_verification") return { events: [], challenge: data.challenge ?? "" };
  const e = data.event;
  if (data.type !== "event_callback" || !e) return { events: [] };
  if ((e.type !== "message" && e.type !== "app_mention") || e.subtype || e.bot_id || !e.user || !e.channel) return { events: [] };
  const text = (e.text ?? "").replace(/<@[A-Z0-9]+>/g, "").trim();
  if (!text) return { events: [] };
  return {
    events: [
      {
        kind: "message",
        address: e.channel,
        from: { id: e.user },
        text,
        ...(e.ts ? { messageId: e.ts } : {}),
        ...(e.thread_ts ? { thread: e.thread_ts, replyTo: e.thread_ts } : {}),
        direct: e.channel_type === "im",
      },
    ],
  };
}

const POST_FIELDS: ToolField[] = [
  { key: "channel", label: "Channel", type: "select", required: true, dynamic: true },
  { key: "text", label: "Message", type: "longtext", required: true, help: "Slack's mrkdwn" },
  { key: "thread", label: "Reply in thread", type: "text", help: "The ts of the message to answer under. Empty: a new message" },
];

export default defineModule({
  manifest: {
    id: "ubyss/slack",
    version: "1.0.0",
    name: "Slack",
    description: "A Slack app that posts results and approvals to channels. Messages and mentions start tasks; its buttons answer approvals. Workflows can post to any channel it is in.",
    ports: ["channel@1", "tool@1"],
    docks: ["protocol"],
    config: [
      { key: "botToken", label: "Bot token", type: "secret", required: true, placeholder: "xoxb-…", help: "Your Slack app's Bot User OAuth Token, from OAuth & Permissions." },
      { key: "signingSecret", label: "Signing secret", type: "secret", required: true, help: "From your Slack app's Basic Information. Ubyss checks every request Slack sends with it." },
    ],
    permissions: { egress: ["slack.com", "hooks.slack.com"], secrets: ["botToken", "signingSecret"] },
    reference: true,
  },
  create(ctx) {
    const token = () => requireString(ctx.secrets.botToken, "Bot token");
    /** Slack sends a mention as both a message and an app_mention; each is handled once. */
    const seen = new Map<string, number>();
    const names = new Map<string, string>();

    async function call<T extends Record<string, unknown>>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
      let res: Response;
      try {
        res = await ctx.fetch(`${API}/${method}`, {
          method: "POST",
          headers: { "content-type": "application/json; charset=utf-8", authorization: `Bearer ${token()}` },
          body: JSON.stringify(body),
          signal: signal ?? AbortSignal.timeout(30_000),
        });
      } catch (err) {
        if (err instanceof NodeCallError) throw err;
        throw new NodeCallError("unavailable", `Could not reach Slack: ${err instanceof Error ? err.message : String(err)}`, true);
      }
      if (res.status === 429) throw new NodeCallError("rate_limited", "Slack asked Ubyss to slow down.", true);
      const data = (await res.json().catch(() => ({ ok: false, error: `http_${res.status}` }))) as T & { ok: boolean; error?: string };
      if (!data.ok) {
        const e = data.error ?? "unknown_error";
        if (["invalid_auth", "not_authed", "account_inactive", "token_revoked", "token_expired"].includes(e)) throw new NodeCallError("auth", "Slack did not accept the bot token. Copy it again from the app's OAuth & Permissions.", false);
        if (e === "channel_not_found" || e === "not_in_channel") throw new NodeCallError("invalid_request", "The app is not in that channel. In Slack, invite it with /invite and the app's name.", false);
        if (e === "missing_scope") throw new NodeCallError("invalid_request", "The Slack app is missing a permission. Add the scopes listed in Ubyss's help and reinstall the app.", false);
        if (e === "ratelimited") throw new NodeCallError("rate_limited", "Slack asked Ubyss to slow down.", true);
        throw new NodeCallError("invalid_request", `Slack said: ${e}`, false);
      }
      return data;
    }

    async function nameOf(user: string): Promise<string> {
      const known = names.get(user);
      if (known) return known;
      try {
        const r = await call<{ user?: { real_name?: string; name?: string; profile?: { display_name?: string } } }>("users.info", { user });
        const name = r.user?.profile?.display_name || r.user?.real_name || r.user?.name || user;
        names.set(user, name);
        return name;
      } catch {
        return user;
      }
    }

    return {
      ports: {
        // Typed actions (MVP item 35): the channel is chosen from the workspace's list.
        tool: {
          async listTools() {
            return [{ name: "post_message", label: "Post a message", description: "Post a message to a Slack channel the app is in.", sensitive: true, fields: POST_FIELDS, inputSchema: schemaOfFields(POST_FIELDS) }];
          },
          async options(tool, field, _values, opts) {
            if (tool !== "post_message" || field !== "channel") return [];
            const out: { value: string; label: string }[] = [];
            let cursor = "";
            for (let i = 0; i < 5; i++) {
              const page = await call<{ channels: { id: string; name: string; is_private?: boolean; is_member?: boolean }[]; response_metadata?: { next_cursor?: string } }>(
                "conversations.list",
                { types: "public_channel,private_channel", exclude_archived: true, limit: 200, ...(cursor ? { cursor } : {}) },
                opts.signal,
              );
              for (const c of page.channels) out.push({ value: c.id, label: `#${c.name}${c.is_private ? " (private)" : ""}${c.is_member ? "" : ", app not in it"}` });
              cursor = page.response_metadata?.next_cursor ?? "";
              if (!cursor) break;
            }
            return out.sort((a, b) => a.label.localeCompare(b.label));
          },
          async call(name, args, callCtx) {
            if (callCtx.signal.aborted) throw new NodeCallError("cancelled", "The call was cancelled.", false);
            if (name !== "post_message") throw new NodeCallError("invalid_request", `Slack has no tool called ${name}.`, false);
            const channel = String(args.channel ?? "").trim();
            const text = String(args.text ?? "").trim();
            if (!channel || !text) throw new NodeCallError("invalid_request", "Choose a channel and write the message.", false);
            const thread = String(args.thread ?? "").trim();
            const sent = await call<{ ts: string; channel: string }>("chat.postMessage", { channel, text, ...(thread ? { thread_ts: thread } : {}) }, callCtx.signal);
            return { data: { channel: sent.channel, ts: sent.ts } };
          },
        },
        channel: {
          receiveMode: "webhook",

          async send(address, message, opts) {
            const fallback = [message.title, message.text].filter(Boolean).join("\n").slice(0, 3_000) || "…";
            const r = await call<{ ts: string }>(
              "chat.postMessage",
              { channel: address, text: fallback, blocks: toBlocks(message), unfurl_links: false, ...(message.thread ? { thread_ts: message.thread } : {}) },
              opts?.signal,
            );
            return { id: r.ts, thread: message.thread ?? r.ts };
          },

          async receive(req) {
            const secret = requireString(ctx.secrets.signingSecret, "Signing secret");
            if (!verifySlack(secret, req.headers, req.body)) throw new NodeCallError("auth", "This call did not come from Slack, or it is too old.", false);
            // Slack retries when it thinks a call was missed; Ubyss answers at once, so a retry is a repeat.
            if (req.headers["x-slack-retry-num"]) return { events: [] };
            const read = readSlack(req.body, req.headers["content-type"] ?? "");
            if (read.challenge !== undefined) return { events: [], response: { status: 200, body: read.challenge, contentType: "text/plain" } };
            const now = Date.now();
            for (const [k, at] of seen) if (now - at > 10 * 60_000) seen.delete(k);
            const events: ChannelEvent[] = [];
            for (const e of read.events) {
              if (e.kind === "message" && e.messageId) {
                const key = `${e.address}:${e.messageId}`;
                if (seen.has(key)) continue;
                seen.set(key, now);
              }
              events.push(e.from.name ? e : { ...e, from: { ...e.from, name: await nameOf(e.from.id) } });
            }
            return { events };
          },

          async listAddresses() {
            const r = await call<{ channels?: { id: string; name: string; is_member?: boolean }[] }>("conversations.list", {
              types: "public_channel,private_channel",
              exclude_archived: true,
              limit: 200,
            });
            return (r.channels ?? []).filter((c) => c.is_member).map((c) => ({ id: c.id, name: `#${c.name}` }));
          },

          async acknowledge(event, text) {
            if (!event.ack?.startsWith("https://hooks.slack.com/")) return;
            await ctx.fetch(event.ack, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text: text.slice(0, 3_000) }),
              signal: AbortSignal.timeout(10_000),
            });
          },

          async update(address, messageId, message) {
            await call("chat.update", { channel: address, ts: messageId, text: [message.title, message.text].filter(Boolean).join("\n").slice(0, 3_000), blocks: toBlocks(message) });
          },
        },
      },

      async health() {
        try {
          const r = await call<{ team?: string; user?: string }>("auth.test", {});
          return { status: "working", detail: `Signed in to ${r.team ?? "Slack"} as ${r.user ?? "the app"}.` };
        } catch (err) {
          return statusForError(err);
        }
      },

    };
  },
});

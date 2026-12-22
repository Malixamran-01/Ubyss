import { testCallContext } from "@ubyss/module-sdk/conformance";
import { expect, it } from "vitest";
import slack from "./index";

it("lists channels live and posts to the chosen one (MVP item 35)", async () => {
  const bodies: Record<string, unknown>[] = [];
  const instance = await slack.create({
    log: { info() {}, warn() {} }, config: {}, secrets: { botToken: "xoxb-test", signingSecret: "s" },
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const body = JSON.parse(String(init?.body ?? "{}"));
      bodies.push(body);
      if (u.endsWith("/conversations.list"))
        return body.cursor
          ? Response.json({ ok: true, channels: [{ id: "C2", name: "alerts", is_member: false }] })
          : Response.json({ ok: true, channels: [{ id: "C1", name: "general", is_member: true }], response_metadata: { next_cursor: "n" } });
      if (u.endsWith("/chat.postMessage")) return Response.json({ ok: true, ts: "1.2", channel: body.channel });
      throw new Error("unexpected " + u);
    },
  } as never);
  const tool = instance.ports.tool!;
  expect(await tool.options!("post_message", "channel", {}, {})).toEqual([
    { value: "C2", label: "#alerts, app not in it" },
    { value: "C1", label: "#general" },
  ]);
  const sent = await tool.call("post_message", { channel: "C1", text: "Done" }, testCallContext());
  expect(sent.data).toEqual({ channel: "C1", ts: "1.2" });
  expect(bodies.at(-1)).toEqual({ channel: "C1", text: "Done" });
});

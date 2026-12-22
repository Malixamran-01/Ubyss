import { expect, it } from "vitest";
import { gmail } from "./index";

const msg = (id: string, subject: string) => ({
  id, threadId: "t" + id, labelIds: ["INBOX"], snippet: "Hello",
  payload: { mimeType: "text/plain", headers: [{ name: "From", value: "Ada <ada@example.test>" }, { name: "Subject", value: subject }], body: { data: Buffer.from("Hello there").toString("base64url") } },
});

it("starts from now, then reads new inbox mail from Gmail's history once (MVP item 32)", async () => {
  let gone = false;
  const instance = await gmail.create({
    log: { info() {}, warn() {} }, config: {}, secrets: { token: "test" },
    fetch: async (url) => {
      const u = String(url);
      if (u.endsWith("/profile")) return Response.json({ emailAddress: "self@example.test", historyId: "500" });
      if (u.includes("/history?")) {
        if (gone) return new Response("", { status: 404 });
        expect(u).toContain("startHistoryId=100");
        return Response.json({ historyId: "120", history: [{ messagesAdded: [{ message: { id: "m1", labelIds: ["INBOX", "UNREAD"] } }, { message: { id: "m2", labelIds: ["SENT"] } }] }] });
      }
      if (u.includes("/messages/m1")) return Response.json(msg("m1", "Invoice"));
      throw new Error("unexpected " + u);
    },
  });
  const trigger = instance.ports.trigger!;
  expect(await trigger.poll!(null)).toEqual({ events: [], cursor: "500" });
  const got = await trigger.poll!("100");
  expect(got.cursor).toBe("120");
  expect(got.events).toHaveLength(1);
  expect(got.events[0]).toMatchObject({ id: "m1", type: "email.received", summary: "Invoice", actor: { id: "ada@example.test", name: "Ada" }, data: { text: "Hello there" } });
  // History too old: start again from now instead of replaying the mailbox.
  gone = true;
  expect(await trigger.poll!("1")).toEqual({ events: [], cursor: "500" });
});

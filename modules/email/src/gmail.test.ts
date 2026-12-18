import { testCallContext } from "@ubyss/module-sdk/conformance";
import { expect, it } from "vitest";
import { gmail } from "./index";

it("sends workflow mail to one recipient and blocks extra headers", async () => {
  const messages: string[] = [];
  const instance = await gmail.create({
    log: { info() {}, warn() {} }, config: {}, secrets: { token: "test" },
    fetch: async (url, init) => {
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer test");
      if (String(url).endsWith("/profile")) return Response.json({ emailAddress: "self@example.test" });
      expect(String(url)).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
      messages.push(Buffer.from(JSON.parse(String(init?.body)).raw, "base64url").toString());
      return Response.json({ id: "single", threadId: "thread" });
    },
  });
  const tool = instance.ports.tool!;
  const args = { to: "recipient@example.test", subject: "Puzzle", text: "Compare two packs" };
  await expect(tool.call("send_email", { ...args, subject: "Puzzle\r\nBcc: x@example.test" }, testCallContext())).rejects.toThrow();
  await tool.call("send_email", args, testCallContext());
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain("To: recipient@example.test");
  expect(messages[0]).toContain("Compare two packs");
});

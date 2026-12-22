import { testCallContext } from "@ubyss/module-sdk/conformance";
import { expect, it } from "vitest";
import github from "./index";

it("lists repositories and their labels live, and opens an issue (MVP item 35)", async () => {
  const calls: string[] = [];
  const instance = await github.create({
    log: { info() {}, warn() {} }, config: {}, secrets: { webhookSecret: "s", token: "t" },
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push(`${init?.method ?? "GET"} ${u}`);
      if (u.endsWith("/user/repos?per_page=100&sort=updated")) return Response.json([{ full_name: "acme/site", private: true }]);
      if (u.endsWith("/repos/acme/site/labels?per_page=100")) return Response.json([{ name: "bug" }]);
      if (u.endsWith("/repos/acme/site/issues")) return Response.json({ number: 7, html_url: "https://github.com/acme/site/issues/7" }, { status: 201 });
      throw new Error("unexpected " + u);
    },
  } as never);
  const tool = instance.ports.tool!;
  const [issue] = await tool.listTools();
  expect(issue!.fields!.find((f) => f.key === "label")).toMatchObject({ dynamic: true, dependsOn: ["repo"] });
  expect(await tool.options!("create_issue", "repo", {}, {})).toEqual([{ value: "acme/site", label: "acme/site (private)" }]);
  expect(await tool.options!("create_issue", "label", { repo: "acme/site" }, {})).toEqual([{ value: "bug", label: "bug" }]);
  await expect(tool.options!("create_issue", "label", { repo: "../etc" }, {})).rejects.toThrow(/owner\/name/);
  const made = await tool.call("create_issue", { repo: "acme/site", title: "Broken", label: "bug" }, testCallContext());
  expect(made.data).toEqual({ number: 7, url: "https://github.com/acme/site/issues/7" });
});

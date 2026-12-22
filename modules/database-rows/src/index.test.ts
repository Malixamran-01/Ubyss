import { expect, it } from "vitest";
import { quoted, rowEvents } from "./index";

it("quotes plain names only (MVP item 32)", () => {
  expect(quoted("orders", "The table")).toBe('"orders"');
  expect(quoted("public.orders", "The table")).toBe('"public"."orders"');
  for (const bad of ['orders; drop table x', 'a"b', "a.b.c", "", "1abc"]) expect(() => quoted(bad, "The table")).toThrow();
});

it("turns rows into events with stable ids", () => {
  const [e] = rowEvents([{ id: 7, email: "ada@example.test", created_at: new Date("2026-12-14T09:00:00Z") }], "public.orders", "id");
  expect(e).toMatchObject({ id: "public.orders:7", type: "row.added", summary: "New row in public.orders: ada@example.test", data: { id: 7, created_at: "2026-12-14T09:00:00.000Z" } });
});

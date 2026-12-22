import { describe, expect, it } from "vitest";
import { fileEvent, folderId, googleDriveFiles, googleSheets, newRows, sheetId } from "./google-watch";

const ctx = (config: Record<string, unknown>, fetch: (url: string) => Response) => ({
  log: { info() {}, warn() {} }, config, secrets: { token: "t" },
  fetch: async (url: string | URL | Request) => fetch(String(url)),
});

describe("Google Sheets new rows (MVP item 32)", () => {
  it("reads ids from addresses", () => {
    expect(sheetId("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUv/edit#gid=0")).toBe("1AbCdEfGhIjKlMnOpQrStUv");
    expect(() => sheetId("nope")).toThrow();
    expect(folderId("https://drive.google.com/drive/folders/1FolderIdHere12")).toBe("1FolderIdHere12");
    expect(folderId("")).toBeNull();
  });

  it("starts from the rows there now, names values by the header, and resets when rows go", () => {
    const rows = [["Name", "Email"], ["Ada", "ada@example.test"], ["Grace", "g@example.test"]];
    expect(newRows(rows, null, true, "Sheet1")).toEqual({ events: [], cursor: "3" });
    const got = newRows([...rows, ["Linus", "l@example.test"], []], "3", true, "Sheet1");
    expect(got.cursor).toBe("5");
    expect(got.events).toHaveLength(1);
    expect(got.events[0]).toMatchObject({ type: "row.added", subject: "Sheet1!4", data: { row: 4, fields: { Name: "Linus", Email: "l@example.test" } } });
    expect(newRows(rows.slice(0, 1), "3", true, "Sheet1")).toEqual({ events: [], cursor: "1" });
  });

  it("polls the first tab when none is named", async () => {
    const instance = await googleSheets.create(ctx({ spreadsheet: "1AbCdEfGhIjKlMnOpQrStUv" }, (url) =>
      url.includes("fields=sheets") ? Response.json({ sheets: [{ properties: { title: "Leads" } }] }) : Response.json({ values: [["Name"], ["Ada"], ["Grace"]] })) as never);
    const got = await instance.ports.trigger!.poll!("2");
    expect(got.events.map((e) => e.data)).toEqual([{ row: 3, sheet: "Leads", values: ["Grace"], fields: { Name: "Grace" } }]);
  });
});

describe("Google Drive files (MVP item 32)", () => {
  it("tells new files from changed ones and keeps to one folder", async () => {
    const at = "2026-12-14T09:00:00.000Z";
    expect(fileEvent({ id: "f", name: "a.pdf", mimeType: "application/pdf", createdTime: "2026-12-14T09:00:30.000Z", modifiedTime: "2026-12-14T09:00:30.000Z" }, at).type).toBe("file.created");
    expect(fileEvent({ id: "f", name: "a.pdf", mimeType: "application/pdf", createdTime: "2026-12-01T00:00:00.000Z", modifiedTime: "2026-12-14T09:00:30.000Z" }, at).type).toBe("file.changed");
    const instance = await googleDriveFiles.create(ctx({ folder: "1FolderIdHere12" }, (url) =>
      url.includes("startPageToken") ? Response.json({ startPageToken: "10" }) : Response.json({
        newStartPageToken: "12",
        changes: [
          { fileId: "a", file: { id: "a", name: "in.pdf", mimeType: "application/pdf", parents: ["1FolderIdHere12"], createdTime: "2030-01-01T00:00:00.000Z", modifiedTime: "2030-01-01T00:00:00.000Z" } },
          { fileId: "b", file: { id: "b", name: "out.pdf", mimeType: "application/pdf", parents: ["other"] } },
          { fileId: "c", removed: true },
        ],
      })) as never);
    const first = await instance.ports.trigger!.poll!(null);
    expect(first.events).toEqual([]);
    expect(JSON.parse(first.cursor!).token).toBe("10");
    const got = await instance.ports.trigger!.poll!(first.cursor);
    expect(got.events.map((e) => [e.type, e.data])).toEqual([["file.created", expect.objectContaining({ name: "in.pdf" })]]);
    expect(JSON.parse(got.cursor!).token).toBe("12");
  });
});

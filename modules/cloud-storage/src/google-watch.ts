import { createHash } from "node:crypto";
import { NodeCallError, type IncomingEvent } from "@ubyss/contract";
import { defineModule, httpError, statusForError, type ModuleContext, type UbyssModule } from "@ubyss/module-sdk";

/**
 * App triggers on Google accounts (MVP item 32): new rows in a Google Sheet, and new or changed files in Google
 * Drive. Both are read every minute with a stored cursor, so a new trigger starts from now and nothing is read
 * twice. Each asks Google only for read access to what it watches.
 */

const oauth = [
  { key: "clientId", label: "OAuth client ID", type: "string" as const, help: "From your Google app. Leave both empty to use this server's Google sign-in, when the admin set one up" },
  { key: "clientSecret", label: "OAuth client secret", type: "secret" as const },
];

async function google<T>(ctx: ModuleContext, url: string, service: string, signal?: AbortSignal): Promise<T> {
  const token = ctx.secrets.token;
  if (!token) throw new NodeCallError("auth", `Sign in to ${service} first.`, false);
  let res: Response;
  try {
    res = await ctx.fetch(url, { headers: { authorization: `Bearer ${token}` }, redirect: "error", signal: signal ?? AbortSignal.timeout(30_000) });
  } catch (err) {
    if (err instanceof NodeCallError) throw err;
    throw new NodeCallError("unavailable", `Could not reach ${service}: ${err instanceof Error ? err.message : String(err)}`, true);
  }
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 200);
    throw httpError(res.status, `${service} answered HTTP ${res.status}${text ? `: ${text}` : ""}`);
  }
  return (await res.json()) as T;
}

const health = (check: () => Promise<string>) => async () => {
  try {
    return { status: "working" as const, detail: await check() };
  } catch (e) {
    return statusForError(e);
  }
};

// ------------------------------------------------------------------ Google Sheets

/** A spreadsheet's id, from its address or as it is. */
export function sheetId(value: unknown): string {
  const v = String(value ?? "").trim();
  const id = /\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/.exec(v)?.[1] ?? (/^[A-Za-z0-9_-]{20,}$/.test(v) ? v : null);
  if (!id) throw new NodeCallError("invalid_request", "Give the spreadsheet's address or id.", false);
  return id;
}

/** Rows past the cursor (the number of rows already seen), each with its header names when the sheet has a header row. */
export function newRows(rows: string[][], cursor: string | null, header: boolean, sheet: string): { events: IncomingEvent[]; cursor: string } {
  const count = rows.length;
  const seen = cursor === null ? count : Number(cursor);
  // Rows were removed: start from what is there now.
  if (!Number.isFinite(seen) || seen > count) return { events: [], cursor: String(count) };
  const names = header ? (rows[0] ?? []).map((h, i) => h.trim() || `column ${i + 1}`) : [];
  const events: IncomingEvent[] = [];
  for (let i = Math.max(seen, header ? 1 : 0); i < count; i++) {
    const values = rows[i] ?? [];
    if (!values.some((v) => String(v).trim())) continue;
    const fields = Object.fromEntries((names.length ? names : values.map((_, j) => `column ${j + 1}`)).map((n, j) => [n, values[j] ?? ""]));
    const digest = createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 12);
    events.push({ id: `${sheet}:${i + 1}:${digest}`, type: "row.added", subject: `${sheet}!${i + 1}`, summary: `Row ${i + 1}: ${values.filter(Boolean).slice(0, 3).join(", ").slice(0, 140)}`, data: { row: i + 1, sheet, values, fields } });
  }
  return { events, cursor: String(count) };
}

export const googleSheets: UbyssModule = defineModule({
  manifest: {
    id: "ubyss/google-sheets",
    version: "1.0.0",
    name: "Google Sheets",
    description: "Each new row in a sheet starts a task, with the row's values by column name. Read every minute.",
    ports: ["trigger@1"],
    docks: ["built-in"],
    config: [
      ...oauth,
      { key: "spreadsheet", label: "Spreadsheet", type: "string", required: true, placeholder: "https://docs.google.com/spreadsheets/d/…", help: "Its address, or its id" },
      { key: "sheet", label: "Tab", type: "string", placeholder: "Sheet1", help: "Empty: the first tab" },
      { key: "header", label: "First row", type: "select", default: "names", options: [{ value: "names", label: "Holds the column names" }, { value: "data", label: "Is data" }] },
    ],
    permissions: { egress: ["sheets.googleapis.com"], secrets: ["clientSecret"] },
    reference: true,
  },
  create(ctx) {
    const base = () => `https://sheets.googleapis.com/v4/spreadsheets/${sheetId(ctx.config.spreadsheet)}`;
    const tab = async (signal?: AbortSignal) => {
      const named = String(ctx.config.sheet ?? "").trim();
      if (named) return named;
      const meta = await google<{ sheets: { properties: { title: string } }[] }>(ctx, `${base()}?fields=sheets.properties.title`, "Google Sheets", signal);
      return meta.sheets[0]?.properties.title ?? "Sheet1";
    };
    const rows = async (signal?: AbortSignal) => {
      const name = await tab(signal);
      const range = encodeURIComponent(`'${name.replace(/'/g, "''")}'!A:ZZ`);
      const got = await google<{ values?: string[][] }>(ctx, `${base()}/values/${range}?majorDimension=ROWS`, "Google Sheets", signal);
      return { name, values: got.values ?? [] };
    };
    const header = ctx.config.header !== "data";
    return {
      ports: {
        trigger: {
          receiveMode: "poll",
          eventTypes: () => [
            {
              type: "row.added",
              label: "New row",
              description: "A row is added at the bottom of the sheet",
              sample: newRows([["Name", "Email", "Plan"], ["Ada Lovelace", "ada@example.com", "Team"]], "1", true, "Sheet1").events[0]!,
            },
          ],
          async poll(cursor, opts) {
            const { name, values } = await rows(opts?.signal);
            return newRows(values, cursor, header, name);
          },
        },
      },
      health: health(async () => {
        const { name, values } = await rows();
        return `${name}: ${Math.max(0, values.length - (header ? 1 : 0))} rows now. Read every minute.`;
      }),
    };
  },
});

// ------------------------------------------------------------------ Google Drive files

type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  createdTime?: string;
  modifiedTime?: string;
  parents?: string[];
  webViewLink?: string;
  trashed?: boolean;
  lastModifyingUser?: { displayName?: string; emailAddress?: string; me?: boolean };
};
type Changes = { changes?: { fileId: string; removed?: boolean; file?: DriveFile }[]; nextPageToken?: string; newStartPageToken?: string };

/** A folder's id, from its address or as it is; empty for the whole Drive. */
export function folderId(value: unknown): string | null {
  const v = String(value ?? "").trim();
  if (!v) return null;
  const id = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(v)?.[1] ?? (/^[A-Za-z0-9_-]{10,}$/.test(v) ? v : null);
  if (!id) throw new NodeCallError("invalid_request", "Give the folder's address or id, or leave it empty for the whole Drive.", false);
  return id;
}

/** A Drive change as an event: new when it was made after the last check, else changed. */
export function fileEvent(f: DriveFile, since: string): IncomingEvent {
  const created = !!f.createdTime && f.createdTime >= since;
  const who = f.lastModifyingUser;
  return {
    id: `${f.id}:${f.modifiedTime ?? ""}`,
    type: created ? "file.created" : "file.changed",
    subject: f.id,
    summary: `${created ? "New" : "Changed"}: ${f.name}`,
    ...(f.modifiedTime ? { time: f.modifiedTime } : {}),
    ...(f.webViewLink ? { link: f.webViewLink } : {}),
    ...(who?.emailAddress || who?.displayName ? { actor: { id: who.emailAddress ?? who.displayName!, ...(who.displayName ? { name: who.displayName } : {}) } } : {}),
    data: { id: f.id, name: f.name, mimeType: f.mimeType, createdTime: f.createdTime ?? null, modifiedTime: f.modifiedTime ?? null, link: f.webViewLink ?? null, parents: f.parents ?? [] },
  };
}

export const googleDriveFiles: UbyssModule = defineModule({
  manifest: {
    id: "ubyss/google-drive-files",
    version: "1.0.0",
    name: "Google Drive files",
    description: "A new or changed file in your Drive, or in one folder, starts a task. Read every minute; Ubyss sees names and details, not contents.",
    ports: ["trigger@1"],
    docks: ["built-in"],
    config: [...oauth, { key: "folder", label: "Folder", type: "string", placeholder: "https://drive.google.com/drive/folders/…", help: "Its address or id. Empty: the whole Drive" }],
    permissions: { egress: ["www.googleapis.com"], secrets: ["clientSecret"] },
    reference: true,
  },
  create(ctx) {
    const DRIVE = "https://www.googleapis.com/drive/v3";
    const FIELDS = "nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,mimeType,createdTime,modifiedTime,parents,webViewLink,trashed,lastModifyingUser(displayName,emailAddress,me)))";
    const start = async (signal?: AbortSignal) => (await google<{ startPageToken: string }>(ctx, `${DRIVE}/changes/startPageToken`, "Google Drive", signal)).startPageToken;
    return {
      ports: {
        trigger: {
          receiveMode: "poll",
          eventTypes: () => {
            const sample: DriveFile = { id: "1AbCdEfGhIjKlMnOp", name: "Q4 report.pdf", mimeType: "application/pdf", createdTime: "2026-12-14T09:00:00.000Z", modifiedTime: "2026-12-14T09:00:00.000Z", webViewLink: "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view", lastModifyingUser: { displayName: "Ada Lovelace", emailAddress: "ada@example.com" } };
            return [
              { type: "file.created", label: "New file", description: "A file is added", sample: fileEvent(sample, "2026-12-14T08:59:00.000Z") },
              { type: "file.changed", label: "Changed file", description: "A file is edited, renamed or moved", sample: fileEvent({ ...sample, modifiedTime: "2026-12-14T10:30:00.000Z" }, "2026-12-14T10:29:00.000Z") },
            ];
          },
          async poll(cursor, opts) {
            const signal = opts?.signal;
            const now = new Date().toISOString();
            if (!cursor) return { events: [], cursor: JSON.stringify({ token: await start(signal), at: now }) };
            const { token, at } = JSON.parse(cursor) as { token: string; at: string };
            const folder = folderId(ctx.config.folder);
            const events: IncomingEvent[] = [];
            let page: string | undefined = token;
            let next = token;
            for (let i = 0; page && i < 10; i++) {
              const got: Changes = await google<Changes>(ctx, `${DRIVE}/changes?pageToken=${encodeURIComponent(page)}&pageSize=100&spaces=drive&fields=${encodeURIComponent(FIELDS)}`, "Google Drive", signal);
              for (const c of got.changes ?? []) {
                const f = c.file;
                if (c.removed || !f || f.trashed || f.mimeType === "application/vnd.google-apps.folder") continue;
                if (folder && !f.parents?.includes(folder)) continue;
                events.push(fileEvent(f, at));
              }
              page = got.nextPageToken;
              if (got.newStartPageToken) next = got.newStartPageToken;
              else if (got.nextPageToken) next = got.nextPageToken;
            }
            return { events, cursor: JSON.stringify({ token: next, at: now }) };
          },
        },
      },
      health: health(async () => {
        await start();
        return folderId(ctx.config.folder) ? "Watching one folder. Read every minute." : "Watching the whole Drive. Read every minute.";
      }),
    };
  },
});

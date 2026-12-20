import type { WorkspaceStorageDto } from "@ubyss/contract";
import type { Db } from "@ubyss/db";
import { audit, type Connections } from "./connections";
import { UbyssError, notFound, type Actor } from "./errors";
import { defaultLimit, serverStore, usageOf } from "./file-store";

/** The most a workspace limit may be set to: 1 TB. */
export const MAX_WORKSPACE_LIMIT = 1024 ** 4;

/**
 * A workspace's file storage (MVP item 10): how much it holds, its limit, and where new files go: the server's
 * own storage or one of the organisation's storage connections.
 */
export class WorkspaceStorage {
  constructor(
    private readonly db: Db,
    private readonly connections: Connections,
  ) {}

  async get(actor: Actor, workspaceId: string): Promise<WorkspaceStorageDto> {
    const [w] = await this.db.query<{ storage_connection_id: string | null; storage_limit_bytes: string | null; name: string | null; module_id: string | null }>(
      `select w.storage_connection_id, w.storage_limit_bytes, c.name, c.module_id
         from workspaces w left join connections c on c.id = w.storage_connection_id
        where w.id = $1 and w.org_id = $2`,
      [workspaceId, actor.orgId],
    );
    if (!w) throw notFound("Workspace");
    const usage = await usageOf(this.db, workspaceId);
    const [where] = await this.db.query<{ elsewhere: number }>(
      `select count(*)::int as elsewhere from files where workspace_id = $1 and coalesce(connection_id::text, store) <> coalesce($2::text, $3)`,
      [workspaceId, w.storage_connection_id, serverStore()?.kind ?? "db"],
    );
    let space: WorkspaceStorageDto["space"] = null;
    if (w.storage_connection_id) {
      try {
        const port = await this.connections.storagePort(actor.orgId, w.storage_connection_id);
        space = port.space ? await port.space({ signal: AbortSignal.timeout(10_000) }) : null;
      } catch {
        space = null;
      }
    }
    return {
      usedBytes: usage.used,
      files: usage.files,
      limitBytes: usage.limit,
      customLimit: w.storage_limit_bytes != null,
      defaultLimitBytes: defaultLimit(),
      place: w.storage_connection_id
        ? { kind: "connection", connectionId: w.storage_connection_id, name: w.name ?? "A connection", moduleId: w.module_id ?? "" }
        : { kind: "server", store: serverStore()?.kind ?? "db", name: serverStore()?.label ?? "This server's database" },
      space,
      elsewhere: where?.elsewhere ?? 0,
    };
  }

  /** Change where new files go, or the size limit (null: the server's default). */
  async set(actor: Actor, workspaceId: string, change: { connectionId?: string | null; limitBytes?: number | null }): Promise<WorkspaceStorageDto> {
    if (change.connectionId) {
      const conn = await this.connections.get(actor, change.connectionId);
      if (!conn.ports.some((p) => p.startsWith("storage@"))) throw new UbyssError(400, "Not storage", `${conn.name} can't keep files.`);
      if (conn.personal) throw new UbyssError(400, "Personal connection", `${conn.name} is personal; workspace files need a shared connection.`);
      // Prove it works before any task relies on it: write, read back and delete a small file.
      const port = await this.connections.storagePort(actor.orgId, change.connectionId);
      const probe = new TextEncoder().encode("ubyss storage check");
      try {
        const { key } = await port.put(`${workspaceId}/.ubyss-check-${Date.now()}.txt`, probe, "text/plain");
        const back = await port.get(key);
        await port.delete(key);
        if (Buffer.compare(Buffer.from(back), Buffer.from(probe)) !== 0) throw new Error("it gave back different bytes");
      } catch (e) {
        throw new UbyssError(502, "Storage check failed", `${conn.name} did not keep a test file: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (change.limitBytes != null && (change.limitBytes < 1024 ** 2 || change.limitBytes > MAX_WORKSPACE_LIMIT))
      throw new UbyssError(400, "Limit out of range", "A limit is between 1 MB and 1 TB.");
    await this.db.tx(async (q) => {
      const sets: string[] = [];
      const args: unknown[] = [workspaceId, actor.orgId];
      if (change.connectionId !== undefined) sets.push(`storage_connection_id = $${args.push(change.connectionId)}`);
      if (change.limitBytes !== undefined) sets.push(`storage_limit_bytes = $${args.push(change.limitBytes)}`);
      if (!sets.length) return;
      const done = await q.query(`update workspaces set ${sets.join(", ")} where id = $1 and org_id = $2 returning id`, args);
      if (!done.length) throw notFound("Workspace");
      await audit(q, actor, "workspace.storage", workspaceId, change);
    });
    return this.get(actor, workspaceId);
  }
}

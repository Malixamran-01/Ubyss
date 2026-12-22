import { afterEach, describe, expect, it } from "vitest";
import { McpTools } from "./mcp";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const rpc = (method: string, params: Record<string, unknown> = {}, id: number | undefined = 1) => ({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, params });

describe("task types as MCP tools (MVP item 33)", () => {
  it("lists offered task types with their brief as the schema, runs one, and reads it back", async () => {
    h = await harness();
    const mcp = new McpTools(h.ubyss.db, h.ubyss.orchestrator, "test", 0);
    const p = { orgId: h.actor.orgId, userId: h.actor.userId, role: "owner" as const, scopes: null, via: "token" as const };
    const ws = await h.ubyss.workspaces.get(h.actor, h.workspaceId);
    const tt = ws.taskTypes[0]!;
    const field = tt.inputFields[0]!.key;

    const init = (await mcp.handle(p, h.workspaceId, rpc("initialize", { protocolVersion: "2025-06-18" }))) as { result: { protocolVersion: string; capabilities: unknown } };
    expect(init.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} } });
    expect(await mcp.handle(p, h.workspaceId, { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();

    // Nothing is offered until someone offers it.
    const first = await mcp.handle(p, h.workspaceId, rpc("tools/list"));
    if (!(first as { result?: unknown }).result) throw new Error(JSON.stringify(first));
    let list = first as { result: { tools: { name: string; inputSchema: { required?: string[] } }[] } };
    expect(list.result.tools.map((t) => t.name)).toEqual(["get_task"]);
    const after = await h.ubyss.workspaces.offerAsTool(h.actor, h.workspaceId, tt.key, true);
    expect(after.taskTypes[0]!.mcp).toBe(true);
    list = (await mcp.handle(p, h.workspaceId, rpc("tools/list"))) as typeof list;
    expect(list.result.tools[0]).toMatchObject({ name: tt.key.replace(/[^A-Za-z0-9_-]/g, "_"), inputSchema: { required: [field] } });
    // Only that tool at its own address.
    const one = (await mcp.handle(p, h.workspaceId, rpc("tools/list"), "nothing")) as typeof list;
    expect(one.result.tools.map((t) => t.name)).toEqual(["get_task"]);

    const missing = (await mcp.handle(p, h.workspaceId, rpc("tools/call", { name: list.result.tools[0]!.name, arguments: {} }))) as { result: { isError: boolean } };
    expect(missing.result.isError).toBe(true);
    const called = (await mcp.handle(p, h.workspaceId, rpc("tools/call", { name: list.result.tools[0]!.name, arguments: { [field]: "Solar" } }))) as {
      result: { structuredContent: { taskId: string; status: string } };
    };
    expect(called.result.structuredContent.status).toMatch(/queued|running/);
    await h.settle();
    const read = (await mcp.handle(p, h.workspaceId, rpc("tools/call", { name: "get_task", arguments: { taskId: called.result.structuredContent.taskId } }))) as {
      result: { isError: boolean; structuredContent: { status: string; output: string | null } };
    };
    expect(read.result.structuredContent.status).not.toMatch(/queued|running/);

    const unknown = (await mcp.handle(p, h.workspaceId, rpc("resources/list"))) as { error: { code: number } };
    expect(unknown.error.code).toBe(-32601);
  });
});

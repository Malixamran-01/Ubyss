import type { GenerateRequest } from "@ubyss/contract";
import { defineModule } from "@ubyss/module-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { readProtocolCalls, toolName } from "./tool-agent";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

/** A model that calls `lookup` once, then answers with what came back. Native or by the JSON protocol. */
function scriptedModel(native: boolean, seen: GenerateRequest[]) {
  return defineModule({
    manifest: { id: native ? "test/brain" : "test/plain-brain", version: "1.0.0", name: "Brain", ports: ["model@1"], docks: ["protocol"] },
    create: () => ({
      ports: {
        model: {
          toolCalling: native,
          listModels: async () => [{ id: "b1", name: "B1", pricing: { inputPerMTok: 1, outputPerMTok: 2 } }],
          async generate(req) {
            seen.push(req);
            const last = req.messages.at(-1)!;
            const results = native ? last.toolResults : last.content.startsWith("Result of") ? [{ content: last.content }] : undefined;
            const usage = { inputTokens: 100, outputTokens: 20 };
            if (!results) {
              const wanted = native ? ((req.tools![0]!.inputSchema.required as string[] | undefined) ?? []) : ["q"];
              const call = { name: native ? req.tools![0]!.name : "lookup", args: Object.fromEntries(wanted.map((k) => [k, "ada"])) };
              return native
                ? { text: "", toolCalls: [{ id: "c1", ...call }], model: "b1", usage, usageSource: "reported" as const, stopReason: "tool_use" }
                : { text: JSON.stringify({ tool_calls: [{ name: call.name, arguments: call.args }] }), model: "b1", usage, usageSource: "reported" as const, stopReason: "stop" };
            }
            return { text: `Found: ${results[0]!.content.replace(/^Result of [^:]+:\n/, "")}`, model: "b1", usage, usageSource: "reported" as const, stopReason: "end" };
          },
        },
      },
      health: async () => ({ status: "working", detail: "ok" }),
    }),
  });
}

const calls: Record<string, unknown>[] = [];
const toolMod = defineModule({
  manifest: { id: "test/directory", version: "1.0.0", name: "Directory", ports: ["tool@1"], docks: ["protocol"] },
  create: () => ({
    ports: {
      tool: {
        listTools: async () => [{ name: "lookup", description: "Find a person", inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] }, sensitive: false }],
        async call(_name, args) {
          calls.push(args);
          return { data: `Ada Lovelace, analyst (${String(args.q)})` };
        },
      },
    },
    health: async () => ({ status: "working", detail: "ok" }),
  }),
});

async function setup(native: boolean, seen: GenerateRequest[], tools: unknown[] = [{ role: "people", tool: "*" }]) {
  calls.length = 0;
  h = await harness({ modules: [scriptedModel(native, seen), toolMod] });
  const brain = await h.ubyss.connections.create(h.actor, { moduleId: native ? "test/brain" : "test/plain-brain", name: "Brain", values: {} });
  const dir = await h.ubyss.connections.create(h.actor, { moduleId: "test/directory", name: "Directory", values: {} });
  const ws = h.workspaceId;
  await h.ubyss.workspaces.createRole(h.actor, ws, { key: "thinker", name: "Thinker", port: "model@1" });
  await h.ubyss.workspaces.assignRole(h.actor, ws, "thinker", { connectionId: brain.id, model: "b1" });
  await h.ubyss.workspaces.createRole(h.actor, ws, { key: "people", name: "People", port: "tool@1" });
  await h.ubyss.workspaces.assignRole(h.actor, ws, "people", { connectionId: dir.id, model: "lookup" });
  const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws, null, {
    key: "agent-test",
    name: "Agent test",
    description: "",
    inputFields: [{ key: "who", label: "Who", type: "text", required: true }],
    workflow: {
      version: 1,
      steps: [{ kind: "assistant", key: "find", role: "thinker", prompt: "Who is {{input.who}}?", tools, memory: { key: "{{input.who}}" } }],
    },
  } as never);
  return { taskTypeId: saved.taskTypes.find((t) => t.key === "agent-test")!.id, dirId: dir.id };
}

describe("built-in agent step (MVP item 37)", () => {
  it("calls a tool natively, answers with its result, pays each turn and remembers the conversation", async () => {
    const seen: GenerateRequest[] = [];
    const { taskTypeId } = await setup(true, seen);
    const run = await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId, brief: { who: "ada" } });
    await h!.settle();
    const done = await h!.ubyss.orchestrator.get(h!.actor, run.id);
    expect(done.status).toBe("succeeded");
    expect(done.steps.find((s) => s.key === "find")?.output).toBe("Found: Ada Lovelace, analyst (ada)");
    expect(calls).toEqual([{ q: "ada" }]);
    expect(seen[0]!.tools?.map((t) => t.name)).toEqual(["lookup"]);
    const [ledger] = await h!.ubyss.db.query<{ n: string }>(`select count(*) as n from usage_ledger where run_id = $1`, [run.id]);
    expect(Number(ledger!.n)).toBe(2);
    const [mem] = await h!.ubyss.db.query<{ messages: unknown[] }>(`select messages from agent_memory where key = 'ada'`);
    expect(mem!.messages).toHaveLength(2);
    // The next task under the same key starts from what was said.
    seen.length = 0;
    await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId, brief: { who: "ada" } });
    await h!.settle();
    expect(seen[0]!.messages).toHaveLength(3);
  });

  it("uses the JSON protocol for a model without native tool calls", async () => {
    const seen: GenerateRequest[] = [];
    const { taskTypeId } = await setup(false, seen);
    const run = await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId, brief: { who: "ada" } });
    await h!.settle();
    const done = await h!.ubyss.orchestrator.get(h!.actor, run.id);
    expect(done.steps.find((s) => s.key === "find")?.output).toContain("Ada Lovelace");
    expect(seen[0]!.tools).toBeUndefined();
    expect(seen[0]!.system).toContain('"tool_calls"');
  });

  it("asks first when the rules say so, and hides tools the rules forbid", async () => {
    const seen: GenerateRequest[] = [];
    const { taskTypeId, dirId } = await setup(true, seen);
    await h!.ubyss.policies.set(h!.actor, { workspaceId: h!.workspaceId, connectionId: dirId, tool: "lookup", effect: "ask" });
    const run = await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId, brief: { who: "ada" } });
    await h!.settle();
    expect((await h!.ubyss.orchestrator.get(h!.actor, run.id)).status).toBe("waiting");
    expect(calls).toHaveLength(0);
    const [item] = (await h!.ubyss.orchestrator.inbox(h!.actor)).filter((i) => i.runId === run.id && i.approvalId);
    await h!.ubyss.orchestrator.decide(h!.actor, item!.approvalId!, { decision: "approve" });
    await h!.settle();
    const done = await h!.ubyss.orchestrator.get(h!.actor, run.id);
    expect(done.status).toBe("succeeded");
    expect(calls).toHaveLength(1);

    await h!.ubyss.policies.set(h!.actor, { workspaceId: h!.workspaceId, connectionId: dirId, tool: "lookup", effect: "deny" });
    seen.length = 0;
    await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId, brief: { who: "bob" } });
    await h!.settle();
    expect(seen[0]!.tools).toBeUndefined();
  });

  it("runs a task type called as a tool as a sub-task, and carries on with its output", async () => {
    const seen: GenerateRequest[] = [];
    h = undefined;
    const probe = await harness();
    const [tt] = await probe.ubyss.db.query<{ key: string }>(`select key from task_types where id = $1`, [probe.taskTypeId]);
    await probe.close();
    const { taskTypeId } = await setup(true, seen, [{ taskType: tt!.key }]);
    const run = await h!.ubyss.orchestrator.start(h!.actor, { workspaceId: h!.workspaceId, taskTypeId, brief: { who: "ada" } });
    await h!.settle();
    // The task type it called asks for a review: approve it, and the agent carries on.
    for (let i = 0; i < 5; i++) {
      const open = (await h!.ubyss.orchestrator.inbox(h!.actor)).filter((x) => x.approvalId && x.runId !== run.id);
      if (!open.length) break;
      for (const x of open) await h!.ubyss.orchestrator.decide(h!.actor, x.approvalId!, { decision: "approve" }).catch(() => {});
      await h!.settle();
    }
    const done = await h!.ubyss.orchestrator.get(h!.actor, run.id);
    const [child] = await h!.ubyss.db.query<{ status: string; output: string }>(`select status, output from runs where parent_run_id = $1`, [run.id]);
    expect(child?.status).toBe("succeeded");
    expect(seen[0]!.tools?.[0]?.name).toBe(`task_${tt!.key.replace(/-/g, "-")}`);
    expect(done.status).toBe("succeeded");
    expect(done.steps.find((s) => s.key === "find")?.output).toBe(`Found: ${child!.output}`);
  });

  it("names tools the way models accept and reads protocol calls", () => {
    const taken = new Set<string>();
    expect(toolName("Team chat · post message", taken)).toBe("Team_chat_post_message");
    expect(toolName("Team chat · post message", taken)).toBe("Team_chat_post_message_2");
    expect(readProtocolCalls('```json\n{"tool_calls":[{"name":"a","arguments":{"x":1}},{"name":"nope"}]}\n```', new Set(["a"]), 1)).toEqual([{ id: "t1_0", name: "a", args: { x: 1 } }]);
    expect(readProtocolCalls("Just an answer", new Set(["a"]), 1)).toEqual([]);
  });
});

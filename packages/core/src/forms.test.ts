import { afterEach, describe, expect, it } from "vitest";
import { harness, type Harness } from "./test-helpers";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe("hosted forms (MVP item 29)", () => {
  it("serves the brief fields by page, checks answers like a brief, and starts a task", async () => {
    h = await harness();
    const ws = await h.ubyss.workspaces.get(h.actor, h.workspaceId);
    const tt = ws.taskTypes[0]!;
    const first = tt.inputFields[0]!;
    await h.ubyss.workspaces.saveTaskType(h.actor, h.workspaceId, tt.key, {
      key: tt.key,
      name: tt.name,
      description: tt.description,
      inputFields: [
        ...tt.inputFields.map((x) => ({ ...x, page: 1 })),
        { key: "size", label: "Team size", type: "number", required: true, min: 1, max: 500, page: 2 },
        { key: "plan", label: "Plan", type: "select", required: false, options: ["Free", "Team"], page: 2 },
      ],
      workflow: tt.workflow,
    });
    const made = await h.ubyss.triggers.create(h.actor, h.workspaceId, {
      name: "Sign-up",
      kind: "form",
      taskTypeId: h.taskTypeId,
      options: { form: { title: "Join the beta", finish: "Thanks, we'll write soon" } },
    });
    const token = made.hookPath!.split("/").at(-1)!;
    expect(made.hookPath).toBe(`/f/${token}`);
    const form = await h.ubyss.triggers.form(token);
    expect(form).toMatchObject({ title: "Join the beta", pages: 2 });
    expect(form.fields.map((f) => f.key).slice(-2)).toEqual(["size", "plan"]);

    await expect(h.ubyss.triggers.submitForm(token, { [first.key]: "Acme", size: "9000", plan: "Gold" })).rejects.toMatchObject({ status: 422 });
    const sent = await h.ubyss.triggers.submitForm(token, { [first.key]: "Acme", size: "12", plan: "Team", stray: "x" });
    expect(sent).toEqual({ finish: "Thanks, we'll write soon", redirect: null });
    const [run] = await h.ubyss.db.query<{ brief: Record<string, string> }>(`select brief from runs`);
    expect(run!.brief).toMatchObject({ [first.key]: "Acme", size: "12", plan: "Team" });
    expect(run!.brief).not.toHaveProperty("stray");

    // A turned-off form is gone.
    await h.ubyss.triggers.update(h.actor, h.workspaceId, made.trigger.id, { enabled: false });
    await expect(h.ubyss.triggers.form(token)).rejects.toMatchObject({ status: 404 });
  });
});

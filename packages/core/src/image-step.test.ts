import { imageStepSchema, type InputField, type WorkflowDefinition } from "@ubyss/contract";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { saveUpload } from "./files";
import { colour, imageNames, place } from "./image-step";
import { harness, type Harness } from "./test-helpers";

/** The image step (MVP item 7): sharp operations chained on task files, or on a blank canvas. */

let h: Harness;
afterEach(async () => {
  await h?.close();
  h = undefined as unknown as Harness;
});

const fields: InputField[] = [
  { key: "request", label: "Request", type: "text", required: true },
  { key: "photo", label: "Photo", type: "file", required: false },
];

async function run(steps: unknown[], photo?: Buffer) {
  const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Images", defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
  const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, null, { key: "job", name: "Job", inputFields: fields, workflow: { version: 1, steps } as WorkflowDefinition });
  const up = photo ? await saveUpload(h.ubyss.db, { orgId: h.actor.orgId, workspaceId: ws.id }, { name: "photo.png", mimeType: "image/png", data: photo }) : null;
  const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId: saved.taskTypes.find((t) => t.key === "job")!.id, brief: { request: "Spring sale", ...(up ? { photo: up.url } : {}) } });
  await h.settle();
  const r = await h.ubyss.orchestrator.get(h.actor, started.id);
  const files = async (key: string) => {
    const refs = r.steps.find((s) => s.key === key)?.files ?? [];
    return Promise.all(
      refs.map(async (f) => {
        const [row] = await h.ubyss.db.query<{ data: Buffer }>(`select data from files where id = $1`, [f.id]);
        return { ref: f, meta: await sharp(Buffer.from(row!.data)).metadata() };
      }),
    );
  };
  return { r, files };
}

const photo = (w = 800, hgt = 600, c = "#2a6fdb") => sharp({ create: { width: w, height: hgt, channels: 3, background: c } }).png().toBuffer();

describe("the image step", () => {
  it("places layers by gravity and margin, and reads colours", () => {
    expect(place("southeast", 1000, 500, 100, 50, 20)).toEqual({ left: 880, top: 430 });
    expect(place("centre", 1000, 500, 100, 50, 20)).toEqual({ left: 450, top: 225 });
    expect(place("north", 100, 100, 300, 300, 0)).toEqual({ left: 0, top: 0 });
    expect(colour("#f00")).toEqual({ r: 255, g: 0, b: 0, alpha: 1 });
    expect(colour("#00000080").alpha).toBeCloseTo(0.5, 1);
    expect(imageNames("card", 2, "webp")).toEqual(["card-1.webp", "card-2.webp"]);
  });

  it("refuses a step with neither files nor a canvas", () => {
    expect(imageStepSchema.safeParse({ kind: "image", key: "x" }).success).toBe(false);
    expect(imageStepSchema.safeParse({ kind: "image", key: "x", ops: [{ op: "resize" }], canvas: { width: 10, height: 10 } }).success).toBe(false);
  });

  it("resizes, writes text, overlays and converts a photo from the brief", async () => {
    h = await harness();
    const { r, files } = await run(
      [
        {
          kind: "image",
          key: "post",
          from: "{{input.photo}}",
          ops: [
            { op: "resize", width: 1080, height: 1080, fit: "cover" },
            { op: "text", text: "{{input.request}}", gravity: "south", size: 64, background: "#000000aa", bold: true },
            { op: "overlay", file: "{{input.photo}}", gravity: "northeast", scale: 0.2, margin: 24, opacity: 0.8 },
            { op: "adjust", sharpen: true },
            { op: "format", type: "webp", quality: 80 },
          ],
        },
      ],
      await photo(),
    );
    expect(r.status).toBe("succeeded");
    expect(r.steps.find((s) => s.key === "post")!.output).toBe("Made post.webp, 1080 × 1080.");
    const [made] = await files("post");
    expect(made!.ref).toMatchObject({ name: "post.webp", mimeType: "image/webp", width: 1080, height: 1080, kind: "image" });
    expect(made!.meta.format).toBe("webp");
  });

  it("makes a text card from a blank canvas", async () => {
    h = await harness();
    const { r, files } = await run([
      { kind: "image", key: "card", canvas: { width: 1200, height: 630, background: "#0b0b0c" }, name: "launch", ops: [{ op: "text", text: "Launch day: {{input.request}}", size: 72, align: "centre" }] },
    ]);
    expect(r.status).toBe("succeeded");
    const [made] = await files("card");
    expect(made!.ref).toMatchObject({ name: "launch.png", width: 1200, height: 630 });
    // The text really was drawn: the card is no longer one flat colour.
    const stats = await sharp(Buffer.from((await h.ubyss.db.query<{ data: Buffer }>(`select data from files where id = $1`, [made!.ref.id]))[0]!.data)).stats();
    expect(stats.channels[0]!.max).toBeGreaterThan(200);
  });

  it("does every image with each, from what an earlier step made", async () => {
    h = await harness();
    const { r, files } = await run(
      [
        { kind: "image", key: "pair", from: "{{input.photo}}\n{{input.photo}}", each: true, ops: [{ op: "rotate", angle: 90 }] },
        { kind: "image", key: "thumbs", from: "{{steps.pair.files}}", each: true, needs: ["pair"], ops: [{ op: "resize", width: 100, fit: "inside" }, { op: "flip", direction: "horizontal" }, { op: "format", type: "jpeg" }] },
      ],
      await photo(400, 200),
    );
    expect(r.status).toBe("succeeded");
    // The same file named twice is read once.
    expect((await files("pair")).map((f) => [f.ref.width, f.ref.height])).toEqual([[200, 400]]);
    expect((await files("thumbs")).map((f) => [f.ref.name, f.ref.width, f.ref.height])).toEqual([["thumbs.jpg", 100, 200]]);
  });

  it("fails in words, without retrying, when an operation can't be done", async () => {
    h = await harness();
    const { r } = await run([{ kind: "image", key: "cut", from: "{{input.photo}}", ops: [{ op: "crop", left: 700, top: 0, width: 300, height: 100 }] }], await photo());
    expect(r.status).toBe("failed");
    const step = r.steps.find((s) => s.key === "cut")!;
    expect(step.error).toBe("The crop (300 × 100 at 700, 0) goes past the image's edge; the image is 800 × 600.");
    expect(r.steps.filter((s) => s.key === "cut")).toHaveLength(1);
  });

  it("refuses files that aren't images", async () => {
    h = await harness();
    const ws = await h.ubyss.workspaces.create(h.actor, { blank: true, name: "Images", defaultNode: { connectionId: h.connectionId, model: "mock-small" } });
    const saved = await h.ubyss.workspaces.saveTaskType(h.actor, ws.id, null, {
      key: "job",
      name: "Job",
      inputFields: fields,
      workflow: { version: 1, steps: [{ kind: "image", key: "x", from: "{{input.photo}}", ops: [] }] } as unknown as WorkflowDefinition,
    });
    const csv = await saveUpload(h.ubyss.db, { orgId: h.actor.orgId, workspaceId: ws.id }, { name: "list.csv", mimeType: "text/csv", data: Buffer.from("a,b") });
    const started = await h.ubyss.orchestrator.start(h.actor, { workspaceId: ws.id, taskTypeId: saved.taskTypes.find((t) => t.key === "job")!.id, brief: { request: "x", photo: csv.url } });
    await h.settle();
    const r = await h.ubyss.orchestrator.get(h.actor, started.id);
    expect(r.steps[0]!.error).toMatch(/list\.csv is text\/csv, not an image/);
  });
});

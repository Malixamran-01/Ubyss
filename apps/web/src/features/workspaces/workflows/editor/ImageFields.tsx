import { IMAGE_GRAVITIES, type ImageOp, type Step } from "@ubyss/contract";
import { useId, type ReactNode } from "react";
import { Button, Field, Input, Segmented, Select } from "../../../../ui";
import { MenuButton, type MenuItem } from "../../../../ui/overlay";
import { fileSources, NO_FILES_YET, type Draft } from "./graph";

type ImageStep = Extract<Step, { kind: "image" }>;

/** What each operation is called, and a new one's settings. */
const OPS: { op: ImageOp["op"]; label: string; description: string; make: () => ImageOp }[] = [
  { op: "resize", label: "Resize", description: "Make it a size: fill and crop, fit inside, or stretch", make: () => ({ op: "resize", width: 1080, height: 1080, fit: "cover", position: "centre", background: "transparent", noEnlarge: false }) },
  { op: "crop", label: "Crop", description: "Cut out a rectangle, in pixels", make: () => ({ op: "crop", left: 0, top: 0, width: 600, height: 600 }) },
  { op: "rotate", label: "Rotate", description: "Turn it by an angle", make: () => ({ op: "rotate", angle: 90, background: "transparent" }) },
  { op: "flip", label: "Flip", description: "Mirror it across or down", make: () => ({ op: "flip", direction: "horizontal" }) },
  { op: "overlay", label: "Put an image on top", description: "A logo or a badge, in a corner or the middle", make: () => ({ op: "overlay", file: "", gravity: "southeast", scale: 0.15, margin: 32, opacity: 1 }) },
  { op: "text", label: "Write text", description: "A title or a caption, with a box behind it if you like", make: () => ({ op: "text", text: "{{input.request}}", gravity: "south", font: "sans", bold: true, size: 56, colour: "#ffffff", background: "#000000a0", padding: 32, width: 0.9, align: "left" }) },
  { op: "adjust", label: "Blur, sharpen or grey", description: "Soften, crisp up, or make it black and white", make: () => ({ op: "adjust", sharpen: true }) },
  { op: "format", label: "Save as", description: "PNG, JPEG, WebP or AVIF, with a quality", make: () => ({ op: "format", type: "webp", quality: 85 }) },
];
const LABEL = Object.fromEntries(OPS.map((o) => [o.op, o.label])) as Record<ImageOp["op"], string>;

/** Ready-made chains people reach for. */
const PRESETS: { label: string; description: string; apply: (s: ImageStep) => Partial<ImageStep> }[] = [
  { label: "Square post", description: "1080 × 1080, filled and cropped, as WebP", apply: () => ({ ops: [OPS[0]!.make(), { op: "format", type: "webp", quality: 85 }] }) },
  {
    label: "Story",
    description: "1080 × 1920 for stories and reels",
    apply: () => ({ ops: [{ op: "resize", width: 1080, height: 1920, fit: "cover", position: "attention", background: "transparent", noEnlarge: false }, { op: "format", type: "jpeg", quality: 85 }] }),
  },
  {
    label: "Link card",
    description: "1200 × 630 with a title, for link previews",
    apply: () => ({
      ops: [
        { op: "resize", width: 1200, height: 630, fit: "cover", position: "attention", background: "transparent", noEnlarge: false },
        { op: "text", text: "{{input.request}}", gravity: "southwest", font: "sans", bold: true, size: 56, colour: "#ffffff", background: "#000000b0", padding: 40, width: 0.9, align: "left" },
      ],
    }),
  },
  { label: "Thumbnail", description: "320 wide, never enlarged, as JPEG", apply: () => ({ ops: [{ op: "resize", width: 320, fit: "inside", position: "centre", background: "transparent", noEnlarge: true }, { op: "format", type: "jpeg", quality: 80 }] }) },
  { label: "Watermark", description: "A logo in the bottom right corner at 80%", apply: (s) => ({ ops: [...s.ops.filter((o) => o.op !== "overlay"), { op: "overlay", file: "", gravity: "southeast", scale: 0.15, margin: 32, opacity: 0.8 }] }) },
];

const GRAVITY_LABEL: Record<(typeof IMAGE_GRAVITIES)[number], string> = {
  centre: "Middle",
  north: "Top",
  northeast: "Top right",
  east: "Right",
  southeast: "Bottom right",
  south: "Bottom",
  southwest: "Bottom left",
  west: "Left",
  northwest: "Top left",
};

const int = (v: string, min: number, max: number, fallback: number) => {
  const n = Number(v.replace(/[^\d-]/g, ""));
  return Number.isFinite(n) && v.trim() !== "" ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

function Num({ label, value, onChange, min = 1, max = 8000, suffix }: { label: string; value: number | undefined; onChange: (n: number | undefined) => void; min?: number; max?: number; suffix?: string }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <span className="flex items-center gap-1.5">
        <Input
          id={id}
          inputMode="numeric"
          className="font-mono tabular-nums"
          value={value === undefined ? "" : String(value)}
          placeholder="Auto"
          onChange={(e) => onChange(e.target.value.trim() === "" ? undefined : int(e.target.value, min, max, min))}
        />
        {suffix ? <span className="text-xs text-muted">{suffix}</span> : null}
      </span>
    </Field>
  );
}

/** A colour as a swatch and its hex; "transparent" is a choice where it makes sense. */
function Colour({ label, value, onChange, clear }: { label: string; value: string | undefined; onChange: (v: string | undefined) => void; clear?: string }) {
  const id = useId();
  const hex = value && value !== "transparent" ? value.slice(0, 7) : "#000000";
  return (
    <Field label={label} htmlFor={id}>
      <span className="flex items-center gap-2">
        <input aria-label={`${label} swatch`} type="color" value={hex} onChange={(e) => onChange(e.target.value + (value && value.length === 9 ? value.slice(7) : ""))} className="h-8 w-9 shrink-0 cursor-pointer rounded-md border border-line bg-transparent" />
        <Input id={id} value={value ?? ""} placeholder={clear ?? "None"} onChange={(e) => onChange(e.target.value.trim() || undefined)} className="font-mono text-[12px]" />
      </span>
    </Field>
  );
}

function GravityPick({ value, onChange }: { value: (typeof IMAGE_GRAVITIES)[number]; onChange: (g: (typeof IMAGE_GRAVITIES)[number]) => void }) {
  const id = useId();
  return (
    <Field label="Where" htmlFor={id}>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value as (typeof IMAGE_GRAVITIES)[number])}>
        {IMAGE_GRAVITIES.map((g) => (
          <option key={g} value={g}>
            {GRAVITY_LABEL[g]}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function SourceSelect({ draft, stepKey, value, onChange, label }: { draft: Draft; stepKey: string; value: string; onChange: (v: string) => void; label: string }) {
  const id = useId();
  const sources = fileSources(draft, stepKey);
  return (
    <Field label={label} htmlFor={id}>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {value && !sources.some((s) => s.ref === value) ? <option value={value}>{value}</option> : null}
        {!value ? <option value="">Choose a file</option> : null}
        {sources.map((s) => (
          <option key={s.ref} value={s.ref}>
            {s.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** One operation's settings. */
function OpFields({ draft, stepKey, op, set }: { draft: Draft; stepKey: string; op: ImageOp; set: (o: ImageOp) => void }): ReactNode {
  const id = useId();
  switch (op.op) {
    case "resize":
      return (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <Num label="Width" value={op.width} suffix="px" onChange={(width) => set({ ...op, width })} />
            <Num label="Height" value={op.height} suffix="px" onChange={(height) => set({ ...op, height })} />
          </div>
          <Segmented
            label="How it fits"
            value={op.fit}
            onChange={(fit) => set({ ...op, fit })}
            options={[
              { value: "cover", label: "Fill and crop" },
              { value: "contain", label: "Fit with bars" },
              { value: "inside", label: "Fit inside" },
              { value: "fill", label: "Stretch" },
            ]}
          />
          {op.fit === "cover" ? (
            <Field label="Keep" htmlFor={`${id}-p`}>
              <Select id={`${id}-p`} value={op.position} onChange={(e) => set({ ...op, position: e.target.value as typeof op.position })}>
                <option value="attention">The busiest part (faces, detail)</option>
                {IMAGE_GRAVITIES.map((g) => (
                  <option key={g} value={g}>
                    {GRAVITY_LABEL[g]}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
          {op.fit === "contain" ? <Colour label="Bars" value={op.background} clear="transparent" onChange={(background) => set({ ...op, background: background ?? "transparent" })} /> : null}
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" checked={op.noEnlarge} onChange={(e) => set({ ...op, noEnlarge: e.target.checked })} /> Never make a small image bigger
          </label>
        </>
      );
    case "crop":
      return (
        <div className="grid grid-cols-2 gap-2.5">
          <Num label="From the left" value={op.left} min={0} suffix="px" onChange={(left) => set({ ...op, left: left ?? 0 })} />
          <Num label="From the top" value={op.top} min={0} suffix="px" onChange={(top) => set({ ...op, top: top ?? 0 })} />
          <Num label="Width" value={op.width} suffix="px" onChange={(width) => set({ ...op, width: width ?? 1 })} />
          <Num label="Height" value={op.height} suffix="px" onChange={(height) => set({ ...op, height: height ?? 1 })} />
        </div>
      );
    case "rotate":
      return (
        <div className="grid grid-cols-2 gap-2.5">
          <Num label="Angle" value={op.angle} min={-360} max={360} suffix="°" onChange={(angle) => set({ ...op, angle: angle ?? 0 })} />
          <Colour label="Corners" value={op.background} clear="transparent" onChange={(background) => set({ ...op, background: background ?? "transparent" })} />
        </div>
      );
    case "flip":
      return (
        <Segmented
          label="Direction"
          value={op.direction}
          onChange={(direction) => set({ ...op, direction })}
          options={[
            { value: "horizontal", label: "Left to right" },
            { value: "vertical", label: "Top to bottom" },
          ]}
        />
      );
    case "overlay":
      return (
        <>
          <SourceSelect draft={draft} stepKey={stepKey} label="Image to put on top" value={op.file} onChange={(file) => set({ ...op, file })} />
          <div className="grid grid-cols-2 gap-2.5">
            <GravityPick value={op.gravity} onChange={(gravity) => set({ ...op, gravity })} />
            <Num label="Width" value={op.scale === undefined ? undefined : Math.round(op.scale * 100)} min={1} max={100} suffix="% of the image" onChange={(n) => set({ ...op, scale: n === undefined ? undefined : n / 100 })} />
            <Num label="From the edge" value={op.margin} min={0} max={2000} suffix="px" onChange={(margin) => set({ ...op, margin: margin ?? 0 })} />
            <Num label="Opacity" value={Math.round(op.opacity * 100)} min={0} max={100} suffix="%" onChange={(n) => set({ ...op, opacity: (n ?? 100) / 100 })} />
          </div>
        </>
      );
    case "text":
      return (
        <>
          <Field label="Text" htmlFor={`${id}-t`} help="A template: {{input.request}} or {{steps.write.output}} work here">
            <textarea id={`${id}-t`} rows={2} value={op.text} onChange={(e) => set({ ...op, text: e.target.value })} className="w-full resize-y rounded-lg border border-line-strong bg-raised px-2.5 py-2 text-[13px] text-ink outline-none focus:border-accent-ink" />
          </Field>
          <div className="grid grid-cols-2 gap-2.5">
            <GravityPick value={op.gravity} onChange={(gravity) => set({ ...op, gravity })} />
            <Num label="Size" value={op.size} min={6} max={600} suffix="px" onChange={(size) => set({ ...op, size: size ?? 48 })} />
            <Field label="Font" htmlFor={`${id}-f`}>
              <Select id={`${id}-f`} value={op.font} onChange={(e) => set({ ...op, font: e.target.value as typeof op.font })}>
                <option value="sans">Sans</option>
                <option value="serif">Serif</option>
                <option value="mono">Mono</option>
              </Select>
            </Field>
            <Field label="Align" htmlFor={`${id}-a`}>
              <Select id={`${id}-a`} value={op.align} onChange={(e) => set({ ...op, align: e.target.value as typeof op.align })}>
                <option value="left">Left</option>
                <option value="centre">Centre</option>
                <option value="right">Right</option>
              </Select>
            </Field>
            <Colour label="Colour" value={op.colour} clear="#ffffff" onChange={(colour) => set({ ...op, colour: colour ?? "#ffffff" })} />
            <Colour
              label="Box behind"
              value={op.background}
              onChange={(background) => {
                const { background: _b, ...rest } = op;
                set(background ? { ...rest, background } : rest);
              }}
            />
            <Num label="Padding" value={op.padding} min={0} max={400} suffix="px" onChange={(padding) => set({ ...op, padding: padding ?? 0 })} />
            <Num label="Wrap at" value={Math.round(op.width * 100)} min={10} max={100} suffix="% wide" onChange={(n) => set({ ...op, width: (n ?? 90) / 100 })} />
          </div>
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" checked={op.bold} onChange={(e) => set({ ...op, bold: e.target.checked })} /> Bold
          </label>
        </>
      );
    case "adjust":
      return (
        <>
          <Num label="Blur" value={op.blur} min={0} max={100} onChange={(blur) => set({ ...op, blur })} />
          <div className="flex flex-wrap gap-4 text-[13px] text-ink-2">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={!!op.sharpen} onChange={(e) => set({ ...op, sharpen: e.target.checked })} /> Sharpen
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={!!op.greyscale} onChange={(e) => set({ ...op, greyscale: e.target.checked })} /> Black and white
            </label>
          </div>
        </>
      );
    case "format":
      return (
        <div className="grid grid-cols-2 gap-2.5">
          <Field label="Format" htmlFor={`${id}-ty`}>
            <Select id={`${id}-ty`} value={op.type} onChange={(e) => set({ ...op, type: e.target.value as typeof op.type })}>
              <option value="png">PNG</option>
              <option value="jpeg">JPEG</option>
              <option value="webp">WebP</option>
              <option value="avif">AVIF</option>
            </Select>
          </Field>
          {op.type === "png" ? null : <Num label="Quality" value={op.quality} min={1} max={100} onChange={(quality) => set({ ...op, quality: quality ?? 85 })} />}
        </div>
      );
  }
}

/**
 * The image step's panel (MVP item 7): where the image comes from, the edits in order, and the file name.
 * Each edit can move up or down and be removed; the step's own Undo is the workflow's.
 */
export function ImageFields({ draft, step, onChange }: { draft: Draft; step: ImageStep; onChange: (s: Step) => void }) {
  const id = useId();
  const sources = fileSources(draft, step.key);
  const start = step.from ? "files" : "canvas";
  const setOps = (ops: ImageOp[]) => onChange({ ...step, ops });
  const setStart = (v: "files" | "canvas") => {
    const { from: _f, canvas: _c, ...rest } = step;
    onChange(v === "files" ? { ...rest, from: sources[0]?.ref ?? "{{input.photo}}" } : { ...rest, canvas: step.canvas ?? { width: 1200, height: 630, background: "#0b0b0c" } });
  };
  const addItems: MenuItem[] = OPS.map((o) => ({ label: o.label, description: o.description, onSelect: () => setOps([...step.ops, o.make()]) }));
  const presetItems: MenuItem[] = PRESETS.map((p) => ({ label: p.label, description: p.description, onSelect: () => onChange({ ...step, ...p.apply(step) }) }));
  const menuClass = "inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-ink-2 transition-colors duration-150 hover:bg-raised hover:text-ink";

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <Segmented
          label="Start from"
          value={start}
          onChange={setStart}
          options={[
            { value: "files", label: "Files" },
            { value: "canvas", label: "A blank card" },
          ]}
        />
        <MenuButton items={presetItems} label="Presets" width={280} className={menuClass}>
          Presets…
        </MenuButton>
      </div>
      {start === "files" ? (
        <>
          {sources.length || step.from ? (
            <SourceSelect draft={draft} stepKey={step.key} label="Images" value={step.from ?? ""} onChange={(from) => onChange({ ...step, from })} />
          ) : (
            <p className="m-0 text-xs text-muted">{NO_FILES_YET}</p>
          )}
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <input type="checkbox" checked={step.each} onChange={(e) => onChange({ ...step, each: e.target.checked })} /> Do every image, not only the first (up to 50)
          </label>
        </>
      ) : (
        <div className="grid grid-cols-2 gap-2.5">
          <Num label="Width" value={step.canvas?.width} suffix="px" onChange={(width) => onChange({ ...step, canvas: { ...step.canvas!, width: width ?? 1200 } })} />
          <Num label="Height" value={step.canvas?.height} suffix="px" onChange={(height) => onChange({ ...step, canvas: { ...step.canvas!, height: height ?? 630 } })} />
          <Colour label="Background" value={step.canvas?.background} clear="#0b0b0c" onChange={(background) => onChange({ ...step, canvas: { ...step.canvas!, background: background ?? "#0b0b0c" } })} />
        </div>
      )}

      <section className="flex flex-col gap-2" aria-label="Edits">
        <span className="text-[13px] font-medium">Edits, in order</span>
        {step.ops.length === 0 ? <p className="m-0 text-xs text-muted">None yet: the image is kept as it is, as PNG</p> : null}
        {step.ops.map((op, i) => (
          <div key={i} className="flex flex-col gap-2.5 rounded-[10px] border border-line p-3">
            <div className="flex items-center gap-1">
              <span className="font-mono text-xs text-muted tabular-nums">{i + 1}</span>
              <span className="ml-1.5 flex-1 text-[13px] font-medium text-ink">{LABEL[op.op]}</span>
              <Button size="sm" variant="ghost" aria-label={`Move ${LABEL[op.op]} up`} disabled={i === 0} onClick={() => setOps(step.ops.map((o, j) => (j === i - 1 ? op : j === i ? step.ops[i - 1]! : o)))}>
                Up
              </Button>
              <Button size="sm" variant="ghost" aria-label={`Move ${LABEL[op.op]} down`} disabled={i === step.ops.length - 1} onClick={() => setOps(step.ops.map((o, j) => (j === i + 1 ? op : j === i ? step.ops[i + 1]! : o)))}>
                Down
              </Button>
              <Button size="sm" variant="ghost" aria-label={`Remove ${LABEL[op.op]}`} onClick={() => setOps(step.ops.filter((_, j) => j !== i))}>
                Remove
              </Button>
            </div>
            <OpFields draft={draft} stepKey={step.key} op={op} set={(o) => setOps(step.ops.map((x, j) => (j === i ? o : x)))} />
          </div>
        ))}
        {step.ops.length < 30 ? (
          <MenuButton items={addItems} label="Add an edit" width={300} className={`${menuClass} self-start border border-line`}>
            Add an edit
          </MenuButton>
        ) : null}
      </section>

      <Field label="File name" htmlFor={`${id}-n`} help={`Without the extension; a template. Empty: ${step.key}. Later steps read the files as {{steps.${step.key}.files}}`}>
        <Input id={`${id}-n`} value={step.name ?? ""} placeholder={step.key} onChange={(e) => {
          const { name: _n, ...rest } = step;
          onChange(e.target.value.trim() ? { ...rest, name: e.target.value } : rest);
        }} />
      </Field>
    </>
  );
}

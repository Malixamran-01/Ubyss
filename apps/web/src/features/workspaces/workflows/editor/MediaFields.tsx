import { MEDIA_FORMATS, type MediaAction, type Step } from "@ubyss/contract";
import { useId } from "react";
import { Field, Input, Segmented, Select } from "../../../../ui";
import { fileSources, MEDIA_LABEL, NO_FILES_YET, type Draft } from "./graph";

type MediaStep = Extract<Step, { kind: "media" }>;
type Do = MediaAction["do"];

/** A new action's settings. */
const MAKE: Record<Do, () => MediaAction> = {
  frame: () => ({ do: "frame", count: 1, type: "jpeg" }),
  trim: () => ({ do: "trim", start: 0, end: 10 }),
  join: () => ({ do: "join" }),
  slideshow: () => ({ do: "slideshow", format: "mp4" }),
  caption: () => ({ do: "caption", text: "{{input.request}}", position: "bottom", size: 48, colour: "#ffffff", background: "#000000a0" }),
  convert: () => ({ do: "convert", format: "mp4", mute: false }),
};

const ABOUT: Record<Do, string> = {
  frame: "A still from the video: at a time, or in the middle. Several are spread evenly through it, for thumbnails.",
  trim: "The part between two times, in seconds. Leave the end empty to keep the rest.",
  join: "Every file the source gives, one after another. Videos take the first one's size; sounds join into one sound.",
  slideshow: "Images shown in turn, over a sound if the source gives one: each for a number of seconds, or the sound's length shared out.",
  caption: "Text burned into the video, top, middle or bottom, for all of it or between two times.",
  convert: "Another format: a video as WebM or GIF, or its sound as MP3, M4A, WAV or OGG.",
};

const FORMAT_LABEL: Record<(typeof MEDIA_FORMATS)[number], string> = { mp4: "MP4", webm: "WebM", gif: "GIF", mp3: "MP3", m4a: "M4A", wav: "WAV", ogg: "OGG" };

function Num({ label, value, onChange, min = 0, max = 86_400, step = 1, suffix, placeholder = "Auto" }: { label: string; value: number | undefined; onChange: (n: number | undefined) => void; min?: number; max?: number; step?: number; suffix?: string; placeholder?: string }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <span className="flex items-center gap-1.5">
        <Input
          id={id}
          inputMode="decimal"
          className="font-mono tabular-nums"
          value={value === undefined ? "" : String(value)}
          placeholder={placeholder}
          onChange={(e) => {
            const v = e.target.value.trim();
            if (v === "") return onChange(undefined);
            const n = Number(v);
            if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, step === 1 ? Math.round(n) : Math.round(n * 10) / 10)));
          }}
        />
        {suffix ? <span className="text-xs text-muted">{suffix}</span> : null}
      </span>
    </Field>
  );
}

function FormatPick({ value, onChange, auto, only }: { value: string | undefined; onChange: (v: (typeof MEDIA_FORMATS)[number] | undefined) => void; auto?: string; only?: readonly (typeof MEDIA_FORMATS)[number][] }) {
  const id = useId();
  return (
    <Field label="Save as" htmlFor={id}>
      <Select id={id} value={value ?? ""} onChange={(e) => onChange((e.target.value || undefined) as (typeof MEDIA_FORMATS)[number] | undefined)}>
        {auto ? <option value="">{auto}</option> : null}
        {(only ?? MEDIA_FORMATS).map((f) => (
          <option key={f} value={f}>
            {FORMAT_LABEL[f]}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function ActionFields({ a, set }: { a: MediaAction; set: (a: MediaAction) => void }) {
  const id = useId();
  switch (a.do) {
    case "frame":
      return (
        <div className="grid grid-cols-2 gap-2.5">
          <Num label="At" value={a.at} step={0.1} suffix="s" placeholder="Middle" onChange={(at) => set(at === undefined ? { ...a, at: undefined } : { ...a, at })} />
          <Num label="How many" value={a.count} min={1} max={20} onChange={(count) => set({ ...a, count: count ?? 1 })} />
          <Num label="Width" value={a.width} min={16} max={3840} suffix="px" onChange={(width) => set({ ...a, width })} />
          <Field label="Save as" htmlFor={`${id}-t`}>
            <Select id={`${id}-t`} value={a.type} onChange={(e) => set({ ...a, type: e.target.value as typeof a.type })}>
              <option value="jpeg">JPEG</option>
              <option value="png">PNG</option>
              <option value="webp">WebP</option>
            </Select>
          </Field>
        </div>
      );
    case "trim":
      return (
        <div className="grid grid-cols-2 gap-2.5">
          <Num label="From" value={a.start} step={0.1} suffix="s" placeholder="0" onChange={(start) => set({ ...a, start: start ?? 0 })} />
          <Num label="To" value={a.end} step={0.1} suffix="s" placeholder="The end" onChange={(end) => set({ ...a, end })} />
          <FormatPick value={a.format} auto="Same as the file" onChange={(format) => set({ ...a, format })} />
        </div>
      );
    case "join":
      return <FormatPick value={a.format} auto="Same as the first file" onChange={(format) => set({ ...a, format })} />;
    case "slideshow":
      return (
        <div className="grid grid-cols-2 gap-2.5">
          <Num label="Each image" value={a.seconds} min={0.5} max={600} step={0.1} suffix="s" placeholder="Fit the sound" onChange={(seconds) => set({ ...a, seconds })} />
          <FormatPick value={a.format} only={["mp4", "webm", "gif"]} onChange={(format) => set({ ...a, format: (format ?? "mp4") as typeof a.format })} />
          <Num label="Width" value={a.width} min={16} max={3840} suffix="px" onChange={(width) => set({ ...a, width })} />
          <Num label="Height" value={a.height} min={16} max={3840} suffix="px" onChange={(height) => set({ ...a, height })} />
        </div>
      );
    case "caption":
      return (
        <>
          <Field label="Text" htmlFor={`${id}-c`} help="A template: {{input.request}} or {{steps.write.output}} work here">
            <textarea
              id={`${id}-c`}
              rows={2}
              value={a.text}
              onChange={(e) => set({ ...a, text: e.target.value })}
              className="w-full resize-y rounded-lg border border-line-strong bg-raised px-2.5 py-2 text-[13px] text-ink outline-none focus:border-accent-ink"
            />
          </Field>
          <Segmented
            label="Where"
            value={a.position}
            onChange={(position) => set({ ...a, position })}
            options={[
              { value: "top", label: "Top" },
              { value: "middle", label: "Middle" },
              { value: "bottom", label: "Bottom" },
            ]}
          />
          <div className="grid grid-cols-2 gap-2.5">
            <Num label="Size" value={a.size} min={8} max={300} suffix="px" onChange={(size) => set({ ...a, size: size ?? 48 })} />
            <Field label="Colour" htmlFor={`${id}-k`}>
              <Input id={`${id}-k`} className="font-mono text-[12px]" value={a.colour} onChange={(e) => set({ ...a, colour: e.target.value || "#ffffff" })} />
            </Field>
            <Field label="Box behind" htmlFor={`${id}-b`}>
              <Input
                id={`${id}-b`}
                className="font-mono text-[12px]"
                placeholder="None"
                value={a.background ?? ""}
                onChange={(e) => {
                  const { background: _b, ...rest } = a;
                  set(e.target.value.trim() ? { ...rest, background: e.target.value.trim() } : rest);
                }}
              />
            </Field>
            <FormatPick value={a.format} auto="Same as the file" only={["mp4", "webm", "gif"]} onChange={(format) => set({ ...a, format })} />
            <Num label="From" value={a.from} step={0.1} suffix="s" placeholder="The start" onChange={(from) => set({ ...a, from })} />
            <Num label="Until" value={a.until} step={0.1} suffix="s" placeholder="The end" onChange={(until) => set({ ...a, until })} />
          </div>
        </>
      );
    case "convert":
      return (
        <>
          <div className="grid grid-cols-2 gap-2.5">
            <FormatPick value={a.format} onChange={(format) => set({ ...a, format: format ?? "mp4" })} />
            {["mp3", "m4a", "wav", "ogg"].includes(a.format) ? null : (
              <>
                <Num label="Width" value={a.width} min={16} max={3840} suffix="px" onChange={(width) => set({ ...a, width })} />
                <Num label="Frames a second" value={a.fps} min={1} max={60} onChange={(fps) => set({ ...a, fps })} />
              </>
            )}
          </div>
          {["mp4", "webm"].includes(a.format) ? (
            <label className="flex items-center gap-2 text-[13px] text-ink-2">
              <input type="checkbox" checked={a.mute} onChange={(e) => set({ ...a, mute: e.target.checked })} /> Without sound
            </label>
          ) : null}
        </>
      );
  }
}

/** The media step's panel (MVP item 8): the files, what to do with them, the file name and a time limit. */
export function MediaFields({ draft, step, onChange }: { draft: Draft; step: MediaStep; onChange: (s: Step) => void }) {
  const id = useId();
  const sources = fileSources(draft, step.key);
  const known = sources.some((s) => s.ref === step.from);
  return (
    <>
      <Field label="Files" htmlFor={`${id}-f`} help="A join or a slideshow uses every file this gives, in order; the others use the first">
        {sources.length || step.from ? (
          <Select id={`${id}-f`} value={step.from} onChange={(e) => onChange({ ...step, from: e.target.value })}>
            {!known ? <option value={step.from}>{step.from}</option> : null}
            {sources.map((s) => (
              <option key={s.ref} value={s.ref}>
                {s.label}
              </option>
            ))}
          </Select>
        ) : (
          <p className="m-0 text-xs text-muted">{NO_FILES_YET}</p>
        )}
      </Field>
      <Field label="Do" htmlFor={`${id}-d`} help={ABOUT[step.action.do]}>
        <Select id={`${id}-d`} value={step.action.do} onChange={(e) => onChange({ ...step, action: MAKE[e.target.value as Do]() })}>
          {(Object.keys(MAKE) as Do[]).map((d) => (
            <option key={d} value={d}>
              {MEDIA_LABEL[d]}
            </option>
          ))}
        </Select>
      </Field>
      <ActionFields a={step.action} set={(action) => onChange({ ...step, action })} />
      <Field label="File name" htmlFor={`${id}-n`} help={`Without the extension; a template. Later steps read the files as {{steps.${step.key}.files}}`}>
        <Input
          id={`${id}-n`}
          value={step.name ?? ""}
          placeholder={step.key}
          onChange={(e) => {
            const { name: _n, ...rest } = step;
            onChange(e.target.value.trim() ? { ...rest, name: e.target.value } : rest);
          }}
        />
      </Field>
      <Field label="Time limit" htmlFor={`${id}-l`} help="It stops here and fails, so a long file can't hold the task">
        <Select id={`${id}-l`} value={String(step.timeoutSec)} onChange={(e) => onChange({ ...step, timeoutSec: Number(e.target.value) })}>
          {[60, 300, 600, 1200, 1800].map((s) => (
            <option key={s} value={s}>
              {s / 60} min
            </option>
          ))}
          {![60, 300, 600, 1200, 1800].includes(step.timeoutSec) ? <option value={step.timeoutSec}>{step.timeoutSec} s</option> : null}
        </Select>
      </Field>
    </>
  );
}

import { Loader } from "./Loader";
import { Info } from "./overlay";
import * as Icons from "./icons";
import type {
  ButtonHTMLAttributes,
  ComponentProps,
  CSSProperties,
  ReactNode,
  TextareaHTMLAttributes,
} from "react";
import { useGlide } from "./glide";
import { useEffect, useState, useRef } from "react";
import { ApiError } from "../lib/api";
import { type TilePalette } from "../lib/palette";
import { Mark, type MarkName } from "./marks";
import { plainError } from "../lib/errors";

export const cx = (...parts: (string | false | null | undefined)[]) =>
  parts.filter(Boolean).join(" ");

// ------------------------------------------------------------------ Buttons

type Variant =
  "primary" | "secondary" | "quiet" | "success" | "ghost" | "danger";
type Size = "sm" | "md" | "lg";

/** Navy moves work forward; everything else is a quiet surface. Red is text, never a fill. */
const VARIANTS: Record<Variant, string> = {
  primary:
    "bg-accent text-on-accent border-transparent hover:bg-accent-fill-hover shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] font-medium",
  secondary:
    "bg-raised text-ink border-line hover:bg-raised-2 hover:border-line-strong font-medium",
  quiet:
    "bg-raised text-ink-2 border-line hover:text-ink hover:border-line-strong",
  success:
    "bg-accent text-on-accent border-transparent hover:bg-accent-fill-hover shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] font-medium",
  ghost:
    "bg-transparent text-ink-2 border-transparent hover:bg-raised hover:text-ink font-medium",
  danger:
    "bg-transparent text-bad border-transparent hover:bg-bad-soft font-medium",
};
const SIZES: Record<Size, string> = {
  sm: "h-8 px-3 rounded-lg text-[13px]",
  md: "h-9 px-4 rounded-lg text-sm",
  lg: "h-10 px-5 rounded-lg text-sm",
};

const motionAllowed = () => matchMedia("(prefers-reduced-motion: no-preference)").matches;


export function Button({
  busy = false, children,
  variant = "secondary",
  size = "md",
  className,
  ...props
}: ComponentProps<"button"> & { variant?: Variant; size?: Size; busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={busy || props.disabled}
      aria-busy={busy || props["aria-busy"]}
      onPointerMove={variant !== "primary" ? props.onPointerMove : e => {
        props.onPointerMove?.(e);
        if (e.pointerType !== "mouse" || e.buttons || !motionAllowed() || !matchMedia("(hover:hover) and (pointer:fine)").matches) return;
        const el = e.currentTarget;
        const rect = el.getBoundingClientRect();
        el.style.setProperty("--nudge", ((e.clientX-rect.left)/rect.width-.5)*4+"px");
      }}
      onPointerLeave={e=>{e.currentTarget.style.removeProperty("--nudge"); props.onPointerLeave?.(e)}}
      className={cx(
        variant === "primary" && "orbit-action",
        busy && "orbit-busy",
        "press inline-flex shrink-0 items-center justify-center gap-2 border transition-[background-color,border-color,color,transform] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:transform-none",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
    >
      {busy && <Loader size={16} />}{children}
    </button>
  );
}

// ------------------------------------------------------------ Status marks

export type Tone = "neutral" | "accent" | "good" | "warn" | "bad";
const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-muted",
  accent: "text-accent-ink",
  good: "text-good",
  warn: "text-warn-ink",
  bad: "text-bad",
};

/** Quiet text in a meaning colour. No pills: counts, tags and states read as words. */
export function Pill({
  tone = "neutral",
  children,
  live,
  className,
}: {
  tone?: Tone;
  children: ReactNode;
  live?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cx(
        "inline-flex shrink-0 items-center gap-1.5 text-[13px] whitespace-nowrap",
        TONE_TEXT[tone],
        className,
      )}
    >
      {live ? <Loader size={12} /> : null}
      {children}
    </span>
  );
}

type Glyph = "wait" | "run" | "done" | "fail" | "idle" | "off";
const STATUS: Record<string, { label: string; tone: Tone; glyph: Glyph }> = {
  queued: { label: "Queued", tone: "neutral", glyph: "run" },
  running: { label: "Running", tone: "accent", glyph: "run" },
  waiting: { label: "Waiting on you", tone: "warn", glyph: "wait" },
  succeeded: { label: "Done", tone: "good", glyph: "done" },
  failed: { label: "Stopped", tone: "bad", glyph: "fail" },
  cancelled: { label: "Cancelled", tone: "neutral", glyph: "off" },
  pending: { label: "Not started", tone: "neutral", glyph: "idle" },
  superseded: { label: "Revised", tone: "neutral", glyph: "off" },
  skipped: { label: "Skipped", tone: "neutral", glyph: "off" },
  not_taken: { label: "Not taken", tone: "neutral", glyph: "off" },
  working: { label: "Working", tone: "good", glyph: "done" },
  rate_limited: { label: "Rate limited", tone: "warn", glyph: "wait" },
  signed_out: { label: "Signed out", tone: "bad", glyph: "fail" },
  unreachable: { label: "Unreachable", tone: "bad", glyph: "fail" },
  unknown: { label: "Not tested", tone: "neutral", glyph: "idle" },
  off: { label: "Turned off", tone: "neutral", glyph: "off" },
};

export { Loader, LoadingScreen } from "./Loader";

export function StatusGlyph({
  glyph,
  size = 18,
}: {
  glyph: Glyph;
  size?: number;
}) {
  if (glyph === "run") return <Loader size={size} />;
  const Icon = {
    wait: Icons.ClockIcon, done: Icons.ResultIcon, fail: Icons.ProblemIcon,
    off: Icons.OffIcon, idle: Icons.IdleIcon,
  }[glyph];
  return <Icon size={size} />;
}

/** A line icon in the state's colour and the state in words. `iconOnly` keeps the words for screen readers. */
export function StatusPill({
  status,
  iconOnly,
  label,
}: {
  status: string;
  iconOnly?: boolean;
  label?: string;
}) {
  const s = STATUS[status] ?? {
    label: status,
    tone: "neutral" as const,
    glyph: "idle" as const,
  };
  const text = label ?? s.label;
  return (
    <span
      className={cx(
        "inline-flex shrink-0 items-center gap-1.5 text-[13px] whitespace-nowrap",
        TONE_TEXT[s.tone],
      )}
      title={iconOnly ? text : undefined}
    >
      <StatusGlyph glyph={s.glyph} />
      {iconOnly ? (
        <span className="sr-only">{text}</span>
      ) : (
        <span className="text-ink-2">{text}</span>
      )}
    </span>
  );
}
export const statusTone = (status: string): Tone =>
  STATUS[status]?.tone ?? "neutral";

// ------------------------------------------------------------- Tiles, cards

/** Logos that would not load, so a list of hundreds asks once each. */
const missingLogos = new Map<string, number>();
function logoMissing(src: string) { return (missingLogos.get(src) ?? 0) > Date.now(); }

/** The room a mark takes beside a row's text: no tile, no border, just the drawing. */
const MARK_PX = { 22: 16, 30: 20, 32: 20, 36: 22, 44: 26 } as const;
type MarkSize = keyof typeof MARK_PX;

/**
 * Use a stable geometric mark when a cached app logo is missing or fails to load.
 */
export function Logo({
  src,
  text,
  palette,
  mark,
  size = 30,
  className,
}: {
  src?: string | null;
  text: string;
  palette: TilePalette;
  mark?: MarkName;
  size?: MarkSize;
  className?: string;
}) {
  const [failed, setFailed] = useState(() => !src || logoMissing(src));
  useEffect(() => setFailed(!src || logoMissing(src)), [src]);
  const px = MARK_PX[size] + 2;
  if (failed || !src) {
    // A stable, symmetric geometric mark even when the publisher has no artwork.
    let hash = 5381;
    for (const c of (src || text).toLowerCase()) hash = (Math.imul(hash,33) ^ c.charCodeAt(0)) >>> 0;
    const hue = hash % 360;
    return (
      <svg aria-hidden="true" width={px} height={px} viewBox="0 0 32 32" className={cx("shrink-0",className)}>
        <rect width="32" height="32" rx="8" fill={`hsl(${hue} 54% 31%)`} />
        {Array.from({length:15},(_,i)=> {
          const col=i%3, row=Math.floor(i/3);
          if (i!==7 && !(hash & (1 << (i+8)))) return null;
          return <path key={i} fill={`hsl(${hue} 90% 87%)`}
            d={`M${6+col*4} ${6+row*4}h4v4h-4Z M${22-col*4} ${6+row*4}h4v4h-4Z`} />;
        })}
      </svg>
    );
  }
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      loading="lazy"
      decoding="async"
      draggable={false}
      width={px}
      height={px}
      className={cx("shrink-0 rounded-[3px] object-contain", className)}
      onError={() => {
        if (missingLogos.size >= 512) missingLogos.clear();
        missingLogos.set(src, Date.now() + 600_000);
        setFailed(true);
      }}
    />
  );
}

/**
 * The mark of a thing in a list, drawn bare in its colour. With no mark it falls back to its
 * initials in the same colour, still without a tile behind them.
 */
export function Tile({
  text,
  palette,
  mark,
  size = 30,
  className,
}: {
  text: string;
  palette: TilePalette;
  mark?: MarkName;
  size?: MarkSize;
  round?: boolean;
  className?: string;
}) {
  const px = MARK_PX[size];
  const color = `var(--tile-${palette}-fg)`;
  if (mark)
    return (
      <Mark
        name={mark}
        size={px}
        color={color}
        className={cx("shrink-0", className)}
      />
    );
  return (
    <span
      aria-hidden
      className={cx(
        "inline-flex shrink-0 items-center justify-center font-mono text-xs font-medium",
        className,
      )}
      style={{ color, minWidth: px, height: px }}
    >
      {text}
    </span>
  );
}

export function Card({
  children,
  className,
  style,
  as: As = "div",
  ...rest
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  as?: "div" | "section" | "article";
} & Record<string, unknown>) {
  return (
    <As
      {...rest}
      style={style}
      className={cx("rounded-xl border border-line bg-surface", className)}
    >
      {children}
    </As>
  );
}

export function SectionTitle({
  children,
  count,
  info,
  className,
}: {
  children: ReactNode;
  count?: number;
  /** What the section is for, behind an info icon. */
  info?: ReactNode;
  className?: string;
}) {
  return (
    <h2 className={cx("m-0 text-sm font-medium", !!info && "flex items-center gap-1.5", className)}>
      {children}
      {count !== undefined ? (
        <span className={cx("font-mono text-xs font-normal text-muted", !info && "ml-2")}>
          {count}
        </span>
      ) : null}
      {info ? <Info label={typeof children === "string" ? `About ${children.toLowerCase()}` : undefined}>{info}</Info> : null}
    </h2>
  );
}

// ------------------------------------------------------------------ Fields

export function Field({
  label,
  help,
  children,
  htmlFor,
  className,
}: {
  label: ReactNode;
  help?: ReactNode;
  children: ReactNode;
  htmlFor?: string;
  className?: string;
}) {
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <span className="flex items-center gap-1.5">
        <label htmlFor={htmlFor} className="text-[13px] text-ink-2">
          {label}
        </label>
        {help ? <Info label={typeof label === "string" ? `About ${label.toLowerCase()}` : undefined}>{help}</Info> : null}
      </span>
      {children}
    </div>
  );
}

const control =
  "w-full rounded-lg border border-line-strong bg-raised px-3 text-sm text-ink placeholder:text-muted transition-[border-color] hover:border-line-dashed focus:border-accent-ink focus:outline-none";
export const Input = ({ className, ...props }: ComponentProps<"input">) => (
  <input {...props} className={cx(control, "h-9", className)} />
);
export const Textarea = ({
  className,
  ...props
}: ComponentProps<"textarea">) => (
  <textarea
    {...props}
    className={cx(
      control,
      "min-h-20 resize-y rounded-[10px] py-2.5 leading-relaxed",
      className,
    )}
  />
);

/** Filter buttons like "All 12 · Needs review 1". */
export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  disabled,
}: {
  value: T;
  onChange: (v: T) => void;
  options: {
    value: T;
    label: string;
    count?: number;
    disabled?: boolean;
    title?: string;
    icon?: ReactNode;
  }[];
  label: string;
  disabled?: boolean;
}) {
  const group = useRef<HTMLDivElement>(null);
  useGlide(group, value);
  return (
    <div ref={group} role="group" aria-label={label} className="relative flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={disabled || o.disabled}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cx(
            "inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-50",
            value === o.value
              ? "relative isolate border-transparent text-ink"
              : "border-transparent text-ink-2 hover:text-ink",
          )}
        >
          {value === o.value && <span data-glide aria-hidden className="pointer-events-none absolute -inset-px -z-10 origin-left rounded-lg border border-line-strong bg-raised" />}
          {o.icon ? (
            <span className={value === o.value ? "text-ink" : "text-muted"}>
              {o.icon}
            </span>
          ) : null}
          {o.label}
          {o.count !== undefined ? (
            <span className="ml-1.5 font-mono text-xs text-muted">
              {o.count}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

/** Chips like the task-type picker: the selected one is dark. */
export function ChipGroup<T extends string>({
  value,
  onChange,
  options,
  label,
  disabled,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
  disabled?: boolean;
}) {
  const group = useRef<HTMLDivElement>(null);
  useGlide(group, value);
  return (
    <div ref={group} role="group" aria-label={label} className="relative flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cx(
            "h-8 rounded-lg border px-3 text-[13px] transition-colors disabled:cursor-not-allowed disabled:opacity-50",
            value === o.value
              ? "relative isolate border-transparent text-ink"
              : "border-line bg-raised text-ink-2 hover:text-ink hover:border-line-strong",
          )}
        >
          {value === o.value && <span data-glide aria-hidden className="pointer-events-none absolute -inset-px -z-10 origin-left rounded-lg border border-accent-line bg-selected" />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Feedback

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const messages =
    error instanceof ApiError
      ? error.errors.length
        ? error.errors
        : [error.message]
      : [error instanceof Error ? error.message : String(error)];
  return (
    <div role="alert" className="flex flex-col gap-2">
      {messages.map((m) => (
        <PlainErrorText key={m} raw={m} />
      ))}
    </div>
  );
}

/**
 * One error in plain words: what went wrong, what to do, and the original message folded away
 * under Details for whoever needs it.
 */
export function PlainErrorText({
  raw,
  compact,
  noMark,
}: {
  raw: unknown;
  compact?: boolean;
  /** Inside an ErrorLine, which already shows the mark. */
  noMark?: boolean;
}) {
  const p = plainError(raw);
  const [open, setOpen] = useState(false);
  const extra = p.detail && p.detail.replace(/\.$/, "") !== p.summary;
  // Errors stay quiet: a small red mark, the words in the text colour, no red box.
  return (
    <div className={cx("flex gap-2.5 text-[13px]", !compact && "py-0.5")}>
      {noMark ? null : (
        <span className="mt-0.5 shrink-0 text-bad">
          <StatusGlyph glyph="fail" size={compact ? 14 : 16} />
        </span>
      )}
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-ink [overflow-wrap:anywhere]">{p.summary}</span>
        {p.hint ? <span className="text-ink-2">{p.hint}</span> : null}
        {extra ? (
          <>
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen((o) => !o)}
              className="self-start text-xs text-muted underline-offset-2 hover:text-ink hover:underline"
            >
              {open ? "Hide details" : "Details"}
            </button>
            {open ? (
              <code className="font-mono text-xs break-words whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
                {p.detail}
              </code>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * An error where space is short (a row, a card's status line): a small red mark and a word, with the
 * whole error one click away. Never a full red line.
 */
export function ErrorLine({ raw, label = "Failed" }: { raw: unknown; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="flex min-w-0 flex-col gap-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        className="flex w-fit items-center gap-1.5 text-[13px] text-ink-2 transition-colors hover:text-ink"
      >
        <span className="shrink-0 text-bad">
          <StatusGlyph glyph="fail" size={14} />
        </span>
        {label}
        <Icons.RightIcon size={14} className={cx("text-muted transition-transform", open && "rotate-90")} />
      </button>
      {open ? (
        <span className="block pl-5 text-[13px]">
          <PlainErrorText raw={raw} compact noMark />
        </span>
      ) : null}
    </span>
  );
}

export function Empty({
  title,
  children,
  className,
}: {
  title: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cx(
        "rounded-xl border border-dashed border-line-strong px-6 py-10 text-center",
        className,
      )}
    >
      <p className="m-0 font-medium">{title}</p>
      {children ? (
        <div className="mt-1 text-[13px] text-muted">{children}</div>
      ) : null}
    </div>
  );
}

export function Progress({
  value,
  tone = "accent",
}: {
  value: number;
  tone?: "accent" | "bad";
}) {
  return (
    <div className="h-1 overflow-hidden rounded-sm bg-line" aria-hidden>
      <div
        className={cx(
          "h-full min-w-0.5 rounded-sm",
          tone === "bad" ? "bg-bad" : "bg-chart",
        )}
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  info,
  actions,
}: {
  title: ReactNode;
  /** A short line of data under the title (who, where); never an explanation. */
  subtitle?: ReactNode;
  /** What this page is for, behind an info icon beside the title. */
  info?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <h1 className="m-0 flex items-center gap-2 text-2xl leading-8 font-medium">
          {title}
          {info ? <Info label="About this page">{info}</Info> : null}
        </h1>
        {subtitle ? <p className="m-0 text-sm text-ink-2">{subtitle}</p> : null}
      </div>
      {actions}
    </header>
  );
}

export * from "./overlay";
export * from "./rail";
export { ScrollRow } from "./scroll-row";

/**
 * A section that folds. The title row says what is inside and, folded, a short summary of it, so
 * nothing needs opening just to be read.
 */
export function Fold({
  title,
  summary,
  defaultOpen,
  children,
  className,
}: {
  title: ReactNode;
  summary?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details
      open={defaultOpen}
      className={cx("group border-t border-line-soft", className)}
    >
      <summary className="flex h-10 cursor-pointer list-none items-center gap-2 text-[13px] text-ink transition-colors select-none hover:text-ink [&::-webkit-details-marker]:hidden">
        <Icons.RightIcon size={14} className="shrink-0 text-muted transition-transform duration-150 group-open:rotate-90" />
        <span className="font-medium">{title}</span>
        <span className="min-w-0 flex-1 truncate text-right text-xs text-muted group-open:invisible">
          {summary}
        </span>
      </summary>
      <div className="flex flex-col gap-3 pb-4">{children}</div>
    </details>
  );
}

/**
 * A slider with its value in figures. `mark` puts a tick on the track, such as
 * the most this machine can give; `warn` colours the value when it is past it.
 */
export function Slider({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  hint,
  warn,
  mark,
  markLabel,
  disabled,
}: {
  id: string;
  label: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  hint?: ReactNode;
  warn?: boolean;
  mark?: number;
  markLabel?: string;
  disabled?: boolean;
}) {
  const span = max > min ? max - min : 1;
  const pct = ((Math.min(max, Math.max(min, value)) - min) / span) * 100;
  const markPct =
    mark === undefined
      ? null
      : ((Math.min(max, Math.max(min, mark)) - min) / span) * 100;
  const shown = format ? format(value) : String(value);
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <label
          htmlFor={id}
          className="min-w-0 truncate text-[13px] text-ink"
        >
          {label}
        </label>
        {hint && !warn ? <Info>{hint}</Info> : null}
        <output
          htmlFor={id}
          className={cx(
            "ml-auto pl-3 font-mono text-xs tabular-nums",
            warn ? "text-warn-ink" : "text-ink-2",
          )}
        >
          {shown}
        </output>
      </div>
      <div className="relative">
        <input
          id={id}
          type="range"
          className="slider"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-valuetext={shown}
          onChange={(e) => onChange(Number(e.target.value))}
          style={{ "--fill": `${pct}%` } as CSSProperties}
        />
        {markPct !== null && markPct < 100 ? (
          <span
            aria-hidden
            title={markLabel}
            className="pointer-events-none absolute top-[3px] h-[14px] w-0.5 rounded-full bg-warn-strong"
            style={{
              left: `calc(7px + (100% - 14px) * ${markPct / 100} - 1px)`,
            }}
          />
        ) : null}
      </div>
      {hint && warn ? <span className="text-xs leading-[18px] text-warn-ink">{hint}</span> : null}
    </div>
  );
}
export * from "./confirm";

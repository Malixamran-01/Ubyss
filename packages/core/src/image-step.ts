import type { ImageOp, ImageStep } from "@ubyss/contract";
import type { Sharp, SharpOptions } from "sharp";

/**
 * The image step (MVP item 7): resize, crop, rotate, flip, overlay, text, adjust and format, in order, on sharp
 * (libvips). It runs in this process but off the event loop (libvips works on the libuv thread pool), with limits
 * on pixels, size and time so one step cannot take the server down.
 */

type SharpFn = (input?: Buffer | SharpOptions, options?: SharpOptions) => Sharp;
let loaded: Promise<SharpFn> | null = null;
const sharpLib = () => (loaded ??= import("sharp").then((m) => (m.default ?? m) as unknown as SharpFn));

/** What an image step reads. SVG is left out on purpose: it can reach files and the network while it renders. */
export const IMAGE_INPUT_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/tiff"]);
/** The most pixels an input may have (about 7,000 × 7,000). */
const LIMIT_PIXELS = 50_000_000;
/** The largest side a step may make. */
export const MAX_SIDE = 8_000;
/** Seconds libvips may spend on one operation. */
const TIMEOUT_S = 30;
/** The most images one step makes. */
export const MAX_IMAGES = 50;

export interface ImageIn {
  name: string;
  mimeType: string;
  data: Buffer;
}
export interface ImageOut {
  name: string;
  mimeType: string;
  data: Uint8Array;
  width: number;
  height: number;
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  alpha: number;
}

export function colour(text: string): Rgba {
  if (text.toLowerCase() === "transparent") return { r: 0, g: 0, b: 0, alpha: 0 };
  let hex = text.slice(1);
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), alpha: hex.length === 8 ? Math.round((n(6) / 255) * 100) / 100 : 1 };
}

const hex6 = (c: Rgba) => `#${[c.r, c.g, c.b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
const FONT = { sans: "sans-serif", serif: "serif", mono: "monospace" } as const;
const MIME = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif" } as const;
const EXT = { png: "png", jpeg: "jpg", webp: "webp", avif: "avif" } as const;

/** Where a layer of w × h sits on an image of W × H, by gravity, kept `margin` pixels from the edge it sits against. */
export function place(gravity: string, W: number, H: number, w: number, h: number, margin: number): { left: number; top: number } {
  const g = gravity === "centre" ? "" : gravity;
  const left = g.includes("west") ? margin : g.includes("east") ? W - w - margin : Math.round((W - w) / 2);
  const top = g.includes("north") ? margin : g.includes("south") ? H - h - margin : Math.round((H - h) / 2);
  return { left: Math.max(0, Math.min(left, W - w)), top: Math.max(0, Math.min(top, H - h)) };
}

const escapeMarkup = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export interface EditContext {
  /** Renders a template of the step (text, an overlay's file). */
  render(template: string): string;
  /** The image a rendered overlay link names, or why it can't be used. */
  overlay(rendered: string): Promise<ImageIn | string>;
}

/** One image through the step's operations. A string is what went wrong, in words. */
export async function editImage(base: ImageIn | null, step: Pick<ImageStep, "canvas" | "ops">, ctx: EditContext): Promise<{ data: Buffer; width: number; height: number; format: keyof typeof MIME } | string> {
  const sharp = await sharpLib();
  const open = (b: Buffer) => sharp(b, { limitInputPixels: LIMIT_PIXELS, failOn: "error" }).timeout({ seconds: TIMEOUT_S });
  // Each operation works on a lossless PNG of the one before, so later operations know the size they work on.
  const flat = async (s: Sharp) => {
    const { data, info } = await s.png({ compressionLevel: 0 }).toBuffer({ resolveWithObject: true });
    if (info.width > MAX_SIDE || info.height > MAX_SIDE) throw new StepImageError(`The image grew to ${info.width} × ${info.height}; the most is ${MAX_SIDE} pixels a side.`);
    return { data, width: info.width, height: info.height };
  };
  let img: { data: Buffer; width: number; height: number };
  try {
    if (base) {
      if (!IMAGE_INPUT_TYPES.has(base.mimeType)) return `${base.name} is ${base.mimeType}, not an image this step can edit (PNG, JPEG, WebP, GIF, AVIF or TIFF).`;
      // autoOrient: a phone photo turned by its EXIF tag comes out the right way up.
      img = await flat(open(base.data).autoOrient());
    } else if (step.canvas) {
      const c = colour(step.canvas.background);
      img = await flat(sharp({ create: { width: step.canvas.width, height: step.canvas.height, channels: 4, background: c } }));
    } else return "The step has no image to start from.";

    let format: keyof typeof MIME = "png";
    let quality = 85;
    for (const op of step.ops) {
      const done = await apply(op, img, { sharp, open, flat, ctx });
      if (typeof done === "string") return done;
      if ("format" in done) {
        format = done.format;
        quality = done.quality;
      } else img = done;
    }
    const out = open(img.data);
    const encoded =
      format === "jpeg" ? out.flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: true })
      : format === "webp" ? out.webp({ quality })
      : format === "avif" ? out.avif({ quality })
      : out.png({ compressionLevel: 9 });
    const { data, info } = await encoded.toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height, format };
  } catch (err) {
    if (err instanceof StepImageError) return err.message;
    const message = err instanceof Error ? err.message : String(err);
    if (/timeout/i.test(message)) return `Editing the image took longer than ${TIMEOUT_S} s.`;
    if (/pixel limit/i.test(message)) return `The image is larger than ${LIMIT_PIXELS.toLocaleString("en")} pixels; make it smaller first.`;
    return `The image could not be edited: ${message}`;
  }
}

class StepImageError extends Error {}

type Img = { data: Buffer; width: number; height: number };
interface Tools {
  sharp: SharpFn;
  open: (b: Buffer) => Sharp;
  flat: (s: Sharp) => Promise<Img>;
  ctx: EditContext;
}

async function apply(op: ImageOp, img: Img, t: Tools): Promise<Img | { format: keyof typeof MIME; quality: number } | string> {
  const { open, flat, sharp } = t;
  switch (op.op) {
    case "resize":
      return flat(
        open(img.data).resize({
          ...(op.width ? { width: op.width } : {}),
          ...(op.height ? { height: op.height } : {}),
          fit: op.fit,
          position: op.position,
          background: colour(op.background),
          withoutEnlargement: op.noEnlarge,
        }),
      );
    case "crop":
      if (op.left + op.width > img.width || op.top + op.height > img.height) {
        return `The crop (${op.width} × ${op.height} at ${op.left}, ${op.top}) goes past the image's edge; the image is ${img.width} × ${img.height}.`;
      }
      return flat(open(img.data).extract({ left: op.left, top: op.top, width: op.width, height: op.height }));
    case "rotate":
      return flat(open(img.data).rotate(op.angle, { background: colour(op.background) }));
    case "flip":
      return flat(op.direction === "horizontal" ? open(img.data).flop() : open(img.data).flip());
    case "adjust": {
      let s = open(img.data);
      if (op.blur && op.blur >= 0.3) s = s.blur(op.blur);
      if (op.sharpen) s = s.sharpen();
      if (op.greyscale) s = s.greyscale();
      return flat(s);
    }
    case "format":
      return { format: op.type, quality: op.quality };
    case "overlay": {
      const got = await t.ctx.overlay(t.ctx.render(op.file));
      if (typeof got === "string") return got;
      if (!IMAGE_INPUT_TYPES.has(got.mimeType)) return `${got.name} is ${got.mimeType}, not an image to put on top.`;
      // Its own size, or a share of the image's width; never larger than the image.
      let layer = open(got.data).autoOrient();
      const maxW = Math.max(1, img.width - 2 * op.margin);
      const maxH = Math.max(1, img.height - 2 * op.margin);
      layer = op.scale ? layer.resize({ width: Math.max(1, Math.round(img.width * op.scale)) }) : layer;
      let l = await flat(layer);
      if (l.width > maxW || l.height > maxH) l = await flat(open(l.data).resize({ width: maxW, height: maxH, fit: "inside" }));
      if (op.opacity < 1) {
        l = await flat(
          open(l.data)
            .ensureAlpha()
            .composite([{ input: Buffer.from([255, 255, 255, Math.round(op.opacity * 255)]), raw: { width: 1, height: 1, channels: 4 }, tile: true, blend: "dest-in" }]),
        );
      }
      const at = place(op.gravity, img.width, img.height, l.width, l.height, op.margin);
      return flat(open(img.data).composite([{ input: l.data, ...at }]));
    }
    case "text": {
      const words = t.ctx.render(op.text).trim();
      if (!words) return img;
      const fg = colour(op.colour);
      const markup = `<span foreground="${hex6(fg)}"${fg.alpha < 1 ? ` fgalpha="${Math.max(1, Math.round(fg.alpha * 100))}%"` : ""}>${escapeMarkup(words)}</span>`;
      const boxWidth = Math.max(1, Math.round(img.width * op.width) - 2 * op.padding);
      let layer = await flat(
        sharp({
          text: { text: markup, font: `${FONT[op.font]}${op.bold ? " Bold" : ""} ${op.size}`, width: boxWidth, align: op.align, rgba: true, wrap: "word", dpi: 72 },
        }),
      );
      if (op.background) {
        const bg = colour(op.background);
        const w = layer.width + 2 * op.padding;
        const h = layer.height + 2 * op.padding;
        layer = await flat(sharp({ create: { width: w, height: h, channels: 4, background: bg } }).composite([{ input: layer.data, left: op.padding, top: op.padding }]));
      }
      if (layer.width > img.width || layer.height > img.height) {
        layer = await flat(open(layer.data).resize({ width: img.width, height: img.height, fit: "inside" }));
      }
      // A box sits against the edge; bare text keeps the padding from it.
      const at = place(op.gravity, img.width, img.height, layer.width, layer.height, op.background ? 0 : op.padding);
      return flat(open(img.data).composite([{ input: layer.data, ...at }]));
    }
  }
}

/** File names for what a step makes: its name template or key, numbered when there are several. */
export function imageNames(base: string, count: number, format: keyof typeof EXT): string[] {
  const clean = base.replace(/[\\/:*?"<>|]+/g, "-").replace(/\.(png|jpe?g|webp|avif|gif)$/i, "").trim().slice(0, 100) || "image";
  return Array.from({ length: count }, (_, i) => `${clean}${count > 1 ? `-${i + 1}` : ""}.${EXT[format]}`);
}

export const imageMime = (format: keyof typeof MIME) => MIME[format];

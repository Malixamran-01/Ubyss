import type { BrandDto } from "@ubyss/contract";
import { useId, useSyncExternalStore } from "react";

/**
 * The brand this server shows (MVP item 52): a name, a logo and an accent from UBYSS_BRAND_*. Read once at start;
 * until it arrives, and on a server that sets none, the app is Ubyss.
 */
let current: BrandDto | null = null;
const listeners = new Set<() => void>();
export function loadBrand() {
  void fetch("/v1/brand", { credentials: "same-origin" })
    .then((r) => (r.ok ? (r.json() as Promise<BrandDto>) : null))
    .then((b) => {
      if (!b) return;
      current = b;
      applyBrand(b);
      for (const l of listeners) l();
    })
    .catch(() => {});
}
export const useBrand = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => current,
  );
/** The product's name as people see it. */
export const brandName = () => current?.name ?? "Ubyss";

function mix(hex: string, toward: string, amount: number) {
  const a = hex.match(/\w\w/g)!.map((h) => parseInt(h, 16));
  const b = toward.match(/\w\w/g)!.map((h) => parseInt(h, 16));
  return `#${a.map((v, i) => Math.round(v + (b[i]! - v) * amount).toString(16).padStart(2, "0")).join("")}`;
}

function applyBrand(b: BrandDto) {
  if (b.name !== "Ubyss") document.title = b.name;
  if (!b.accent) return;
  // One accent, stepped for the roles navy plays: the fill, its hover, text on dark and light, and the selection.
  const style = document.createElement("style");
  style.dataset.brand = "";
  style.textContent = `:root,:root[data-theme="dark"]{--accent:${b.accent};--accent-fill-hover:${mix(b.accent, "#ffffff", 0.12)};--accent-ink:${mix(b.accent, "#ffffff", 0.6)};--accent-hover:${mix(b.accent, "#ffffff", 0.75)};--accent-soft:${mix(b.accent, "#0b0b0c", 0.75)};--accent-tint:${mix(b.accent, "#0b0b0c", 0.62)};--accent-line:${mix(b.accent, "#0b0b0c", 0.5)}}
:root[data-theme="light"]{--accent:${b.accent};--accent-fill-hover:${mix(b.accent, "#ffffff", 0.12)};--accent-ink:${b.accent};--accent-hover:${mix(b.accent, "#000000", 0.25)};--accent-soft:${mix(b.accent, "#ffffff", 0.92)};--accent-tint:${mix(b.accent, "#ffffff", 0.85)};--accent-line:${mix(b.accent, "#ffffff", 0.7)}}`;
  document.querySelector("style[data-brand]")?.remove();
  document.head.append(style);
}

/**
 * The Ubyss mark: the creature from the workspace avatars peeking up into a navy tile, plugged in by a
 * cable that curls out behind it like a tail. Fixed brand colours, so it reads the same in every theme;
 * the same drawing is public/logo.svg, favicon.svg and the PNG app icons.
 */
export function BrandMark({ height = 20, className }: { height?: number; className?: string }) {
  const clip = useId();
  return (
    <svg height={height} width={height} viewBox="0 0 120 120" fill="none" aria-hidden className={className}>
      <defs>
        <clipPath id={clip}><rect width="120" height="120" rx="26" /></clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect width="120" height="120" fill="#1D3A8A" />
        <MascotArt />
      </g>
    </svg>
  );
}

/**
 * The wordmark lockup: the mark beside "ubyss" in lowercase Geist, as the sidebar, phone header and
 * sign-in screen show it. The name scales with the mark (about 0.7 of its height) so they stay in step.
 * In running text the product is still written "Ubyss"; only the lockup is lowercase.
 */
export function Brand({ height = 24, className }: { height?: number; className?: string }) {
  const b = useBrand();
  if (b && (b.logo || b.name !== "Ubyss")) {
    return (
      <span className={`flex items-center ${className ?? ""}`} style={{ gap: Math.round(height * 0.38) }}>
        {b.logo ? <img src={b.logo} alt="" aria-hidden height={height} width={height} className="shrink-0 rounded-[6px] object-contain" style={{ height, width: height }} /> : <BrandMark height={height} className="shrink-0" />}
        <span className="truncate font-medium leading-none tracking-[-0.02em] text-ink" style={{ fontSize: Math.round(height * 0.66) }}>{b.name}</span>
      </span>
    );
  }
  return (
    <span className={`flex items-center ${className ?? ""}`} style={{ gap: Math.round(height * 0.38) }}>
      <BrandMark height={height} className="shrink-0" />
      <span className="font-medium leading-none tracking-[-0.03em] text-ink" style={{ fontSize: Math.round(height * 0.72) }}>ubyss</span>
    </span>
  );
}

/** Shared silhouette. Black eyes cut through the monochrome loader mask. */
export function MascotArt({ stencil = false }: { stencil?: boolean }) {
  return (
    <>
      <path d="M80 94Q100 94 100 76V58" stroke={stencil ? "white" : "#FFF4DE"} strokeWidth="6" strokeLinecap="round" />
      <circle cx="100" cy="45" r="10" stroke={stencil ? "white" : "#FFF4DE"} strokeWidth="6" />
      <ellipse cx="50" cy="102" rx="40" ry="48" fill={stencil ? "white" : "#101014"} />
      <g transform="rotate(-18 64 82)" fill={stencil ? "black" : "#FFF4DE"}>
        <rect x="55" y="70" width="9" height="21" rx="4.5" />
        <rect x="70" y="70" width="9" height="21" rx="4.5" />
      </g>
    </>
  );
}

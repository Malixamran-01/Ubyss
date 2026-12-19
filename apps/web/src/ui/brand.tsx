import { useId } from "react";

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

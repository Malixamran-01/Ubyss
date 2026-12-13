/**
 * The Ubyss mark: a lowercase u drawn as three depth contours (the abyss, layer under layer, the
 * deepest in navy), with an output port on its right arm, like a node in a workflow. The colours
 * follow the theme: the outer contour and port in the primary text colour, the middle in the
 * secondary, the deepest in the one navy that matters.
 */
export function BrandMark({ height = 20, className }: { height?: number; className?: string }) {
  return (
    <svg
      height={height}
      width={Math.round((height * 530) / 382)}
      viewBox="0 0 530 382"
      fill="none"
      aria-hidden
      className={className}
    >
      <path d="M20 0V180A181 181 0 0 0 382 180V0" stroke="var(--ink)" strokeWidth="40" />
      <path d="M81 0V167A120 120 0 0 0 321 167V0" stroke="var(--ink-2)" strokeWidth="38" />
      <path d="M138 0V154A63 63 0 0 0 264 154V0" stroke="var(--chart)" strokeWidth="38" />
      <path d="M402 74H470" stroke="var(--ink)" strokeWidth="10" />
      <circle cx="497" cy="74" r="27" stroke="var(--ink)" strokeWidth="10" />
    </svg>
  );
}

/** The mark and the name, as the sidebar, phone header and sign-in screens show them. */
export function Brand({ height = 18, className, nameClass = "text-base font-medium" }: { height?: number; className?: string; nameClass?: string }) {
  return (
    <span className={`flex items-center gap-2 ${className ?? ""}`}>
      <BrandMark height={height} />
      <span className={nameClass}>Ubyss</span>
    </span>
  );
}

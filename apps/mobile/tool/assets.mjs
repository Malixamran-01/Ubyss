// Copies the web app's icons and avatars into the mobile app, so both draw the same ones.
// Run after changing apps/web/src/ui/icons.tsx or public/avatars: node apps/mobile/tool/assets.mjs
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../../web/", import.meta.url));
const here = fileURLToPath(new URL("../", import.meta.url));

mkdirSync(`${here}assets/avatars`, { recursive: true });
for (const f of readdirSync(`${web}public/avatars`)) copyFileSync(`${web}public/avatars/${f}`, `${here}assets/avatars/${f}`);

const source = readFileSync(`${web}src/ui/icons.tsx`, "utf8");
const icons = [];
for (const m of source.matchAll(/export const (\w+)Icon = [\s\S]*?<svg([^>]*?(?:\{[^}]*\}[^>]*?)*)>([\s\S]*?)<\/svg>/g)) {
  const inner = m[3]
    .replace(/\{title && <title>\{title\}<\/title>\}/g, "")
    .replace(/color-mix\(in srgb, currentColor (\d+)%, var\(--accent-ink\)\)/g, "@mix")
    .replace(/var\(--accent-ink\)/g, "@accent")
    .replace(/currentColor/g, "@ink")
    .replace(/strokeWidth=\{([^}]+)\}/g, 'stroke-width="$1"')
    .replace(/strokeWidth/g, "stroke-width")
    .replace(/strokeLinecap/g, "stroke-linecap")
    .replace(/strokeLinejoin/g, "stroke-linejoin")
    .replace(/fillRule/g, "fill-rule")
    .replace(/clipRule/g, "clip-rule")
    .replace(/\s*\n\s*/g, "");
  if (/[{}]/.test(inner) || inner.includes("var(")) {
    console.warn(`Skipped ${m[1]}: it needs the browser`);
    continue;
  }
  const box = /viewBox="([^"]+)"/.exec(m[2])?.[1] ?? "0 0 24 24";
  icons.push([m[1][0].toLowerCase() + m[1].slice(1), box, /fill="currentColor"/.test(m[2]), inner]);
}
icons.sort((a, b) => a[0].localeCompare(b[0]));
// `switch` and the like are words Dart keeps for itself.
const name = (n) => (["switch", "return", "continue", "default", "in", "is", "new"].includes(n) ? `${n}Icon` : n);
writeFileSync(
  `${here}lib/ui/icon_data.dart`,
  `// Made by tool/assets.mjs from the web app's icons. Do not edit.\n// dart format off\n\n/// One icon: @ink is the colour it is drawn in, @mix the same with a touch of the accent.\nenum Ic {\n${icons.map(([n, box, fill, inner]) => `  ${name(n)}('${box}', ${fill}, r'${inner}'),`).join("\n").replace(/,$/, ";")}\n\n  const Ic(this.box, this.filled, this.body);\n  final String box;\n  final bool filled;\n  final String body;\n}\n`,
);
console.log(`${icons.length} icons`);

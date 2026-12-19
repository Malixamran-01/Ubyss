// Builds the desktop app's main process and preload into dist/. The Local Bridge is bundled in, so the
// tray runs it in the same process. The web app is built first when it is missing, because a Ubyss the
// tray starts on this computer serves it.
import { build } from "esbuild";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../..");

if (!existsSync(join(root, "apps/web/dist/index.html"))) {
  console.log("Building the web app once, for the Ubyss this computer runs…");
  execSync("npm run build:web", { cwd: root, stdio: "inherit" });
}

// The connection screen must work before the local web server is available.
await build({
  entryPoints: [join(here, "assets/startup.js")],
  outfile: join(here, "dist/startup.js"),
  bundle: true,
  platform: "browser",
  minify: true,
});

const common = { bundle: true, platform: "node", target: "node22", external: ["electron"], legalComments: "none", logLevel: "warning" };
await build({
  ...common,
  entryPoints: [join(here, "src/main.ts")],
  outfile: join(here, "dist/main.mjs"),
  format: "esm",
  // require() for the few CommonJS pieces inside the bundle.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
// A sandboxed preload must be CommonJS.
await build({ ...common, entryPoints: [join(here, "src/preload.ts")], outfile: join(here, "dist/preload.cjs"), format: "cjs" });
await build({ ...common, entryPoints: [join(here, "src/page-preload.ts")], outfile: join(here, "dist/page-preload.cjs"), format: "cjs" });

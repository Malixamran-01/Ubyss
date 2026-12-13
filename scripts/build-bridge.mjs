// Builds the Local Bridge as one installable npm package: a single bundled file with no
// dependencies, so a person can install it from their Ubyss server (or npm) and pair a
// computer without a copy of this project. Output: apps/bridge/dist/ubyss-bridge.tgz
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "apps/bridge/dist");
const pkgDir = join(out, "package");
const version = JSON.parse(readFileSync(join(root, "apps/bridge/package.json"), "utf8")).version;

rmSync(out, { recursive: true, force: true });
mkdirSync(pkgDir, { recursive: true });

await build({
  entryPoints: [join(root, "apps/bridge/src/cli.ts")],
  outfile: join(pkgDir, "ubyss-bridge.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  banner: {
    // A shebang for the bin, and require() for the few CommonJS pieces inside the bundle.
    js: "#!/usr/bin/env node\nimport { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  legalComments: "none",
  logLevel: "warning",
});

writeFileSync(
  join(pkgDir, "package.json"),
  JSON.stringify(
    {
      name: "ubyss-bridge",
      version,
      description: "Ubyss Local Bridge: lets your Ubyss server use tools on this computer, such as Claude Code on your own plan, through one outbound connection.",
      type: "module",
      bin: { "ubyss-bridge": "ubyss-bridge.mjs" },
      files: ["ubyss-bridge.mjs", "README.md"],
      engines: { node: ">=22" },
      license: "MIT",
    },
    null,
    2,
  ),
);
writeFileSync(
  join(pkgDir, "README.md"),
  `# ubyss-bridge

Lets a Ubyss server, on your own computer or in the cloud, use tools on this computer through one
outbound connection. Nothing here is reachable until you add it.

    ubyss-bridge pair https://ubyss.example.com
    ubyss-bridge plan add claude      # or codex, copilot: your own plan, signed in here
    ubyss-bridge run

Your tools keep their own sign-in; Ubyss never sees it.
`,
);

execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["pack", "--pack-destination", out], { cwd: pkgDir, stdio: "ignore", shell: process.platform === "win32" });
const tgz = readdirSync(out).find((f) => f.endsWith(".tgz"));
renameSync(join(out, tgz), join(out, "ubyss-bridge.tgz"));
console.log(`Built ${join(out, "ubyss-bridge.tgz")} (ubyss-bridge ${version})`);

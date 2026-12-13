#!/usr/bin/env node
// Run the whole test suite against a real Postgres. Each test gets its own schema, dropped afterwards.
//   UBYSS_TEST_DATABASE_URL=postgres://… npm run test:pg
// Without the variable it uses the throwaway container from `docker compose -f compose.test.yaml up -d`.
import { spawnSync } from "node:child_process";

const url = process.env.UBYSS_TEST_DATABASE_URL ?? "postgres://ubyss:ubyss@127.0.0.1:55432/ubyss";
console.log(`Running tests against ${url.replace(/:[^:@/]+@/, ":***@")}`);
const result = spawnSync("npx", ["vitest", "run", ...process.argv.slice(2)], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, UBYSS_TEST_DATABASE_URL: url },
});
process.exit(result.status ?? 1);

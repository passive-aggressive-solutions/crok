#!/usr/bin/env node
/**
 * CROK demo nightly reset: drop + recreate the public schema, migrate, seed.
 * Run by crok-demo-reset.service (systemd timer). Refuses Neon/production.
 *
 *   node --experimental-strip-types scripts/demo/reset.mjs
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { pgClientOptions } from "../db-ca.mjs";
import { assertDemoSafe, isDemoMode } from "../../src/lib/demo/demo-core.ts";

if (!isDemoMode()) {
  console.error("[demo-reset] CROK_DEMO_MODE=1 is required.");
  process.exit(2);
}
assertDemoSafe();

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const client = new pg.Client(pgClientOptions(process.env.DATABASE_URL));
await client.connect();
try {
  await client.query("drop schema if exists public cascade");
  await client.query("create schema public");
  console.log("[demo-reset] schema dropped and recreated");
} finally {
  await client.end();
}

const run = (args) => {
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit", env: process.env });
  if (r.status !== 0) {
    console.error(`[demo-reset] step failed: node ${args.join(" ")}`);
    process.exit(r.status ?? 1);
  }
};
run([join(root, "scripts/migrate.mjs")]);
run(["--experimental-strip-types", "--no-warnings", join(root, "scripts/demo/seed.mjs")]);
console.log("[demo-reset] done");

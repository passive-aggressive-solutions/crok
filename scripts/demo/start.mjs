#!/usr/bin/env node
/**
 * CROK demo server entry (systemd crok-demo.service). Refuses to start unless demo mode is on
 * and the database is the local demo Postgres, then runs the Nitro node-server build.
 *
 *   node --experimental-strip-types scripts/demo/start.mjs
 */
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertDemoSafe, isDemoMode } from "../../src/lib/demo/demo-core.ts";

if (!isDemoMode()) {
  console.error("[crok-demo] CROK_DEMO_MODE=1 is required to start the demo server.");
  process.exit(2);
}
try {
  assertDemoSafe();
} catch (err) {
  console.error((err && err.message) || err);
  process.exit(2);
}
process.env.HOST ??= "127.0.0.1";
process.env.PORT ??= "3000";
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
await import(pathToFileURL(join(root, ".output/server/index.mjs")).href);

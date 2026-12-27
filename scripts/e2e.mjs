#!/usr/bin/env node
/**
 * Run navigation e2e against a local CROK server.
 *
 *   npm run e2e
 *
 * When DATABASE_URL is set, loads Harbor & Pine first (the same step as `crok seed-sample`).
 * The base URL is http://127.0.0.1:8080 unless E2E_BASE_URL names another localhost.
 */
import { spawnSync } from "node:child_process";
import { assertLocalBase, ensureServer, runProjects } from "./e2e-nav.mjs";

const base = assertLocalBase(process.env.E2E_BASE_URL || "http://127.0.0.1:8080");

if (process.env.DATABASE_URL?.trim()) {
  const seed = spawnSync(process.execPath, ["scripts/seed-sample.mjs"], { stdio: "inherit" });
  if (seed.status !== 0) process.exit(seed.status ?? 1);
}

const server = await ensureServer(base);
try {
  const dir = process.env.E2E_SCREENSHOT_DIR || "/tmp/crok-e2e";
  await runProjects(base, { screenshotDir: dir });
  console.log(`e2e ok (desktop + mobile) against ${base}`);
} finally {
  server.stop();
}

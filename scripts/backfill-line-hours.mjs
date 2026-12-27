#!/usr/bin/env node
/**
 * Fill short hour buckets on draft estimate lines from the catalog.
 *
 * Dry run is the default. It prints each line and writes nothing.
 * --apply writes those lines. Purchased lines, jobs, won copies, submitted
 * revisions, accepted estimates, and snapshot JSON are left alone.
 *
 * From a checkout, or from /opt/crok/app after this package is installed:
 *
 *   node --experimental-strip-types scripts/backfill-line-hours.mjs
 *   node --experimental-strip-types scripts/backfill-line-hours.mjs --apply
 *
 * The database URL is read from the environment, then from /etc/crok when
 * that file is present. The URL is not printed.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import { applyLineHourPlans, formatBackfillPreview, planLineHourBackfill, previewLineRates } from "../src/lib/catalog-line-hours-load.ts";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * @param {string[]} argv
 * @returns {{ help: boolean, apply: boolean, error: string }}
 */
export function parseBackfillArgs(argv) {
  const args = argv.slice(2);
  if (args.some((arg) => arg === "-h" || arg === "--help")) return { help: true, apply: false, error: "" };
  const unknown = args.filter((arg) => arg !== "--apply");
  if (unknown.length) return { help: false, apply: false, error: `Unknown argument ${unknown[0]}. Nothing was written.` };
  return { help: false, apply: args.includes("--apply"), error: "" };
}

const HELP = `Fill catalog hour buckets on draft estimate lines.

  node --experimental-strip-types scripts/backfill-line-hours.mjs
  node --experimental-strip-types scripts/backfill-line-hours.mjs --apply

The first form is a dry run. It lists line id, project, part, before and after
each hour bucket, and the before and after line total. It does not write.
--apply writes that preview. Run it only after the preview is accepted.`;

/**
 * @param {string} path
 */
function loadEnvFile(path) {
  if (!existsSync(path)) return;
  const text = readFileSync(path, "utf8");
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq);
    if (process.env[key]) continue;
    let value = trimmed.slice(eq + 1);
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

function loadOperatorEnv() {
  loadEnvFile(join(here, "..", ".env.production"));
  loadEnvFile(join(here, "..", ".env"));
  loadEnvFile("/etc/crok/crok.env");
  const dir = "/etc/crok/env.d";
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".env")).sort()) {
    loadEnvFile(join(dir, name));
  }
}

/**
 * @param {unknown} err
 */
function safeError(err) {
  const message = err instanceof Error ? err.message : "backfill-line-hours failed";
  if (message.includes("://") || /password/i.test(message)) return "backfill-line-hours: the database request failed. Nothing else was reported.";
  return message;
}

async function main() {
  const args = parseBackfillArgs(process.argv);
  if (args.help) {
    console.log(HELP);
    return;
  }
  if (args.error) {
    console.error(args.error);
    process.exitCode = 1;
    return;
  }
  loadOperatorEnv();
  const url = databaseUrlForClient(process.env);
  if (!url || !/^postgres(ql)?:\/\//i.test(url)) {
    console.error("backfill-line-hours: DATABASE_URL is not set. Nothing was written.");
    process.exitCode = 1;
    return;
  }
  const pg = (await import("pg")).default;
  const client = new pg.Client(pgClientOptions(url));
  await client.connect();
  /**
   * @template T
   * @param {string} text
   * @param {unknown[]} [params]
   * @returns {Promise<T[]>}
   */
  const q = async (text, params = []) => {
    const result = await client.query(text, /** @type {any[]} */ (params));
    return /** @type {T[]} */ (result.rows);
  };
  const rates = new Map();
  try {
    const plans = await planLineHourBackfill(q, async (row) => {
      const hit = rates.get(row.shopId);
      if (hit) return hit;
      const pricing = await previewLineRates(q, row.shopId);
      rates.set(row.shopId, pricing);
      return pricing;
    });
    console.log(formatBackfillPreview(plans, args.apply));
    if (!args.apply || !plans.length) return;
    await client.query("begin");
    try {
      const written = await applyLineHourPlans(q, plans);
      await client.query("commit");
      console.log(`Wrote ${written} line(s).`);
    } catch (err) {
      await client.query("rollback");
      throw err;
    }
  } finally {
    await client.end().catch(() => undefined);
  }
}

const invoked = process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (invoked) {
  main().catch((err) => {
    console.error(safeError(err));
    process.exitCode = 1;
  });
}

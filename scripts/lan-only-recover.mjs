#!/usr/bin/env node
// @ts-check
/**
 * Console recovery for LAN-only mode. Run on the CROK server itself.
 *
 *   node scripts/lan-only-recover.mjs            # show the saved switch, change nothing
 *   node scripts/lan-only-recover.mjs --apply    # turn the saved switch off
 *
 * Reads DATABASE_URL the same way crok migrate does. The networks list is kept,
 * so turning the mode back on later starts from the same list. The change is
 * written to the change log as a console recovery.
 *
 * A second way, with no database access: put CROK_LAN_ONLY=off in the service
 * environment and restart CROK. That forces the mode off without touching the
 * saved switch. Requests from this machine itself are always allowed either way.
 */
import { fileURLToPath } from "node:url";

/**
 * @param {(text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @param {{ apply?: boolean }} [opts]
 */
export async function lanOnlyRecover(q, opts = {}) {
  await q("select set_config('crok.install_scope', 'on', true)");
  const rows = await q("select enabled, cidrs from crok_lan_only where id = 1");
  const before = rows[0] ? Boolean(rows[0].enabled) : false;
  if (!opts.apply) return { applied: false, enabledBefore: before, enabledAfter: before };
  if (before) {
    await q("update crok_lan_only set enabled = false, updated_at = now(), updated_by = 'console-recovery' where id = 1");
  }
  return { applied: before, enabledBefore: before, enabledAfter: false };
}

async function main() {
  const apply = process.argv.includes("--apply");
  const { default: pg } = await import("pg");
  const { databaseUrlForClient, pgClientOptions } = await import("./db-ca.mjs");
  const url = databaseUrlForClient(process.env);
  if (!url) {
    console.error("DATABASE_URL is not set. Load /etc/crok/crok.env first, or set CROK_LAN_ONLY=off and restart CROK.");
    process.exit(2);
  }
  const client = new pg.Client(pgClientOptions(url));
  await client.connect();
  try {
    await client.query("begin");
    const q = async (/** @type {string} */ text, /** @type {unknown[]} */ params = []) => (await client.query(text, params)).rows;
    const out = await lanOnlyRecover(q, { apply });
    await client.query("commit");
    if (!apply) {
      console.log("LAN-only mode is " + (out.enabledBefore ? "ON" : "off") + ". Nothing changed. Run again with --apply to turn it off.");
    } else {
      console.log(out.applied ? "LAN-only mode is now off. Reloads from any network work within 10 seconds." : "LAN-only mode was already off. Nothing changed.");
    }
  } catch (err) {
    await client.query("rollback").catch(() => {});
    console.error("LAN-only recovery failed:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main();
}

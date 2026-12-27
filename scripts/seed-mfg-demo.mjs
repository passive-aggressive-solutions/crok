#!/usr/bin/env node
/**
 * Load the synthetic Manufacturing demo (M12) into one demo or sample shop.
 * Off unless CROK_ALLOW_SAMPLE_SEED=1. Production and staging refuse even then.
 *
 *   CROK_ALLOW_SAMPLE_SEED=1 node --experimental-strip-types scripts/seed-mfg-demo.mjs --shop <shop id> [--owner <user id>]
 *
 * Safe to run more than once: a shop that already holds the demo is left alone.
 * It never changes module switches, roles, or grants, and never touches another shop.
 */
import pg from "pg";
import { databaseUrlForClient, pgClientOptions } from "./db-ca.mjs";
import { sampleSeedRefusal } from "./sample-seed-gate.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? String(process.argv[i + 1] ?? "").trim() : "";
}

const refused = sampleSeedRefusal(process.env);
if (refused) {
  console.error(refused);
  process.exit(2);
}
const shopId = arg("--shop");
if (!shopId) {
  console.error("Pass --shop <shop id>.");
  process.exit(2);
}

const { seedManufacturingDemo } = await import("../src/lib/manufacturing/demo-seed.ts");
const client = new pg.Client(pgClientOptions(databaseUrlForClient(process.env)));
await client.connect();
try {
  let owner = arg("--owner");
  if (!owner) {
    const rows = await client.query(
      `select user_id from employees where shop_id = $1 and role = 'owner' and user_id is not null order by id limit 1`,
      [shopId],
    );
    owner = rows.rows[0]?.user_id ?? "";
  }
  if (!owner) {
    console.error("That shop has no owner seat. Pass --owner <user id>.");
    process.exit(2);
  }
  const q = async (text, params) => (await client.query(text, params)).rows;
  await client.query("begin");
  await client.query("select set_config('crok.shop_id', $1, true)", [shopId]);
  const result = await seedManufacturingDemo(q, {
    shopId,
    ownerUserId: owner,
    managerUserId: owner,
    signerUserId: `${owner}-demo-ul`,
  });
  await client.query("commit");
  console.log(result.seeded
    ? `Manufacturing demo loaded: ${result.workOrderIds.length} work orders, ${result.shipmentIds.length} shipments.`
    : "Manufacturing demo already loaded, or the Manufacturing tables are not installed.");
} catch (err) {
  await client.query("rollback").catch(() => {});
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  await client.end();
}

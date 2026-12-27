/**
 * Every public table a migration creates has row security, unless it is on the
 * legacy list in rls-baseline.mjs. 0254 (Receiving and stock) and 0255 (live
 * pipeline) shipped without it; this test and crok doctor now catch that class.
 * The list only shrinks: a listed table that gains row security must leave it.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { APP_ROLE_RLS_GAP_SQL } from "./app-role-doctor.mjs";
import { RLS_BASELINE } from "./rls-baseline.mjs";

const root = join(import.meta.dirname, "..");

test("no migration table outside the legacy list is missing row security", { timeout: 180000 }, async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.waitReady;
  const dir = join(root, "migrations");
  for (const name of readdirSync(dir).filter((item) => item.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(join(dir, name), "utf8"));
  }
  const gap = (await db.query(APP_ROLE_RLS_GAP_SQL, [[...RLS_BASELINE]])).rows.map((row) => row.name);
  assert.deepEqual(gap, [], `add a shop policy with FORCE for: ${gap.join(", ")}`);

  const listed = new Set(RLS_BASELINE);
  const secured = (
    await db.query(
      `select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relrowsecurity`,
    )
  ).rows.map((row) => String(row.name));
  const stale = secured.filter((name) => listed.has(name));
  assert.deepEqual(stale, [], `remove from rls-baseline.mjs: ${stale.join(", ")}`);
  for (const name of [
    "stock_locations", "stock_bins", "stock_items", "recv_pools", "recv_receipts",
    "recv_receipt_lines", "stock_ledger", "stock_adjustments", "purchase_shortage_links", "pipeline_live_events",
  ]) {
    assert.equal(listed.has(name), false, `${name} must not be on the legacy list`);
  }

  // The doctor query flags a new table with no row security.
  await db.exec("create table rls_gap_probe (id serial primary key, shop_id text)");
  const flagged = (await db.query(APP_ROLE_RLS_GAP_SQL, [[...RLS_BASELINE]])).rows.map((row) => row.name);
  assert.deepEqual(flagged, ["public.rls_gap_probe"]);
  await db.close();
});

test("the legacy list is sorted, unique, and shipped with the doctor", () => {
  const sorted = [...RLS_BASELINE].sort();
  assert.deepEqual([...RLS_BASELINE], sorted);
  assert.equal(new Set(RLS_BASELINE).size, RLS_BASELINE.length);
  assert.match(readFileSync(join(root, "packaging/build-deb.sh"), "utf8"), /rls-baseline\.mjs/);
});

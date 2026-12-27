import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

async function migrated() {
  const db = new PGlite();
  const dir = join(import.meta.dirname, "..", "migrations");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) await db.exec(await readFile(join(dir, name), "utf8"));
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  return { db, q };
}

async function accepted(q, shop, number) {
  const rows = await q(
    `insert into projects (user_id, year, seq, number, name, client, status, bid_state)
     values ($1, 2026, 1, $2, 'Panel', 'Acme', 'estimate', 'accepted')
     returning id`,
    [shop, number],
  );
  return rows[0].id;
}

test("shop wipe refuses a non-owner and leaves accepted estimates frozen otherwise", async () => {
  const { db, q } = await migrated();
  const gone = await accepted(q, "shop-a", "E-a");
  const kept = await accepted(q, "shop-b", "E-b");
  await assert.rejects(q(`delete from projects where id = $1`, [gone]), /accepted/);
  await assert.rejects(q(`update projects set name = 'Edited' where id = $1`, [kept]), /accepted/);
  await q(`select set_config('crok.shop_wipe', 'on', true)`);
  await assert.rejects(q(`delete from projects where id = $1`, [gone]), /accepted/);

  await db.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'crok_wipe_nobody') then
        create role crok_wipe_nobody nologin nosuperuser;
      end if;
    end $$;
  `);
  await db.exec(`grant crok_wipe_nobody to current_user`);
  await db.exec(`grant execute on function crok_wipe_shop(text) to crok_wipe_nobody`);
  await db.exec("begin");
  await db.exec("set local role crok_wipe_nobody");
  await assert.rejects(db.exec(`select crok_wipe_shop('shop-a')`), /database owner|permission denied/i);
  await db.exec("rollback");

  const still = await q(`select id from projects where id = $1`, [gone]);
  assert.equal(still.length, 1);
  await q(`select crok_wipe_shop('shop-a')`);
  const removed = await q(`select id from projects where user_id = 'shop-a'`);
  assert.equal(removed.length, 0);
  const audit = await q(`select shop_id from shop_wipe_audit`);
  assert.deepEqual(audit.map((row) => row.shop_id), ["shop-a"]);
  const gate = await q(`select shop_id from crok_shop_wipe_gate`);
  assert.equal(gate.length, 0);
  await assert.rejects(q(`delete from projects where id = $1`, [kept]), /accepted/);
  await assert.rejects(q(`update projects set name = 'Edited' where id = $1`, [kept]), /accepted/);
  const left = await q(`select name from projects where id = $1`, [kept]);
  assert.equal(left[0].name, "Panel");
});

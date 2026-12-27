/**
 * Production shape for 0186: about 30,000 parts and about 60,000 list rows.
 * The timed section is the migration itself, on a schema that has not applied
 * it yet. That is the run production still has to do.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const root = join(import.meta.dirname, "..");
const migrationName = "0186_gvoss_assemblies.sql";
const sql = readFileSync(join(root, "migrations", migrationName), "utf8");
const shop = "bench-gvoss";
const limitMs = 60_000;

test("0186 is additive, indexed, and not checksummed by the migrator", () => {
  const migrate = readFileSync(join(root, "scripts", "migrate.mjs"), "utf8");
  assert.equal(/checksum/i.test(migrate), false);
  assert.match(sql, /set local lock_timeout = '5s'/);
  assert.match(sql, /set local statement_timeout = '10min'/);
  assert.match(sql, /parts_user_lower_material_idx/);
  assert.match(sql, /parts_user_lower_assembly_idx/);
  assert.match(
    sql,
    /on parts \(user_id, lower\(part_number\)\)\s+where not is_assembly/,
  );
  assert.match(
    sql,
    /on parts \(user_id, lower\(part_number\)\)\s+where is_assembly/,
  );
  assert.match(sql, /create temp table mig_0186_src/);
  assert.match(sql, /create table if not exists assembly_tab_labels/);
  assert.doesNotMatch(sql, /\bdelete\s+from\b/i);
  assert.doesNotMatch(sql, /\btruncate\b/i);
});

test("0186 backfill at production scale finishes in under 60 seconds", { timeout: 600_000 }, async (t) => {
  const db = new PGlite();
  const q = async (text, params = []) => (await db.query(text, params)).rows;
  try {
    const dir = join(root, "migrations");
    const setupStarted = performance.now();
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
      if (name === migrationName) continue;
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    t.diagnostic(`schema through 0185 in ${Math.round(performance.now() - setupStarted)}ms`);

    await db.exec(`
      insert into parts (user_id, part_number, description, unit_cost, is_assembly, catalogs, labor_hours)
      select '${shop}', 'P' || lpad(i::text, 6, '0'), 'Bench ' || i, 1, false, '[]', 0
      from generate_series(0, 29999) as i
    `);
    await db.exec(`
      insert into parts (user_id, part_number, description, unit_cost, is_assembly, catalogs, labor_hours)
      values
        ('${shop}', 'PN-SHARED', 'Shared', 40, false, '["PARTLIST"]', 0),
        ('${shop}', 'TPL-1', 'Template', 1, true, '[]', 0),
        ('${shop}', 'OTHER-ASM', 'Other', 4, true, '["OTHER"]', 0)
    `);
    const child = await q(
      `select id from parts where user_id = $1 and part_number = 'P000001' and not is_assembly`,
      [shop],
    );
    const kit = await q(
      `select id from parts where user_id = $1 and part_number = 'TPL-1' and is_assembly`,
      [shop],
    );
    await q(
      `insert into assembly_members (user_id, assembly_id, component_id, qty) values ($1, $2, $3, 2)`,
      [shop, kit[0].id, child[0].id],
    );

    const partList = await q(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, import_batch_id, applied_at)
       values ($1, $1, 'PARTLIST', 'PARTLIST', 'applied', $1, 1, '2024-01-01T00:00:00Z')
       returning id`,
      [shop],
    );
    const partListId = partList[0].id;
    await q(
      `insert into price_list_rows (list_id, part_number, description, unit_cost, list_price, uom, action)
       select $1, 'P' || lpad(i::text, 6, '0'), 'Listed ' || i, 1, 1, 'ea', 'update'
       from generate_series(0, 57599) as i`,
      [partListId],
    );
    await q(
      `insert into price_list_rows (
         list_id, part_number, description, unit_cost, list_price, labor_hours, uom, manufacturer, vendor, action
       ) values
         ($1, 'pn-shared', 'from list', 11, 12, 0, 'ea', '', '', 'update'),
         ($1, '  PN-TRIM  ', '', 1, 1, 0, 'ea', '', '', 'insert'),
         ($1, 'PN-HOURS', 'Hours', 1, 1, -4, 'ea', '', '', 'insert'),
         ($1, 'PN-SPLIT', 'Applied desc', 3, 4, 0, 'ea', '', '', 'insert'),
         ($1, 'PN-GONE', 'Gone', 1, 1, 0, 'ea', '', '', 'delete'),
         ($1, '   ', 'Blank', 1, 1, 0, 'ea', '', '', 'insert')`,
      [partListId],
    );

    const newer = await q(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, import_batch_id, applied_at)
       values ($1, $1, 'PARTLIST', 'PARTLIST-2', 'applied', $1, 2, '2025-06-01T00:00:00Z')
       returning id`,
      [shop],
    );
    await q(
      `insert into price_list_rows (list_id, part_number, description, unit_cost, list_price, action)
       values ($1, 'P000000', 'Latest zero', 7, 8, 'update'),
              ($1, 'P030000', 'Latest missing', 6, 6, 'update')`,
      [newer[0].id],
    );

    const pending = await q(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, import_batch_id)
       values ($1, $1, 'PARTLIST', 'PARTLIST-pending', 'pending', $1, 9)
       returning id`,
      [shop],
    );
    await q(
      `insert into price_list_rows (list_id, part_number, description, unit_cost, list_price, action)
       values ($1, 'PN-SPLIT', 'Pending desc', 9, 10, 'update')`,
      [pending[0].id],
    );

    const rejected = await q(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by)
       values ($1, $1, 'PARTLIST', 'PARTLIST-rejected', 'rejected', $1)
       returning id`,
      [shop],
    );
    await q(
      `insert into price_list_rows (list_id, part_number, description, action)
       values ($1, 'PN-NOPE', 'Nope', 'insert')`,
      [rejected[0].id],
    );

    const waiting = await q(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by)
       values ($1, $1, 'PARTLIST', 'PARTLIST-wait', 'pending', $1)
       returning id`,
      [shop],
    );
    await q(
      `insert into price_list_rows (list_id, part_number, description, action)
       values ($1, 'PN-WAIT', 'Wait', 'insert')`,
      [waiting[0].id],
    );

    const special = await q(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, import_batch_id, applied_at)
       values ($1, $1, 'SpecialPricing', 'SpecialPricing', 'applied', $1, 3, '2024-06-01T00:00:00Z')
       returning id`,
      [shop],
    );
    await q(
      `insert into price_list_rows (list_id, part_number, description, unit_cost, list_price, action)
       select $1, 'P' || lpad(i::text, 6, '0'), 'Special ' || i, 2, 2, 'update'
       from generate_series(0, 1999) as i`,
      [special[0].id],
    );

    const gvoss = await q(
      `insert into price_lists (shop_id, owner_user_id, catalog, filename, status, created_by, import_batch_id, applied_at)
       values ($1, $1, 'GVOSS All Templates', 'GVOSS All Templates', 'applied', $1, 4, '2024-02-01T00:00:00Z')
       returning id`,
      [shop],
    );
    await q(
      `insert into price_list_rows (list_id, part_number, description, unit_cost, list_price, labor_hours, action)
       select $1, 'G' || lpad(i::text, 6, '0'), 'Template ' || i, 3, 4, 0, 'insert'
       from generate_series(0, 177) as i`,
      [gvoss[0].id],
    );
    await q(
      `insert into price_list_rows (
         list_id, part_number, description, unit_cost, list_price, labor_hours, manufacturer, vendor, action
       ) values
         ($1, 'TPL-1', 'Template', 15, 15, 5, '', '', 'insert'),
         ($1, 'pn-shared', 'Shared', 9, 9, 0, '', '', 'update'),
         ($1, 'PN-ONLY', 'Only', 2, 5, 1.5, 'Acme', 'Supply', 'insert')`,
      [gvoss[0].id],
    );

    const seededParts = await q(
      `select count(*)::int as n from parts where user_id = $1 and not is_assembly and part_number ~ '^P[0-9]{6}$'`,
      [shop],
    );
    const seededRows = await q(`select count(*)::int as n from price_list_rows`);
    const seededGvoss = await q(
      `select count(*)::int as n
       from price_list_rows r
       join price_lists l on l.id = r.list_id
       where l.shop_id = $1 and l.catalog = 'GVOSS All Templates'`,
      [shop],
    );
    assert.equal(seededParts[0].n, 30_000);
    assert.ok(seededRows[0].n >= 59_000, `seeded ${seededRows[0].n} list rows`);
    assert.equal(seededGvoss[0].n, 181);
    t.diagnostic(`seeded ${seededParts[0].n} numbered parts and ${seededRows[0].n} list rows`);

    const coldMs = await applyMigration(db);
    t.diagnostic(`0186 cold run ${Math.round(coldMs)}ms`);
    assert.ok(coldMs < limitMs, `0186 took ${Math.round(coldMs)}ms`);

    await assertEndState(q);

    const partCount = await q(`select count(*)::int as n from parts where user_id = $1`, [shop]);
    const memberCount = await q(
      `select count(*)::int as n
       from assembly_members m
       join parts a on a.id = m.assembly_id
       where a.user_id = $1`,
      [shop],
    );

    const warmMs = await applyMigration(db);
    t.diagnostic(`0186 second run ${Math.round(warmMs)}ms`);
    assert.ok(warmMs < limitMs, `0186 second run took ${Math.round(warmMs)}ms`);

    const partCountAgain = await q(`select count(*)::int as n from parts where user_id = $1`, [shop]);
    const memberCountAgain = await q(
      `select count(*)::int as n
       from assembly_members m
       join parts a on a.id = m.assembly_id
       where a.user_id = $1`,
      [shop],
    );
    assert.equal(partCountAgain[0].n, partCount[0].n);
    assert.equal(memberCountAgain[0].n, memberCount[0].n);
    await assertEndState(q);
  } finally {
    await db.close();
  }
});

async function applyMigration(db) {
  await db.exec("begin");
  const started = performance.now();
  await db.exec(sql);
  await db.exec("commit");
  return performance.now() - started;
}

async function assertEndState(q) {
  const numbered = await q(
    `select count(*)::int as n
     from parts
     where user_id = $1 and not is_assembly and part_number ~ '^P[0-9]{6}$'`,
    [shop],
  );
  assert.equal(numbered[0].n, 57_600);

  const gvossKits = await q(
    `select count(*)::int as n
     from parts
     where user_id = $1
       and is_assembly
       and 'GVOSS All Templates' = any(crok_catalog_names(catalogs))`,
    [shop],
  );
  assert.equal(gvossKits[0].n, 181);

  const rows = await q(
    `select part_number, is_assembly, unit_cost, list_price, labor_hours, description,
            manufacturer, vendor, catalogs
     from parts
     where user_id = $1
       and part_number in (
         'P000000', 'P030000', 'PN-SHARED', 'PN-ONLY', 'PN-TRIM', 'PN-HOURS', 'PN-SPLIT',
         'TPL-1', 'OTHER-ASM', 'G000000', 'PN-GONE', 'PN-NOPE', 'PN-WAIT'
       )
     order by part_number, is_assembly`,
    [shop],
  );
  const line = (part, assembly) => rows.find((row) => row.part_number === part && row.is_assembly === assembly);
  const names = (part, assembly) => JSON.parse(line(part, assembly)?.catalogs ?? "null");

  assert.equal(Number(line("P000000", false).unit_cost), 1);
  assert.deepEqual(names("P000000", false), ["PARTLIST", "SpecialPricing"]);
  assert.equal(line("P030000", false).description, "Latest missing");
  assert.equal(Number(line("P030000", false).unit_cost), 6);
  assert.deepEqual(names("P030000", false), ["PARTLIST"]);

  assert.equal(Number(line("PN-SHARED", false).unit_cost), 40);
  assert.deepEqual(names("PN-SHARED", false), ["PARTLIST"]);
  assert.equal(line("PN-SHARED", true).part_number, "PN-SHARED");
  assert.equal(Number(line("PN-SHARED", true).unit_cost), 9);
  assert.deepEqual(names("PN-SHARED", true), ["GVOSS All Templates"]);

  assert.equal(line("TPL-1", false), undefined);
  assert.equal(Number(line("TPL-1", true).unit_cost), 15);
  assert.equal(Number(line("TPL-1", true).labor_hours), 0);
  assert.deepEqual(names("TPL-1", true), ["GVOSS All Templates"]);

  assert.equal(Number(line("PN-ONLY", false).unit_cost), 2);
  assert.equal(Number(line("PN-ONLY", false).list_price), 2);
  assert.equal(Number(line("PN-ONLY", false).labor_hours), 1.5);
  assert.equal(line("PN-ONLY", false).manufacturer, "Acme");
  assert.equal(line("PN-ONLY", false).vendor, "Supply");
  assert.deepEqual(names("PN-ONLY", false), []);
  assert.equal(Number(line("PN-ONLY", true).unit_cost), 2);
  assert.equal(Number(line("PN-ONLY", true).list_price), 5);
  assert.equal(line("PN-ONLY", true).manufacturer, "Assembly");
  assert.equal(line("PN-ONLY", true).vendor, "Internal");
  assert.deepEqual(names("PN-ONLY", true), ["GVOSS All Templates"]);

  assert.equal(line("PN-TRIM", false).part_number, "PN-TRIM");
  assert.equal(line("PN-TRIM", false).description, "PN-TRIM");
  assert.equal(Number(line("PN-HOURS", false).labor_hours), 0);
  assert.equal(line("PN-SPLIT", false).description, "Pending desc");
  assert.equal(Number(line("PN-SPLIT", false).unit_cost), 9);
  assert.equal(Number(line("PN-SPLIT", false).list_price), 10);

  assert.equal(line("PN-GONE", false), undefined);
  assert.equal(line("PN-NOPE", false), undefined);
  assert.equal(line("PN-WAIT", false), undefined);
  assert.equal(line("G000000", false) == null, false);
  assert.equal(line("G000000", true) == null, false);
  assert.deepEqual(names("OTHER-ASM", true), ["OTHER"]);
  assert.equal(line("OTHER-ASM", false), undefined);

  const prices = await q(
    `select p.part_number, cp.catalog_name, cp.unit_cost, cp.list_price
     from catalog_prices cp
     join parts p on p.id = cp.part_id
     where p.user_id = $1
       and not p.is_assembly
       and p.part_number in ('P000000', 'PN-SHARED', 'PN-SPLIT')
     order by p.part_number, cp.catalog_name`,
    [shop],
  );
  const price = (part, catalog) => prices.find((row) => row.part_number === part && row.catalog_name === catalog);
  assert.equal(Number(price("P000000", "PARTLIST").unit_cost), 7);
  assert.equal(Number(price("P000000", "PARTLIST").list_price), 8);
  assert.equal(Number(price("P000000", "SpecialPricing").unit_cost), 2);
  assert.equal(Number(price("PN-SHARED", "PARTLIST").unit_cost), 11);
  assert.equal(Number(price("PN-SHARED", "PARTLIST").list_price), 12);
  assert.equal(Number(price("PN-SPLIT", "PARTLIST").unit_cost), 3);
  assert.equal(Number(price("PN-SPLIT", "PARTLIST").list_price), 4);

  const gvossPrice = await q(
    `select cp.unit_cost, cp.list_price
     from catalog_prices cp
     join parts p on p.id = cp.part_id
     where p.user_id = $1 and p.part_number = 'PN-ONLY' and p.is_assembly and cp.catalog_name = 'GVOSS All Templates'`,
    [shop],
  );
  assert.equal(Number(gvossPrice[0].unit_cost), 2);
  assert.equal(Number(gvossPrice[0].list_price), 5);

  const members = await q(
    `select a.part_number as assembly, c.part_number as component, m.qty
     from assembly_members m
     join parts a on a.id = m.assembly_id
     join parts c on c.id = m.component_id
     where a.user_id = $1
       and a.part_number in ('TPL-1', 'PN-SHARED', 'PN-ONLY', 'G000000')
     order by a.part_number, c.part_number`,
    [shop],
  );
  assert.deepEqual(
    members.map((row) => `${row.assembly}:${row.component}:${Number(row.qty)}`),
    ["G000000:G000000:1", "PN-ONLY:PN-ONLY:1", "PN-SHARED:PN-SHARED:1", "TPL-1:P000001:2"],
  );

  const indexes = await q(
    `select indexname from pg_indexes
     where schemaname = 'public'
       and indexname in (
         'parts_user_number_idx',
         'parts_user_lower_material_idx',
         'parts_user_lower_assembly_idx',
         'parts_user_material_number_idx',
         'parts_user_assembly_number_idx'
       )
     order by indexname`,
  );
  assert.deepEqual(
    indexes.map((row) => row.indexname),
    [
      "parts_user_assembly_number_idx",
      "parts_user_lower_assembly_idx",
      "parts_user_lower_material_idx",
      "parts_user_material_number_idx",
    ],
  );
  const labels = await q(`select to_regclass('public.assembly_tab_labels') as name`);
  assert.equal(labels[0].name, "assembly_tab_labels");
}

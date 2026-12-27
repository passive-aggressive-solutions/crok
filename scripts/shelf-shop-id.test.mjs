/**
 * 0116 fills a blank shelf shop_id when the row's user_id is a shop id.
 * sample-owner has no employees.user_id and no user row, so 0115 left it blank.
 * A row that still does not match a shop stays blank, and a second run changes nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { stampSampleShelfShops } from "./seed-sample.mjs";
import { SHELF_NEEDS_SHOP, shelfShopId } from "../src/lib/shelf-shop.ts";

const migration115 = readFileSync(join(import.meta.dirname, "..", "migrations", "0115_shelf_shop.sql"), "utf8");
const migration116 = readFileSync(join(import.meta.dirname, "..", "migrations", "0116_shelf_shop_id.sql"), "utf8");

async function db() {
  const pg = new PGlite();
  const q = async (text, params = []) => (await pg.query(text, params)).rows;
  await pg.exec(`
    create table employees (
      id serial primary key,
      shop_id text,
      user_id text,
      active boolean not null default true
    );
    create table projects (
      id serial primary key,
      user_id text
    );
    create table shop_files (
      id serial primary key,
      user_id text not null,
      filename text not null default 'file',
      shop_id text
    );
  `);
  await q(
    `insert into employees (shop_id, user_id) values
      ('sample-owner', 'sample-chief'),
      ('sample-lexington', 'sample-lex-est')`,
  );
  await q(`insert into projects (user_id) values ('only-project')`);
  await q(
    `insert into shop_files (user_id, filename, shop_id) values
      ('sample-owner', 'one-line.pdf', null),
      ('sample-lexington', 'yard.pdf', '   '),
      ('only-project', 'feeders.pdf', null),
      ('sample-owner', 'kept.pdf', 'already'),
      ('ghost', 'orphan.pdf', null),
      ('sample-chief', 'panel.pdf', null)`,
  );
  return { pg, q };
}

async function shopOf(q, filename) {
  const rows = await q(`select shop_id from shop_files where filename = $1`, [filename]);
  return rows[0].shop_id;
}

test("0115 leaves the shop-id owner blank and 0116 stamps it", async () => {
  const { pg, q } = await db();
  await pg.exec(migration115);
  assert.equal(await shopOf(q, "one-line.pdf"), null);
  assert.equal((await shopOf(q, "panel.pdf")).trim(), "sample-owner");

  await pg.exec(migration116);
  assert.equal((await shopOf(q, "one-line.pdf")).trim(), "sample-owner");
  assert.equal((await shopOf(q, "yard.pdf")).trim(), "sample-lexington");
  assert.equal((await shopOf(q, "feeders.pdf")).trim(), "only-project");
  assert.equal(await shopOf(q, "kept.pdf"), "already");
  assert.equal(await shopOf(q, "orphan.pdf"), null);
  assert.equal((await shopOf(q, "panel.pdf")).trim(), "sample-owner");

  const left = await q(
    `select count(*)::int as n from shop_files where coalesce(btrim(shop_id), '') = ''`,
  );
  assert.equal(Number(left[0].n), 1);

  await pg.exec(migration116);
  assert.equal((await shopOf(q, "one-line.pdf")).trim(), "sample-owner");
  assert.equal(await shopOf(q, "kept.pdf"), "already");
  assert.equal(await shopOf(q, "orphan.pdf"), null);
  const again = await q(
    `select count(*)::int as n from shop_files where coalesce(btrim(shop_id), '') = ''`,
  );
  assert.equal(Number(again[0].n), 1);
});

test("0116 is a no-op when the shelf table is missing and notices the leftover count", async () => {
  const pg = new PGlite();
  await pg.exec(migration116);
  assert.match(migration116, /raise notice 'shelf shop_id still null: %', leftover/);
  assert.match(migration116, /raise notice 'shelf shop_id still null: 0'/);
});

test("sample seed stamps a blank shelf shop id and leaves other rows", async () => {
  const pg = new PGlite();
  const q = async (text, params = []) => (await pg.query(text, params)).rows;
  assert.equal(await stampSampleShelfShops(q), 0);
  await pg.exec(`
    create table shop_files (
      id serial primary key,
      user_id text not null,
      filename text not null,
      shop_id text
    );
  `);
  await q(
    `insert into shop_files (user_id, filename, shop_id) values
      ('sample-owner', 'one-line.pdf', null),
      ('sample-lexington', 'yard.pdf', ''),
      ('sample-owner', 'kept.pdf', 'already'),
      ('ghost', 'orphan.pdf', null)`,
  );
  assert.equal(await stampSampleShelfShops(q), 2);
  const rows = await q(`select filename, shop_id from shop_files order by filename`);
  const byName = Object.fromEntries(rows.map((r) => [r.filename, r.shop_id]));
  assert.equal(byName["one-line.pdf"], "sample-owner");
  assert.equal(byName["yard.pdf"], "sample-lexington");
  assert.equal(byName["kept.pdf"], "already");
  assert.equal(byName["orphan.pdf"], null);
  assert.equal(await stampSampleShelfShops(q), 0);
});

test("every shelf insert requires a shop id", () => {
  assert.equal(shelfShopId("  sample-owner  ", ""), "sample-owner");
  assert.equal(shelfShopId("", "sample-lexington"), "sample-lexington");
  assert.equal(shelfShopId(undefined, "sample-owner"), "sample-owner");
  assert.throws(() => shelfShopId("  ", ""), new RegExp(SHELF_NEEDS_SHOP));
  assert.throws(() => shelfShopId(null, null), new RegExp(SHELF_NEEDS_SHOP));

  const shelf = readFileSync(join(import.meta.dirname, "..", "src", "lib", "shelf.ts"), "utf8");
  const store = shelf.slice(shelf.indexOf("export async function storeShopFile"), shelf.indexOf("export async function listShopFilesForProject"));
  assert.ok(store.indexOf("shelfShopId") < store.indexOf("insert into shop_files"));
  assert.match(store, /shop_id/);
  const seed = readFileSync(join(import.meta.dirname, "seed-sample.mjs"), "utf8");
  assert.match(seed, /stampSampleShelfShops/);
  assert.match(seed, /set shop_id = btrim\(user_id\)/);
});

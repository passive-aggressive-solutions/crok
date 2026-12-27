import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { installFileScan } from "../file-scan.ts";
import { getModuleFile, installVolumeHost, memoryVolumeHost, putModuleFile } from "../module-volume.ts";
import { pinDrawingVolumeShop, rehomeDrawingShop, storagePrefix } from "./volume-shop.ts";

function asSql(db: { query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }> }): Sql {
  const sql = (async () => []) as unknown as Sql;
  sql.query = (<T>(text: string, params?: unknown[]) => db.query<T>(text, params ?? []).then((result) => result.rows)) as Sql["query"];
  return sql;
}

describe("drawing volume shop", () => {
  it("reads the prefix recorded on the revision, not the shop the row was moved to", async () => {
    assert.equal(storagePrefix("10000", "sample-owner"), "sample-owner");
    assert.equal(storagePrefix("10000", "  "), "10000");

    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table storage_volume (
        id serial primary key, name text not null, node text not null, pool text not null,
        dataset text not null, quota_bytes bigint not null default 0, mount_path text not null default '',
        purpose text not null default '', status text not null default 'ready', created_by text not null default ''
      );
      create table company_module_volume (
        module_id text not null, volume_id int not null unique, primary key (module_id, volume_id)
      );
      create table drawings (
        id serial primary key, shop_id text not null, drawing_number text
      );
      create table drawing_folders (
        id serial primary key, shop_id text not null, name text not null
      );
      create table drawing_revisions (
        id serial primary key, shop_id text not null, drawing_id int not null,
        volume_id int, volume_key text, volume_shop text
      );
    `);
    const sql = asSql(db);
    const host = memoryVolumeHost();
    installVolumeHost(host);
    installFileScan(async () => "clean");
    await db.exec(`
      insert into storage_volume (name, node, pool, dataset, mount_path, status, created_by)
      values ('engineering-files', 'node2', 'knox', 'knox/crok/engineering-files', '/srv', 'ready', 'ada');
      insert into company_module_volume (module_id, volume_id)
      select 'engineering', id from storage_volume;
    `);
    const put = await putModuleFile(sql, {
      moduleId: "engineering",
      shopId: "sample-owner",
      bytes: Buffer.from("AC1032ford"),
      id: "drawford1",
    });
    await db.exec(`
      insert into drawings (shop_id, drawing_number) values ('sample-owner', '1265E000000');
      insert into drawing_folders (shop_id, name) values ('sample-owner', 'Door Line');
      insert into drawing_revisions (shop_id, drawing_id, volume_id, volume_key)
      values ('sample-owner', 1, ${put.volumeId}, '${put.id}');
    `);

    const moved = await rehomeDrawingShop(sql, "sample-owner", "10000");
    assert.equal(moved, 1);
    const row = await db.query<{ shop_id: string; volume_shop: string }>(
      `select shop_id, volume_shop from drawing_revisions`,
    );
    assert.equal(row.rows[0]!.shop_id, "10000");
    assert.equal(row.rows[0]!.volume_shop, "sample-owner");
    const folder = await db.query<{ shop_id: string }>(`select shop_id from drawing_folders`);
    assert.equal(folder.rows[0]!.shop_id, "10000");

    const bytes = await getModuleFile(sql, {
      moduleId: "engineering",
      volumeId: put.volumeId,
      shopId: "10000",
      storageShopId: row.rows[0]!.volume_shop,
      callerShopId: "10000",
      id: put.id,
    });
    assert.equal(bytes.toString(), "AC1032ford");
    const at = (shop: string) => [put.dataset, shop, put.id].join("\0");
    assert.equal(host.store.has(at("sample-owner")), true);
    assert.equal(host.store.has(at("10000")), false);

    await db.exec(`update drawing_revisions set volume_shop = null, shop_id = '10000'`);
    const pinned = await pinDrawingVolumeShop(sql, "10000", "sample-owner");
    assert.equal(pinned, 1);
    const again = await db.query<{ volume_shop: string }>(`select volume_shop from drawing_revisions`);
    assert.equal(again.rows[0]!.volume_shop, "sample-owner");
    installVolumeHost(null);
    installFileScan(null);
  });
});

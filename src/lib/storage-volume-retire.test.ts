import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { volumeHolds } from "./storage-volume-retire-holds.ts";
import {
  datasetStaysWarning,
  retireRefusal,
  retireSentence,
  statusBeforeRetire,
  withoutRetired,
} from "./storage-volume-retire-core.ts";
import type { Sql } from "./db.ts";

let pg: PGlite;
const sql: Sql = {
  async query<T>(text: string, params?: unknown[]) {
    return (await pg.query<T>(text, params as unknown[])).rows as T[];
  },
} as Sql;

before(async () => {
  pg = new PGlite();
  await pg.exec(`
    create table storage_volume (
      id serial primary key,
      name text not null unique,
      node text not null,
      pool text not null,
      dataset text not null,
      status text not null
    );
    create table company_module_volume (
      module_id text not null,
      volume_id int not null unique references storage_volume(id)
    );
    create table storage_volume_job (
      id serial primary key,
      volume_id int not null references storage_volume(id),
      kind text not null,
      status text not null
    );
    create table shop_files (
      id serial primary key,
      host_id text,
      filename text not null default 'a.pdf'
    );
    create table field_files (
      id serial primary key,
      body text not null default '',
      filename text not null default 'b.pdf'
    );
    create table documents (
      id serial primary key,
      filename text not null default 'c.pdf'
    );
    insert into storage_volume (name, node, pool, dataset, status) values
      ('mrb-test-files', 'node2', 'knox', 'knox/crok/mrb-test-files', 'ready'),
      ('jobs-files', 'node2', 'knox', 'knox/crok/jobs-files', 'ready'),
      ('estimate-files', 'node2', 'knox', 'knox/crok/estimate-files', 'ready'),
      ('old-files', 'node2', 'knox', 'knox/crok/old-files', 'retired');
  `);
});

describe("retire a volume record", () => {
  it("hides retired volumes from assign pickers and the mount doctor", () => {
    const rows = [
      { id: 1, status: "ready", dataset: "knox/crok/mrb-test-files" },
      { id: 2, status: "retired", dataset: "knox/crok/old-files" },
      { id: 3, status: "adopted", dataset: "knox/crok/jobs-files" },
    ];
    assert.deepEqual(withoutRetired(rows).map((r) => r.id), [1, 3]);
    const ui = readFileSync(new URL("../components/module-storage.tsx", import.meta.url), "utf8");
    assert.match(ui, /withoutRetired\(volumes\)/);
    assert.match(ui, /withoutRetired\(vols\.data/);
    const mounts = readFileSync(new URL("./storage-volume-mounts.ts", import.meta.url), "utf8");
    const doctor = mounts.slice(mounts.indexOf("export async function readMounts"), mounts.indexOf("export async function mountsForNode"));
    const fixes = mounts.slice(mounts.indexOf("export async function mountsForNode"), mounts.indexOf("export async function saveMountReport"));
    assert.match(doctor, /status <> 'retired'/);
    assert.match(fixes, /status <> 'retired'/);
  });

  it("refuses a mapped volume and says which module", async () => {
    const id = (await pg.query<{ id: number }>(`select id from storage_volume where name = 'estimate-files'`)).rows[0].id;
    await pg.exec(`delete from company_module_volume where volume_id = ${id}`);
    await pg.query(`insert into company_module_volume (module_id, volume_id) values ('estimate', $1)`, [id]);
    const holds = await volumeHolds(sql, { id, dataset: "knox/crok/estimate-files" });
    const msg = retireRefusal(holds);
    assert.match(msg ?? "", /Mapped to Estimate/);
    assert.match(msg ?? "", /Nothing was changed/);
    await pg.exec(`delete from company_module_volume where volume_id = ${id}`);
    assert.deepEqual(await volumeHolds(sql, { id, dataset: "knox/crok/estimate-files" }), []);
  });

  it("an unmapped volume with no files can be retired", async () => {
    const id = (await pg.query<{ id: number }>(`select id from storage_volume where name = 'mrb-test-files'`)).rows[0].id;
    assert.deepEqual(await volumeHolds(sql, { id, dataset: "knox/crok/mrb-test-files" }), []);
    assert.equal(retireRefusal([]), null);
  });

  it("refuses the jobs volume while host file rows point at it", async () => {
    const id = (await pg.query<{ id: number }>(`select id from storage_volume where name = 'jobs-files'`)).rows[0].id;
    await pg.exec(`delete from shop_files; delete from field_files;`);
    await pg.exec(`insert into shop_files (host_id) values ('sf1'), ('sf2'); insert into field_files (body) values ('host:ff1');`);
    const msg = retireRefusal(await volumeHolds(sql, { id, dataset: "knox/crok/jobs-files" }));
    assert.match(msg ?? "", /2 shelf files still stored on knox\/crok\/jobs-files/);
    assert.match(msg ?? "", /1 job file still stored on knox\/crok\/jobs-files/);
    const other = (await pg.query<{ id: number }>(`select id from storage_volume where name = 'mrb-test-files'`)).rows[0].id;
    assert.deepEqual(await volumeHolds(sql, { id: other, dataset: "knox/crok/mrb-test-files" }), []);
  });

  it("counts volume_id file rows when that column exists", async () => {
    await pg.exec(`alter table documents add column if not exists volume_id int`);
    const id = (await pg.query<{ id: number }>(`select id from storage_volume where name = 'estimate-files'`)).rows[0].id;
    await pg.exec(`delete from documents`);
    await pg.query(`insert into documents (volume_id) values ($1), ($1)`, [id]);
    const msg = retireRefusal(await volumeHolds(sql, { id, dataset: "knox/crok/estimate-files" }));
    assert.match(msg ?? "", /2 expense or bid files point at this volume/);
    await pg.exec(`delete from documents`);
  });

  it("counts every volume_id column added by migration 0144", async () => {
    const migration = readFileSync(new URL("../../migrations/0144_module_file_volumes.sql", import.meta.url), "utf8");
    const tables = [...migration.matchAll(/alter table (\w+) add column if not exists volume_id\b/g)].map((m) => m[1]);
    assert.deepEqual(tables, ["documents", "attachments", "shop_files", "field_files", "vault_files", "shop_drops", "knox_drops"]);
    const holdsSrc = readFileSync(new URL("./storage-volume-retire-holds.ts", import.meta.url), "utf8");
    for (const table of tables) assert.match(holdsSrc, new RegExp(`table: "${table}"`));
    const id = (await pg.query<{ id: number }>(`select id from storage_volume where name = 'estimate-files'`)).rows[0].id;
    const phrases = [
      "1 expense or bid file point at this volume",
      "1 attachment point at this volume",
      "1 shelf file point at this volume",
      "1 job file point at this volume",
      "1 vault file point at this volume",
      "1 sandbox drop point at this volume",
      "1 sandbox drop point at this volume",
    ];
    for (const [i, table] of tables.entries()) {
      const exists = (await pg.query<{ name: string | null }>(`select to_regclass($1) as name`, [`public.${table}`])).rows[0].name;
      if (exists) await pg.exec(`alter table ${table} add column if not exists volume_id int`);
      else await pg.exec(`create table ${table} (id serial primary key, volume_id int)`);
      await pg.query(`insert into ${table} (volume_id) values ($1)`, [id]);
      const msg = retireRefusal(await volumeHolds(sql, { id, dataset: "knox/crok/estimate-files" }));
      assert.match(msg ?? "", new RegExp(phrases[i].replace(/[.]/g, "\\.")));
      await pg.query(`delete from ${table} where volume_id = $1`, [id]);
      assert.equal(retireRefusal(await volumeHolds(sql, { id, dataset: "knox/crok/estimate-files" })), null);
    }
  });

  it("refuses while a volume job is still open", async () => {
    const id = (await pg.query<{ id: number }>(`select id from storage_volume where name = 'mrb-test-files'`)).rows[0].id;
    await pg.query(`insert into storage_volume_job (volume_id, kind, status) values ($1, 'create', 'running')`, [id]);
    const msg = retireRefusal(await volumeHolds(sql, { id, dataset: "knox/crok/mrb-test-files" }));
    assert.match(msg ?? "", /1 open volume job \(create running\)/);
    await pg.exec(`delete from storage_volume_job`);
    assert.deepEqual(await volumeHolds(sql, { id, dataset: "knox/crok/mrb-test-files" }), []);
  });

  it("records the previous status and the reason, and restore reads it back", () => {
    const line = retireSentence("mrb-test-files", "knox/crok/mrb-test-files", "ready", "destroyed on the host");
    assert.match(line, /It was ready/);
    assert.match(line, /Reason: destroyed on the host/);
    assert.equal(statusBeforeRetire(line, "mrb-test-files", "knox/crok/mrb-test-files"), "ready");
    assert.equal(statusBeforeRetire(line, "other", "knox/crok/mrb-test-files"), null);
    assert.throws(() => retireSentence("mrb-test-files", "knox/crok/mrb-test-files", "ready", "  "), /Say why/);
    assert.throws(() => retireSentence("mrb-test-files", "knox/crok/mrb-test-files", "retired", "gone"), /already retired/);
    assert.match(datasetStaysWarning("knox/crok/mrb-test-files"), /not destroyed/);
    assert.match(datasetStaysWarning("knox/crok/mrb-test-files"), /infra has to remove it/);
  });

  it("does not destroy a dataset", () => {
    const src = readFileSync(new URL("./storage-volume-retire.ts", import.meta.url), "utf8")
      + readFileSync(new URL("./storage-volume-retire-holds.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /zfs destroy|destroy volume|delete from storage_volume/i);
  });
});

import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Sql } from "./db.ts";
import { insertUploadedJobFile } from "./job-file-upload.ts";
import { sha256Hex } from "./module-volume-core.ts";
import { getModuleFile, installVolumeHost, memoryVolumeHost, putModuleFile } from "./module-volume.ts";

const root = join(import.meta.dirname, "..", "..");

/**
 * A seeded starter file is stored the same way as a file the user uploaded.
 * The bytes are on the files host. field_files.body is empty and data is null.
 * The shelf row keeps host_id and sha256.
 */
describe("starter file uses the job upload path", () => {
  after(() => installVolumeHost(null));

  it("the seed copier and the upload button share one writer", () => {
    const jobs = readFileSync(join(root, "src/lib/field-jobs.ts"), "utf8");
    const seeds = readFileSync(join(root, "src/lib/industry-seeds.ts"), "utf8");
    const migration = readFileSync(join(root, "migrations/0161_job_folder_template.sql"), "utf8");
    const upload = jobs.slice(jobs.indexOf("export async function saveUploadedJobFile"), jobs.indexOf("export const addFieldFiles"));
    assert.match(upload, /storeShopFile\(/);
    assert.match(upload, /insertUploadedJobFile\(/);
    assert.match(jobs, /await saveUploadedJobFile\(/);
    const seed = jobs.slice(jobs.indexOf("placeHostFile:"), jobs.indexOf("placeHostFile:") + 900);
    assert.match(seed, /getModuleFile\(/);
    assert.match(seed, /sha256Hex\(/);
    assert.match(seed, /saveUploadedJobFile\(/);
    assert.match(seeds, /storeIndustrySeedOnVolume/);
    assert.match(seeds, /putModuleFile/);
    assert.match(seeds, /starterFileName/);
    assert.match(seeds, /starterContentType/);
    assert.match(seeds, /seedEditor\(context\.userId\)/);
    assert.doesNotMatch(migration, /add column[^;\n]*bytea/i);
    assert.match(migration, /host_id text/);
    assert.match(migration, /sha256 text/);
  });

  it("a host copy read back into the upload row has no inline bytes", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table storage_volume (
        id serial primary key, name text not null unique, node text not null, pool text not null,
        dataset text not null, quota_bytes bigint not null default 0, mount_path text not null default '',
        purpose text not null default '', status text not null default 'planned', created_by text not null default ''
      );
      create table company_module_volume (
        module_id text not null, volume_id int not null unique, primary key (module_id, volume_id)
      );
      create table field_files (
        id serial primary key, job_id int not null, folder_id int not null, filename text not null,
        body text not null default '', size int not null default 0, content_type text not null default 'text/plain',
        data bytea, created_by text not null default '', shelf_id int
      );
    `);
    const sql = (async () => []) as unknown as Sql;
    sql.query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    const q = (text: string, params?: unknown[]) => sql.query(text, params);
    installVolumeHost(memoryVolumeHost());
    await sql.query(
      `insert into storage_volume (name, node, pool, dataset, mount_path, purpose, status, created_by)
       values ('jobs', 'node2', 'knox', 'knox/crok/jobs-files', '/srv/crok/jobs', 'files', 'adopted', 'doug')`,
    );
    const vol = await sql.query<{ id: number }>(`select id from storage_volume`);
    await sql.query(`insert into company_module_volume (module_id, volume_id) values ('job', $1)`, [vol[0].id]);
    const bytes = Buffer.from("%PDF-1.4");
    const template = await putModuleFile(sql, { moduleId: "job", shopId: "harbor", bytes });
    const back = await getModuleFile(sql, {
      moduleId: "job",
      volumeId: template.volumeId,
      shopId: "harbor",
      callerShopId: "harbor",
      id: template.id,
    });
    assert.equal(sha256Hex(Buffer.from(back)), template.sha256);
    assert.equal(sha256Hex(bytes), template.sha256);
    await insertUploadedJobFile(q, {
      jobId: 1,
      folderId: 1,
      filename: "uploaded.pdf",
      size: bytes.length,
      contentType: "application/pdf",
      userId: "doug",
      shelfId: 11,
    });
    await insertUploadedJobFile(q, {
      jobId: 1,
      folderId: 1,
      filename: "one-line.pdf",
      size: back.length,
      contentType: "application/pdf",
      userId: "doug",
      shelfId: 12,
    });
    const rows = await sql.query<{ filename: string; body: string; data: Uint8Array | null; shelf_id: number; size: number }>(
      `select filename, body, data, shelf_id, size from field_files order by filename`,
    );
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.body, "");
      assert.equal(row.data, null);
      assert.equal(Number(row.size), bytes.length);
      assert.ok(Number(row.shelf_id) > 0);
    }
  });
});

/**
 * Engineering vault writes run as a role that cannot bypass row security.
 * The table owner is not that role. FORCE ROW LEVEL SECURITY applies.
 * A shop transaction sets crok.shop_id. The next transaction does not keep it.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { installFileScan } from "../file-scan.ts";
import { installVolumeHost, memoryVolumeHost } from "../module-volume.ts";
import { browseDrawings } from "./browse.ts";
import { beginDrawingImport, openDrawingImport, previewDrawingImport } from "./import-run.ts";
import { addFolder, readVaultStructure } from "./structure.ts";
import { checkInDrawing, checkoutDrawing, storeDrawing, type VaultActor } from "./store.ts";

const here = import.meta.dirname;
const migrations = path.join(here, "../../../migrations");

const admin: VaultActor = { userId: "ada", shopId: "shop-a", role: "cad_manager", isOwner: false, access: { engineering: "admin" } };
const other: VaultActor = { userId: "zed", shopId: "shop-b", role: "cad_manager", isOwner: false, access: { engineering: "admin" } };
const DWG = Buffer.from("AC1032plan");
const DEMO = { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" };

type Pg = {
  exec: (text: string) => Promise<unknown>;
  query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
};

function asSql(db: Pg): Sql {
  let chain = Promise.resolve();
  const sql = (async () => []) as unknown as Sql;
  sql.query = (<T>(text: string, params?: unknown[]) => {
    const run = chain.then(async () => (await db.query<T>(text, params ?? [])).rows);
    chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }) as Sql["query"];
  return sql;
}

/** One transaction as the non-bypass role. The shop setting is local to that transaction. */
async function scoped<T>(db: Pg, shopId: string | null, fn: (sql: Sql) => Promise<T>): Promise<T> {
  await db.exec(`begin`);
  try {
    await db.exec(`set local role crok_eng_rls`);
    if (shopId) {
      await db.query(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', 'ada', true)`, [shopId]);
    }
    const result = await fn(asSql(db));
    await db.exec(`commit`);
    return result;
  } catch (err) {
    try {
      await db.exec(`rollback`);
    } catch {
      /* The transaction was already closed. */
    }
    throw err;
  }
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) walk(file, out);
    else if (file.endsWith(".ts") && !file.endsWith(".test.ts")) out.push(file);
  }
  return out;
}

async function openDb(): Promise<Pg> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create table field_jobs (
      id serial primary key,
      shop_id text,
      user_id text not null default '',
      number text not null default '',
      name text not null default ''
    );
    create table employees (
      id serial primary key,
      shop_id text,
      user_id text,
      email text,
      name text,
      active boolean not null default true
    );
    create table job_cost_codes (id serial primary key);
    create table company_module (
      module_id text primary key,
      status text,
      installed boolean not null default false,
      ready boolean not null default false
    );
    create table storage_volume (
      id serial primary key,
      name text not null unique,
      node text not null,
      pool text not null,
      dataset text not null,
      quota_bytes bigint not null default 0,
      mount_path text not null default '',
      purpose text not null default '',
      status text not null default 'planned',
      used_bytes bigint,
      created_by text not null default ''
    );
    create table company_module_volume (
      module_id text not null,
      volume_id int not null unique,
      primary key (module_id, volume_id)
    );
  `);
  for (const name of [
    "0239_drawing_vault.sql",
    "0240_drawing_vault_upload.sql",
    "0241_drawing_vault_workflow.sql",
    "0242_drawing_preview_cache.sql",
    "0243_drawing_vault_structure.sql",
    "0244_drawing_title_maps.sql",
    "0252_vault_blocked_extensions.sql",
  ]) {
    await db.exec(readFileSync(path.join(migrations, name), "utf8"));
  }
  await db.exec(`
    insert into company_module (module_id, status, installed, ready) values ('engineering', 'live', true, true);
    insert into storage_volume (name, node, pool, dataset, quota_bytes, mount_path, status, created_by)
    values ('engineering-files', 'node2', 'knox', 'knox/crok/engineering-files', 0, '/srv/crok/engineering-files', 'ready', 'ada');
    insert into company_module_volume (module_id, volume_id)
    select 'engineering', id from storage_volume where dataset = 'knox/crok/engineering-files';
    insert into field_jobs (shop_id, user_id, number, name) values ('shop-a', 'ada', '000100-2026', 'Panel');
    insert into drawing_vault_settings (shop_id, checkout_expiry_seconds, max_bytes) values ('shop-a', 3600, 104857600);
    insert into drawing_folders (shop_id, name, created_by) values ('shop-b', 'Other shop', 'zed');
  `);
  await db.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'crok_eng_rls') then
        create role crok_eng_rls nologin nosuperuser nobypassrls;
      end if;
    end $$;
  `);
  await db.exec(`grant usage on schema public to crok_eng_rls`);
  await db.exec(`grant select, insert, update, delete on all tables in schema public to crok_eng_rls`);
  await db.exec(`grant usage, select on all sequences in schema public to crok_eng_rls`);
  return db;
}

async function tree(files: Record<string, Buffer>): Promise<{ root: string; env: Record<string, string> }> {
  const root = await mkdtemp(path.join(tmpdir(), "crok-rls-"));
  for (const [name, bytes] of Object.entries(files)) {
    const abs = path.join(root, name);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, bytes);
  }
  return { root, env: { ...DEMO, CROK_DRAWING_IMPORT_ROOTS: root } };
}

describe("engineering vault row security", () => {
  const host = memoryVolumeHost();
  installVolumeHost(host);
  installFileScan(async () => "clean");
  after(() => {
    installVolumeHost(null);
    installFileScan(null);
  });

  it("keeps every engineering handler on a shop transaction and off a bare client", () => {
    const files = walk(here);
    assert.ok(files.some((file) => file.endsWith(`${path.sep}api.ts`)));
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      assert.doesNotMatch(text, /\bgetSql\s*\(/, file);
      assert.doesNotMatch(text, /\bgetLongSql\s*\(/, file);
    }
    const api = readFileSync(path.join(here, "api.ts"), "utf8");
    const handlers = [...api.matchAll(/\.handler\(/g)].length;
    const shops = [...api.matchAll(/inShop\(actor/g)].length;
    assert.equal(shops, handlers);
    assert.match(api, /withShopScope/);
    assert.match(api, /authMiddleware/);
    for (const name of ["0239_drawing_vault.sql", "0240_drawing_vault_upload.sql", "0243_drawing_vault_structure.sql", "0244_drawing_title_maps.sql", "0259_drawing_markup_foundation.sql"]) {
      const text = readFileSync(path.join(migrations, name), "utf8");
      assert.match(text, /force row level security/i, name);
      assert.match(text, /shop_id = current_setting\('crok\.shop_id', true\)/, name);
    }
  });

  it("writes a folder, an import, and a revision only inside the shop setting", async () => {
    const db = await openDb();
    const role = await db.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `select rolsuper, rolbypassrls from pg_roles where rolname = 'crok_eng_rls'`,
    );
    assert.equal(role.rows[0]?.rolsuper, false);
    assert.equal(role.rows[0]?.rolbypassrls, false);
    const owners = await db.query<{ relname: string; owner: string; forced: boolean }>(
      `select c.relname, r.rolname as owner, c.relforcerowsecurity as forced
         from pg_class c
         join pg_roles r on r.oid = c.relowner
        where c.relname in ('drawing_folders', 'drawing_revisions')
        order by c.relname`,
    );
    assert.deepEqual(
      owners.rows.map((row) => row.relname),
      ["drawing_folders", "drawing_revisions"],
    );
    for (const row of owners.rows) {
      assert.notEqual(row.owner, "crok_eng_rls");
      assert.equal(row.forced, true);
    }

    const hidden = await scoped(db, null, async (sql) => {
      const setting = await sql.query<{ v: string | null }>(`select current_setting('crok.shop_id', true) as v`);
      const folders = await sql.query<{ n: number }>(`select count(*)::int as n from drawing_folders`);
      return { setting: setting[0]?.v ?? null, folders: Number(folders[0]?.n ?? 0) };
    });
    assert.equal(hidden.setting, null);
    assert.equal(hidden.folders, 0);

    await assert.rejects(
      scoped(db, null, (sql) => addFolder(sql, admin, { parentId: null, name: "Bare" })),
      /row-level security/,
    );
    await assert.rejects(
      scoped(db, "shop-a", (sql) => addFolder(sql, other, { parentId: null, name: "Foreign" })),
      /row-level security/,
    );
    await assert.rejects(
      scoped(db, null, (sql) => storeDrawing(sql, admin, { file: { filename: "bare.dwg", bytes: DWG } })),
      /row-level security/,
    );
    await assert.rejects(
      scoped(db, "shop-a", (sql) => storeDrawing(sql, other, { file: { filename: "other.dwg", bytes: DWG } })),
      /row-level security/,
    );

    const stillHidden = await db.query<{ n: number }>(`select count(*)::int as n from drawing_folders where shop_id = 'shop-a'`);
    assert.equal(stillHidden.rows[0]?.n, 0);

    const first = await tree({ "panel.dwg": DWG });
    try {
      const imported = await scoped(db, "shop-a", async (sql) => {
        const view = await readVaultStructure(sql, admin);
        if (!view || !("folders" in view)) throw new Error("structure did not open");
        const created = await addFolder(sql, admin, { parentId: null, name: "Jobsite" });
        if (!created || !("id" in created)) throw new Error("folder was not created");
        const opened = await openDrawingImport(
          sql,
          admin,
          { source: "folder", conflict: "skip", targetFolderId: null, path: first.root },
          first.env,
        );
        if (!opened || !("batchId" in opened)) throw new Error("import did not open");
        const preview = await previewDrawingImport(sql, admin, opened.batchId);
        if (!preview || !("counts" in preview)) throw new Error("import did not preview");
        const started = await beginDrawingImport(sql, admin, opened.batchId, "", first.env);
        if (!started || !("status" in started)) throw new Error("import did not start");
        const stored = await storeDrawing(sql, admin, {
          fieldJobId: 1,
          file: { filename: "site.dwg", bytes: Buffer.from("AC1032site") },
          drawingNumber: "SITE-1",
          title: "Site",
        });
        if (!stored || !("revisionId" in stored)) throw new Error("revision was not stored");
        const locked = await checkoutDrawing(sql, admin, stored.drawingId);
        if (!locked || !("expiresAt" in locked)) throw new Error("checkout did not land");
        const checked = await checkInDrawing(sql, admin, {
          drawingId: stored.drawingId,
          file: { filename: "site.dwg", bytes: Buffer.from("AC1032next") },
          comment: "second",
        });
        if (!checked || !("revisionId" in checked)) throw new Error("check-in did not land");
        const cached = await sql.query<{ id: string | number }>(
          `update drawing_revisions
              set preview_volume_id = 1, preview_volume_key = 'preview-cache', preview_sha256 = sha256
            where id = $1 and shop_id = 'shop-a'
            returning id`,
          [checked.revisionId],
        );
        const page = await browseDrawings(sql, admin, {});
        return {
          folders: view.folders.map((folder) => folder.name),
          folderId: created.id,
          importStatus: started.status,
          drawings: preview.counts.drawings,
          storedId: stored.drawingId,
          cached: cached.length,
          browsed: page && "rows" in page ? page.rows.length : 0,
        };
      });
      assert.ok(imported.folders.includes("Customers"));
      assert.equal(imported.importStatus, "done");
      assert.equal(imported.drawings, 1);
      assert.equal(imported.cached, 1);
      assert.equal(imported.browsed, 2);
    } finally {
      await rm(first.root, { recursive: true, force: true });
    }

    const leaked = await scoped(db, null, (sql) => sql.query<{ n: number }>(`select count(*)::int as n from drawing_revisions`));
    assert.equal(Number(leaked[0]?.n ?? 0), 0);
    const otherShop = await scoped(db, "shop-b", (sql) =>
      sql.query<{ n: number }>(`select count(*)::int as n from drawing_folders where name = 'Jobsite'`),
    );
    assert.equal(Number(otherShop[0]?.n ?? 0), 0);
    const ownShop = await scoped(db, "shop-a", (sql) =>
      sql.query<{ name: string }>(`select name from drawing_folders where name = 'Jobsite'`),
    );
    assert.equal(ownShop[0]?.name, "Jobsite");

    const before = await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions`);
    await db.query(`update drawing_number_schemes set next_seq = 1 where shop_id = 'shop-a'`);
    const clash = await tree({ "clash.dwg": Buffer.from("AC1032clash") });
    try {
      const failed = await scoped(db, "shop-a", async (sql) => {
        const opened = await openDrawingImport(
          sql,
          admin,
          { source: "folder", conflict: "skip", targetFolderId: null, path: clash.root },
          clash.env,
        );
        if (!opened || !("batchId" in opened)) throw new Error("clash import did not open");
        await previewDrawingImport(sql, admin, opened.batchId);
        const started = await beginDrawingImport(sql, admin, opened.batchId, "", clash.env);
        if (!started || !("status" in started)) throw new Error("clash import did not start");
        const rows = await sql.query<{ result: string; message: string }>(
          `select result, message from drawing_import_files where batch_id = $1`,
          [opened.batchId],
        );
        return { status: started.status, result: rows[0]?.result ?? "", message: rows[0]?.message ?? "" };
      });
      assert.equal(failed.status, "done");
      assert.equal(failed.result, "failed");
      assert.match(failed.message, /already in the vault/);
    } finally {
      await rm(clash.root, { recursive: true, force: true });
    }
    const afterClash = await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions`);
    assert.equal(afterClash.rows[0]?.n, before.rows[0]?.n);
    const numbers = await db.query<{ n: number }>(
      `select count(*)::int as n from drawings where lower(drawing_number) = 'dwg-0001'`,
    );
    assert.equal(numbers.rows[0]?.n, 1);

    const drawing = await db.query<{ id: string | number }>(`select id from drawings where drawing_number = 'SITE-1'`);
    await assert.rejects(
      scoped(db, null, (sql) =>
        sql.query(
          `insert into drawing_revisions (shop_id, drawing_id, original_filename, created_by)
           values ('shop-a', $1, 'extra.dwg', 'ada')`,
          [drawing.rows[0]!.id],
        ),
      ),
      /row-level security/,
    );
    await assert.rejects(
      scoped(db, "shop-a", (sql) =>
        sql.query(
          `insert into drawing_revisions (shop_id, drawing_id, original_filename, created_by)
           values ('shop-b', $1, 'extra.dwg', 'zed')`,
          [drawing.rows[0]!.id],
        ),
      ),
      /row-level security/,
    );
    const previewUntouched = await scoped(db, null, (sql) =>
      sql.query(
        `update drawing_revisions set preview_volume_key = 'stolen' where shop_id = 'shop-a' returning id`,
      ),
    );
    assert.equal(previewUntouched.length, 0);
    const previewCross = await scoped(db, "shop-b", (sql) =>
      sql.query(
        `update drawing_revisions set preview_volume_key = 'stolen' where preview_volume_key = 'preview-cache' returning id`,
      ),
    );
    assert.equal(previewCross.length, 0);
    const kept = await db.query<{ preview_volume_key: string | null }>(
      `select preview_volume_key from drawing_revisions where preview_volume_key = 'preview-cache'`,
    );
    assert.equal(kept.rows.length, 1);

    await db.exec(`set role crok_eng_rls`);
    try {
      const setting = await db.query<{ v: string | null }>(`select current_setting('crok.shop_id', true) as v`);
      assert.notEqual(setting.rows[0]?.v, "shop-a");
      assert.notEqual(setting.rows[0]?.v, "shop-b");
      await assert.rejects(
        db.query(`insert into drawing_folders (shop_id, name, created_by) values ('shop-a', 'Late', 'ada')`),
        /row-level security/,
      );
    } finally {
      await db.exec(`reset role`);
    }
  });

  it("forces shop row security on the title block map", async () => {
    const db = await openDb();
    const forced = await db.query<{ relname: string; forced: boolean }>(
      `select c.relname, c.relforcerowsecurity as forced
         from pg_class c
        where c.relname = 'drawing_title_maps'`,
    );
    assert.equal(forced.rows[0]?.forced, true);
    await db.query(`insert into drawing_title_maps (shop_id, enabled, mapping) values ('shop-b', false, '[]')`);
    const hidden = await scoped(db, "shop-a", (sql) => sql.query<{ n: number }>(`select count(*)::int as n from drawing_title_maps`));
    assert.equal(Number(hidden[0]?.n ?? 0), 0);
    const own = await scoped(db, "shop-b", (sql) =>
      sql.query<{ enabled: boolean | string }>(`select enabled from drawing_title_maps`),
    );
    assert.equal(own.length, 1);
    assert.equal(own[0]?.enabled === false || own[0]?.enabled === "f", true);
    await assert.rejects(
      scoped(db, "shop-a", (sql) =>
        sql.query(`insert into drawing_title_maps (shop_id, enabled, mapping) values ('shop-b', true, '')`),
      ),
      /row-level security/,
    );
  });
});

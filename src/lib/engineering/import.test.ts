import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { after, describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { STEP_UP_GRANT } from "../auth/mfa-methods-core.ts";
import type { Sql } from "../db.ts";
import { installFileScan } from "../file-scan.ts";
import { installVolumeHost, memoryVolumeHost } from "../module-volume.ts";
import { ENGINEERING_NOT_FOUND } from "./gate.ts";
import { detectImportHeaders, parseCsv, suggestImportMapping } from "./import-csv.ts";
import { listImportTree, resolveImportRoot, safeRelative } from "./import-path.ts";
import { planImport, type SourceFile } from "./import-plan.ts";
import {
  beginDrawingImport,
  cancelDrawingImport,
  openDrawingImport,
  previewDrawingImport,
  putDrawingImportChunk,
  readDrawingImport,
  saveDrawingImportSheet,
  undoDrawingImport,
} from "./import-run.ts";
import { readZipIndex, ZIP_LIMITS, ZipError } from "./import-zip.ts";
import { canImportDrawings } from "./roles.ts";
import type { VaultActor } from "./store.ts";
import { readTitleMap, saveTitleMap } from "./title-block.ts";
import { TITLE_BLOCK_UNAVAILABLE } from "./title-block-core.ts";

const migration239 = readFileSync(new URL("../../../migrations/0239_drawing_vault.sql", import.meta.url), "utf8");
const migration240 = readFileSync(new URL("../../../migrations/0240_drawing_vault_upload.sql", import.meta.url), "utf8");
const migration252 = readFileSync(new URL("../../../migrations/0252_vault_blocked_extensions.sql", import.meta.url), "utf8");
const migration241 = readFileSync(new URL("../../../migrations/0241_drawing_vault_workflow.sql", import.meta.url), "utf8");
const migration243 = readFileSync(new URL("../../../migrations/0243_drawing_vault_structure.sql", import.meta.url), "utf8");
const migration244 = readFileSync(new URL("../../../migrations/0244_drawing_title_maps.sql", import.meta.url), "utf8");
const migration270 = readFileSync(new URL("../../../migrations/0270_drawing_number_folder.sql", import.meta.url), "utf8");

const DEMO = { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" };
const LOCAL = { CROK_AUTH_MODE: "local" };

const admin: VaultActor = { userId: "ada", shopId: "shop-a", role: "cad_manager", isOwner: false, access: { engineering: "admin" } };
const editor: VaultActor = { userId: "bea", shopId: "shop-a", role: "estimator", isOwner: false, access: { engineering: "edit" } };
const itAdmin: VaultActor = { userId: "cam", shopId: "shop-a", role: "it_admin", isOwner: false, access: {} };

const VAULT_CSV = [
  "File Name,Folder Path,Revision,State,Category,Title,Part Number,Description,Created By,Checked In",
  "panel.dwg,c,C,Released,Electrical,Panel,PN-100,Third,ada,2026-03-01",
  "panel.dwg,a,A,WIP,Electrical,Panel,PN-100,First,ada,2026-01-01",
  "panel.dwg,b,B,Review,Electrical,Panel,PN-100,Second,ada,2026-02-01",
  "missing.dwg,a,D,WIP,Electrical,Gone,PN-404,Not here,ada,2026-04-01",
].join("\n");

const PDM_CSV = ["File Name,Path,Revision,Version,State,Description,Number", "widget.dwg,Line/Mechanical,1,3,WIP,Bracket,SW-10"].join("\n");

function sha(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function dwg(seed: string, size = 24): Buffer {
  const buf = Buffer.alloc(size, 0x20);
  Buffer.from(`AC1032${seed}`).copy(buf);
  return buf;
}

function source(partial: Partial<SourceFile> & Pick<SourceFile, "ordinal" | "filename" | "revision">): SourceFile {
  return {
    relativePath: partial.relativePath ?? partial.filename,
    folderPath: "",
    size: partial.size ?? 10,
    sha256: partial.sha256 ?? `hash-${partial.ordinal}`,
    version: "",
    state: "",
    title: "",
    drawingNumber: partial.drawingNumber ?? "",
    description: "",
    category: "",
    jobNumber: "",
    createdBy: "",
    checkedIn: "",
    properties: {},
    unsupported: false,
    missing: false,
    headerOk: true,
    detail: "",
    ...partial,
  };
}

function buildZip(entries: { name: string; data: Buffer; method?: 0 | 8; mode?: number }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 0;
    const name = Buffer.from(entry.name, "utf8");
    const payload = method === 8 ? deflateRawSync(entry.data) : entry.data;
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(entry.mode ? (3 << 8) | 20 : 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    if (entry.mode) central.writeUInt32LE((entry.mode * 0x10000) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    locals.push(local, payload);
    centrals.push(central);
    offset += local.length + payload.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function asSql(db: { query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }> }): Sql {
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

async function openDb(quota = 0) {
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
  await db.exec(migration239);
  await db.exec(migration240);
  await db.exec(migration252);
  await db.exec(migration241);
  await db.exec(migration243);
  await db.exec(migration244);
  await db.exec(migration270);
  await db.exec(`
    insert into company_module (module_id, status, installed, ready) values ('engineering', 'live', true, true);
    insert into storage_volume (name, node, pool, dataset, quota_bytes, mount_path, status, created_by)
    values ('engineering-files', 'node2', 'knox', 'knox/crok/engineering-files', ${quota}, '/srv/crok/engineering-files', 'ready', 'ada');
    insert into company_module_volume (module_id, volume_id)
    select 'engineering', id from storage_volume where dataset = 'knox/crok/engineering-files';
    insert into field_jobs (shop_id, user_id, number, name) values ('shop-a', 'ada', '000100-2026', 'Panel');
    insert into drawing_vault_settings (shop_id, max_bytes) values ('shop-a', 104857600);
  `);
  return { db, sql: asSql(db) };
}

async function withTree(files: Record<string, Buffer>): Promise<{ root: string; env: Record<string, string> }> {
  const root = await mkdtemp(path.join(tmpdir(), "crok-draw-"));
  for (const [name, bytes] of Object.entries(files)) {
    const abs = path.join(root, name);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, bytes);
  }
  return { root, env: { CROK_DRAWING_IMPORT_ROOTS: root } };
}

describe("drawing import headers, zip, and paths", () => {
  it("detects Vault and PDM headers and maps them", () => {
    const vault = parseCsv(VAULT_CSV);
    const pdm = parseCsv(PDM_CSV);
    assert.equal(detectImportHeaders(vault.headers), "vault");
    assert.equal(detectImportHeaders(pdm.headers), "pdm");
    assert.equal(suggestImportMapping(vault.headers)["Part Number"], "partNumber");
    assert.equal(suggestImportMapping(vault.headers)["Folder Path"], "folderPath");
    assert.equal(suggestImportMapping(pdm.headers, "pdm").Number, "partNumber");
    assert.equal(suggestImportMapping(pdm.headers, "pdm").Path, "folderPath");
    assert.equal(suggestImportMapping(pdm.headers, "pdm").Version, "version");
    assert.equal(vault.rows.length, 4);
    assert.equal(safeRelative("../secret.dwg"), null);
    assert.equal(safeRelative("/etc/passwd"), null);
  });

  it("rejects a path escape, a zip link, a zip bomb, and too many entries", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "crok-root-"));
    const outside = await mkdtemp(path.join(tmpdir(), "crok-out-"));
    try {
      await mkdir(path.join(root, "ok"));
      await writeFile(path.join(root, "ok", "panel.dwg"), dwg("ok"));
      await symlink(outside, path.join(root, "escape"));
      await assert.rejects(resolveImportRoot([root], path.resolve(root, "..")), /outside the import roots/);
      await assert.rejects(listImportTree(root), /leaves the import root/);
      const kept = await listImportTree(path.join(root, "ok"));
      assert.equal(kept.length, 1);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }

    await assert.rejects(
      async () => readZipIndex(buildZip([{ name: "../secret.dwg", data: dwg("x") }])),
      (err: unknown) => err instanceof ZipError && /not allowed/.test(err.message),
    );
    await assert.rejects(
      async () => readZipIndex(buildZip([{ name: "link.dwg", data: dwg("x"), mode: 0o120777 }])),
      (err: unknown) => err instanceof ZipError && /link/.test(err.message),
    );
    const bomb = Buffer.alloc(20_000, 0);
    await assert.rejects(
      async () => readZipIndex(buildZip([{ name: "bomb.dwg", data: bomb, method: 8 }])),
      (err: unknown) => err instanceof ZipError && /expands too far/.test(err.message),
    );
    const many = [0, 1, 2].map((n) => ({ name: `f${n}.dwg`, data: dwg(String(n)) }));
    await assert.rejects(
      async () => readZipIndex(buildZip(many), { ...ZIP_LIMITS, maxEntries: 2 }),
      (err: unknown) => err instanceof ZipError && /too many files/.test(err.message),
    );
  });

  it("orders revisions and stops before the quota in the plan", () => {
    const ordered = planImport(
      [
        source({ ordinal: 0, filename: "panel.dwg", revision: "C", drawingNumber: "PN-100" }),
        source({ ordinal: 1, filename: "panel.dwg", revision: "A", drawingNumber: "PN-100" }),
        source({ ordinal: 2, filename: "panel.dwg", revision: "B", drawingNumber: "PN-100" }),
      ],
      [],
      "skip",
      null,
    );
    assert.deepEqual(
      ordered.map((file) => file.revision),
      ["A", "B", "C"],
    );
    assert.deepEqual(
      ordered.map((file) => file.action),
      ["import", "revision", "revision"],
    );
    const dup = planImport(
      [source({ ordinal: 0, filename: "panel.dwg", revision: "A", sha256: "abc", drawingNumber: "PN-100" })],
      [{ drawingId: "1", drawingNumber: "PN-100", revision: "A", filename: "panel.dwg", sha256: "abc" }],
      "revision",
      null,
    );
    assert.equal(dup[0]!.action, "skip");
    const otherFolder = planImport(
      [source({ ordinal: 0, filename: "panel.dwg", revision: "B", sha256: "new", drawingNumber: "PN-100", folderPath: "CPUD1/Miscellaneous/_V" })],
      [{ drawingId: "1", drawingNumber: "PN-100", revision: "A", filename: "panel.dwg", sha256: "old", folderId: "door" }],
      "revision",
      null,
      { folders: [{ id: "door", parentId: null, name: "Door Line" }], targetFolderId: "door" },
    );
    assert.equal(otherFolder[0]!.action, "import");
    const sameFolder = planImport(
      [source({ ordinal: 0, filename: "panel.dwg", revision: "B", sha256: "new", drawingNumber: "PN-100" })],
      [{ drawingId: "1", drawingNumber: "PN-100", revision: "A", filename: "panel.dwg", sha256: "old", folderId: "door" }],
      "revision",
      null,
      { folders: [{ id: "door", parentId: null, name: "Door Line" }], targetFolderId: "door" },
    );
    assert.equal(sameFolder[0]!.action, "revision");
    const quota = planImport(
      [
        source({ ordinal: 0, filename: "one.dwg", revision: "", size: 40, drawingNumber: "ONE" }),
        source({ ordinal: 1, filename: "two.dwg", revision: "", size: 40, drawingNumber: "TWO" }),
      ],
      [],
      "skip",
      50,
    );
    assert.equal(quota[0]!.action, "import");
    assert.equal(quota[1]!.action, "quota");
  });
});

describe("drawing import run", () => {
  const host = memoryVolumeHost();
  installVolumeHost(host);
  installFileScan(async () => "clean");
  after(() => {
    installVolumeHost(null);
    installFileScan(null);
  });

  it("keeps import off the editor and the IT admin", () => {
    assert.equal(canImportDrawings(admin), true);
    assert.equal(canImportDrawings({ userId: "dee", role: "viewer", isOwner: true, access: {} }), true);
    assert.equal(canImportDrawings(editor), false);
    assert.equal(canImportDrawings(itAdmin), false);
  });

  it("imports revisions in order without a job, and lists a missing CSV file", async () => {
    const { db, sql } = await openDb();
    const tree = await withTree({
      "a/panel.dwg": dwg("aaa"),
      "b/panel.dwg": dwg("bbb"),
      "c/panel.dwg": dwg("ccc"),
      "a/setup.exe": Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.alloc(30)]),
    });
    try {
      await assert.rejects(openDrawingImport(sql, editor, { source: "folder", conflict: "skip", targetFolderId: null, path: tree.root }, tree.env), /cannot/);
      const opened = await openDrawingImport(sql, admin, { source: "folder", conflict: "skip", targetFolderId: null, path: tree.root }, tree.env);
      assert.ok(opened && "batchId" in opened);
      const vault = parseCsv(VAULT_CSV);
      await saveDrawingImportSheet(sql, admin, {
        batchId: opened.batchId,
        csvText: VAULT_CSV,
        mapping: suggestImportMapping(vault.headers),
        conflict: "skip",
        targetFolderId: null,
      });
      const preview = await previewDrawingImport(sql, admin, opened.batchId);
      assert.ok(preview && "counts" in preview);
      assert.equal(preview.counts.missing, 1);
      assert.equal(preview.counts.unsupported, 1);
      assert.equal(preview.counts.drawings, 3);
      assert.equal(preview.counts.revisions, 3);
      await assert.rejects(beginDrawingImport(sql, admin, opened.batchId, "", LOCAL), new Error(STEP_UP_GRANT));
      const started = await beginDrawingImport(sql, admin, opened.batchId, "", DEMO);
      assert.ok(started && "status" in started);
      assert.equal(started.status, "done");
      const revisions = await db.query<{ source_revision: string }>(
        `select source_revision from drawing_revisions order by id`,
      );
      assert.deepEqual(
        revisions.rows.map((row) => row.source_revision),
        ["A", "B", "C"],
      );
      const drawing = await db.query<{ revision_label: string; field_job_id: number | null; folder: string | null }>(
        `select d.revision_label, d.field_job_id, f.name as folder
           from drawings d
           left join drawing_folders f on f.id = d.folder_id
          order by f.name`,
      );
      assert.deepEqual(
        drawing.rows.map((row) => [row.folder, row.revision_label]),
        [
          ["a", "A"],
          ["b", "B"],
          ["c", "C"],
        ],
      );
      assert.equal(drawing.rows.every((row) => row.field_job_id == null), true);
      const folders = await db.query<{ name: string }>(`select name from drawing_folders where parent_id is null order by name`);
      assert.ok(folders.rows.some((row) => row.name === "a"));
      await assert.rejects(undoDrawingImport(sql, admin, opened.batchId, "", LOCAL), new Error(STEP_UP_GRANT));
      assert.deepEqual(await undoDrawingImport(sql, admin, opened.batchId, "", DEMO), { ok: true });
      const left = await db.query<{ n: number }>(`select count(*)::int as n from drawings where deleted_at is null`);
      assert.equal(left.rows[0]!.n, 0);
    } finally {
      await rm(tree.root, { recursive: true, force: true });
    }
  });

  it("imports any file type, and refuses a blocked or mismatched file", async () => {
    const { db, sql } = await openDb();
    const tree = await withTree({
      "docs/wiring.pdf": Buffer.from("%PDF-1.7\n%wiring"),
      "docs/Motor.step": Buffer.from("ISO-10303-21;\nHEADER;\nENDSEC;\n"),
      "docs/notes.txt": Buffer.from("notes"),
      "docs/fake.dwg": Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.alloc(30)]),
      "docs/run.bat": Buffer.from("echo hi"),
    });
    try {
      const opened = await openDrawingImport(sql, admin, { source: "folder", conflict: "skip", targetFolderId: null, path: tree.root }, tree.env);
      assert.ok(opened && "batchId" in opened);
      const preview = await previewDrawingImport(sql, admin, opened.batchId);
      assert.ok(preview && "counts" in preview);
      assert.equal(preview.counts.drawings, 3);
      assert.equal(preview.counts.unsupported, 2);
      const notes = await db.query<{ filename: string; message: string }>(
        `select filename, message from drawing_import_files where plan = 'unsupported' order by filename`,
      );
      assert.deepEqual(notes.rows.map((row) => row.filename), ["fake.dwg", "run.bat"]);
      assert.match(notes.rows[0]!.message, /program, not a \.DWG file/);
      assert.match(notes.rows[1]!.message, /\.BAT files are blocked/);
      const started = await beginDrawingImport(sql, admin, opened.batchId, "", DEMO);
      assert.ok(started && "status" in started);
      assert.equal(started.status, "done");
      const stored = await db.query<{ original_filename: string }>(`select original_filename from drawing_revisions order by original_filename`);
      assert.deepEqual(stored.rows.map((row) => row.original_filename), ["Motor.step", "notes.txt", "wiring.pdf"]);
    } finally {
      await rm(tree.root, { recursive: true, force: true });
    }
  });

  it("skips a duplicate and stops before the volume quota", async () => {
    const { db, sql } = await openDb(90);
    const same = dwg("same", 40);
    const digest = sha(same);
    await db.exec(`
      insert into drawings (shop_id, drawing_number, revision_label, created_by) values ('shop-a', 'PN-9', 'A', 'ada');
      insert into drawing_revisions (shop_id, drawing_id, sha256, size_bytes, original_filename, created_by, source_revision)
      values ('shop-a', 1, '${digest}', 40, 'same.dwg', 'ada', 'A');
    `);
    const dupTree = await withTree({ "same.dwg": same });
    try {
      const opened = await openDrawingImport(sql, admin, { source: "vault", conflict: "revision", targetFolderId: null, path: dupTree.root }, dupTree.env);
      assert.ok(opened && "batchId" in opened);
      const preview = await previewDrawingImport(sql, admin, opened.batchId);
      assert.ok(preview && "counts" in preview);
      assert.equal(preview.counts.duplicates, 1);
      const started = await beginDrawingImport(sql, admin, opened.batchId, "", DEMO);
      assert.ok(started && started.status === "done");
      const count = await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions`);
      assert.equal(count.rows[0]!.n, 1);
    } finally {
      await rm(dupTree.root, { recursive: true, force: true });
    }

    const quotaTree = await withTree({
      "one.dwg": dwg("one", 40),
      "two.dwg": dwg("two", 40),
    });
    try {
      const opened = await openDrawingImport(sql, admin, { source: "folder", conflict: "skip", targetFolderId: null, path: quotaTree.root }, quotaTree.env);
      assert.ok(opened && "batchId" in opened);
      const preview = await previewDrawingImport(sql, admin, opened.batchId);
      assert.ok(preview && "counts" in preview);
      assert.equal(preview.counts.quota, 1);
      assert.equal(preview.counts.drawings, 1);
      const started = await beginDrawingImport(sql, admin, opened.batchId, "", DEMO);
      assert.ok(started && started.status === "done");
      const rows = await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions where import_batch_id is not null`);
      assert.equal(rows.rows[0]!.n, 1);
      const view = await readDrawingImport(sql, admin, opened.batchId);
      assert.ok(view && "rows" in view);
      assert.ok(view.rows.some((row) => row.result === "quota"));
    } finally {
      await rm(quotaTree.root, { recursive: true, force: true });
    }
  });

  it("removes a committed zip and leaves the drawing", async () => {
    const { db, sql } = await openDb();
    const zip = buildZip([{ name: "panel.dwg", data: dwg("zip") }]);
    const opened = await openDrawingImport(sql, admin, { source: "zip", conflict: "skip", targetFolderId: null, totalBytes: zip.length }, DEMO);
    assert.ok(opened && "batchId" in opened);
    await putDrawingImportChunk(sql, admin, { batchId: opened.batchId, offset: 0, bytes: zip });
    const staged = await db.query<{ volume_key: string }>(`select volume_key from drawing_import_batches where id = ${opened.batchId}`);
    const zipKey = staged.rows[0]!.volume_key;
    assert.ok([...host.store.keys()].some((key) => key.endsWith(`\0${zipKey}`)));
    const preview = await previewDrawingImport(sql, admin, opened.batchId);
    assert.ok(preview && "counts" in preview);
    const started = await beginDrawingImport(sql, admin, opened.batchId, "", DEMO);
    assert.ok(started && started.status === "done");
    const after = await db.query<{ volume_key: string | null }>(`select volume_key from drawing_import_batches where id = ${opened.batchId}`);
    assert.equal(after.rows[0]!.volume_key, null);
    assert.equal([...host.store.keys()].some((key) => key.endsWith(`\0${zipKey}`)), false);
    const drawing = await db.query<{ volume_key: string }>(`select volume_key from drawing_revisions`);
    assert.ok(drawing.rows[0]?.volume_key);
    assert.ok([...host.store.keys()].some((key) => key.endsWith(`\0${drawing.rows[0]!.volume_key}`)));
  });

  it("removes a cancelled zip and does not wait on age", async () => {
    const { db, sql } = await openDb();
    const zip = buildZip([{ name: "other.dwg", data: dwg("can") }]);
    const opened = await openDrawingImport(sql, admin, { source: "zip", conflict: "skip", targetFolderId: null, totalBytes: zip.length }, DEMO);
    assert.ok(opened && "batchId" in opened);
    await putDrawingImportChunk(sql, admin, { batchId: opened.batchId, offset: 0, bytes: zip });
    const staged = await db.query<{ volume_key: string }>(`select volume_key from drawing_import_batches where id = ${opened.batchId}`);
    const zipKey = staged.rows[0]!.volume_key;
    assert.deepEqual(await cancelDrawingImport(sql, admin, opened.batchId), { ok: true });
    const after = await db.query<{ volume_key: string | null; status: string }>(
      `select volume_key, status from drawing_import_batches where id = ${opened.batchId}`,
    );
    assert.equal(after.rows[0]!.status, "canceled");
    assert.equal(after.rows[0]!.volume_key, null);
    assert.equal([...host.store.keys()].some((key) => key.endsWith(`\0${zipKey}`)), false);
  });

  it("rejects a closed module and a zip that walks out of the archive", async () => {
    const { db, sql } = await openDb();
    await db.exec(`update company_module set status = 'hidden' where module_id = 'engineering'`);
    assert.deepEqual(
      await openDrawingImport(sql, admin, { source: "zip", conflict: "skip", targetFolderId: null, totalBytes: 10 }, DEMO),
      ENGINEERING_NOT_FOUND,
    );
    await db.exec(`update company_module set status = 'live' where module_id = 'engineering'`);
    const bad = buildZip([{ name: "nested/../../panel.dwg", data: dwg("z") }]);
    const opened = await openDrawingImport(sql, admin, { source: "zip", conflict: "skip", targetFolderId: null, totalBytes: bad.length }, DEMO);
    assert.ok(opened && "batchId" in opened);
    await putDrawingImportChunk(sql, admin, { batchId: opened.batchId, offset: 0, bytes: bad });
    await assert.rejects(previewDrawingImport(sql, admin, opened.batchId), /not allowed/);
  });

  it("lets an IT admin save the tag map and keeps it off the editor", async () => {
    const { sql } = await openDb();
    const viewer: VaultActor = { userId: "dee", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "view" } };
    assert.deepEqual(await readTitleMap(sql, viewer), ENGINEERING_NOT_FOUND);
    assert.deepEqual(await readTitleMap(sql, editor), ENGINEERING_NOT_FOUND);
    const opened = await readTitleMap(sql, itAdmin);
    assert.ok(opened && "tags" in opened);
    assert.equal(opened.usingDefaults, true);
    assert.equal(opened.enabled, true);
    await assert.rejects(
      saveTitleMap(sql, editor, { enabled: false, tags: [{ tag: "TITLE", field: "title" }] }, "", DEMO),
      /cannot/,
    );
    assert.deepEqual(
      await saveTitleMap(sql, itAdmin, { enabled: false, tags: [{ tag: "TITLE", field: "title" }] }, "", DEMO),
      { ok: true },
    );
    const saved = await readTitleMap(sql, admin);
    assert.ok(saved && "tags" in saved);
    assert.equal(saved.enabled, false);
    assert.deepEqual(saved.tags, [{ tag: "TITLE", field: "title" }]);
    assert.equal(saved.usingDefaults, false);
  });

  it("fills blank CSV fields from the title block and keeps the CSV value", async () => {
    const { db, sql } = await openDb();
    const tree = await withTree({ "kept.dwg": dwg("kept"), "blank.dwg": dwg("blank") });
    let calls = 0;
    try {
      const opened = await openDrawingImport(sql, admin, { source: "folder", conflict: "skip", targetFolderId: null, path: tree.root }, tree.env);
      assert.ok(opened && "batchId" in opened);
      const table = parseCsv(TITLE_CSV);
      await saveDrawingImportSheet(sql, admin, {
        batchId: opened.batchId,
        csvText: TITLE_CSV,
        mapping: suggestImportMapping(table.headers),
        conflict: "skip",
        targetFolderId: null,
      });
      const preview = await previewDrawingImport(sql, admin, opened.batchId, {
        env: { ...DEMO, CROK_DRAWING_IMPORT_ROOTS: tree.root },
        readDxf: async () => {
          calls += 1;
          return { ok: true, dxf: blockDxf() };
        },
      });
      assert.ok(preview && "counts" in preview);
      assert.equal(calls, 2);
      assert.equal(preview.counts.drawings, 2);
      const view = await readDrawingImport(sql, admin, opened.batchId);
      assert.ok(view && "rows" in view);
      const kept = view.rows.find((row) => row.path === "kept.dwg");
      const blank = view.rows.find((row) => row.path === "blank.dwg");
      assert.ok(kept && blank);
      assert.equal(kept.drawingNumber, "PN-CSV");
      assert.equal(kept.sources.partNumber, "csv");
      assert.equal(kept.title, "Block title");
      assert.equal(kept.sources.title, "title");
      assert.equal(kept.description, "From the properties");
      assert.equal(kept.sources.description, "props");
      assert.equal(kept.revision, "B");
      assert.equal(kept.material, "Steel");
      assert.equal(kept.sources.material, "title");
      assert.equal(kept.titleNote, "");
      assert.equal(blank.drawingNumber, "PN-BLOCK");
      assert.equal(blank.sources.partNumber, "title");
      assert.equal(blank.titleNote, "");
      const started = await beginDrawingImport(sql, admin, opened.batchId, "", DEMO);
      assert.ok(started && started.status === "done");
      const drawings = await db.query<{ drawing_number: string; title: string }>(
        `select drawing_number, title from drawings order by drawing_number`,
      );
      assert.deepEqual(
        drawings.rows.map((row) => [row.drawing_number, row.title]),
        [
          ["PN-BLOCK", "Block title"],
          ["PN-CSV", "Block title"],
        ],
      );
      const props = await db.query<{ properties: string; comment: string }>(
        `select properties, comment from drawing_revisions order by id`,
      );
      for (const row of props.rows) {
        assert.equal(row.properties.includes("_sources"), false);
        assert.equal(row.properties.includes("_titleBlock"), false);
        assert.match(row.properties, /Steel/);
      }
      assert.ok(props.rows.some((row) => row.comment === "From the properties"));
    } finally {
      await rm(tree.root, { recursive: true, force: true });
    }
  });

  it("notes title block unavailable when dwg2dxf is missing and still plans the file", async () => {
    const { sql } = await openDb();
    const tree = await withTree({ "panel.dwg": dwg("panel") });
    try {
      const opened = await openDrawingImport(sql, admin, { source: "folder", conflict: "skip", targetFolderId: null, path: tree.root }, tree.env);
      assert.ok(opened && "batchId" in opened);
      const preview = await previewDrawingImport(sql, admin, opened.batchId, {
        env: { CROK_DRAWING_IMPORT_ROOTS: tree.root, CROK_DWG2DXF: "/tmp/crok-no-dwg2dxf" },
      });
      assert.ok(preview && "counts" in preview);
      assert.equal(preview.counts.drawings, 1);
      const view = await readDrawingImport(sql, admin, opened.batchId);
      assert.ok(view && "rows" in view);
      assert.equal(view.rows[0]?.titleNote, TITLE_BLOCK_UNAVAILABLE);
      assert.equal(view.rows[0]?.titleBlock, "unavailable");
      assert.equal(view.rows[0]?.drawingNumber, "");
    } finally {
      await rm(tree.root, { recursive: true, force: true });
    }
  });

  it("does not start dwg2dxf for a folder outside the import roots or when reading is off", async () => {
    const { sql } = await openDb();
    const tree = await withTree({ "panel.dwg": dwg("panel") });
    let calls = 0;
    const readDxf = async () => {
      calls += 1;
      return { ok: true as const, dxf: blockDxf() };
    };
    try {
      const opened = await openDrawingImport(sql, admin, { source: "folder", conflict: "skip", targetFolderId: null, path: tree.root }, tree.env);
      assert.ok(opened && "batchId" in opened);
      const outside = await previewDrawingImport(sql, admin, opened.batchId, {
        env: { CROK_DRAWING_IMPORT_ROOTS: "/usr" },
        readDxf,
      });
      assert.ok(outside && "counts" in outside);
      assert.equal(calls, 0);
      const view = await readDrawingImport(sql, admin, opened.batchId);
      assert.ok(view && "rows" in view);
      assert.equal(view.rows[0]?.titleNote, TITLE_BLOCK_UNAVAILABLE);

      await saveTitleMap(sql, admin, { enabled: false, tags: [{ tag: "TITLE", field: "title" }] }, "", DEMO);
      const closed = await previewDrawingImport(sql, admin, opened.batchId, {
        env: { CROK_DRAWING_IMPORT_ROOTS: tree.root },
        readDxf,
      });
      assert.ok(closed && "counts" in closed);
      assert.equal(calls, 0);
      const off = await readDrawingImport(sql, admin, opened.batchId);
      assert.ok(off && "rows" in off);
      assert.equal(off.rows[0]?.titleBlock, "off");
      assert.equal(off.rows[0]?.titleNote, "");
    } finally {
      await rm(tree.root, { recursive: true, force: true });
    }
  });
});

function blockDxf(): string {
  return [
    "0", "SECTION", "2", "HEADER",
    "9", "$CUSTOMPROPERTYTAG", "1", "DESCRIPTION",
    "9", "$CUSTOMPROPERTY", "1", "From the properties",
    "9", "$CUSTOMPROPERTYTAG", "1", "TITLE",
    "9", "$CUSTOMPROPERTY", "1", "Prop title",
    "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES",
    "0", "INSERT", "2", "TITLEBLOCK",
    "0", "ATTRIB", "2", "DWG_NO", "1", "PN-BLOCK",
    "0", "ATTRIB", "2", "TITLE", "1", "Block title",
    "0", "ATTRIB", "2", "REV", "1", "B",
    "0", "ATTRIB", "2", "MATERIAL", "1", "Steel",
    "0", "SEQEND",
    "0", "ENDSEC",
    "0", "EOF",
    "",
  ].join("\n");
}

const TITLE_CSV = ["File Name,Folder Path,Revision,Title,Part Number,Description", "kept.dwg,,,,PN-CSV,", "blank.dwg,,,,,"].join("\n");


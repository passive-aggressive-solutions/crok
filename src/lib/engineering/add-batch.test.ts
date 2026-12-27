import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { STEP_UP_GRANT } from "../auth/mfa-methods-core.ts";
import type { Sql } from "../db.ts";
import { installFileScan } from "../file-scan.ts";
import { installVolumeHost, memoryVolumeHost } from "../module-volume.ts";
import {
  ADD_BATCH_BYTE_CAP,
  ADD_BATCH_FILE_CAP,
  drawingAddNeedsStepUp,
  drawingAddRelative,
  drawingNumberFromName,
  drawingTitleFromName,
  planDrawingAdd,
  uploadDestinationLabel,
  type AddIncoming,
} from "./add-batch-core.ts";
import { openDrawingAdd, putDrawingAddChunk } from "./add-batch.ts";
import { DEFAULT_BLOCKED_EXTENSIONS } from "./file-type.ts";
import { DrawingForbidden, ENGINEERING_NOT_FOUND } from "./gate.ts";
import { IMPORT_FILE_CAP, safeRelative } from "./import-path.ts";
import { ZIP_LIMITS } from "./import-zip.ts";
import { addFolder } from "./structure.ts";
import type { VaultActor } from "./store.ts";

const migration239 = readFileSync(new URL("../../../migrations/0239_drawing_vault.sql", import.meta.url), "utf8");
const migration240 = readFileSync(new URL("../../../migrations/0240_drawing_vault_upload.sql", import.meta.url), "utf8");
const migration252 = readFileSync(new URL("../../../migrations/0252_vault_blocked_extensions.sql", import.meta.url), "utf8");
const migration241 = readFileSync(new URL("../../../migrations/0241_drawing_vault_workflow.sql", import.meta.url), "utf8");
const migration243 = readFileSync(new URL("../../../migrations/0243_drawing_vault_structure.sql", import.meta.url), "utf8");

const DWG = Buffer.from("AC1032plan");
const PDF = Buffer.from("%PDF-1.4\n%plot");
const DXF = Buffer.from("0\nSECTION\n2\nHEADER\n");
const LOCAL = { CROK_AUTH_MODE: "local" };
const DEMO = { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" };

const ada: VaultActor = { userId: "ada", shopId: "shop-a", role: "cad_manager", isOwner: false, access: { engineering: "edit" } };
const viewer: VaultActor = { userId: "cam", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "view" } };
const none: VaultActor = { userId: "cam", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "none" } };

function asSql(db: { query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }> }): Sql {
  const sql = (async () => []) as unknown as Sql;
  sql.query = (async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params ?? [])).rows) as Sql["query"];
  return sql;
}

async function openDb() {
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
      created_by text not null default ''
    );
    create table company_module_volume (
      module_id text not null,
      volume_id int not null unique,
      primary key (module_id, volume_id)
    );
    create table shop_mfa_step (
      id text primary key,
      user_id text not null,
      action text not null,
      scope text not null default '',
      method text not null,
      challenge_id text not null default '',
      expires_at timestamptz not null,
      used_at timestamptz,
      created_at timestamptz not null default now()
    );
    create table shop_mfa_hold (
      user_id text not null,
      action text not null,
      scope text not null default '',
      expires_at timestamptz not null,
      primary key (user_id, action, scope)
    );
  `);
  await db.exec(migration239);
  await db.exec(migration240);
  await db.exec(migration252);
  await db.exec(migration241);
  await db.exec(migration243);
  await db.exec(`
    insert into company_module (module_id, status, installed, ready) values ('engineering', 'live', true, true);
    insert into storage_volume (name, node, pool, dataset, mount_path, status, created_by)
    values ('engineering-files', 'node2', 'knox', 'knox/crok/engineering-files', '/srv/crok/engineering-files', 'ready', 'ada');
    insert into company_module_volume (module_id, volume_id)
    select 'engineering', id from storage_volume where dataset = 'knox/crok/engineering-files';
    insert into drawing_vault_settings (shop_id, checkout_expiry_seconds, max_bytes) values ('shop-a', 3600, 104857600);
    insert into field_jobs (shop_id, user_id, number, name) values ('shop-a', 'ada', '000100-2026', 'Panel');
  `);
  return { db, sql: asSql(db) };
}

function file(key: string, relativePath: string, size = DWG.length): AddIncoming {
  return { key, filename: relativePath.split("/").pop() ?? relativePath, relativePath, size };
}

describe("drawing add plan", () => {
  it("derives the number and title, pairs a plot, and keeps a lone PDF", () => {
    assert.equal(drawingNumberFromName("E-101_Floor-Plan.dwg"), "E-101_Floor-Plan");
    assert.equal(drawingTitleFromName("E-101_Floor-Plan.dwg"), "E 101 Floor Plan");
    assert.equal(ADD_BATCH_FILE_CAP, IMPORT_FILE_CAP);
    assert.equal(ADD_BATCH_BYTE_CAP, ZIP_LIMITS.maxUncompressed);
    for (const path of ["E-101.dwg", "Panels/Details/E-101.dwg", "../secret.dwg", "/abs.dwg", ""]) {
      assert.equal(drawingAddRelative(path), safeRelative(path));
    }
    assert.equal(drawingAddNeedsStepUp({ fileCount: 1, folderPick: false }), false);
    assert.equal(drawingAddNeedsStepUp({ fileCount: 2, folderPick: false }), true);
    assert.equal(drawingAddNeedsStepUp({ fileCount: 1, folderPick: true }), true);
    const planned = planDrawingAdd({
      files: [
        file("a", "Panels/E-101.dwg"),
        file("b", "Panels/E-101.pdf", PDF.length),
        file("c", "Panels/Notes.pdf", PDF.length),
        file("d", "Panels/spec.txt", 4),
        file("e", "Panels/E-101.dxf", DXF.length),
        file("f", "Panels/setup.exe", 4),
        file("g", "Panels/Motor.step", 4),
      ],
      folderPick: true,
      preserveFolders: true,
      conflict: "skip",
      maxBytes: 1000,
      existing: [],
      folders: [],
      targetFolderId: null,
      blocked: DEFAULT_BLOCKED_EXTENSIONS,
    });
    assert.ok(!("error" in planned));
    if ("error" in planned) return;
    const byName = new Map(planned.rows.map((row) => [row.filename, row]));
    assert.equal(byName.get("E-101.dwg")?.status, "add");
    assert.equal(byName.get("E-101.dwg")?.plotFilename, "E-101.pdf");
    assert.equal(byName.get("E-101.dwg")?.folderPath, "Panels");
    assert.equal(
      uploadDestinationLabel("Vault / Customers / Ford / Door Line", ["CPUD1/Miscellaneous/_V/E-101.dwg"]),
      "Vault / Customers / Ford / Door Line / CPUD1",
    );
    assert.equal(byName.get("E-101.dwg")?.number, "E-101");
    assert.equal(byName.get("E-101.dwg")?.title, "E 101");
    assert.equal(byName.has("E-101.pdf"), false);
    assert.equal(byName.get("Notes.pdf")?.status, "add");
    assert.equal(byName.get("spec.txt")?.status, "add");
    assert.equal(byName.get("Motor.step")?.status, "add");
    assert.equal(byName.get("setup.exe")?.status, "unsupported");
    assert.match(byName.get("setup.exe")?.message ?? "", /blocked in CROK Vault settings/);
    assert.equal(byName.get("E-101.dxf")?.status, "add");
    assert.equal(byName.get("E-101.dxf")?.duplicate, false);
    // Same stem, other extension: its own file. Drawing numbers are unique per shop, so it takes its full name.
    assert.equal(byName.get("E-101.dxf")?.number, "E-101.dxf");
    assert.equal(planned.needsStepUp, true);
  });

  it("skips a number already in the folder, and can add it as a revision", () => {
    const files = [file("a", "E-100.dwg")];
    const existing = [{ id: "9", number: "E-100", folderId: "4" }];
    const skipped = planDrawingAdd({
      files,
      folderPick: false,
      preserveFolders: true,
      conflict: "skip",
      maxBytes: 1000,
      existing,
      folders: [{ id: "4", parentId: null, name: "Jobsite" }],
      targetFolderId: "4",
    });
    assert.ok(!("error" in skipped));
    if ("error" in skipped) return;
    assert.equal(skipped.rows[0]?.status, "skip");
    assert.equal(skipped.rows[0]?.message, "Already in this folder.");
    assert.equal(skipped.needsStepUp, false);
    const revised = planDrawingAdd({
      files,
      folderPick: false,
      preserveFolders: true,
      conflict: "revision",
      maxBytes: 1000,
      existing,
      folders: [{ id: "4", parentId: null, name: "Jobsite" }],
      targetFolderId: "4",
    });
    assert.ok(!("error" in revised));
    if ("error" in revised) return;
    assert.equal(revised.rows[0]?.status, "revision");
    assert.equal(revised.rows[0]?.existingId, "9");
    const elsewhere = planDrawingAdd({
      files: [file("a", "CPUD1/Miscellaneous/_V/E-100.dwg")],
      folderPick: true,
      preserveFolders: true,
      conflict: "revision",
      maxBytes: 1000,
      existing,
      folders: [
        { id: "4", parentId: null, name: "Door Line" },
      ],
      targetFolderId: "4",
    });
    assert.ok(!("error" in elsewhere));
    if ("error" in elsewhere) return;
    assert.equal(elsewhere.rows[0]?.status, "add");
    assert.equal(elsewhere.rows[0]?.folderPath, "CPUD1/Miscellaneous/_V");
    assert.equal(elsewhere.rows[0]?.existingId, "");
    const many = Array.from({ length: ADD_BATCH_FILE_CAP + 1 }, (_, index) => file(String(index), `F-${index}.dwg`));
    const capped = planDrawingAdd({
      files: many,
      folderPick: true,
      preserveFolders: true,
      conflict: "skip",
      maxBytes: 1000,
      existing: [],
      folders: [],
      targetFolderId: null,
    });
    assert.ok("error" in capped);
    if ("error" in capped) assert.match(capped.error, /too many files/);
  });

  it("wires the add dialog for multi-select, folder select, and step-up", () => {
    const add = readFileSync(new URL("../../components/drawing-add.tsx", import.meta.url), "utf8");
    const desk = readFileSync(new URL("../../components/engineering-desk.tsx", import.meta.url), "utf8");
    assert.match(add, /Adding to:/);
    assert.match(add, /Select files/);
    assert.match(add, /Select folder/);
    assert.match(add, /webkitdirectory/);
    assert.match(add, /multiple/);
    assert.match(add, /Keep folder structure/);
    assert.match(add, /Skip duplicates/);
    assert.match(add, /Add as a new revision/);
    assert.match(add, /data-testid="drawing-add-queue"/);
    assert.match(add, /data-testid="drawing-add-files"/);
    assert.match(add, /data-testid="drawing-add-folder"/);
    assert.match(add, /action="drawing.import"/);
    assert.match(add, /overflow-y-auto/);
    assert.equal(add.includes(">Job<"), false);
    assert.equal(add.includes("fieldJobId"), false);
    assert.match(desk, /<DrawingAdd/);
    assert.equal(desk.includes('value="">Vault</option>'), false);
    assert.match(readFileSync(new URL("./api.ts", import.meta.url), "utf8"), /openDrawingAddFile[\s\S]*authMiddleware/);
    assert.match(readFileSync(new URL("./api.ts", import.meta.url), "utf8"), /putDrawingAddChunkFile[\s\S]*authMiddleware/);
  });
});

describe("drawing add batch", () => {
  const host = memoryVolumeHost();
  installVolumeHost(host);
  installFileScan(async () => "clean");
  after(() => {
    installVolumeHost(null);
    installFileScan(null);
  });

  it("stores a folder, pairs the PDF, and skips a duplicate number", async () => {
    const { db, sql } = await openDb();
    const root = await addFolder(sql, ada, { parentId: null, name: "Jobsite" });
    assert.ok(root && "id" in root);
    const panels = await addFolder(sql, ada, { parentId: root.id, name: "Panels" });
    assert.ok(panels && "id" in panels);
    await db.query(
      `insert into drawings (shop_id, folder_id, drawing_number, title, created_by)
       values ('shop-a', $1, 'E-100', 'Old panel', 'ada')`,
      [panels.id],
    );
    const opened = await openDrawingAdd(sql, ada, {
      folderId: root.id,
      folderPick: true,
      preserveFolders: true,
      conflict: "skip",
      comment: "from the field",
      files: [
        file("dwg", "Panels/E-101.dwg"),
        file("pdf", "Panels/E-101.pdf", PDF.length),
        file("note", "Panels/Notes.pdf", PDF.length),
        file("dup", "Panels/E-100.dwg"),
        file("bad", "Panels/setup.exe", 4),
        file("deep", "Panels/Details/E-102.dwg"),
      ],
    });
    assert.ok(opened && "batchId" in opened);
    if (!opened || !("batchId" in opened)) return;
    assert.equal(opened.needsStepUp, true);
    const dup = opened.rows.find((row) => row.filename === "E-100.dwg");
    assert.equal(dup?.status, "skip");
    assert.equal(dup?.message, "Already in this folder.");
    const paired = opened.rows.find((row) => row.filename === "E-101.dwg");
    assert.equal(paired?.plotFilename, "E-101.pdf");
    assert.equal(opened.rows.find((row) => row.filename === "setup.exe")?.status, "unsupported");
    assert.match(opened.rows.find((row) => row.filename === "setup.exe")?.message ?? "", /blocked in CROK Vault settings/);
    for (const row of opened.rows) {
      if (row.status !== "add" && row.status !== "revision") continue;
      const bytes = row.filename.endsWith(".pdf") ? PDF : DWG;
      const filePart = await putDrawingAddChunk(sql, ada, {
        batchId: opened.batchId,
        key: row.key,
        grantId: "",
        part: "file",
        offset: 0,
        bytes,
      }, DEMO);
      assert.ok(filePart && "done" in filePart);
      if (!filePart || !("done" in filePart)) continue;
      if (row.plotFilename) {
        assert.equal(filePart.done, false);
        const plotPart = await putDrawingAddChunk(sql, ada, {
          batchId: opened.batchId,
          key: row.key,
          grantId: "",
          part: "plot",
          offset: 0,
          bytes: PDF,
        }, DEMO);
        assert.ok(plotPart && "result" in plotPart && plotPart.result === "added");
      } else {
        assert.equal(filePart.result, "added");
      }
    }
    const drawings = await db.query<{ number: string; folder: string | null; comment: string; plot: string | null }>(
      `select d.drawing_number as number, f.name as folder, r.comment, r.plot_volume_key as plot
         from drawings d
         left join drawing_folders f on f.id = d.folder_id
         join drawing_revisions r on r.drawing_id = d.id
        where d.drawing_number in ('E-101', 'E-102', 'Notes', 'E-100')
        order by d.drawing_number`,
    );
    assert.deepEqual(
      drawings.rows.map((row) => row.number),
      ["E-101", "E-102", "Notes"],
    );
    const keys = await db.query<{ volume_key: string; plot_volume_key: string | null }>(
      `select r.volume_key, r.plot_volume_key from drawing_revisions r
         join drawings d on d.id = r.drawing_id
        where d.drawing_number in ('E-101', 'E-102', 'Notes')`,
    );
    const where = { dataset: "knox/crok/engineering-files", shopId: "shop-a" };
    const wanted = keys.rows.flatMap((row) => [row.volume_key, ...(row.plot_volume_key ? [row.plot_volume_key] : [])]);
    assert.equal(wanted.length, 4);
    for (const id of wanted) {
      assert.equal(host.sidecarOf(where, id), undefined, `added file ${id} has no expiry`);
      host.plantSidecar(where, id, "1700000000");
    }
    host.sweep(Math.floor(Date.now() / 1000) + 2 * 24 * 3600, new Set(wanted));
    for (const id of wanted) {
      assert.ok([...host.store.keys()].some((key) => key.endsWith(`\0${id}`)), `added file ${id} outlives a sweep`);
    }
    const panel = drawings.rows.find((row) => row.number === "E-101");
    assert.equal(panel?.folder, "Panels");
    assert.equal(panel?.comment, "from the field");
    assert.ok(panel?.plot);
    assert.equal(drawings.rows.find((row) => row.number === "E-102")?.folder, "Details");
    const parents = await db.query<{ name: string; parent: string | null }>(
      `select f.name, p.name as parent
         from drawing_folders f
         left join drawing_folders p on p.id = f.parent_id
        where f.name in ('Panels', 'Details')
        order by f.name`,
    );
    assert.equal(parents.rows.find((row) => row.name === "Panels")?.parent, "Jobsite");
    assert.equal(parents.rows.find((row) => row.name === "Details")?.parent, "Panels");
    const skipped = await db.query<{ n: number }>(
      `select count(*)::int as n from drawings where drawing_number = 'E-100'`,
    );
    assert.equal(skipped.rows[0]?.n, 1);
  });

  it("adds a duplicate as a new revision when that choice is on", async () => {
    const { db, sql } = await openDb();
    const first = await openDrawingAdd(sql, ada, {
      folderPick: false,
      preserveFolders: true,
      conflict: "skip",
      files: [file("a", "E-100.dwg")],
    });
    assert.ok(first && "batchId" in first);
    if (!first || !("batchId" in first)) return;
    await putDrawingAddChunk(sql, ada, { batchId: first.batchId, key: "a", grantId: "", part: "file", offset: 0, bytes: DWG }, DEMO);
    const again = await openDrawingAdd(sql, ada, {
      folderPick: false,
      preserveFolders: true,
      conflict: "revision",
      comment: "second pass",
      files: [file("b", "E-100.dwg")],
    });
    assert.ok(again && "rows" in again);
    if (!again || !("rows" in again)) return;
    assert.equal(again.rows[0]?.status, "revision");
    const stored = await putDrawingAddChunk(sql, ada, {
      batchId: again.batchId,
      key: "b",
      grantId: "",
      part: "file",
      offset: 0,
      bytes: DWG,
    }, DEMO);
    assert.ok(stored && "result" in stored && stored.result === "revision");
    const revisions = await db.query<{ filename: string }>(
      `select original_filename as filename from drawing_revisions order by id`,
    );
    assert.deepEqual(
      revisions.rows.map((row) => row.filename),
      ["E-100.dwg", "E-100.dwg"],
    );
    const drawings = await db.query<{ n: number }>(`select count(*)::int as n from drawings where drawing_number = 'E-100'`);
    assert.equal(drawings.rows[0]?.n, 1);
    const dxf = await openDrawingAdd(sql, ada, {
      folderPick: false,
      preserveFolders: true,
      conflict: "revision",
      files: [file("c", "E-100.dxf", DXF.length)],
    });
    assert.ok(dxf && "rows" in dxf);
    if (dxf && "rows" in dxf) assert.equal(dxf.rows[0]?.status, "add");
  });

  it("requires step-up for a folder or more than one file, and not for one file", async () => {
    const { db, sql } = await openDb();
    const single = await openDrawingAdd(sql, ada, {
      folderPick: false,
      preserveFolders: true,
      conflict: "skip",
      files: [file("one", "Solo.dwg")],
    });
    assert.ok(single && "needsStepUp" in single && single.needsStepUp === false);
    if (!single || !("batchId" in single)) return;
    const alone = await putDrawingAddChunk(sql, ada, {
      batchId: single.batchId,
      key: "one",
      grantId: "",
      part: "file",
      offset: 0,
      bytes: DWG,
    }, LOCAL);
    assert.ok(alone && "result" in alone && alone.result === "added");

    const folder = await openDrawingAdd(sql, ada, {
      folderPick: true,
      preserveFolders: true,
      conflict: "skip",
      files: [file("only", "Box/Only.dwg")],
    });
    assert.ok(folder && "needsStepUp" in folder && folder.needsStepUp === true);
    if (!folder || !("batchId" in folder)) return;
    await assert.rejects(
      putDrawingAddChunk(sql, ada, { batchId: folder.batchId, key: "only", grantId: "", part: "file", offset: 0, bytes: DWG }, LOCAL),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
    );
    const untouched = await db.query<{ n: number }>(`select count(*)::int as n from drawings where drawing_number = 'Only'`);
    assert.equal(untouched.rows[0]?.n, 0);

    const batch = await openDrawingAdd(sql, ada, {
      folderPick: false,
      preserveFolders: false,
      conflict: "skip",
      files: [file("left", "Left.dwg"), file("right", "Right.dwg")],
    });
    assert.ok(batch && "needsStepUp" in batch && batch.needsStepUp === true);
    if (!batch || !("batchId" in batch)) return;
    await assert.rejects(
      putDrawingAddChunk(sql, ada, { batchId: batch.batchId, key: "left", grantId: "", part: "file", offset: 0, bytes: DWG }, LOCAL),
      (err: unknown) => err instanceof Error && err.message === STEP_UP_GRANT,
    );
    await db.query(
      `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
       values ('grant-add', 'ada', 'drawing.import', $1, 'passkey', now() + interval '10 minutes')`,
      [batch.batchId],
    );
    const left = await putDrawingAddChunk(sql, ada, {
      batchId: batch.batchId,
      key: "left",
      grantId: "grant-add",
      part: "file",
      offset: 0,
      bytes: DWG,
    }, LOCAL);
    assert.ok(left && "result" in left && left.result === "added");
    const right = await putDrawingAddChunk(sql, ada, {
      batchId: batch.batchId,
      key: "right",
      grantId: "",
      part: "file",
      offset: 0,
      bytes: DWG,
    }, LOCAL);
    assert.ok(right && "result" in right && right.result === "added");
    const spent = await db.query<{ used_at: string | null }>(`select used_at from shop_mfa_step where id = 'grant-add'`);
    assert.ok(spent.rows[0]?.used_at);
    assert.deepEqual(await viewerOpen(sql), "forbidden");
    assert.deepEqual(await openDrawingAdd(sql, none, { folderPick: false, preserveFolders: true, conflict: "skip", files: [file("z", "Z.dwg")] }), ENGINEERING_NOT_FOUND);
    await db.exec(`update company_module set status = 'hidden' where module_id = 'engineering'`);
    assert.deepEqual(
      await openDrawingAdd(sql, ada, { folderPick: false, preserveFolders: true, conflict: "skip", files: [file("z", "Z.dwg")] }),
      ENGINEERING_NOT_FOUND,
    );
  });
});

async function viewerOpen(sql: Sql) {
  try {
    await openDrawingAdd(sql, viewer, { folderPick: false, preserveFolders: true, conflict: "skip", files: [file("v", "V.dwg")] });
    return "opened";
  } catch (err) {
    if (err instanceof DrawingForbidden) return "forbidden";
    throw err;
  }
}

describe("drawing add file picker", () => {
  it("reads a multi-file pick and a folder pick in the browser", async (t) => {
    const chrome = [process.env.CHROME_PATH, "/opt/google/chrome/chrome", "/usr/bin/google-chrome"].find((path) => path && existsSync(path));
    if (!chrome) {
      t.skip("system Chrome is not installed");
      return;
    }
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });
    try {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html>
        <input id="files" type="file" multiple />
        <input id="folder" type="file" multiple webkitdirectory />
        <pre id="out"></pre>
        <script>
          function describe(input) {
            return [...input.files].map((file) => ({
              name: file.name,
              path: file.webkitRelativePath || file.name,
            }));
          }
          document.getElementById("files").addEventListener("change", (event) => {
            document.getElementById("out").textContent = JSON.stringify({ kind: "files", files: describe(event.target) });
          });
          document.getElementById("folder").addEventListener("change", (event) => {
            document.getElementById("out").textContent = JSON.stringify({ kind: "folder", files: describe(event.target) });
          });
        </script>`);
      await page.locator("#files").setInputFiles([
        { name: "E-101.dwg", mimeType: "application/octet-stream", buffer: DWG },
        { name: "E-101.pdf", mimeType: "application/pdf", buffer: PDF },
        { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("nope") },
      ]);
      const multi = JSON.parse(await page.locator("#out").innerText()) as { files: { name: string; path: string }[] };
      assert.deepEqual(multi.files.map((item) => item.name), ["E-101.dwg", "E-101.pdf", "notes.txt"]);
      const multiPlan = planDrawingAdd({
        files: multi.files.map((item, index) => file(`m${index}`, item.path, item.name.endsWith(".txt") ? 4 : item.name.endsWith(".pdf") ? PDF.length : DWG.length)),
        folderPick: false,
        preserveFolders: true,
        conflict: "skip",
        maxBytes: 1000,
        existing: [],
        folders: [],
        targetFolderId: null,
      });
      assert.ok(!("error" in multiPlan));
      if ("error" in multiPlan) return;
      assert.equal(multiPlan.rows.find((row) => row.filename === "E-101.dwg")?.plotFilename, "E-101.pdf");
      assert.equal(multiPlan.rows.find((row) => row.filename === "notes.txt")?.status, "add");
      assert.equal(multiPlan.needsStepUp, true);

      const dir = mkdtempSync(join(tmpdir(), "crok-add-"));
      mkdirSync(join(dir, "Panels", "Details"), { recursive: true });
      writeFileSync(join(dir, "Panels", "E-200.dwg"), DWG);
      writeFileSync(join(dir, "Panels", "Details", "E-201.dwg"), DWG);
      try {
        await page.locator("#folder").setInputFiles(dir);
        const folder = JSON.parse(await page.locator("#out").innerText()) as { kind: string; files: { name: string; path: string }[] };
        assert.equal(folder.kind, "folder");
        assert.equal(folder.files.length, 2);
        assert.ok(folder.files.some((item) => item.path.includes("/")));
        const folderPlan = planDrawingAdd({
          files: folder.files.map((item, index) => file(`d${index}`, item.path)),
          folderPick: true,
          preserveFolders: true,
          conflict: "skip",
          maxBytes: 1000,
          existing: [{ id: "1", number: "E-200", folderId: "panels" }],
          folders: [{ id: "panels", parentId: null, name: "Panels" }],
          targetFolderId: null,
        });
        assert.ok(!("error" in folderPlan));
        if ("error" in folderPlan) return;
        assert.equal(folderPlan.needsStepUp, true);
        assert.equal(folderPlan.rows.find((row) => row.number === "E-200")?.status, "add");
        assert.ok(folderPlan.rows.some((row) => row.folderPath.length > 0));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    } finally {
      await browser.close();
    }
  });
});

/**
 * Vault follow-up: Empty trash removes what is in Trash, same-stem files with other
 * extensions are two files, denial and refusal rows survive a rolled-back request,
 * and a person without Engineering access gets the same screen gate as other screens.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { STEP_UP_GRANT } from "../auth/mfa-methods-core.ts";
import type { Sql } from "../db.ts";
import { fileCaps } from "../file-module.ts";
import { MODULE_OFF } from "../module-grant-core.ts";
import { canOpenScreen, emptyGrants, screenByNo } from "../screens.ts";
import { planDrawingAdd } from "./add-batch-core.ts";
import { withDenialAudit } from "./denial-audit.ts";
import { emptyTrashNote } from "./folder-trash.ts";
import { DrawingForbidden, ENGINEERING_NOT_FOUND } from "./gate.ts";
import { planImport, type SourceFile } from "./import-plan.ts";
import { drawingDeskControls, engineeringLevel } from "./roles.ts";
import { listDrawings, storeDrawing, type VaultActor } from "./store.ts";
import { commitVaultPurge, emptyVaultTrash, softDeleteDrawing } from "./workflow.ts";

const mig = (name: string) => readFileSync(new URL(`../../../migrations/${name}`, import.meta.url), "utf8");

const DEMO = { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" };
const LOCAL = { CROK_AUTH_MODE: "local" };
const SHA = "b".repeat(64);

const cad: VaultActor = { userId: "ada", shopId: "shop-a", role: "cad_manager", isOwner: false, access: { engineering: "admin" } };
const editor: VaultActor = { userId: "bea", shopId: "shop-a", role: "estimator", isOwner: false, access: { engineering: "edit" } };
const viewer: VaultActor = { userId: "fay", shopId: "shop-a", role: "project_manager", isOwner: false, access: { engineering: "view" } };
const nobody: VaultActor = { userId: "gil", shopId: "shop-a", role: "employee", isOwner: false, access: { engineering: "none" } };

type Db = { query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>; exec: (text: string) => Promise<unknown> };

function asSql(db: Pick<Db, "query">): Sql {
  const sql = (async () => []) as unknown as Sql;
  sql.query = (async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params ?? [])).rows) as Sql["query"];
  return sql;
}

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create table field_jobs (id serial primary key, shop_id text, user_id text not null default '', number text not null default '', name text not null default '');
    create table job_cost_codes (id serial primary key);
    create table company_module (module_id text primary key, status text, installed boolean not null default false, ready boolean not null default false);
  `);
  for (const name of [
    "0239_drawing_vault.sql",
    "0240_drawing_vault_upload.sql",
    "0241_drawing_vault_workflow.sql",
    "0242_drawing_preview_cache.sql",
    "0243_drawing_vault_structure.sql",
    "0252_vault_blocked_extensions.sql",
  ]) {
    await db.exec(mig(name).replace(/^set local .*$/gm, ""));
  }
  await db.exec(`insert into company_module (module_id, status) values ('engineering', 'live');`);
  return { db, sql: asSql(db) };
}

async function count(db: Pick<Db, "query">, text: string, params: unknown[] = []): Promise<number> {
  const rows = await db.query<{ n: number }>(text, params);
  return Number(rows.rows[0]?.n ?? 0);
}

describe("Empty trash", () => {
  async function seeded() {
    const { db, sql } = await openDb();
    await db.exec(`
      insert into drawing_folders (shop_id, parent_id, name) values ('shop-a', null, 'Live'), ('shop-a', null, 'Gone');
      insert into drawing_folders (shop_id, parent_id, name) values ('shop-a', 2, 'Gone child');
      update drawing_folders set deleted_at = now() where id in (2, 3);
      insert into drawings (shop_id, drawing_number, folder_id, created_by) values
        ('shop-a', 'LIVE-1', 1, 'ada'),
        ('shop-a', 'TRASH-1', 3, 'ada'),
        ('shop-a', 'TRASH-2', null, 'ada'),
        ('shop-a', 'HELD-1', null, 'ada'),
        ('shop-b', 'OTHER-1', null, 'zed');
      update drawings set deleted_at = now() where drawing_number in ('TRASH-1', 'TRASH-2', 'HELD-1', 'OTHER-1');
      update drawings set legal_hold = true where drawing_number = 'HELD-1';
      insert into drawing_revisions (shop_id, drawing_id, sha256, original_filename, created_by, revision_status, volume_id, volume_key) values
        ('shop-a', 1, '${SHA}', 'live.dwg', 'ada', 'draft', 1, 'k-live'),
        ('shop-a', 1, '${SHA}', 'live-old.dwg', 'ada', 'draft', 1, 'k-live-old'),
        ('shop-a', 2, '${SHA}', 'trash1.dwg', 'ada', 'draft', 1, 'k-trash1'),
        ('shop-a', 3, '${SHA}', 'trash2.dwg', 'ada', 'draft', 1, 'k-live'),
        ('shop-a', 4, '${SHA}', 'held.dwg', 'ada', 'draft', 1, 'k-held'),
        ('shop-b', 5, '${SHA}', 'other.dwg', 'zed', 'draft', 1, 'k-other');
      update drawing_revisions set deleted_at = now() where original_filename = 'live-old.dwg';
      insert into drawing_vault_settings (shop_id, retention_mode) values ('shop-a', 'keep_all');
    `);
    return { db, sql };
  }

  it("removes only what is in this shop's Trash, keeps held and live rows, and returns the real count", async () => {
    const { db, sql } = await seeded();
    // The retention purge under keep_all removes nothing. That was the bug.
    assert.deepEqual(await commitVaultPurge(sql, cad, "", DEMO), { removed: 0 });
    const result = await emptyVaultTrash(sql, cad, "", DEMO);
    assert.ok(result && "removed" in result);
    assert.equal(result.removed, 2);
    assert.equal(result.folders, 2);
    assert.equal(result.held, 1);
    // k-live is still used by the live drawing, so only the trashed drawing's own object goes.
    assert.deepEqual(result.objects.map((item) => item.key), ["k-trash1"]);
    const left = await db.query<{ drawing_number: string }>(`select drawing_number from drawings order by id`);
    assert.deepEqual(left.rows.map((row) => row.drawing_number), ["LIVE-1", "HELD-1", "OTHER-1"]);
    // A soft-deleted revision of a live drawing is not in Trash, so it stays.
    assert.equal(await count(db, `select count(*)::int as n from drawing_revisions where drawing_id = 1`), 2);
    assert.deepEqual((await db.query<{ name: string }>(`select name from drawing_folders order by id`)).rows.map((row) => row.name), ["Live"]);
    assert.equal(await count(db, `select count(*)::int as n from drawing_purge_capture where shop_id = 'shop-a'`), 1);
    const audit = await db.query<{ detail: string; actor: string }>(`select detail, actor from drawing_events where action = 'trash.emptied'`);
    assert.equal(audit.rows.length, 1);
    assert.equal(audit.rows[0]!.actor, "ada");
    assert.match(audit.rows[0]!.detail, /drawings 2; folders 2; held 1/);
    assert.equal(emptyTrashNote(result), "Trash emptied. Permanently removed 2 files and 2 folders. 1 file is under legal hold and stayed in Trash.");
    const again = await emptyVaultTrash(sql, cad, "", DEMO);
    assert.ok(again && "removed" in again);
    assert.equal(again.removed, 0);
    assert.match(emptyTrashNote(again), /already empty/);
  });

  it("needs the drawing.purge step-up for this shop and refuses anyone below Vault admin", async () => {
    const { db, sql } = await seeded();
    await assert.rejects(emptyVaultTrash(sql, cad, "", LOCAL), new Error(STEP_UP_GRANT));
    await assert.rejects(emptyVaultTrash(sql, editor, "", DEMO), (err: unknown) => err instanceof DrawingForbidden);
    assert.deepEqual(await emptyVaultTrash(sql, nobody, "", DEMO), ENGINEERING_NOT_FOUND);
    assert.equal(await count(db, `select count(*)::int as n from drawings where deleted_at is not null`), 4);
    assert.equal(await count(db, `select count(*)::int as n from drawing_events where action = 'denied' and detail = 'empty trash'`), 1);
    const ui = readFileSync(new URL("../../components/vault-files.tsx", import.meta.url), "utf8");
    assert.match(ui, /emptyDrawingTrash\(/);
    assert.doesNotMatch(ui, /commitDrawingPurge/);
    assert.match(ui, /action=\{mode === "restore" \? "drawing\.restore" : "drawing\.purge"\}/);
  });
});

describe("same stem, other extension", () => {
  const files = (names: string[]) => names.map((name, i) => ({ key: `k${i}`, filename: name, relativePath: name, size: 111 }));
  const base = { folderPick: false, preserveFolders: false, conflict: "skip" as const, maxBytes: 1_000_000, folders: [], targetFolderId: null };

  it("adds X.stl next to X.step as its own file, and keeps X.step again as the same file", () => {
    const existing = [{ id: "7", number: "TEST-part", folderId: null, filename: "TEST-part.step" }];
    const plan = planDrawingAdd({ ...base, files: files(["TEST-part.stl"]), existing });
    assert.ok(!("error" in plan));
    assert.equal(plan.rows[0]!.status, "add");
    assert.equal(plan.rows[0]!.number, "TEST-part.stl");
    const same = planDrawingAdd({ ...base, files: files(["TEST-part.step"]), existing });
    assert.ok(!("error" in same));
    assert.equal(same.rows[0]!.status, "skip");
    assert.equal(same.rows[0]!.message, "Already in this folder.");
    const rev = planDrawingAdd({ ...base, conflict: "revision", files: files(["TEST-part.step"]), existing });
    assert.ok(!("error" in rev));
    assert.equal(rev.rows[0]!.status, "revision");
    assert.equal(rev.rows[0]!.existingId, "7");
  });

  it("splits two same-stem files in one add, and a re-add of X.stl finds the X.stl file", () => {
    const plan = planDrawingAdd({ ...base, files: files(["TEST-part.step", "TEST-part.stl"]), existing: [] });
    assert.ok(!("error" in plan));
    assert.deepEqual(plan.rows.map((row) => [row.status, row.number]), [["add", "TEST-part"], ["add", "TEST-part.stl"]]);
    const existing = [
      { id: "7", number: "TEST-part", folderId: null, filename: "TEST-part.step" },
      { id: "8", number: "TEST-part.stl", folderId: null, filename: "TEST-part.stl" },
    ];
    const again = planDrawingAdd({ ...base, conflict: "revision", files: files(["TEST-part.stl"]), existing });
    assert.ok(!("error" in again));
    assert.equal(again.rows[0]!.status, "revision");
    assert.equal(again.rows[0]!.existingId, "8");
  });

  it("the browser preview passes the current file name, so it does not mark X.stl as already there", () => {
    const ui = readFileSync(new URL("../../components/drawing-add.tsx", import.meta.url), "utf8");
    assert.match(ui, /existing: drawings\.map\(\(row\) => \(\{ id: row\.id, number: row\.drawingNumber, folderId: row\.folderId, filename: row\.filename \?\? "" \}\)\)/);
  });

  it("bulk import treats X.stl next to an X.step drawing as a new drawing, not a revision", () => {
    const src = (ordinal: number, filename: string): SourceFile =>
      ({
        ordinal,
        relativePath: filename,
        filename,
        folderPath: "",
        size: 111,
        sha256: String(ordinal).repeat(64).slice(0, 64),
        drawingNumber: "TEST-part",
        revision: "A",
        version: "",
        headerOk: true,
        unsupported: false,
        missing: false,
        detail: "",
      }) as unknown as SourceFile;
    const hits = [{ drawingId: "7", drawingNumber: "TEST-part", revision: "A", filename: "TEST-part.step", sha256: "f".repeat(64) }];
    const planned = planImport([src(1, "TEST-part.stl")], hits, "revision", null);
    assert.equal(planned[0]!.action, "import");
    assert.equal(planned[0]!.plannedNumber, "TEST-part.stl");
    const step = planImport([src(2, "TEST-part.step")], hits, "revision", null);
    assert.equal(step[0]!.action, "revision");
    assert.equal(step[0]!.plannedNumber, "TEST-part");
  });
});

describe("denial and refusal audit survive a rolled-back request", () => {
  /** Real PGLite transactions: a throw rolls back, like the shop transaction on Postgres. */
  function txScope(db: Awaited<ReturnType<typeof openDb>>["db"]) {
    return <R>(fn: (tx: Sql) => Promise<R>) => db.transaction((t) => fn(asSql(t)));
  }
  const fallback = (actor: VaultActor) => (err: unknown) =>
    err instanceof DrawingForbidden
      ? { shopId: actor.shopId, drawingId: null, revisionId: null, action: "denied", actor: actor.userId, detail: err.message }
      : null;

  it("loses the row without the audit wrapper, and keeps it with the wrapper", async () => {
    const { db } = await openDb();
    await db.exec(`insert into drawings (shop_id, drawing_number, created_by) values ('shop-a', 'D-1', 'ada')`);
    await assert.rejects(txScope(db)((tx) => emptyVaultTrash(tx, editor, "", DEMO)));
    assert.equal(await count(db, `select count(*)::int as n from drawing_events`), 0, "the plain transaction rolls the denial back");
    await assert.rejects(
      withDenialAudit(txScope(db), (tx) => emptyVaultTrash(tx, editor, "", DEMO), { rollsBack: true, fallback: fallback(editor) }),
      (err: unknown) => err instanceof DrawingForbidden,
    );
    const rows = await db.query<{ action: string; actor: string; detail: string }>(`select action, actor, detail from drawing_events`);
    assert.deepEqual(rows.rows, [{ action: "denied", actor: "bea", detail: "empty trash" }]);
  });

  it("writes a refused .exe upload row after the rollback", async () => {
    const { db } = await openDb();
    const file = { filename: "TEST-tool.exe", bytes: Buffer.from("MZ not a drawing") };
    await assert.rejects(
      withDenialAudit(txScope(db), (tx) => storeDrawing(tx, cad, { file }), { rollsBack: true, fallback: fallback(cad) }),
      /blocked/i,
    );
    const rows = await db.query<{ action: string; actor: string; detail: string }>(`select action, actor, detail from drawing_events`);
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0]!.action, "upload.refused");
    assert.equal(rows.rows[0]!.actor, "ada");
    assert.match(rows.rows[0]!.detail, /^TEST-tool\.exe: /);
  });

  it("records a bare DrawingForbidden once, and does not write twice when the request commits", async () => {
    const { db } = await openDb();
    await db.exec(`insert into drawings (shop_id, drawing_number, created_by) values ('shop-a', 'D-1', 'ada')`);
    await assert.rejects(
      withDenialAudit(txScope(db), (tx) => softDeleteDrawing(tx, viewer, { drawingId: 1 }, "", DEMO), {
        rollsBack: true,
        fallback: fallback(viewer),
      }),
    );
    assert.equal(await count(db, `select count(*)::int as n from drawing_events where action = 'denied' and actor = 'fay'`), 1);
    const ok = await withDenialAudit(txScope(db), (tx) => softDeleteDrawing(tx, cad, { drawingId: 1 }, "", DEMO), {
      rollsBack: true,
      fallback: fallback(cad),
    });
    assert.deepEqual(ok, { ok: true });
    assert.equal(await count(db, `select count(*)::int as n from drawing_events`), 2);
  });

  it("is wired into every Vault server call", () => {
    const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
    assert.match(api, /withDenialAudit\(/);
    assert.match(api, /rollsBack: dbSource === "postgres"/);
  });
});

describe("Vault access", () => {
  const vault = screenByNo(776)!;
  const person = (access: Record<string, string>, role = "employee") => ({
    isOwner: false,
    isDeveloper: false,
    role,
    access,
    grants: emptyGrants(),
  });

  it("Engineering none gets the same screen gate as every other closed screen, and the server answers not found", async () => {
    assert.equal(vault.path, "/engineering");
    assert.equal(canOpenScreen(person({ engineering: "none" }), vault), false);
    assert.equal(canOpenScreen(person({}), vault), false);
    // Another screen this person cannot open goes through the same shell gate and message.
    const shell = readFileSync(new URL("../../components/app-shell.tsx", import.meta.url), "utf8");
    assert.equal(shell.match(/screenOk \? children : <p className="text-sm text-muted">This screen is off for your role\.<\/p>/g)?.length, 2);
    assert.equal(MODULE_OFF, "This screen is off for your role.");
    const { sql } = await openDb();
    assert.deepEqual(await listDrawings(sql, nobody, {}), ENGINEERING_NOT_FOUND);
    assert.deepEqual(await listDrawings(sql, nobody, { trash: true }), ENGINEERING_NOT_FOUND);
  });

  it("view-only gets no enabled write control", () => {
    assert.equal(engineeringLevel({ engineering: "view" }) ?? "view", "view");
    const caps = fileCaps("view");
    for (const key of ["newFolder", "upload", "rename", "cut", "copy", "paste", "move", "checkout", "trash", "restore", "emptyTrash", "purge", "forceUnlock", "folderSettings"] as const) {
      assert.equal(caps[key], false, key);
    }
    assert.equal(caps.browse && caps.preview && caps.download, true);
    const desk = drawingDeskControls({
      canChange: false,
      canIssue: false,
      actorUserId: "fay",
      revisionStatus: "draft",
      revisionAuthor: "ada",
      checkedOutBy: null,
      lockOpen: false,
    });
    assert.deepEqual(Object.values(desk).filter(Boolean), []);
    assert.equal(canOpenScreen(person({ engineering: "view" }, "project_manager"), vault), true);
  });
});

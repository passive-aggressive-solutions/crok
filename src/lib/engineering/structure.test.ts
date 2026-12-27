import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { STEP_UP_GRANT } from "../auth/mfa-methods-core.ts";
import type { Sql } from "../db.ts";
import { DrawingForbidden, ENGINEERING_NOT_FOUND } from "./gate.ts";
import { FOLDER_HAS_CHILDREN, FOLDER_HAS_DRAWINGS, vaultDeletePlan, vaultDeleteScope, vaultFolderTrashBlock, vaultTrashTargets } from "./folder-trash.ts";
import { canImportDrawings } from "./roles.ts";
import { listDrawings, type VaultActor } from "./store.ts";
import { restoreDrawing } from "./workflow.ts";
import { vaultTree } from "./vault-browser.ts";
import {
  addFolder,
  allocateDrawingNumber,
  formatDrawingNumber,
  drawingStatusFromRevisions,
  moveDrawingState,
  readVaultStructure,
  removeFolder,
  removeState,
  renameFolder,
  restoreFolder,
  roleMayMove,
  trashFolder,
  trashVaultSelection,
} from "./structure.ts";

const migration239 = readFileSync(new URL("../../../migrations/0239_drawing_vault.sql", import.meta.url), "utf8");
const migration240 = readFileSync(new URL("../../../migrations/0240_drawing_vault_upload.sql", import.meta.url), "utf8");
const migration252 = readFileSync(new URL("../../../migrations/0252_vault_blocked_extensions.sql", import.meta.url), "utf8");
const migration241 = readFileSync(new URL("../../../migrations/0241_drawing_vault_workflow.sql", import.meta.url), "utf8");
const migration243 = readFileSync(new URL("../../../migrations/0243_drawing_vault_structure.sql", import.meta.url), "utf8");

const DEMO = { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" };
const LOCAL = { CROK_AUTH_MODE: "local" };

const admin: VaultActor = { userId: "ada", shopId: "shop-a", role: "cad_manager", isOwner: false, access: { engineering: "admin" } };
const editor: VaultActor = { userId: "bea", shopId: "shop-a", role: "estimator", isOwner: false, access: { engineering: "edit" } };
const itAdmin: VaultActor = { userId: "cam", shopId: "shop-a", role: "it_admin", isOwner: false, access: {} };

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
  `);
  await db.exec(migration239);
  await db.exec(migration240);
  await db.exec(migration252);
  await db.exec(migration241);
  await db.exec(migration243);
  await db.exec(`insert into company_module (module_id, status) values ('engineering', 'live');`);
  return { db, sql: asSql(db) };
}

describe("vault structure", () => {
  it("ships a generic tree and a number pattern", async () => {
    const { sql } = await openDb();
    assert.equal(canImportDrawings(itAdmin), false);
    await assert.rejects(readVaultStructure(sql, editor), /cannot/);
    await assert.rejects(readVaultStructure(sql, itAdmin), /cannot/);
    const view = await readVaultStructure(sql, admin);
    assert.ok(view && "folders" in view);
    assert.deepEqual(
      view.folders.map((folder) => folder.name).sort(),
      ["Customers", "Disciplines", "Product lines"],
    );
    assert.deepEqual(
      view.states.map((state) => state.name),
      ["WIP", "Review", "Released", "Obsolete"],
    );
    assert.equal(view.scheme.prefix, "DWG");
    assert.equal(formatDrawingNumber("DWG", "-", 4, 1), "DWG-0001");
    assert.equal(await allocateDrawingNumber(sql, "shop-a", "ada"), "DWG-0001");
    assert.equal(await allocateDrawingNumber(sql, "shop-a", "ada"), "DWG-0002");
    assert.equal(roleMayMove("edit", ["admin"]), false);
    assert.equal(roleMayMove("admin", ["admin"]), true);
    assert.equal(roleMayMove("edit", ["edit"]), true);
  });

  it("enforces one drawing number and asks before a folder that holds drawings is renamed", async () => {
    const { db, sql } = await openDb();
    const view = await readVaultStructure(sql, admin);
    assert.ok(view && "folders" in view);
    const customers = view.folders.find((folder) => folder.name === "Customers");
    const lines = view.folders.find((folder) => folder.name === "Product lines");
    const disciplines = view.folders.find((folder) => folder.name === "Disciplines");
    assert.ok(customers && lines && disciplines);
    assert.deepEqual(await renameFolder(sql, admin, { folderId: lines.id, name: "Lines" }, "", LOCAL), { ok: true });
    await db.exec(
      `insert into drawings (shop_id, folder_id, drawing_number, created_by) values ('shop-a', ${customers.id}, 'DWG-0009', 'ada')`,
    );
    await assert.rejects(
      db.exec(`insert into drawings (shop_id, drawing_number, created_by) values ('shop-a', 'DWG-0009', 'ada')`),
      /unique|duplicate/i,
    );
    await assert.rejects(renameFolder(sql, admin, { folderId: customers.id, name: "Accounts" }, "", LOCAL), new Error(STEP_UP_GRANT));
    assert.deepEqual(await renameFolder(sql, admin, { folderId: customers.id, name: "Accounts" }, "", DEMO), { ok: true });
    await assert.rejects(removeFolder(sql, admin, disciplines.id, "", LOCAL), new Error(STEP_UP_GRANT));
    assert.deepEqual(await removeFolder(sql, admin, disciplines.id, "", DEMO), { ok: true });
    const wip = view.states.find((state) => state.name === "WIP");
    const obsolete = view.states.find((state) => state.name === "Obsolete");
    assert.ok(wip && obsolete);
    await db.exec(`update drawings set state_id = ${wip.id} where drawing_number = 'DWG-0009'`);
    await assert.rejects(removeState(sql, admin, wip.id, "", DEMO), /still in use/);
    const audit = await db.query<{ action: string }>(
      `select action from drawing_events where action like 'structure.%' order by id`,
    );
    assert.ok(audit.rows.some((row) => row.action === "structure.folder"));
    assert.ok(audit.rows.some((row) => row.action === "structure.delete"));
  });

  it("lets an editor move only on an edit edge", async () => {
    const { db, sql } = await openDb();
    const view = await readVaultStructure(sql, admin);
    assert.ok(view && "states" in view);
    const wip = view.states.find((state) => state.name === "WIP")!;
    const review = view.states.find((state) => state.name === "Review")!;
    const released = view.states.find((state) => state.name === "Released")!;
    await db.exec(`insert into drawings (shop_id, state_id, status, created_by) values ('shop-a', ${wip.id}, 'draft', 'ada')`);
    await assert.rejects(moveDrawingState(sql, editor, { drawingId: "1", stateId: released.id }, "", DEMO), /cannot/);
    assert.deepEqual(await moveDrawingState(sql, editor, { drawingId: "1", stateId: review.id }, "", DEMO), { ok: true });
    await assert.rejects(moveDrawingState(sql, editor, { drawingId: "1", stateId: released.id }, "", DEMO), /cannot/);
    assert.deepEqual(await moveDrawingState(sql, admin, { drawingId: "1", stateId: released.id }, "", DEMO), { ok: true });
    const status = await db.query<{ status: string }>(`select status from drawings`);
    assert.equal(status.rows[0]!.status, "issued");
    await db.exec(`update company_module set status = 'hidden'`);
    assert.deepEqual(await readVaultStructure(sql, admin), ENGINEERING_NOT_FOUND);
  });

  it("writes revision status from the same rollup as the drawing status", async () => {
    const { db, sql } = await openDb();
    assert.equal(drawingStatusFromRevisions(["issued", "draft"]), "issued");
    assert.equal(drawingStatusFromRevisions(["superseded", "superseded"]), "superseded");
    assert.equal(drawingStatusFromRevisions(["superseded", "draft"]), "draft");
    assert.equal(drawingStatusFromRevisions([]), "draft");
    const view = await readVaultStructure(sql, admin);
    assert.ok(view && "states" in view);
    const wip = view.states.find((state) => state.name === "WIP")!;
    const review = view.states.find((state) => state.name === "Review")!;
    const sha = "a".repeat(64);
    await db.exec(`
      insert into drawings (shop_id, state_id, status, created_by) values ('shop-a', ${wip.id}, 'issued', 'ada');
      insert into drawing_revisions (shop_id, drawing_id, sha256, original_filename, created_by, revision_status)
      values
        ('shop-a', 1, '${sha}', 'a.dwg', 'ada', 'draft'),
        ('shop-a', 1, '${sha}', 'b.dwg', 'bea', 'issued');
    `);
    assert.deepEqual(await moveDrawingState(sql, admin, { drawingId: "1", stateId: review.id }, "", DEMO), { ok: true });
    const drawing = await db.query<{ status: string }>(`select status from drawings`);
    const revisions = await db.query<{ revision_status: string }>(`select revision_status from drawing_revisions order by id`);
    assert.equal(drawing.rows[0]!.status, "review");
    assert.deepEqual(
      revisions.rows.map((row) => row.revision_status),
      ["review", "review"],
    );
    assert.match(readFileSync(new URL("./workflow.ts", import.meta.url), "utf8"), /drawingStatusFromRevisions/);
  });

  it("refuses a drawing state move until the step-up grant is valid", async () => {
    const { db, sql } = await openDb();
    const view = await readVaultStructure(sql, admin);
    assert.ok(view && "states" in view);
    const wip = view.states.find((state) => state.name === "WIP")!;
    const review = view.states.find((state) => state.name === "Review")!;
    await db.exec(`insert into drawings (shop_id, state_id, status, created_by) values ('shop-a', ${wip.id}, 'draft', 'ada')`);
    await assert.rejects(
      moveDrawingState(sql, admin, { drawingId: "1", stateId: review.id }, "", LOCAL),
      new Error(STEP_UP_GRANT),
    );
    const held = await db.query<{ status: string; state_id: string }>(`select status, state_id::text as state_id from drawings`);
    assert.equal(held.rows[0]!.status, "draft");
    assert.equal(held.rows[0]!.state_id, wip.id);
    assert.deepEqual(await moveDrawingState(sql, admin, { drawingId: "1", stateId: review.id }, "", DEMO), { ok: true });
    const moved = await db.query<{ status: string; state_id: string }>(`select status, state_id::text as state_id from drawings`);
    assert.equal(moved.rows[0]!.status, "review");
    assert.equal(moved.rows[0]!.state_id, review.id);
  });

  it("lets an editor add a folder and refuses a view user", async () => {
    const { sql } = await openDb();
    const view: VaultActor = { userId: "cam", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "view" } };
    const none: VaultActor = { ...view, userId: "no", access: { engineering: "none" } };
    const forbidden = (err: unknown) => {
      assert.ok(err instanceof DrawingForbidden);
      assert.equal(err.status, 403);
      return true;
    };
    await assert.rejects(addFolder(sql, view, { parentId: null, name: "Shop" }), forbidden);
    assert.deepEqual(await addFolder(sql, none, { parentId: null, name: "Shop" }), ENGINEERING_NOT_FOUND);
    const made = await addFolder(sql, editor, { parentId: null, name: "Shop" });
    assert.ok(made && "id" in made);
    await assert.rejects(removeFolder(sql, editor, made.id, "", DEMO), forbidden);
    await assert.rejects(removeFolder(sql, view, made.id, "", DEMO), forbidden);
  });

  it("keeps a folder id in the browser delete targets", () => {
    const targets = vaultTrashTargets([
      { kind: "folder", id: "frames" },
      { kind: "file", id: "dwg-1" },
    ]);
    assert.deepEqual(targets.folders, ["frames"]);
    assert.deepEqual(targets.files, ["dwg-1"]);
    const folders = [
      { id: "frames", parentId: null },
      { id: "disciplines", parentId: null },
    ];
    assert.equal(vaultFolderTrashBlock("disciplines", folders, []), null);
    assert.equal(vaultFolderTrashBlock("frames", folders, [{ folderId: "frames" }]), FOLDER_HAS_DRAWINGS);
    assert.equal(
      vaultFolderTrashBlock("frames", [...folders, { id: "nested", parentId: "frames" }], []),
      FOLDER_HAS_CHILDREN,
    );
  });

  it("moves an empty folder to Trash and lets an admin restore it", async () => {
    const { db, sql } = await openDb();
    const view: VaultActor = { userId: "cam", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "view" } };
    const none: VaultActor = { ...view, userId: "no", access: { engineering: "none" } };
    const forbidden = (err: unknown) => {
      assert.ok(err instanceof DrawingForbidden);
      assert.equal(err.status, 403);
      return true;
    };
    const seeded = await readVaultStructure(sql, admin);
    assert.ok(seeded && "folders" in seeded);
    const disciplines = seeded.folders.find((folder) => folder.name === "Disciplines");
    assert.ok(disciplines);
    const frames = await addFolder(sql, editor, { parentId: null, name: "Frames" });
    assert.ok(frames && "id" in frames);
    const nested = await addFolder(sql, editor, { parentId: frames.id, name: "Weldments" });
    assert.ok(nested && "id" in nested);

    await assert.rejects(trashFolder(sql, view, disciplines.id), forbidden);
    assert.deepEqual(await trashFolder(sql, none, disciplines.id), ENGINEERING_NOT_FOUND);
    await assert.rejects(trashFolder(sql, editor, nested.id, "", LOCAL), new Error(STEP_UP_GRANT));
    assert.deepEqual(await trashFolder(sql, editor, nested.id, "", DEMO), { ok: true });
    await db.exec(
      `insert into drawings (shop_id, folder_id, drawing_number, created_by) values ('shop-a', ${frames.id}, 'DWG-0042', 'bea')`,
    );
    await db.exec(
      `insert into drawings (shop_id, folder_id, drawing_number, created_by) values ('shop-a', ${disciplines.id}, 'DWG-0099', 'bea')`,
    );
    await assert.rejects(trashFolder(sql, editor, frames.id, "", LOCAL), new Error(STEP_UP_GRANT));
    assert.deepEqual(await trashFolder(sql, editor, frames.id, "", DEMO), { ok: true });
    const kept = await listDrawings(sql, editor, {});
    assert.ok(kept && "drawings" in kept);
    assert.equal(kept.drawings.some((row) => row.drawingNumber === "DWG-0042"), false);
    assert.equal(kept.drawings.some((row) => row.drawingNumber === "DWG-0099"), true);
    assert.equal(kept.folders.some((folder) => folder.id === frames.id), false);
    assert.deepEqual(await trashFolder(sql, editor, disciplines.id, "", DEMO), { ok: true });

    const live = await listDrawings(sql, editor, {});
    assert.ok(live && "folders" in live);
    assert.equal(live.folders.some((folder) => folder.name === "Disciplines" || folder.name === "Frames"), false);
    assert.equal(
      vaultTree(live.folders, live.drawings, editor.userId).some((node) => node.name === "Disciplines" || node.name === "Frames"),
      false,
    );
    await assert.rejects(listDrawings(sql, editor, { trash: true }), forbidden);
    const trash = await listDrawings(sql, admin, { trash: true });
    assert.ok(trash && "folders" in trash);
    assert.deepEqual(
      trash.folders.map((folder) => folder.name).sort(),
      ["Disciplines", "Frames", "Weldments"],
    );
    assert.equal(trash.folders.some((folder) => folder.id === disciplines.id), true);

    await assert.rejects(restoreFolder(sql, editor, disciplines.id, "", DEMO), forbidden);
    await assert.rejects(restoreFolder(sql, admin, disciplines.id, "", LOCAL), new Error(STEP_UP_GRANT));
    const stillGone = await listDrawings(sql, editor, {});
    assert.ok(stillGone && "folders" in stillGone);
    assert.equal(stillGone.folders.some((folder) => folder.id === disciplines.id), false);

    assert.deepEqual(await restoreFolder(sql, admin, disciplines.id, "", DEMO), { ok: true });
    const back = await listDrawings(sql, editor, {});
    assert.ok(back && "folders" in back);
    assert.equal(back.folders.some((folder) => folder.id === disciplines.id && folder.name === "Disciplines"), true);
    const trashAfter = await listDrawings(sql, admin, { trash: true });
    assert.ok(trashAfter && "folders" in trashAfter);
    assert.equal(trashAfter.folders.some((folder) => folder.id === disciplines.id), false);

    const child = trashAfter.folders.find((folder) => folder.name === "Weldments");
    assert.ok(child);
    assert.deepEqual(await restoreFolder(sql, admin, child.id, "", DEMO), { ok: true });
    const rooted = await listDrawings(sql, editor, {});
    assert.ok(rooted && "folders" in rooted);
    const weldments = rooted.folders.find((folder) => folder.id === child.id);
    assert.equal(weldments?.parentId, null);
    assert.equal(weldments?.name, "Weldments");
  });

  it("lists only the selected folder and says an empty folder is empty", () => {
    const folders = [
      { id: "conveyor", parentId: null, name: "Conveyor" },
      { id: "frod", parentId: "conveyor", name: "Frod" },
      { id: "gram", parentId: "conveyor", name: "GraMcracker" },
      { id: "fresh", parentId: "conveyor", name: "New folder" },
      { id: "inner", parentId: "frod", name: "Inner" },
    ];
    const files = [
      { id: "a", folderId: "frod", name: "Frod.dwg", checkedOut: false },
      { id: "b", folderId: "gram", name: "Gram.dwg", checkedOut: false },
      { id: "c", folderId: "conveyor", name: "Conveyor.dwg", checkedOut: false },
      { id: "d", folderId: "inner", name: "Inner.dwg", checkedOut: false },
    ];
    const empty = vaultDeletePlan([{ kind: "folder", id: "fresh" }], folders, files);
    assert.equal(empty.block, null);
    assert.equal(empty.emptyNote, "This folder is empty.");
    assert.deepEqual(empty.lines.map((line) => line.name), ["New folder"]);
    assert.deepEqual(empty.fileIds, []);
    assert.deepEqual(empty.requestFileIds, []);

    const held = vaultDeletePlan([{ kind: "folder", id: "frod" }], folders, files);
    assert.deepEqual(held.lines.map((line) => `${line.kind}:${line.name}`), ["folder:Frod", "folder:Inner", "file:Frod.dwg", "file:Inner.dwg"]);
    assert.equal(held.lines.some((line) => line.name === "Gram.dwg" || line.name === "Conveyor.dwg" || line.name === "New folder"), false);
    assert.deepEqual(held.requestFolderIds, ["frod"]);
    assert.deepEqual(held.requestFileIds, []);

    const picked = vaultDeletePlan([{ kind: "file", id: "c" }], folders, files);
    assert.deepEqual(picked.lines.map((line) => line.name), ["Conveyor.dwg"]);
    assert.deepEqual(picked.folderIds, []);
    assert.equal(picked.emptyNote, null);

    const locked = vaultDeletePlan([{ kind: "folder", id: "frod" }], folders, files.map((file) => file.id === "d" ? { ...file, checkedOut: true } : file));
    assert.match(locked.block ?? "", /Inner\.dwg is checked out/);
    assert.deepEqual(locked.fileIds, []);
    assert.equal(vaultDeleteScope(["frod"], []), "f:frod;d:");
  });

  it("creates and renames a nested folder on the same folder rows", async () => {
    const { sql } = await openDb();
    const conveyor = await addFolder(sql, editor, { parentId: null, name: "Conveyor" });
    assert.ok(conveyor && "id" in conveyor);
    const nested = await addFolder(sql, editor, { parentId: conveyor.id, name: "New folder" });
    assert.ok(nested && "id" in nested);
    assert.deepEqual(await renameFolder(sql, editor, { folderId: nested.id, name: "Guards" }, "", LOCAL), { ok: true });
    const live = await listDrawings(sql, editor, {});
    assert.ok(live && "folders" in live);
    const row = live.folders.find((folder) => folder.id === nested.id);
    assert.equal(row?.name, "Guards");
    assert.equal(row?.parentId, conveyor.id);
    const tree = vaultTree(live.folders, live.drawings, editor.userId);
    const parent = tree.find((node) => node.id === conveyor.id);
    assert.equal(parent?.children.some((child) => child.id === nested.id && child.name === "Guards"), true);
  });

  it("trashes an empty folder, keeps a sibling drawing, and restores both a folder and its drawing", async () => {
    const { db, sql } = await openDb();
    const conveyor = await addFolder(sql, editor, { parentId: null, name: "Conveyor" });
    const fresh = await addFolder(sql, editor, { parentId: conveyor && "id" in conveyor ? conveyor.id : "", name: "New folder" });
    const frod = await addFolder(sql, editor, { parentId: conveyor && "id" in conveyor ? conveyor.id : "", name: "Frod" });
    assert.ok(conveyor && "id" in conveyor && fresh && "id" in fresh && frod && "id" in frod);
    await db.exec(
      `insert into drawings (shop_id, folder_id, drawing_number, created_by) values ('shop-a', ${frod.id}, 'FROD-1', 'bea')`,
    );
    await assert.rejects(trashVaultSelection(sql, editor, { folderIds: [fresh.id], fileIds: [] }, "", LOCAL), new Error(STEP_UP_GRANT));
    assert.deepEqual(await trashVaultSelection(sql, editor, { folderIds: [fresh.id], fileIds: [] }, "", DEMO), { ok: true });
    const afterEmpty = await listDrawings(sql, editor, {});
    assert.ok(afterEmpty && "folders" in afterEmpty);
    assert.equal(afterEmpty.folders.some((folder) => folder.id === fresh.id), false);
    assert.equal(afterEmpty.drawings.some((row) => row.drawingNumber === "FROD-1"), true);
    const trash = await listDrawings(sql, admin, { trash: true });
    assert.ok(trash && "folders" in trash);
    assert.equal(trash.folders.some((folder) => folder.id === fresh.id), true);
    assert.deepEqual(await restoreFolder(sql, admin, fresh.id, "", DEMO), { ok: true });
    const restored = await listDrawings(sql, editor, {});
    assert.ok(restored && "folders" in restored);
    assert.equal(restored.folders.some((folder) => folder.id === fresh.id && folder.parentId === conveyor.id), true);

    await db.exec(
      `insert into drawings (shop_id, folder_id, drawing_number, created_by) values ('shop-a', ${fresh.id}, 'NEW-1', 'bea')`,
    );
    await db.exec(
      `update drawings set checked_out_by = 'bea', checkout_expires_at = now() + interval '1 day' where drawing_number = 'NEW-1'`,
    );
    await assert.rejects(trashFolder(sql, editor, fresh.id, "", LOCAL), /NEW-1 is checked out/);
    const held = await listDrawings(sql, editor, {});
    assert.ok(held && "drawings" in held);
    assert.equal(held.drawings.some((row) => row.drawingNumber === "NEW-1"), true);
    assert.equal(held.folders.some((folder) => folder.id === fresh.id), true);
    await db.exec(`update drawings set checked_out_by = null, checkout_expires_at = null where drawing_number = 'NEW-1'`);
    await assert.rejects(trashFolder(sql, editor, fresh.id, "", LOCAL), new Error(STEP_UP_GRANT));
    await assert.rejects(trashFolder(sql, admin, fresh.id, "", LOCAL), new Error(STEP_UP_GRANT));
    assert.equal((await listDrawings(sql, editor, {}) as { drawings: { drawingNumber: string }[] }).drawings.some((row) => row.drawingNumber === "NEW-1"), true);
    assert.deepEqual(await trashFolder(sql, editor, fresh.id, "", DEMO), { ok: true });
    const gone = await listDrawings(sql, admin, { trash: true });
    assert.ok(gone && "drawings" in gone);
    const drawing = gone.drawings.find((row) => row.drawingNumber === "NEW-1");
    assert.ok(drawing);
    assert.equal(gone.folders.some((folder) => folder.id === fresh.id), true);
    assert.equal(gone.drawings.some((row) => row.drawingNumber === "FROD-1"), false);
    assert.deepEqual(await restoreFolder(sql, admin, fresh.id, "", DEMO), { ok: true });
    assert.deepEqual(await restoreDrawing(sql, admin, { drawingId: drawing.id }, "", DEMO), { ok: true });
    const back = await listDrawings(sql, editor, {});
    assert.ok(back && "drawings" in back);
    const returned = back.drawings.find((row) => row.id === drawing.id);
    assert.equal(returned?.folderId, fresh.id);
    assert.equal(back.folders.some((folder) => folder.id === fresh.id), true);
    assert.equal(vaultDeleteScope([fresh.id], []), `f:${fresh.id};d:`);
  });
});

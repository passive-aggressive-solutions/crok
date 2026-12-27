import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { installFileScan } from "../file-scan.ts";
import { installVolumeHost, memoryVolumeHost } from "../module-volume.ts";
import { DrawingForbidden, ENGINEERING_NOT_FOUND } from "./gate.ts";
import { engineeringDeskLevel } from "./roles.ts";
import {
  beginDrawingUpload,
  cancelCheckout,
  checkoutCancelledDetail,
  checkInDrawing,
  checkoutDrawing,
  downloadDrawing,
  drawingHistory,
  listDrawings,
  receiveDrawingChunk,
  saveDrawingFields,
  searchHoldTargets,
  storeDrawing,
  type VaultActor,
} from "./store.ts";

const migration239 = readFileSync(new URL("../../../migrations/0239_drawing_vault.sql", import.meta.url), "utf8");
const migration240 = readFileSync(new URL("../../../migrations/0240_drawing_vault_upload.sql", import.meta.url), "utf8");
const migration252 = readFileSync(new URL("../../../migrations/0252_vault_blocked_extensions.sql", import.meta.url), "utf8");
const migration241 = readFileSync(new URL("../../../migrations/0241_drawing_vault_workflow.sql", import.meta.url), "utf8");
const migration243 = readFileSync(new URL("../../../migrations/0243_drawing_vault_structure.sql", import.meta.url), "utf8");

const DWG = Buffer.from("AC1032plan");
const PDF = Buffer.from("%PDF-1.4\n%plot");
const EXE = Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00]), Buffer.alloc(60)]);
const XLSX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("[Content_Types].xml")]);
const STEP = Buffer.from("ISO-10303-21;\nHEADER;\nENDSEC;\n");

const ada: VaultActor = { userId: "ada", shopId: "shop-a", role: "cad_manager", isOwner: false, access: {} };
const bob: VaultActor = { userId: "bob", shopId: "shop-a", role: "estimator", isOwner: false, access: { engineering: "edit" } };
const viewer: VaultActor = { userId: "cam", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "view" } };
const itAdmin: VaultActor = { userId: "ita", shopId: "shop-a", role: "it_admin", isOwner: false, access: {} };

function queued(db: { query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }> }): Sql {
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
  `);
  await db.exec(migration239);
  await db.exec(migration240);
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
    insert into field_jobs (shop_id, user_id, number, name) values ('shop-a', 'ada', '000100-2026', 'Panel');
    insert into drawing_vault_settings (shop_id, checkout_expiry_seconds, max_bytes) values ('shop-a', 3600, 104857600);
  `);
  return { db, sql: queued(db) };
}

describe("drawing vault store", () => {
  const host = memoryVolumeHost();
  installVolumeHost(host);
  installFileScan(async () => "clean");
  after(() => {
    installVolumeHost(null);
    installFileScan(null);
  });

  it("recognizes CAD Manager, owner, and the install owner as Engineering admin", () => {
    assert.equal(engineeringDeskLevel({ userId: "ada", role: "CAD Manager", isOwner: false }), "edit");
    assert.equal(engineeringDeskLevel({ userId: "ada", role: "CAD Manager", isOwner: false, access: { engineering: "admin" } }), "admin");
    assert.equal(engineeringDeskLevel({ userId: "ada", role: "CAD Manager", isOwner: false, access: { engineering: "edit" } }), "edit");
    assert.equal(engineeringDeskLevel({ userId: "ada", role: "CAD Manager", isOwner: false, access: { engineering: "none" } }), "none");
    assert.equal(engineeringDeskLevel({ userId: "ada", role: "admin", isOwner: false }), "none");
    assert.equal(
      engineeringDeskLevel({ userId: "ada", role: "admin", isOwner: false, access: { engineering: "admin" } }),
      "admin",
    );
    assert.equal(
      engineeringDeskLevel({ userId: "ada", role: "admin", isOwner: false, access: { engineering: "edit" } }),
      "edit",
    );
    assert.equal(engineeringDeskLevel({ userId: "ada", role: "owner", isOwner: false }), "admin");
    assert.equal(engineeringDeskLevel({ userId: "ada", role: "viewer", isOwner: true }), "admin");
    assert.equal(
      engineeringDeskLevel({ userId: "ada", role: "estimator", isOwner: false, access: { engineering: "edit" } }),
      "edit",
    );
    assert.equal(engineeringDeskLevel({ userId: "ada", role: "estimator", isOwner: false, access: {} }), "none");
    assert.match(readFileSync(new URL("../access.ts", import.meta.url), "utf8"), /export \{ engineeringDeskLevel \}/);
  });

  it("rejects a mismatched or blocked file and a closed module before anything is stored", async () => {
    const { db, sql } = await openDb();
    await assert.rejects(
      storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "setup.exe", bytes: EXE } }),
      /\.EXE files are blocked in CROK Vault settings/,
    );
    await assert.rejects(
      storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "plan.dwg", bytes: PDF } }),
      /not a real \.DWG/,
    );
    await assert.rejects(
      storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "plan.dwg", bytes: EXE } }),
      /program, not a \.DWG file/,
    );
    await assert.rejects(
      storeDrawing(sql, ada, {
        fieldJobId: 1,
        file: { filename: "plan.dwg", bytes: DWG },
        plot: { filename: "plan.pdf", bytes: DWG },
      }),
      /not a PDF/,
    );
    assert.equal(host.store.size, 0);
    const refused = await db.query<{ detail: string }>(
      `select detail from drawing_events where action = 'upload.refused' order by id`,
    );
    assert.ok(refused.rows.length >= 3);
    assert.match(refused.rows.map((row) => row.detail).join("\n"), /setup\.exe/);
    await db.exec(`update company_module set status = 'planned' where module_id = 'engineering'`);
    assert.deepEqual(
      await storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "plan.dwg", bytes: DWG } }),
      ENGINEERING_NOT_FOUND,
    );
    await db.exec(`update company_module set status = 'hidden' where module_id = 'engineering'`);
    assert.deepEqual(await checkoutDrawing(sql, ada, 1), ENGINEERING_NOT_FOUND);
    const rows = await db.query<{ n: number }>(`select count(*)::int as n from drawings`);
    assert.equal(rows.rows[0]!.n, 0);
  });

  it("stores any file type, keeps the scan on every file, and enforces the shop blocklist", async () => {
    const { db, sql } = await openDb();
    for (const [filename, bytes] of [
      ["Motor.step", STEP],
      ["BOM.xlsx", XLSX],
      ["readme.txt", Buffer.from("Panel notes")],
      ["PLC-export.L5X", Buffer.from("<?xml version=\"1.0\"?><RSLogix5000Content/>")],
      ["no-extension", Buffer.from("plain")],
    ] as const) {
      const stored = await storeDrawing(sql, ada, { fieldJobId: 1, file: { filename, bytes } });
      assert.ok(stored && "drawingId" in stored, filename);
    }
    const kept = await db.query<{ original_filename: string }>(`select original_filename from drawing_revisions order by id`);
    assert.deepEqual(kept.rows.map((row) => row.original_filename), ["Motor.step", "BOM.xlsx", "readme.txt", "PLC-export.L5X", "no-extension"]);
    await assert.rejects(
      storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "BOM2.xlsx", bytes: PDF } }),
      /not a real \.XLSX/,
    );
    await assert.rejects(
      storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "spec.pdf", bytes: EXE } }),
      /program/,
    );
    await assert.rejects(
      storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "macro.txt", bytes: Buffer.from("#!/bin/sh\necho hi") } }),
      /Scripts are blocked/,
    );
    await assert.rejects(
      storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "tool.js", bytes: Buffer.from("alert(1)") } }),
      /\.JS files are blocked/,
    );
    installFileScan(async () => "infected");
    try {
      await assert.rejects(storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "Bracket.step", bytes: STEP } }));
    } finally {
      installFileScan(async () => "clean");
    }
    await db.query(`update drawing_vault_settings set blocked_extensions = '{step}' where shop_id = 'shop-a'`);
    await assert.rejects(
      storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "Bracket.step", bytes: STEP } }),
      /\.STEP files are blocked/,
    );
    await assert.rejects(
      beginDrawingUpload(sql, ada, { kind: "dwg", filename: "Bracket.STEP", totalBytes: STEP.length, fieldJobId: 1 }),
      /\.STEP files are blocked/,
    );
    const js = await storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "tool.js", bytes: Buffer.from("alert(1)") } });
    assert.ok(js && "drawingId" in js);
    await assert.rejects(
      storeDrawing(sql, ada, { fieldJobId: 1, file: { filename: "plan.dwg", bytes: EXE } }),
      /not a real \.DWG/,
    );
    await db.query(`update drawing_vault_settings set blocked_extensions = null where shop_id = 'shop-a'`);
  });

  it("stores a DWG and plot, checks out once, lets an expired lock be taken, and refuses the other person", async () => {
    const { db, sql } = await openDb();
    const stored = await storeDrawing(sql, ada, {
      fieldJobId: 1,
      file: { filename: "plan.dwg", bytes: DWG },
      plot: { filename: "plan.pdf", bytes: PDF },
      title: "Panel",
      comment: "first",
    });
    assert.ok(stored && "sha256" in stored);
    assert.equal(stored.size, DWG.length);
    assert.equal(stored.sha256.length, 64);

    const [first, second] = await Promise.allSettled([
      checkoutDrawing(sql, ada, stored.drawingId),
      checkoutDrawing(sql, bob, stored.drawingId),
    ]);
    const won = [first, second].filter((item) => item.status === "fulfilled");
    const lost = [first, second].filter((item) => item.status === "rejected");
    assert.equal(won.length, 1);
    assert.equal(lost.length, 1);
    assert.match(String((lost[0] as PromiseRejectedResult).reason), /checked out/);

    const holder = first.status === "fulfilled" ? ada : bob;
    const other = holder === ada ? bob : ada;
    await assert.rejects(
      checkInDrawing(sql, other, {
        drawingId: stored.drawingId,
        file: { filename: "plan.dwg", bytes: Buffer.from("AC1032next") },
        comment: "not mine",
      }),
      /do not have this file checked out/,
    );
    const still = await db.query<{ checked_out_by: string }>(
      `select checked_out_by from drawings where id = $1`,
      [stored.drawingId],
    );
    assert.equal(still.rows[0]!.checked_out_by, holder.userId);

    await db.query(`update drawings set checkout_expires_at = now() - interval '1 minute' where id = $1`, [stored.drawingId]);
    const taken = await checkoutDrawing(sql, other, stored.drawingId);
    assert.ok(taken && "expiresAt" in taken);
    const owner = await db.query<{ checked_out_by: string }>(
      `select checked_out_by from drawings where id = $1`,
      [stored.drawingId],
    );
    assert.equal(owner.rows[0]!.checked_out_by, other.userId);

    const checkedIn = await checkInDrawing(sql, other, {
      drawingId: stored.drawingId,
      file: { filename: "plan.dwg", bytes: Buffer.from("AC1032next") },
      comment: "second pass",
    });
    assert.ok(checkedIn && "revisionId" in checkedIn);
    const history = await drawingHistory(sql, viewer, stored.drawingId);
    assert.ok(history && "revisions" in history);
    assert.equal(history.revisions.length, 2);
    assert.equal(history.revisions[0]!.plot, true);
    assert.equal(history.revisions[1]!.comment, "second pass");
    const actions = history.events.map((event) => event.action);
    assert.ok(actions.includes("stored"));
    assert.ok(actions.includes("checked_out"));
    assert.ok(actions.includes("checked_in"));

    const latest = await downloadDrawing(sql, viewer, { drawingId: stored.drawingId });
    assert.ok(latest && "bytes" in latest);
    assert.equal(latest.bytes.toString(), "AC1032next");
    const again = await checkoutDrawing(sql, ada, stored.drawingId);
    assert.ok(again && "drawingId" in again);
    const cancelled = await cancelCheckout(sql, ada, stored.drawingId);
    assert.ok(cancelled && "drawingId" in cancelled);
    const after = await drawingHistory(sql, ada, stored.drawingId);
    assert.ok(after && "events" in after);
    assert.ok(after.events.some((event) => event.action === "checkout.cancelled" && event.detail === checkoutCancelledDetail("ada", "ada")));
    assert.equal(after.revisions.length, 2);
    assert.ok(after.events.some((event) => event.action === "downloaded"));
  });

  it("assembles a chunked DWG on the volume and keeps the size cap", async () => {
    const { sql } = await openDb();
    const bytes = Buffer.from("AC1015chunked-drawing");
    const started = await beginDrawingUpload(sql, bob, {
      kind: "dwg",
      filename: "chunk.dwg",
      totalBytes: bytes.length,
      fieldJobId: 1,
      intent: "store",
    });
    assert.ok(started && "uploadId" in started);
    const mid = bytes.subarray(0, 8);
    const rest = bytes.subarray(8);
    const partial = await receiveDrawingChunk(sql, bob, { uploadId: started.uploadId, offset: 0, bytes: mid });
    assert.ok(partial && "done" in partial);
    assert.equal(partial.done, false);
    const done = await receiveDrawingChunk(sql, bob, { uploadId: started.uploadId, offset: 8, bytes: rest });
    if (!done || !("stored" in done) || !done.stored) throw new Error("chunk did not finish");
    assert.equal(done.stored.size, bytes.length);
    const [rev] = await sql.query<{ volume_key: string }>(
      `select volume_key from drawing_revisions where drawing_id = $1`,
      [done.stored.drawingId],
    );
    const where = { dataset: "knox/crok/engineering-files", shopId: "shop-a" };
    assert.equal(host.sidecarOf(where, rev!.volume_key), undefined, "a stored drawing has no expiry");
    host.plantSidecar(where, rev!.volume_key, "1700000000");
    host.sweep(Math.floor(Date.now() / 1000) + 2 * 24 * 3600, new Set([rev!.volume_key]));
    assert.ok([...host.store.keys()].some((key) => key.endsWith(`\0${rev!.volume_key}`)), "an old sidecar on a referenced drawing is not swept");
    await assert.rejects(
      beginDrawingUpload(sql, bob, { kind: "dwg", filename: "big.dwg", totalBytes: 104857601, fieldJobId: 1 }),
      /size limit/,
    );
    await assert.rejects(checkInDrawing(sql, viewer, {
      drawingId: done.stored.drawingId,
      file: { filename: "chunk.dwg", bytes },
      comment: "no",
    }), /cannot change them/);
  });

  it("lists drawings by job, status, and the person who checked out", async () => {
    const { db, sql } = await openDb();
    await db.exec(`insert into field_jobs (shop_id, user_id, number, name) values ('shop-a', 'ada', '000200-2026', 'Second')`);
    const first = await storeDrawing(sql, bob, {
      fieldJobId: 1,
      file: { filename: "one.dwg", bytes: DWG },
      drawingNumber: "E-1",
      title: "One line",
    });
    const second = await storeDrawing(sql, bob, {
      fieldJobId: 2,
      file: { filename: "two.dwg", bytes: DWG },
      drawingNumber: "E-2",
      title: "Two line",
    });
    assert.ok(first && "drawingId" in first && second && "drawingId" in second);
    const all = await listDrawings(sql, viewer, {});
    assert.ok(all && "drawings" in all);
    assert.equal(all.drawings.length, 2);
    assert.equal(all.canView, true);
    assert.equal(all.canChange, false);
    assert.equal(all.canIssue, false);
    const byJob = await listDrawings(sql, ada, { fieldJobId: 2 });
    assert.ok(byJob && "drawings" in byJob);
    assert.equal(byJob.drawings.length, 1);
    assert.equal(byJob.drawings[0]!.drawingNumber, "E-2");
    assert.equal(byJob.canIssue, false);
    assert.equal(byJob.canSettings, false);
    const found = await listDrawings(sql, viewer, { q: "one line" });
    assert.ok(found && "drawings" in found);
    assert.equal(found.drawings.length, 1);
    assert.equal(found.drawings[0]!.drawingNumber, "E-1");
    await checkoutDrawing(sql, bob, first.drawingId);
    await db.exec(`insert into employees (shop_id, user_id, name) values ('shop-a', 'bob', 'Bob Stone'), ('shop-b', 'bob', 'Other Shop Bob')`);
    const mine = await listDrawings(sql, bob, { mine: true });
    assert.ok(mine && "drawings" in mine);
    assert.equal(mine.drawings.length, 1);
    assert.equal(mine.drawings[0]!.checkedOutBy, "bob");
    assert.equal(mine.drawings[0]!.checkedOutByName, "Bob Stone");
    const checkedOut = await listDrawings(sql, ada, { checkout: "out" });
    assert.ok(checkedOut && "drawings" in checkedOut);
    assert.equal(checkedOut.drawings.length, 1);
    assert.equal(checkedOut.drawings[0]!.drawingNumber, "E-1");
    assert.equal(checkedOut.drawings[0]!.checkedOutByName, "Bob Stone");
    const other = await listDrawings(sql, ada, { mine: true });
    assert.ok(other && "drawings" in other);
    assert.equal(other.drawings.length, 0);
    const closed = { ...viewer, access: {} };
    assert.deepEqual(await listDrawings(sql, closed, {}), ENGINEERING_NOT_FOUND);
    const settingsOnly = await listDrawings(sql, itAdmin, {});
    assert.ok(settingsOnly && "canView" in settingsOnly);
    assert.equal(settingsOnly.canView, false);
    assert.equal(settingsOnly.canSettings, true);
    assert.equal(settingsOnly.drawings.length, 0);
    assert.equal(settingsOnly.jobs.length, 0);
    const hits = await searchHoldTargets(sql, itAdmin, "one line");
    assert.ok(hits && "drawings" in hits);
    assert.equal(hits.drawings.length, 1);
    assert.equal(hits.drawings[0]!.drawingNumber, "E-1");
    assert.equal(hits.jobs.length, 0);
    assert.deepEqual(await searchHoldTargets(sql, viewer, "one"), ENGINEERING_NOT_FOUND);
    const history = await drawingHistory(sql, viewer, first.drawingId);
    assert.ok(history && "revisions" in history);
    assert.equal(history.revisions[0]!.revisionStatus, "draft");
    assert.equal(history.jobNumber, "000100-2026");
    assert.ok(history.events.some((event) => event.action === "stored"));
  });

  it("maps a duplicate drawing number to a plain sentence", async () => {
    const { sql } = await openDb();
    const first = await storeDrawing(sql, ada, {
      fieldJobId: 1,
      file: { filename: "plan.dwg", bytes: DWG },
      drawingNumber: "E-9",
    });
    assert.ok(first && "drawingId" in first);
    await assert.rejects(
      storeDrawing(sql, ada, {
        fieldJobId: 1,
        file: { filename: "other.dxf", bytes: Buffer.from("0\nSECTION\n2\nHEADER\n") },
        drawingNumber: "e-9",
      }),
      /That drawing number is already in use/,
    );
  });

  it("answers 403 when a view user uploads, renames, or moves, and 404 with no access", async () => {
    const { sql } = await openDb();
    const stored = await storeDrawing(sql, bob, {
      fieldJobId: 1,
      file: { filename: "plan.dwg", bytes: DWG },
      drawingNumber: "E-3",
    });
    assert.ok(stored && "drawingId" in stored);
    const forbidden = (err: unknown) => {
      assert.ok(err instanceof DrawingForbidden);
      assert.equal(err.status, 403);
      return true;
    };
    await assert.rejects(
      beginDrawingUpload(sql, viewer, { kind: "dwg", filename: "no.dwg", totalBytes: 12, fieldJobId: 1 }),
      forbidden,
    );
    await assert.rejects(saveDrawingFields(sql, viewer, { drawingId: stored.drawingId, drawingNumber: "E-9" }), forbidden);
    await assert.rejects(saveDrawingFields(sql, viewer, { drawingId: stored.drawingId, folderId: null }), forbidden);
    await assert.rejects(listDrawings(sql, viewer, { trash: true }), forbidden);
    await assert.rejects(listDrawings(sql, bob, { trash: true }), forbidden);
    const none: VaultActor = { ...viewer, access: { engineering: "none" } };
    assert.deepEqual(
      await storeDrawing(sql, none, { fieldJobId: 1, file: { filename: "plan.dwg", bytes: DWG } }),
      ENGINEERING_NOT_FOUND,
    );
    assert.deepEqual(await listDrawings(sql, none, { trash: true }), ENGINEERING_NOT_FOUND);
    assert.deepEqual(await saveDrawingFields(sql, none, { drawingId: stored.drawingId, drawingNumber: "E-8" }), ENGINEERING_NOT_FOUND);
  });

  it("checks in a renamed file against the checkout and names the download from the vault number", async () => {
    const { db, sql } = await openDb();
    const stored = await storeDrawing(sql, ada, {
      fieldJobId: 1,
      file: { filename: "JOB-10021.dwg", bytes: DWG },
      drawingNumber: "DWG-0001",
      revisionLabel: "B",
      title: "Conveyor",
    });
    assert.ok(stored && "drawingId" in stored);
    const locked = await checkoutDrawing(sql, ada, stored.drawingId);
    assert.ok(locked && "drawingId" in locked);

    const checkedOut = await downloadDrawing(sql, ada, { drawingId: stored.drawingId });
    assert.ok(checkedOut && "bytes" in checkedOut);
    assert.equal(checkedOut.filename, "DWG-0001_B.dwg");
    assert.equal(checkedOut.originalFilename, "JOB-10021.dwg");
    assert.match(checkedOut.contentDisposition, /attachment; filename="DWG-0001_B\.dwg"/);
    assert.doesNotMatch(checkedOut.filename, /JOB-10021/);

    await assert.rejects(
      checkInDrawing(sql, bob, {
        drawingId: stored.drawingId,
        file: { filename: "JOB-10021_B.dwg", bytes: Buffer.from("AC1032next") },
        comment: "not mine",
      }),
      /You do not have DWG-0001 checked out\./,
    );
    await assert.rejects(
      checkInDrawing(sql, ada, {
        drawingId: stored.drawingId,
        file: { filename: "sheet.pdf", bytes: PDF },
        comment: "wrong type",
      }),
      /That file is a PDF\. DWG-0001 is a DWG\. Check in a DWG file\./,
    );
    await db.query(`update drawing_vault_settings set max_bytes = 8 where shop_id = 'shop-a'`);
    await assert.rejects(
      checkInDrawing(sql, ada, {
        drawingId: stored.drawingId,
        file: { filename: "JOB-10021_B.dwg", bytes: Buffer.from("AC1032next") },
        comment: "too big",
      }),
      /That file is over the vault size limit of 8 bytes\./,
    );
    await db.query(`update drawing_vault_settings set max_bytes = 104857600 where shop_id = 'shop-a'`);

    const renamed = Buffer.from("AC1032renamed-locally");
    const checkedIn = await checkInDrawing(sql, ada, {
      drawingId: stored.drawingId,
      file: { filename: "JOB-10021_B.dwg", bytes: renamed },
      comment: "back from the field",
    });
    assert.ok(checkedIn && "revisionId" in checkedIn);
    const row = await db.query<{ drawing_number: string; revision_label: string; checked_out_by: string | null }>(
      `select drawing_number, revision_label, checked_out_by from drawings where id = $1`,
      [stored.drawingId],
    );
    assert.equal(row.rows[0]!.drawing_number, "DWG-0001");
    assert.equal(row.rows[0]!.revision_label, "C");
    assert.equal(row.rows[0]!.checked_out_by, null);
    const names = await db.query<{ filename: string }>(
      `select original_filename as filename from drawing_revisions where drawing_id = $1 order by id`,
      [stored.drawingId],
    );
    assert.deepEqual(
      names.rows.map((item) => item.filename),
      ["JOB-10021.dwg", "JOB-10021_B.dwg"],
    );
    const latest = await downloadDrawing(sql, ada, { drawingId: stored.drawingId });
    assert.ok(latest && "bytes" in latest);
    assert.equal(latest.bytes.toString(), renamed.toString());
    assert.equal(latest.filename, "DWG-0001_C.dwg");
    assert.equal(latest.originalFilename, "JOB-10021_B.dwg");
    assert.match(latest.contentDisposition, /filename="DWG-0001_C\.dwg"/);
  });

  it("maps Modified by to the employee name and uses Unknown user when there is no match", async () => {
    const { db, sql } = await openDb();
    const stored = await storeDrawing(sql, bob, {
      fieldJobId: 1,
      file: { filename: "plan.dwg", bytes: DWG },
      drawingNumber: "E-20",
    });
    assert.ok(stored && "drawingId" in stored);
    await db.exec(
      `insert into employees (shop_id, user_id, name) values
        ('shop-a', 'bob', 'Bob Stone'),
        ('shop-b', 'bob', 'Other Shop Bob')`,
    );
    const listed = await listDrawings(sql, ada, {});
    assert.ok(listed && "drawings" in listed);
    assert.equal(listed.drawings[0]!.revisionAuthor, "bob");
    assert.equal(listed.drawings[0]!.revisionAuthorName, "Bob Stone");
    await db.query(`update drawing_revisions set created_by = 'e04adb8d-7489-4c1a-9b2e-0123456789ab' where drawing_id = $1`, [
      stored.drawingId,
    ]);
    const unknown = await listDrawings(sql, ada, {});
    assert.ok(unknown && "drawings" in unknown);
    assert.equal(unknown.drawings[0]!.revisionAuthorName, "Unknown user");
  });

  it("lets the holder undo a checkout with no new revision and writes checkout.cancelled", async () => {
    const { db, sql } = await openDb();
    const stored = await storeDrawing(sql, bob, {
      fieldJobId: 1,
      file: { filename: "plan.dwg", bytes: DWG },
      drawingNumber: "E-21",
    });
    assert.ok(stored && "drawingId" in stored);
    const locked = await checkoutDrawing(sql, bob, stored.drawingId);
    assert.ok(locked && "drawingId" in locked);
    const before = await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions where drawing_id = $1`, [
      stored.drawingId,
    ]);
    const cancelled = await cancelCheckout(sql, bob, stored.drawingId);
    assert.ok(cancelled && "drawingId" in cancelled);
    const row = await db.query<{ checked_out_by: string | null }>(`select checked_out_by from drawings where id = $1`, [
      stored.drawingId,
    ]);
    assert.equal(row.rows[0]!.checked_out_by, null);
    const after = await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions where drawing_id = $1`, [
      stored.drawingId,
    ]);
    assert.equal(after.rows[0]!.n, before.rows[0]!.n);
    const history = await drawingHistory(sql, bob, stored.drawingId);
    assert.ok(history && "events" in history);
    const event = history.events.find((item) => item.action === "checkout.cancelled");
    assert.ok(event);
    assert.equal(event.actor, "bob");
    assert.equal(event.detail, checkoutCancelledDetail("bob", "bob"));
  });

  it("lets a vault admin force-release someone else's checkout, with actor and holder on the audit row", async () => {
    const { db, sql } = await openDb();
    const chief: VaultActor = {
      userId: "eve",
      shopId: "shop-a",
      role: "owner",
      isOwner: true,
      access: { engineering: "admin" },
    };
    const stored = await storeDrawing(sql, bob, {
      fieldJobId: 1,
      file: { filename: "plan.dwg", bytes: DWG },
      drawingNumber: "E-22",
    });
    assert.ok(stored && "drawingId" in stored);
    const locked = await checkoutDrawing(sql, bob, stored.drawingId);
    assert.ok(locked && "drawingId" in locked);
    const before = await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions where drawing_id = $1`, [
      stored.drawingId,
    ]);
    const cancelled = await cancelCheckout(sql, chief, stored.drawingId);
    assert.ok(cancelled && "drawingId" in cancelled);
    const row = await db.query<{ checked_out_by: string | null }>(`select checked_out_by from drawings where id = $1`, [
      stored.drawingId,
    ]);
    assert.equal(row.rows[0]!.checked_out_by, null);
    const after = await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions where drawing_id = $1`, [
      stored.drawingId,
    ]);
    assert.equal(after.rows[0]!.n, before.rows[0]!.n);
    const events = await db.query<{ action: string; actor: string; detail: string }>(
      `select action, actor, detail from drawing_events where drawing_id = $1 and action = 'checkout.cancelled'`,
      [stored.drawingId],
    );
    assert.equal(events.rows.length, 1);
    assert.equal(events.rows[0]!.actor, "eve");
    assert.equal(events.rows[0]!.detail, checkoutCancelledDetail("eve", "bob"));
  });

  it("refuses undo checkout by someone else and writes a denial row", async () => {
    const { db, sql } = await openDb();
    const stored = await storeDrawing(sql, bob, {
      fieldJobId: 1,
      file: { filename: "plan.dwg", bytes: DWG },
      drawingNumber: "E-23",
    });
    assert.ok(stored && "drawingId" in stored);
    const locked = await checkoutDrawing(sql, bob, stored.drawingId);
    assert.ok(locked && "drawingId" in locked);
    await assert.rejects(cancelCheckout(sql, ada, stored.drawingId), (err: unknown) => {
      assert.ok(err instanceof DrawingForbidden);
      assert.equal(err.status, 403);
      assert.match(err.message, /You do not have E-23 checked out/);
      return true;
    });
    await assert.rejects(cancelCheckout(sql, viewer, stored.drawingId), (err: unknown) => {
      assert.ok(err instanceof DrawingForbidden);
      assert.equal(err.status, 403);
      return true;
    });
    const row = await db.query<{ checked_out_by: string }>(`select checked_out_by from drawings where id = $1`, [
      stored.drawingId,
    ]);
    assert.equal(row.rows[0]!.checked_out_by, "bob");
    const denied = await db.query<{ action: string; actor: string; detail: string }>(
      `select action, actor, detail from drawing_events where drawing_id = $1 and action = 'denied' order by id`,
      [stored.drawingId],
    );
    assert.deepEqual(
      denied.rows.map((item) => ({ action: item.action, actor: item.actor, detail: item.detail })),
      [
        { action: "denied", actor: "ada", detail: "checkout.cancelled" },
        { action: "denied", actor: "cam", detail: "checkout.cancelled" },
      ],
    );
  });
});

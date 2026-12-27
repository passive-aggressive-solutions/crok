import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { STEP_UP_GRANT } from "../auth/mfa-methods-core.ts";
import type { Sql } from "../db.ts";
import { DrawingForbidden, ENGINEERING_NOT_FOUND } from "./gate.ts";
import { canEditVaultSettings, canIssueDrawings } from "./roles.ts";
import type { VaultActor } from "./store.ts";
import {
  approveDrawing,
  commitVaultPurge,
  forceUnlockDrawing,
  importDrawingsStub,
  issueDrawing,
  previewVaultPurge,
  restoreDrawing,
  saveVaultSettings,
  setVaultHold,
  softDeleteDrawing,
  submitDrawingReview,
} from "./workflow.ts";
import { vaultShopScope } from "./step-scope.ts";

const migration239 = readFileSync(new URL("../../../migrations/0239_drawing_vault.sql", import.meta.url), "utf8");
const migration240 = readFileSync(new URL("../../../migrations/0240_drawing_vault_upload.sql", import.meta.url), "utf8");
const migration252 = readFileSync(new URL("../../../migrations/0252_vault_blocked_extensions.sql", import.meta.url), "utf8");
const migration241 = readFileSync(new URL("../../../migrations/0241_drawing_vault_workflow.sql", import.meta.url), "utf8");
const migration259 = readFileSync(new URL("../../../migrations/0259_drawing_markup_foundation.sql", import.meta.url), "utf8");

const DEMO = { CROK_DEMO_MODE: "1", CROK_AUTH_MODE: "local" };
const LOCAL = { CROK_AUTH_MODE: "local" };
const SHA = "a".repeat(64);

const cad: VaultActor = { userId: "ada", shopId: "shop-a", role: "cad_manager", isOwner: false, access: { engineering: "admin" } };
const editor: VaultActor = { userId: "bea", shopId: "shop-a", role: "estimator", isOwner: false, access: { engineering: "edit" } };
const admin: VaultActor = { userId: "cam", shopId: "shop-a", role: "admin", isOwner: false, access: { engineering: "admin" } };
const owner: VaultActor = { userId: "dee", shopId: "shop-a", role: "viewer", isOwner: true, access: {} };
const itAdmin: VaultActor = { userId: "eli", shopId: "shop-a", role: "it_admin", isOwner: false, access: {} };
const viewer: VaultActor = { userId: "fay", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "view" } };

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
  `);
  await db.exec(migration239);
  await db.exec(migration240);
  await db.exec(migration252);
  await db.exec(migration241);
  await db.exec(migration259);
  await db.exec(`
    insert into company_module (module_id, status) values ('engineering', 'live');
    insert into field_jobs (shop_id, number, name) values ('shop-a', '100', 'Panel');
    insert into drawings (shop_id, field_job_id, status, created_by) values ('shop-a', 1, 'draft', 'ada');
    insert into drawing_revisions (shop_id, drawing_id, sha256, original_filename, created_by, revision_status)
    values ('shop-a', 1, '${SHA}', 'a.dwg', 'ada', 'draft');
  `);
  return { db, sql: asSql(db) };
}

describe("drawing workflow and step-up", () => {
  it("names the revision state when the move does not apply", async () => {
    const { sql } = await openDb();
    await assert.rejects(submitDrawingReview(sql, editor, 99), /not found/i);
    await assert.rejects(approveDrawing(sql, admin, 1), /That drawing is draft; it can't be approved/);
    await assert.rejects(issueDrawing(sql, admin, 1), /That drawing is draft; it can't be issued/);
    await submitDrawingReview(sql, editor, 1);
    await assert.rejects(submitDrawingReview(sql, editor, 1), /That drawing is review; it can't be submitted/);
    await assert.rejects(issueDrawing(sql, admin, 1), /That drawing is review; it can't be issued/);
    const doc = readFileSync(new URL("../../../docs/mfa-step-up.md", import.meta.url), "utf8");
    for (const action of ["drawing.force-unlock", "drawing.delete", "drawing.purge", "drawing.restore", "drawing.settings"]) {
      assert.match(doc, new RegExp(action.replace(".", "\\.")));
    }
    assert.match(readFileSync(new URL("./workflow.ts", import.meta.url), "utf8"), /drawingStatusFromRevisions/);
  });

  it("lets CAD Manager, Engineering admin, and the install owner issue, and not the author or IT admin", () => {
    assert.equal(canIssueDrawings({ ...cad, access: {} }), false);
    assert.equal(canIssueDrawings(cad), true);
    assert.equal(canIssueDrawings(admin), true);
    assert.equal(canIssueDrawings({ ...admin, access: {} }), false);
    assert.equal(canIssueDrawings({ ...admin, access: { engineering: "edit" } }), false);
    assert.equal(canIssueDrawings(owner), true);
    assert.equal(canIssueDrawings(editor), false);
    assert.equal(canIssueDrawings(itAdmin), false);
    assert.equal(canEditVaultSettings(itAdmin), true);
    assert.equal(canEditVaultSettings({ userId: "fay", role: "IT Manager", isOwner: false }), true);
    assert.equal(canEditVaultSettings({ userId: "gus", role: "it", isOwner: false }), false);
  });

  it("walks draft, review, approved, issued, and supersedes the previous issue", async () => {
    const { db, sql } = await openDb();
    await assert.rejects(approveDrawing(sql, editor, 1), new RegExp(DENIED_PART));
    const submitted = await submitDrawingReview(sql, editor, 1);
    assert.ok(submitted && "status" in submitted);
    assert.equal(submitted.status, "review");
    const drawingStatus = await db.query<{ status: string }>(`select status from drawings`);
    assert.equal(drawingStatus.rows[0]!.status, "review");
    await assert.rejects(approveDrawing(sql, cad, 1), /own revision/);
    await assert.rejects(approveDrawing(sql, itAdmin, 1), new RegExp(DENIED_PART));
    const approved = await approveDrawing(sql, admin, 1);
    assert.ok(approved && "status" in approved);
    await db.exec(
      `insert into drawing_revisions (shop_id, drawing_id, sha256, original_filename, created_by, revision_status)
       values ('shop-a', 1, '${SHA}', 'b.dwg', 'bea', 'approved')`,
    );
    const issued = await issueDrawing(sql, owner, 1);
    assert.ok(issued && issued.status === "issued");
    const second = await issueDrawing(sql, admin, 2);
    assert.ok(second && second.status === "issued");
    const statuses = await db.query<{ id: number; revision_status: string }>(
      `select id, revision_status from drawing_revisions order by id`,
    );
    assert.deepEqual(
      statuses.rows.map((row) => row.revision_status),
      ["superseded", "issued"],
    );
    await db.exec(`update company_module set status = 'hidden'`);
    assert.deepEqual(await submitDrawingReview(sql, editor, 2), ENGINEERING_NOT_FOUND);
  });

  it("requires step-up for unlock, delete, restore, import, and settings", async () => {
    const { db, sql } = await openDb();
    await db.exec(`update drawings set checked_out_by = 'bea', checked_out_at = now()`);
    await assert.rejects(forceUnlockDrawing(sql, cad, 1, "", LOCAL), new Error(STEP_UP_GRANT));
    const unlocked = await forceUnlockDrawing(sql, cad, 1, "", DEMO);
    assert.ok(unlocked && "drawingId" in unlocked);
    const events = await db.query<{ action: string }>(`select action from drawing_events order by id`);
    assert.equal(events.rows.at(-1)?.action, "drawing.force-unlock");
    assert.equal((await db.query<{ checked_out_by: string | null }>(`select checked_out_by from drawings`)).rows[0]!.checked_out_by, null);

    await assert.rejects(softDeleteDrawing(sql, cad, { drawingId: 1 }, "", LOCAL), new Error(STEP_UP_GRANT));
    assert.deepEqual(await softDeleteDrawing(sql, cad, { revisionId: 1 }, "", DEMO), { ok: true });
    assert.equal((await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions where deleted_at is not null`)).rows[0]!.n, 1);
    await assert.rejects(restoreDrawing(sql, cad, { revisionId: 1 }, "", LOCAL), new Error(STEP_UP_GRANT));
    assert.deepEqual(await restoreDrawing(sql, cad, { revisionId: 1 }, "", DEMO), { ok: true });

    await assert.rejects(importDrawingsStub(sql, cad, "", LOCAL), new Error(STEP_UP_GRANT));
    assert.deepEqual(await importDrawingsStub(sql, cad, "", DEMO), { imported: 0 });

    await assert.rejects(
      saveVaultSettings(sql, cad, settings(), "", LOCAL),
      new Error(STEP_UP_GRANT),
    );
    await assert.rejects(saveVaultSettings(sql, editor, settings(), "", DEMO), new RegExp(DENIED_PART));
    assert.deepEqual(await saveVaultSettings(sql, itAdmin, settings(), "", DEMO), { ok: true });
    const saved = await db.query<{ max_bytes: string }>(`select max_bytes::text as max_bytes from drawing_vault_settings`);
    assert.equal(saved.rows[0]!.max_bytes, "104857600");
    const blockedRow = await db.query<{ blocked_extensions: string[] }>(`select blocked_extensions from drawing_vault_settings`);
    assert.deepEqual(blockedRow.rows[0]!.blocked_extensions, ["exe", "bat"]);
    const audit = await db.query<{ action: string }>(`select action from drawing_events where action = 'settings'`);
    assert.equal(audit.rows.length, 1);
  });

  it("previews a purge, keeps a held drawing, and captures the rest", async () => {
    const { db, sql } = await openDb();
    await db.exec(`
      insert into drawing_vault_settings (shop_id, retention_mode, draft_prune_days) values ('shop-a', 'draft_prune', 1);
      insert into drawings (shop_id, field_job_id, legal_hold, created_by) values ('shop-a', 1, true, 'ada');
      insert into drawing_revisions (shop_id, drawing_id, sha256, original_filename, created_by, revision_status, created_at)
      values
        ('shop-a', 1, '${SHA}', 'old.dwg', 'ada', 'draft', now() - interval '10 days'),
        ('shop-a', 2, '${SHA}', 'held.dwg', 'ada', 'draft', now() - interval '10 days');
    `);
    const preview = await previewVaultPurge(sql, cad);
    assert.ok(preview && "items" in preview);
    assert.equal(preview.blocked, 1);
    assert.equal(preview.items.length, 1);
    assert.equal((await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions`)).rows[0]!.n, 3);
    await assert.rejects(commitVaultPurge(sql, cad, "", LOCAL), new Error(STEP_UP_GRANT));
    const removed = await commitVaultPurge(sql, cad, "", DEMO);
    assert.ok(removed && "removed" in removed);
    assert.equal(removed.removed, 1);
    const left = await db.query<{ filename: string }>(
      `select original_filename as filename from drawing_revisions order by id`,
    );
    assert.deepEqual(
      left.rows.map((row) => row.filename),
      ["a.dwg", "held.dwg"],
    );
    const capture = await db.query<{ n: number }>(`select count(*)::int as n from drawing_purge_capture`);
    assert.equal(capture.rows[0]!.n, 1);
  });

  it("lets edit move a drawing to trash and refuses permanent delete without admin step-up", async () => {
    const { db, sql } = await openDb();
    const forbidden = (err: unknown) => {
      assert.ok(err instanceof DrawingForbidden);
      assert.equal(err.status, 403);
      return true;
    };
    await assert.rejects(softDeleteDrawing(sql, viewer, { drawingId: 1 }, "", LOCAL), forbidden);
    await assert.rejects(softDeleteDrawing(sql, editor, { drawingId: 1 }, "", LOCAL), new Error(STEP_UP_GRANT));
    await assert.rejects(commitVaultPurge(sql, editor, "", DEMO), forbidden);
    await assert.rejects(forceUnlockDrawing(sql, editor, 1, "", DEMO), forbidden);
    await assert.rejects(restoreDrawing(sql, editor, { drawingId: 1 }, "", DEMO), forbidden);
    assert.deepEqual(await softDeleteDrawing(sql, editor, { drawingId: 1 }, "", DEMO), { ok: true });
    const gone = await db.query<{ n: number }>(`select count(*)::int as n from drawings where deleted_at is not null`);
    assert.equal(gone.rows[0]!.n, 1);
    await assert.rejects(commitVaultPurge(sql, cad, "", LOCAL), new Error(STEP_UP_GRANT));
    await assert.rejects(forceUnlockDrawing(sql, admin, 1, "", LOCAL), new Error(STEP_UP_GRANT));
  });

  it("spends a settings, hold, or purge grant only when the scope is the shop id", async () => {
    const { db, sql } = await openDb();
    await db.exec(`
      create table shop_mfa_step (
        id text primary key,
        user_id text not null,
        action text not null,
        scope text not null default '',
        method text not null,
        challenge_id text not null default '',
        expires_at timestamptz not null,
        used_at timestamptz
      );
    `);
    const grant = async (id: string, action: string, scope: string) => {
      await db.query(
        `insert into shop_mfa_step (id, user_id, action, scope, method, expires_at)
         values ($1, 'ada', $2, $3, 'passkey', now() + interval '10 minutes')`,
        [id, action, scope],
      );
    };
    const scope = vaultShopScope(cad.shopId);
    assert.equal(scope, "shop-a");
    await grant("bad-shop", "drawing.settings", "shop");
    await grant("bad-hold", "drawing.settings", "hold");
    await grant("ok-settings", "drawing.settings", scope);
    await assert.rejects(saveVaultSettings(sql, cad, settings(), "bad-shop", LOCAL), new Error(STEP_UP_GRANT));
    await assert.rejects(setVaultHold(sql, cad, { drawingId: 1, on: true }, "bad-hold", LOCAL), new Error(STEP_UP_GRANT));
    assert.deepEqual(await saveVaultSettings(sql, cad, settings(), "ok-settings", LOCAL), { ok: true });
    const saved = await db.query<{ n: number }>(`select count(*)::int as n from drawing_events where action = 'settings'`);
    assert.equal(saved.rows[0]!.n, 1);
    await grant("ok-hold", "drawing.settings", scope);
    assert.deepEqual(await setVaultHold(sql, cad, { drawingId: 1, on: true }, "ok-hold", LOCAL), { ok: true });
    const held = await db.query<{ legal_hold: boolean }>(`select legal_hold from drawings where id = 1`);
    assert.equal(held.rows[0]!.legal_hold, true);
    await grant("bad-purge", "drawing.purge", "shop");
    await grant("ok-purge", "drawing.purge", scope);
    await assert.rejects(commitVaultPurge(sql, cad, "bad-purge", LOCAL), new Error(STEP_UP_GRANT));
    assert.deepEqual(await commitVaultPurge(sql, cad, "ok-purge", LOCAL), { removed: 0 });
    await assert.rejects(saveVaultSettings(sql, editor, settings(), "ok-settings", LOCAL), new RegExp(DENIED_PART));
    const denied = await db.query<{ n: number }>(`select count(*)::int as n from drawing_events where action = 'denied' and detail = 'settings'`);
    assert.equal(denied.rows[0]!.n, 1);
  });
});

const DENIED_PART = "cannot do that";

function settings() {
  return {
    checkoutExpirySeconds: 604800,
    maxBytes: 104857600,
    retentionMode: "keep_all" as const,
    draftPruneDays: 90,
    keepLastN: 3,
    yearsAfterClose: 7,
    blockedExtensions: ["exe", "bat"],
    markupEnabled: false,
  };
}

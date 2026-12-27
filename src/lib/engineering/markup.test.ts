/**
 * Drawing markup foundation: the switch, the tables, row security, and the audit trail.
 * Tables are read as a role that cannot bypass row security. The table owner is not that role.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Sql } from "../db.ts";
import { COMPANY_TABLES } from "../company-archive-registry.ts";
import { ENGINEERING_NOT_FOUND } from "./gate.ts";
import {
  MARKUP_AUDIT,
  addMark,
  openMarkupDraft,
  markupStatus,
  removeMark,
  submitMarkupRequest,
  updateMark,
  canMarkupDrawings,
  canReviewMarkup,
  cleanTitle,
  createMarkupRequest,
  listMarkupRequests,
  markupEnabled,
  withdrawMarkupRequest,
} from "./markup.ts";
import type { VaultActor } from "./store.ts";

const read = (name: string) => readFileSync(new URL(`../../../migrations/${name}`, import.meta.url), "utf8");
const SHA = "b".repeat(64);
const NEW_TABLES = ["drawing_markup_requests", "drawing_markup_marks", "drawing_markup_comments"] as const;

const viewer: VaultActor = { userId: "vic", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "view" } };
const viewer2: VaultActor = { userId: "val", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "view" } };
const editor: VaultActor = { userId: "ed", shopId: "shop-a", role: "estimator", isOwner: false, access: { engineering: "edit" } };
const nobody: VaultActor = { userId: "nel", shopId: "shop-a", role: "viewer", isOwner: false, access: { engineering: "none" } };
const otherShop: VaultActor = { userId: "zed", shopId: "shop-b", role: "cad_manager", isOwner: false, access: { engineering: "admin" } };

type Pg = {
  exec: (text: string) => Promise<unknown>;
  query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
};

function asSql(db: Pg): Sql {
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
    "0252_vault_blocked_extensions.sql",
    "0259_drawing_markup_foundation.sql",
  ]) {
    await db.exec(read(name));
  }
  await db.exec(`
    insert into company_module (module_id, status, installed, ready) values ('engineering', 'live', true, true);
    insert into field_jobs (shop_id, number, name) values ('shop-a', '100', 'Panel'), ('shop-b', '200', 'Other');
    insert into drawings (shop_id, field_job_id, status, created_by) values ('shop-a', 1, 'draft', 'ada'), ('shop-b', 2, 'draft', 'zed');
    insert into drawing_revisions (shop_id, drawing_id, sha256, original_filename, created_by) values
      ('shop-a', 1, '${SHA}', 'a.dwg', 'ada'), ('shop-b', 2, '${SHA}', 'b.dwg', 'zed');
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'crok_eng_rls') then
        create role crok_eng_rls nologin nosuperuser nobypassrls;
      end if;
    end $$;
    grant usage on schema public to crok_eng_rls;
    grant select, insert, update, delete on all tables in schema public to crok_eng_rls;
    grant usage, select on all sequences in schema public to crok_eng_rls;
  `);
  return db as unknown as Pg;
}

async function turnOn(db: Pg, shop = "shop-a") {
  await db.query(
    `insert into drawing_vault_settings (shop_id, markup_enabled) values ($1, true)
     on conflict (shop_id) do update set markup_enabled = true`,
    [shop],
  );
}

/** One transaction as the non-bypass role, with the shop set the way withShopScope sets it. */
async function scoped<T>(db: Pg, shopId: string | null, fn: (sql: Sql) => Promise<T>): Promise<T> {
  await db.exec(`begin`);
  try {
    await db.exec(`set local role crok_eng_rls`);
    if (shopId) await db.query(`select set_config('crok.shop_id', $1, true)`, [shopId]);
    const out = await fn(asSql(db));
    await db.exec(`commit`);
    return out;
  } catch (err) {
    await db.exec(`rollback`);
    throw err;
  }
}

describe("drawing markup foundation", () => {
  it("is off by default and answers with the unknown-path 404 until a shop turns it on", async () => {
    const db = await openDb();
    assert.equal(await markupEnabled(asSql(db), "shop-a"), false);
    assert.equal(await createMarkupRequest(asSql(db), viewer, { drawingId: 1 }), ENGINEERING_NOT_FOUND);
    assert.equal(await listMarkupRequests(asSql(db), viewer, 1), ENGINEERING_NOT_FOUND);
    assert.equal(await withdrawMarkupRequest(asSql(db), viewer, 1), ENGINEERING_NOT_FOUND);
    const none = await db.query<{ n: number }>(`select count(*)::int as n from drawing_markup_requests`);
    assert.equal(none.rows[0]!.n, 0);
    await turnOn(db, "shop-b");
    assert.equal(await markupEnabled(asSql(db), "shop-a"), false, "another shop's switch does not count");
    await turnOn(db);
    assert.equal(await markupEnabled(asSql(db), "shop-a"), true);
  });

  it("stays closed with the module, even when the switch is on", async () => {
    const db = await openDb();
    await turnOn(db);
    await db.exec(`update company_module set status = 'planned' where module_id = 'engineering'`);
    assert.equal(await createMarkupRequest(asSql(db), viewer, { drawingId: 1 }), ENGINEERING_NOT_FOUND);
  });

  it("lets a viewer draft a request on the newest revision and keeps the draft private", async () => {
    const db = await openDb();
    await turnOn(db);
    await db.exec(`insert into drawing_revisions (shop_id, drawing_id, sha256, original_filename, created_by) values ('shop-a', 1, '${"c".repeat(64)}', 'a2.dwg', 'ada')`);
    const made = await createMarkupRequest(asSql(db), viewer, { drawingId: 1, title: "  Move\u0000 the label  " });
    assert.deepEqual(made, { ok: true, requestId: "1", status: "draft" });
    const row = await db.query<{ base_revision_id: string; base_sha256: string; title: string; status: string }>(
      `select base_revision_id::text, base_sha256, title, status from drawing_markup_requests`,
    );
    assert.equal(row.rows[0]!.base_revision_id, "3");
    assert.equal(row.rows[0]!.base_sha256, "c".repeat(64));
    assert.equal(row.rows[0]!.title, "Move  the label");
    const mine = await listMarkupRequests(asSql(db), viewer, 1);
    assert.ok("ok" in mine && mine.ok && mine.requests.length === 1 && mine.requests[0]!.mine);
    const theirs = await listMarkupRequests(asSql(db), viewer2, 1);
    assert.ok("ok" in theirs && theirs.ok && theirs.requests.length === 0, "a draft is private to its author");
    const events = await db.query<{ action: string }>(`select action from drawing_events where action like 'markup.%'`);
    assert.deepEqual(events.rows.map((r) => r.action), [MARKUP_AUDIT.created]);
  });

  it("keeps a denial row, because a refusal is returned and the transaction commits", async () => {
    const db = await openDb();
    await turnOn(db);
    const noAccess = await scoped(db, "shop-a", (sql) => createMarkupRequest(sql, nobody, { drawingId: 1 }));
    assert.ok("denied" in noAccess && noAccess.denied);
    const switchOff = await scoped(db, "shop-b", (sql) => createMarkupRequest(sql, otherShop, { drawingId: 1 }));
    assert.equal(switchOff, ENGINEERING_NOT_FOUND, "a shop with the switch off gets the 404 and no audit row");
    await turnOn(db, "shop-b");
    const crossShop = await scoped(db, "shop-b", (sql) => createMarkupRequest(sql, otherShop, { drawingId: 1 }));
    assert.ok("denied" in crossShop && crossShop.denied);
    const events = await db.query<{ shop_id: string; actor: string; detail: string }>(
      `select shop_id, actor, detail from drawing_events where action = 'markup.denied' order by id`,
    );
    assert.equal(events.rows.length, 2);
    assert.deepEqual(events.rows.map((r) => r.shop_id), ["shop-a", "shop-b"]);
    assert.match(events.rows[1]!.detail, /not found in this shop/);
    const requests = await db.query<{ n: number }>(`select count(*)::int as n from drawing_markup_requests`);
    assert.equal(requests.rows[0]!.n, 0);
  });

  it("lets only the author withdraw, and logs the refusal", async () => {
    const db = await openDb();
    await turnOn(db);
    await createMarkupRequest(asSql(db), viewer, { drawingId: 1, title: "t" });
    const notMine = await withdrawMarkupRequest(asSql(db), viewer2, 1);
    assert.ok("denied" in notMine && /not found/.test(notMine.message), "another person's draft is invisible");
    await db.exec(`update drawing_markup_requests set status = 'submitted'`);
    const stillNot = await withdrawMarkupRequest(asSql(db), editor, 1);
    assert.ok("denied" in stillNot && /Only the person who made/.test(stillNot.message));
    const done = await withdrawMarkupRequest(asSql(db), viewer, 1);
    assert.deepEqual(done, { ok: true, requestId: "1", status: "withdrawn" });
    const again = await withdrawMarkupRequest(asSql(db), viewer, 1);
    assert.ok("denied" in again && /withdrawn; it can't be withdrawn/.test(again.message));
    const actions = await db.query<{ action: string }>(`select action from drawing_events where action like 'markup.%' order by id`);
    assert.deepEqual(actions.rows.map((r) => r.action), ["markup.created", "markup.denied", "markup.denied", "markup.withdrawn"]);
  });

  it("isolates each shop with FORCE row security on every new table", async () => {
    const db = await openDb();
    await turnOn(db);
    await turnOn(db, "shop-b");
    await scoped(db, "shop-a", (sql) => createMarkupRequest(sql, viewer, { drawingId: 1, title: "A" }));
    await scoped(db, "shop-b", (sql) => createMarkupRequest(sql, otherShop, { drawingId: 2, title: "B" }));
    await db.exec(`
      insert into drawing_markup_marks (shop_id, request_id, seq, kind) values ('shop-a', 1, 1, 'note'), ('shop-b', 2, 1, 'note');
      insert into drawing_markup_comments (shop_id, request_id, author, body) values ('shop-a', 1, 'vic', 'x'), ('shop-b', 2, 'zed', 'y');
    `);
    const flags = await db.query<{ relname: string; rls: boolean; forced: boolean; policies: number }>(
      `select c.relname, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
              (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies
         from pg_class c where c.relname = any($1) order by c.relname`,
      [[...NEW_TABLES]],
    );
    assert.equal(flags.rows.length, NEW_TABLES.length);
    for (const row of flags.rows) {
      assert.equal(row.rls, true, row.relname);
      assert.equal(row.forced, true, `FORCE RLS missing on ${row.relname}`);
      assert.equal(row.policies, 1, row.relname);
    }
    for (const table of NEW_TABLES) {
      const a = await scoped(db, "shop-a", (sql) => sql.query<{ shop_id: string }>(`select shop_id from ${table}`));
      assert.ok(a.length >= 1 && a.every((r) => r.shop_id === "shop-a"), table);
      const none = await scoped(db, null, (sql) => sql.query(`select 1 from ${table}`));
      assert.equal(none.length, 0, `${table} with no shop set`);
    }
    await assert.rejects(
      scoped(db, "shop-a", (sql) => sql.query(`insert into drawing_markup_requests (shop_id, drawing_id, base_revision_id) values ('shop-b', 2, 2)`)),
      /row-level security/i,
    );
  });

  it("holds the shape: kinds, freehand stays manual, handles are hex, sizes are capped", async () => {
    const db = await openDb();
    await db.exec(`insert into drawing_markup_requests (shop_id, drawing_id, base_revision_id) values ('shop-a', 1, 1)`);
    const mark = (cols: string, vals: string) =>
      db.exec(`insert into drawing_markup_marks (shop_id, request_id, seq, ${cols}) values ('shop-a', 1, 1, ${vals})`);
    await assert.rejects(mark("kind", "'scribble'"), /kind_chk/);
    await assert.rejects(mark("kind, apply_class", "'freehand', 'auto'"), /freehand_chk/);
    await assert.rejects(mark("kind, handle", "'delete', 'ZZ'"), /handle_chk/);
    await assert.rejects(mark("kind, payload", `'note', '{"t":"${"x".repeat(5000)}"}'`), /payload_chk/);
    await mark("kind, handle, apply_class", "'delete', '1F2', 'auto'");
    await assert.rejects(mark("kind", "'note'"), /seq_uniq|duplicate/i);
    await assert.rejects(db.exec(`update drawing_markup_requests set status = 'done'`), /status_chk/);
    await assert.rejects(db.exec(`insert into drawing_markup_comments (shop_id, request_id, body) values ('shop-a', 1, '')`), /body_chk/);
  });

  it("cascades with the request and never touches the drawing", async () => {
    const db = await openDb();
    await db.exec(`insert into drawing_markup_requests (shop_id, drawing_id, base_revision_id) values ('shop-a', 1, 1)`);
    await db.exec(`insert into drawing_markup_marks (shop_id, request_id, seq, kind) values ('shop-a', 1, 1, 'note')`);
    await db.exec(`delete from drawing_markup_requests`);
    const marks = await db.query<{ n: number }>(`select count(*)::int as n from drawing_markup_marks`);
    assert.equal(marks.rows[0]!.n, 0);
    const revs = await db.query<{ n: number }>(`select count(*)::int as n from drawing_revisions`);
    assert.equal(revs.rows[0]!.n, 2);
  });

  it("runs its down path twice with no error and leaves the drawing tables", async () => {
    const db = await openDb();
    await db.exec(`create table _migrations (name text primary key); insert into _migrations values ('0259_drawing_markup_foundation.sql')`);
    const down = read("down/0259_drawing_markup_foundation.sql");
    await db.exec(down);
    await db.exec(down);
    const left = await db.query<{ n: number }>(`select count(*)::int as n from pg_class where relname like 'drawing_markup_%'`);
    assert.equal(left.rows[0]!.n, 0);
    const col = await db.query<{ n: number }>(
      `select count(*)::int as n from information_schema.columns where table_name = 'drawing_vault_settings' and column_name = 'markup_enabled'`,
    );
    assert.equal(col.rows[0]!.n, 0);
    const drawings = await db.query<{ n: number }>(`select count(*)::int as n from drawings`);
    assert.equal(drawings.rows[0]!.n, 2);
    const mig = await db.query<{ n: number }>(`select count(*)::int as n from _migrations`);
    assert.equal(mig.rows[0]!.n, 0);
  });

  it("registers every new table with the company archive under engineering", () => {
    for (const table of NEW_TABLES) {
      const row = COMPANY_TABLES.find((t) => t.table === table);
      assert.ok(row, table);
      assert.equal(row!.owner, "engineering");
    }
  });

  it("splits who may mark up from who may review", () => {
    assert.equal(canMarkupDrawings(viewer), true);
    assert.equal(canMarkupDrawings(nobody), false);
    assert.equal(canReviewMarkup(viewer), false);
    assert.equal(canReviewMarkup(editor), true);
    assert.equal(cleanTitle("x".repeat(500)).length, 200);
  });

  it("states the migration header and the switch in the file itself", () => {
    const text = read("0259_drawing_markup_foundation.sql");
    assert.match(text, /markup_enabled boolean not null default false/);
    for (const table of NEW_TABLES) {
      assert.match(text, new RegExp(`alter table ${table} force row level security`));
    }
  });
});

const BOX = { minX: 20, minY: 40, maxX: 49, maxY: 44 };
const textMark = (over: Record<string, unknown> = {}) => ({
  kind: "change_text",
  handle: "1E",
  entityType: "TEXT",
  entityLayer: "TEXT",
  fingerprint: "0123456789abcdef",
  geometry: { box: BOX },
  payload: { oldText: "Sheet 1 of 3", newText: "Sheet 1 of 4" },
  ...over,
});

describe("drawing markup screens: draft, marks, submit", () => {
  async function ready() {
    const db = await openDb();
    await turnOn(db);
    return { db, sql: asSql(db) };
  }

  it("shows the Markup button only when the module is open, the switch is on, and the person can view", async () => {
    const db = await openDb();
    assert.deepEqual(await markupStatus(asSql(db), viewer), { enabled: false });
    await turnOn(db);
    assert.deepEqual(await markupStatus(asSql(db), viewer), { enabled: true });
    assert.deepEqual(await markupStatus(asSql(db), nobody), { enabled: false });
    await db.exec(`update company_module set status = 'planned' where module_id = 'engineering'`);
    assert.deepEqual(await markupStatus(asSql(db), viewer), { enabled: false });
  });

  it("opens one draft per person and drawing, on the newest revision only", async () => {
    const { db, sql } = await ready();
    const first = await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 });
    assert.ok("ok" in first && first.ok && first.request.status === "draft" && first.marks.length === 0);
    const again = await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 });
    assert.ok("ok" in again && again.ok && again.request.id === (first as { request: { id: string } }).request.id, "the same draft comes back");
    const other = await openMarkupDraft(sql, viewer2, { drawingId: 1, revisionId: 1 });
    assert.ok("ok" in other && other.ok && other.request.id !== again.request.id, "each person has their own");
    await db.exec(`insert into drawing_revisions (shop_id, drawing_id, sha256, original_filename, created_by) values ('shop-a', 1, '${"d".repeat(64)}', 'a2.dwg', 'ada')`);
    const old = await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 });
    assert.ok("denied" in old && /newest revision/.test(old.message));
    const fresh = await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 3 });
    assert.ok("ok" in fresh && fresh.ok && fresh.request.id !== again.request.id, "a new draft starts on the new revision");
  });

  it("adds marks in order, works out the apply class itself, and returns them with the draft", async () => {
    const { sql } = await ready();
    const opened = await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 });
    assert.ok("ok" in opened && opened.ok);
    const rid = opened.request.id;
    const a = await addMark(sql, viewer, rid, textMark({ applyClass: "manual" }));
    assert.ok("ok" in a && a.ok && a.mark.seq === 1 && a.mark.applyClass === "auto", "the screen cannot choose the class");
    const b = await addMark(sql, viewer, rid, { kind: "delete", handle: "21", entityType: "INSERT", geometry: { box: BOX } });
    assert.ok("ok" in b && b.ok && b.mark.seq === 2 && b.mark.applyClass === "assisted");
    const c = await addMark(sql, viewer, rid, { kind: "note", geometry: { at: { x: 5, y: 5 } }, payload: { text: "Check clearance" } });
    assert.ok("ok" in c && c.ok && c.mark.applyClass === "manual");
    const d = await addMark(sql, viewer, rid, { kind: "cloud", geometry: { points: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }, { x: 0, y: 9 }] }, payload: { tag: "R2" } });
    assert.ok("ok" in d && d.ok && d.mark.seq === 4 && d.mark.applyClass === "auto" && d.mark.geometry.points?.length === 4);
    const back = await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 });
    assert.ok("ok" in back && back.ok && back.marks.map((m) => m.kind).join() === "change_text,delete,note,cloud");
    assert.equal(back.marks[0]!.payload.newText, "Sheet 1 of 4");
  });

  it("edits the text of a mark and recomputes its class, and removes a mark", async () => {
    const { sql } = await ready();
    const o = await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 });
    assert.ok("ok" in o && o.ok);
    const rid = o.request.id;
    const added = await addMark(sql, viewer, rid, { kind: "note", geometry: { at: { x: 1, y: 1 } }, payload: { text: "First" } });
    assert.ok("ok" in added && added.ok);
    const edited = await updateMark(sql, viewer, rid, added.mark.id, { payload: { text: "Second", placeInDrawing: true } });
    assert.ok("ok" in edited && edited.ok && edited.mark.payload.text === "Second" && edited.mark.applyClass === "auto");
    const empty = await updateMark(sql, viewer, rid, added.mark.id, { payload: { text: "  " } });
    assert.ok("denied" in empty && /Type the note/.test(empty.message));
    const gone = await removeMark(sql, viewer, rid, added.mark.id);
    assert.ok("ok" in gone && gone.ok);
    const missing = await removeMark(sql, viewer, rid, added.mark.id);
    assert.ok("denied" in missing && /not found/.test(missing.message));
  });

  it("refuses a bad mark with its reason and holds the 500 mark cap", async () => {
    const { db, sql } = await ready();
    const o = await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 });
    assert.ok("ok" in o && o.ok);
    const rid = o.request.id;
    const bad = await addMark(sql, viewer, rid, textMark({ handle: "ZZ" }));
    assert.ok("denied" in bad && /handle/.test(bad.message));
    const freehand = await addMark(sql, viewer, rid, { kind: "freehand", geometry: {} });
    assert.ok("denied" in freehand && /not available/.test(freehand.message));
    await db.exec(`insert into drawing_markup_marks (shop_id, request_id, seq, kind) select 'shop-a', ${rid}, g, 'note' from generate_series(1, 500) g`);
    const over = await addMark(sql, viewer, rid, { kind: "note", geometry: { at: { x: 1, y: 1 } }, payload: { text: "x" } });
    assert.ok("denied" in over && /up to 500/.test(over.message));
  });

  it("keeps a draft private: another person, another shop, and a stranger all get the same answer, and it is logged", async () => {
    const { db } = await ready();
    await turnOn(db, "shop-b");
    const own = await scoped(db, "shop-a", (sql) => openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 }));
    assert.ok("ok" in own && own.ok);
    const rid = own.request.id;
    const spy = await scoped(db, "shop-a", (sql) => addMark(sql, viewer2, rid, { kind: "note", geometry: { at: { x: 1, y: 1 } }, payload: { text: "x" } }));
    assert.ok("denied" in spy && /not found/.test(spy.message));
    const cross = await scoped(db, "shop-b", (sql) => addMark(sql, otherShop, rid, { kind: "note", geometry: { at: { x: 1, y: 1 } }, payload: { text: "x" } }));
    assert.ok("denied" in cross && /not found/.test(cross.message));
    const stranger = await scoped(db, "shop-a", (sql) => submitMarkupRequest(sql, nobody, rid, "x"));
    assert.ok("denied" in stranger);
    const peek = await scoped(db, "shop-a", (sql) => openMarkupDraft(sql, nobody, { drawingId: 1, revisionId: 1 }));
    assert.ok("denied" in peek);
    const rows = await db.query<{ n: number }>(`select count(*)::int as n from drawing_markup_marks`);
    assert.equal(rows.rows[0]!.n, 0, "nothing was written by the refused calls");
    const events = await db.query<{ shop_id: string; actor: string }>(`select shop_id, actor from drawing_events where action = 'markup.denied' order by id`);
    assert.deepEqual(events.rows.map((r) => `${r.shop_id}:${r.actor}`), ["shop-a:val", "shop-b:zed", "shop-a:nel", "shop-a:nel"]);
  });

  it("submits a draft with at least one mark, locks it, logs it, and starts a fresh draft", async () => {
    const { db, sql } = await ready();
    const o = await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 });
    assert.ok("ok" in o && o.ok);
    const rid = o.request.id;
    const none = await submitMarkupRequest(sql, viewer, rid, "t");
    assert.ok("denied" in none && /at least one mark/.test(none.message));
    const m = await addMark(sql, viewer, rid, textMark());
    assert.ok("ok" in m && m.ok);
    const done = await submitMarkupRequest(sql, viewer, rid, "  Fix\u0000 the sheet count ");
    assert.deepEqual(done, { ok: true, requestId: rid, status: "submitted", marks: 1 });
    const row = await db.query<{ status: string; title: string; submitted_at: string | null }>(`select status, title, submitted_at from drawing_markup_requests where id = ${rid}`);
    assert.equal(row.rows[0]!.status, "submitted");
    assert.equal(row.rows[0]!.title, "Fix  the sheet count");
    assert.ok(row.rows[0]!.submitted_at);
    const locked = await addMark(sql, viewer, rid, textMark({ handle: "1F" }));
    assert.ok("denied" in locked && /submitted; its marks can't be changed/.test(locked.message));
    const rm = await removeMark(sql, viewer, rid, (m as { mark: { id: string } }).mark.id);
    assert.ok("denied" in rm);
    const again = await submitMarkupRequest(sql, viewer, rid, "x");
    assert.ok("denied" in again);
    const events = await db.query<{ action: string; detail: string }>(`select action, detail from drawing_events where action = 'markup.submitted'`);
    assert.deepEqual(events.rows, [{ action: "markup.submitted", detail: `request ${rid}, 1 mark` }]);
    const next = await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 });
    assert.ok("ok" in next && next.ok && next.request.id !== rid && next.marks.length === 0);
    const reviewer = await listMarkupRequests(asSql(db), editor, 1);
    assert.ok("ok" in reviewer && reviewer.ok && reviewer.requests.length === 1 && reviewer.requests[0]!.status === "submitted", "the CAD group sees the submitted request and not the new draft");
  });

  it("answers the unknown-path 404 for every call while the switch is off", async () => {
    const db = await openDb();
    const sql = asSql(db);
    assert.equal(await openMarkupDraft(sql, viewer, { drawingId: 1, revisionId: 1 }), ENGINEERING_NOT_FOUND);
    assert.equal(await addMark(sql, viewer, 1, textMark()), ENGINEERING_NOT_FOUND);
    assert.equal(await updateMark(sql, viewer, 1, 1, {}), ENGINEERING_NOT_FOUND);
    assert.equal(await removeMark(sql, viewer, 1, 1), ENGINEERING_NOT_FOUND);
    assert.equal(await submitMarkupRequest(sql, viewer, 1, "t"), ENGINEERING_NOT_FOUND);
  });

  it("registers its handlers on the signed-in API and nowhere public", () => {
    const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
    for (const name of ["getMarkupStatus", "openMarkupDraftFile", "saveMarkupMarkFile", "removeMarkupMarkFile", "submitMarkupRequestFile"]) {
      const at = api.indexOf(`export const ${name}`);
      assert.ok(at > 0, name);
      assert.match(api.slice(at, at + 400), /authMiddleware/, name);
    }
  });
});

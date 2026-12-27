import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { claimNextBid, claimNextModalix, claimNextReceipt, matchRowShop, resolveDocumentShop, shopGate, shopIdOk, type Query } from "./document-shop.ts";

describe("document shop claims", () => {
  let q: Query;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table documents (
        id serial primary key,
        user_id text not null,
        shop_id text not null default '',
        kind text,
        status text not null default 'queued',
        filename text not null,
        facts text not null default '{}',
        file_data bytea,
        storage_key text,
        score_card_id int,
        industry_id int,
        project_id int,
        digest_device text not null default '',
        modalix_state text not null default '',
        modalix_tries int not null default 0,
        updated_at timestamptz not null default now()
      );
      insert into documents (user_id, shop_id, kind, status, filename, facts)
        values ('legacy', '', 'bid', 'queued', 'legacy-bid.pdf', 'LEGACY-BID');
      insert into documents (user_id, shop_id, kind, status, filename, facts)
        values ('legacy', '', 'expense', 'queued', 'legacy-receipt.jpg', 'LEGACY-RECEIPT');
    `);
    await db.exec(readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0118_documents_shop_id.sql"), "utf8"));
    await db.exec(`
      insert into documents (user_id, shop_id, kind, status, filename, facts)
        values ('ada', 'shop-a', 'bid', 'queued', 'a-bid.pdf', 'SHOP-A-BID');
      insert into documents (user_id, shop_id, kind, status, filename, facts)
        values ('zed', 'shop-b', 'bid', 'queued', 'b-bid.pdf', 'SHOP-B-BID');
      insert into documents (user_id, shop_id, kind, status, filename, facts)
        values ('ada', 'shop-1', 'expense', 'queued', 'one.jpg', 'SHOP-ONE-RECEIPT');
      insert into documents (user_id, shop_id, kind, status, filename, facts)
        values ('zed', 'shop-2', 'expense', 'queued', 'two.jpg', 'SHOP-TWO-RECEIPT');
      insert into documents (user_id, shop_id, kind, status, filename, facts, modalix_state)
        values ('ada', 'shop-1', 'expense', 'queued', 'edgekit.jpg', 'SHOP-ONE-EDGEKIT', '');
    `);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("accepts a real shop id and rejects a blank one", () => {
    assert.equal(shopIdOk("shop-a"), true);
    assert.equal(shopIdOk(""), false);
    assert.equal(shopIdOk("  "), false);
    assert.equal(shopIdOk(null), false);
  });

  it("an omitted shopId uses the row, and a blank row stays writable", async () => {
    const shop = await q<{ id: number }>(`select id from documents where filename = 'a-bid.pdf'`);
    assert.deepEqual(await resolveDocumentShop(q, shop[0]!.id, ""), { ok: true, shopId: "shop-a" });
    assert.deepEqual(await resolveDocumentShop(q, shop[0]!.id, "shop-a"), { ok: true, shopId: "shop-a" });
    assert.deepEqual(await resolveDocumentShop(q, shop[0]!.id, "shop-b"), {
      ok: false,
      reason: "mismatch",
      claimedShopId: "shop-a",
    });
    const legacy = await q<{ id: number }>(`select id from documents where filename = 'legacy-bid.pdf'`);
    assert.deepEqual(await resolveDocumentShop(q, legacy[0]!.id, ""), { ok: true, shopId: "" });
    assert.deepEqual(await resolveDocumentShop(q, legacy[0]!.id, "shop-a"), { ok: true, shopId: "" });
    assert.equal((await resolveDocumentShop(q, 99999, "")).ok, false);
    const missed = await q(
      `update documents set facts = facts where id = $1 and ${matchRowShop("shop_id", "$2")} returning id`,
      [shop[0]!.id, "shop-b"],
    );
    assert.equal(missed.length, 0);
    const wrote = await q(
      `update documents set facts = facts where id = $1 and ${matchRowShop("shop_id", "$2")} returning id`,
      [legacy[0]!.id, ""],
    );
    assert.equal(wrote.length, 1);
  });

  it("claims the oldest bid, including a blank shop, and a foreign complete changes nothing", async () => {
    const legacy = await claimNextBid(q);
    assert.ok(legacy);
    assert.equal(legacy.shop_id, "");
    assert.equal(legacy.filename, "legacy-bid.pdf");
    const first = await claimNextBid(q);
    assert.ok(first);
    assert.equal(first.shop_id, "shop-a");
    assert.equal(first.filename, "a-bid.pdf");
    assert.equal(first.facts, "SHOP-A-BID");
    assert.equal(await shopGate(q, first.id, "shop-b"), "mismatch");
    assert.equal(await shopGate(q, first.id, "shop-a"), "ok");
    assert.equal(await shopGate(q, 99999, "shop-a"), "missing");
    const missed = await q<{ id: number }>(
      `update documents set status = 'done' where id = $1 and shop_id = $2 returning id`,
      [first.id, "shop-b"],
    );
    assert.equal(missed.length, 0);
    const still = await q<{ status: string; facts: string }>(`select status, facts from documents where id = $1`, [first.id]);
    assert.equal(still[0]?.status, "ocr");
    assert.equal(still[0]?.facts, "SHOP-A-BID");
    const done = await q<{ status: string }>(
      `update documents set status = 'done' where id = $1 and shop_id = $2 returning status`,
      [first.id, "shop-a"],
    );
    assert.equal(done[0]?.status, "done");

    const second = await claimNextBid(q);
    assert.equal(second?.shop_id, "shop-b");
    assert.equal(second?.facts, "SHOP-B-BID");
    assert.equal(await claimNextBid(q), null);
    const legacyRow = await q<{ status: string }>(`select status from documents where filename = 'legacy-bid.pdf'`);
    assert.equal(legacyRow[0]?.status, "ocr");
  });

  it("a new row needs a shop, and a blank shop cannot be written back", async () => {
    await assert.rejects(
      q(`insert into documents (user_id, shop_id, kind, filename) values ('ada', '', 'bid', 'nope.pdf')`),
      /shop/,
    );
    await assert.rejects(q(`update documents set shop_id = '' where filename = 'b-bid.pdf'`), /shop/);
    const renamed = await q<{ filename: string }>(
      `update documents set filename = 'b-bid-renamed.pdf' where filename = 'b-bid.pdf' and shop_id = 'shop-b' returning filename`,
    );
    assert.equal(renamed[0]?.filename, "b-bid-renamed.pdf");
  });

  it("claims one receipt shop at a time, and still claims a blank shop", async () => {
    const legacy = await claimNextReceipt(q, false);
    assert.ok(legacy);
    assert.equal(legacy.shop_id, "");
    assert.equal(legacy.filename, "legacy-receipt.jpg");
    const first = await claimNextReceipt(q, false);
    assert.ok(first);
    assert.equal(first.shop_id, "shop-1");
    assert.equal(first.facts, "SHOP-ONE-RECEIPT");
    assert.notEqual(first.facts, "SHOP-TWO-RECEIPT");
    const second = await claimNextReceipt(q, false);
    assert.equal(second?.shop_id, "shop-2");
    assert.equal(second?.facts, "SHOP-TWO-RECEIPT");
    const edgekit = await claimNextModalix(q);
    assert.equal(edgekit?.filename, "edgekit.jpg");
    assert.equal(edgekit?.shop_id, "shop-1");
    const legacyRow = await q<{ status: string }>(`select status from documents where filename = 'legacy-receipt.jpg'`);
    assert.equal(legacyRow[0]?.status, "ocr");
  });
});

describe("document shop backfill", () => {
  it("fills a shop only when the job, seat, or owner is unambiguous", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table employees (id serial primary key, user_id text, shop_id text);
      create table company (shop_id text);
      create table projects (id serial primary key, user_id text, number text);
      create table field_jobs (id serial primary key, user_id text, shop_id text, source_project_id int, number text);
      create table expense_items (id serial primary key, user_id text, project_id int, document_id int);
      create table account_items (id serial primary key, user_id text, employee_id int, document_id int);
      create table documents (
        id serial primary key,
        user_id text not null,
        shop_id text not null default '',
        employee_id int,
        project_id int,
        filename text not null,
        status text not null default 'queued'
      );
      insert into employees (user_id, shop_id) values
        ('ada', 'seat-a'),
        ('ada', 'seat-b'),
        ('beau', 'only-beau'),
        ('pat', 'proj-person');
      insert into company (shop_id) values ('owner-shop');
      insert into projects (id, user_id, number) values
        (10, 'owner-shop', 'J10'),
        (11, 'pat', 'J11'),
        (12, 'not-a-shop', 'J12'),
        (13, 'ada', 'J13');
      insert into field_jobs (user_id, shop_id, source_project_id, number) values
        ('not-a-shop', 'field-shop', 12, 'F12'),
        ('ada', 'field-a', 13, 'F13a'),
        ('ada', 'field-b', 13, 'F13b');
      insert into documents (user_id, shop_id, employee_id, project_id, filename) values
        ('ada', '', 2, null, 'seat.pdf'),
        ('beau', '', null, null, 'beau.pdf'),
        ('ada', '', null, null, 'ada-blank.pdf'),
        ('owner-shop', '', null, null, 'owner.pdf'),
        ('ghost1', '', null, 10, 'proj-shop.pdf'),
        ('ghost2', '', null, 11, 'proj-person.pdf'),
        ('ada', '', null, 12, 'field.pdf'),
        ('ada', '', null, 13, 'field-ambiguous.pdf'),
        ('beau', 'keep-me', null, null, 'keep.pdf'),
        ('ghost3', '', null, null, 'expense.pdf'),
        ('ghost4', '', null, null, 'account.pdf'),
        ('ghost5', '', null, null, 'orphan.pdf');
    `);
    const ids = async (name: string) =>
      (await db.query<{ id: number }>(`select id from documents where filename = $1`, [name])).rows[0]!.id;
    await db.exec(
      `insert into expense_items (user_id, project_id, document_id) values ('owner-shop', 10, ${await ids("expense.pdf")})`,
    );
    await db.exec(
      `insert into account_items (user_id, employee_id, document_id) values ('pat', 4, ${await ids("account.pdf")})`,
    );
    await db.exec(readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0118_documents_shop_id.sql"), "utf8"));
    const shop = async (name: string) =>
      (await db.query<{ shop_id: string }>(`select shop_id from documents where filename = $1`, [name])).rows[0]!.shop_id;
    assert.equal(await shop("seat.pdf"), "seat-b");
    assert.equal(await shop("beau.pdf"), "only-beau");
    assert.equal(await shop("ada-blank.pdf"), "");
    assert.equal(await shop("owner.pdf"), "owner-shop");
    assert.equal(await shop("proj-shop.pdf"), "owner-shop");
    assert.equal(await shop("proj-person.pdf"), "proj-person");
    assert.equal(await shop("field.pdf"), "field-shop");
    assert.equal(await shop("field-ambiguous.pdf"), "");
    assert.equal(await shop("keep.pdf"), "keep-me");
    assert.equal(await shop("expense.pdf"), "owner-shop");
    assert.equal(await shop("account.pdf"), "proj-person");
    assert.equal(await shop("orphan.pdf"), "");
    await assert.rejects(
      db.exec(`insert into documents (user_id, shop_id, filename) values ('ada', '', 'new.pdf')`),
      /shop/,
    );
  });

  it("receipt and job paths do not call the document index scanner", () => {
    const ingest = readFileSync(join(import.meta.dirname, "ingest.ts"), "utf8");
    const lane = readFileSync(join(import.meta.dirname, "ai-docs-lane.server.ts"), "utf8");
    assert.equal(ingest.includes("scanForIndex"), false);
    assert.equal(ingest.includes("AI_OCR_BIN"), false);
    assert.equal(ingest.includes("ai-docs-lane"), false);
    assert.match(lane, /AI_OCR_BIN/);
    assert.match(lane, /scannerConfigured/);
  });

  it("an old upload with no shop_id is filled, and a blank legacy row can still be updated", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table employees (id serial primary key, user_id text, shop_id text);
      create table company (shop_id text);
      create table projects (id serial primary key, user_id text, number text);
      create table field_jobs (id serial primary key, user_id text, shop_id text, source_project_id int, number text);
      create table documents (
        id serial primary key,
        user_id text not null,
        shop_id text not null default '',
        employee_id int,
        project_id int,
        scope text not null default 'job',
        kind text,
        filename text not null,
        status text not null default 'queued'
      );
      insert into employees (user_id, shop_id) values
        ('ada', 'seat-a'), ('ada', 'seat-b'), ('beau', 'only-beau');
      insert into company (shop_id) values ('owner-shop');
      insert into projects (id, user_id, number) values (10, 'owner-shop', 'J10');
      insert into documents (user_id, shop_id, filename) values ('ghost', '', 'orphan.pdf');
    `);
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    await db.exec(readFileSync(join(dir, "0118_documents_shop_id.sql"), "utf8"));
    await db.exec(readFileSync(join(dir, "0121_documents_shop_fill.sql"), "utf8"));
    await db.exec(readFileSync(join(dir, "0124_ai_chat_rls.sql"), "utf8"));
    const renamed = await db.query<{ shop_id: string }>(
      `update documents set filename = 'orphan-renamed.pdf' where filename = 'orphan.pdf' returning shop_id`,
    );
    assert.equal(renamed.rows[0]?.shop_id, "");
    const oldReceipt = await db.query<{ shop_id: string }>(
      `insert into documents (user_id, scope, kind, project_id, filename, status)
       values ('beau', 'job', 'expense', null, 'old-receipt.jpg', 'queued')
       returning shop_id`,
    );
    assert.equal(oldReceipt.rows[0]?.shop_id, "only-beau");
    const fromJob = await db.query<{ shop_id: string }>(
      `insert into documents (user_id, scope, kind, project_id, filename, status)
       values ('ghost2', 'job', 'bid', 10, 'old-bid.pdf', 'queued')
       returning shop_id`,
    );
    assert.equal(fromJob.rows[0]?.shop_id, "owner-shop");
    const owner = await db.query<{ shop_id: string }>(
      `insert into documents (user_id, filename, status)
       values ('owner-shop', 'owner-upload.pdf', 'queued')
       returning shop_id`,
    );
    assert.equal(owner.rows[0]?.shop_id, "owner-shop");
    await assert.rejects(
      db.exec(`insert into documents (user_id, shop_id, filename) values ('beau', 'keep-me', 'kept.pdf')`),
      /shop/,
    );
    await assert.rejects(
      db.exec(`insert into documents (user_id, shop_id, filename) values ('beau', 'owner-shop', 'wrong-shop.pdf')`),
      /match/,
    );
    const matched = await db.query<{ shop_id: string }>(
      `insert into documents (user_id, shop_id, filename) values ('beau', 'only-beau', 'matched.pdf') returning shop_id`,
    );
    assert.equal(matched.rows[0]?.shop_id, "only-beau");
    const named = await db.query<{ shop_id: string }>(
      `insert into documents (user_id, shop_id, filename) values ('ghost', 'owner-shop', 'named-shop.pdf') returning shop_id`,
    );
    assert.equal(named.rows[0]?.shop_id, "owner-shop");
    await assert.rejects(
      db.exec(`update documents set shop_id = 'owner-shop' where filename = 'matched.pdf'`),
      /cannot be changed/,
    );
    await assert.rejects(
      db.exec(`update documents set shop_id = 'only-beau' where filename = 'orphan-renamed.pdf'`),
      /cannot be changed/,
    );
    const still = await db.query<{ shop_id: string; filename: string }>(
      `update documents set filename = 'matched-renamed.pdf' where filename = 'matched.pdf' returning shop_id, filename`,
    );
    assert.equal(still.rows[0]?.shop_id, "only-beau");
    assert.equal(still.rows[0]?.filename, "matched-renamed.pdf");
    await assert.rejects(
      db.exec(`insert into documents (user_id, filename) values ('ada', 'two-shops.pdf')`),
      /shop/,
    );
    const runbook = readFileSync(join(import.meta.dirname, "..", "..", "docs", "self-host-prod.md"), "utf8");
    assert.match(runbook, /disable trigger documents_require_shop/);
  });
});

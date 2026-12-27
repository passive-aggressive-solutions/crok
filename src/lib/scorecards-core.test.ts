import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  INDUSTRY_HAS_REVIEWS,
  STANDARD_SCORE_SEED,
  deleteUnlockedIndustry,
  requireShopScoreCard,
  type Query,
} from "./scorecards-core.ts";

describe("standard bid industries", () => {
  it("seeds only Industrial Controls, Electrical, and Water / Waste Water", () => {
    assert.deepEqual(
      STANDARD_SCORE_SEED.map((row) => row.industry),
      ["Industrial Controls", "Electrical", "Water / Waste Water"],
    );
    const names = STANDARD_SCORE_SEED.map((row) => row.industry).join("\n");
    for (const gone of ["Mechanical", "Plumbing", "HVAC", "General Construction", "Civil / Site", "Fire Protection"]) {
      assert.equal(names.includes(gone), false, gone);
    }
    const water = STANDARD_SCORE_SEED.find((row) => row.industry === "Water / Waste Water");
    assert.equal(water?.card, "Water / waste water bid score");
    for (const seed of STANDARD_SCORE_SEED) {
      const total = seed.lines.reduce((sum, line) => sum + line[1], 0);
      assert.equal(total, 100, seed.industry);
    }
    const src = readFileSync(join(import.meta.dirname, "scorecards.ts"), "utf8");
    assert.match(src, /STANDARD_SCORE_SEED/);
    assert.doesNotMatch(src, /Mechanical bid score/);
  });
});

describe("delete an unlocked industry", () => {
  let q: Query;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table industry_types (
        id serial primary key,
        user_id text not null,
        name text not null,
        locked boolean not null default false
      );
      create table score_cards (
        id serial primary key,
        user_id text not null,
        industry_id int not null references industry_types(id) on delete cascade,
        name text not null
      );
      create table score_card_lines (
        id serial primary key,
        user_id text not null,
        card_id int not null references score_cards(id) on delete cascade,
        name text not null,
        weight int not null default 10
      );
      create table bid_reviews (
        id serial primary key,
        user_id text not null,
        project_id int,
        card_id int not null references score_cards(id) on delete restrict,
        document_id int,
        overall double precision not null default 0,
        status text not null default 'scored',
        title text not null default '',
        client text not null default ''
      );
      create table bid_review_scores (
        id serial primary key,
        user_id text not null,
        review_id int not null references bid_reviews(id) on delete cascade,
        line_id int not null references score_card_lines(id) on delete cascade,
        score double precision not null default 0
      );
      create table documents (
        id serial primary key,
        user_id text not null,
        kind text,
        score_card_id int,
        industry_id int,
        filename text not null default 'packet.pdf'
      );
    `);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("refuses a card from another shop and accepts one on this shop", async () => {
    const ind = await q<{ id: number }>(
      `insert into industry_types (user_id, name, locked) values ('ada', 'Electrical', false) returning id`,
    );
    const card = await q<{ id: number }>(
      `insert into score_cards (user_id, industry_id, name) values ('ada', $1, 'Electrical bid score') returning id`,
      [ind[0]!.id],
    );
    await assert.rejects(
      () => requireShopScoreCard(q, { userIds: ["zed", "shop-b"], scoreCardId: card[0]!.id, industryId: ind[0]!.id }),
      /not on this shop/,
    );
    const ok = await requireShopScoreCard(q, {
      userIds: ["ada", "shop-a"],
      scoreCardId: card[0]!.id,
      industryId: ind[0]!.id,
    });
    assert.equal(ok.cardName, "Electrical bid score");
    await assert.rejects(
      () => requireShopScoreCard(q, { userIds: ["ada"], scoreCardId: card[0]!.id, industryId: ind[0]!.id + 99 }),
      /not on the selected industry/,
    );
  });

  it("deletes an unlocked industry and its cards when nothing has been scored", async () => {
    const ind = await q<{ id: number }>(
      `insert into industry_types (user_id, name, locked) values ('ada', 'Plumbing', false) returning id`,
    );
    const card = await q<{ id: number }>(
      `insert into score_cards (user_id, industry_id, name) values ('ada', $1, 'Plumbing bid score') returning id`,
      [ind[0]!.id],
    );
    await q(
      `insert into score_card_lines (user_id, card_id, name, weight) values ('ada', $1, 'Spec alignment', 100)`,
      [card[0]!.id],
    );
    await q(
      `insert into documents (user_id, kind, industry_id, score_card_id, filename)
       values ('ada', 'bid', $1, $2, 'old.pdf')`,
      [ind[0]!.id, card[0]!.id],
    );
    await deleteUnlockedIndustry(q, "ada", ind[0]!.id);
    const left = await q(`select id from industry_types where id = $1`, [ind[0]!.id]);
    assert.equal(left.length, 0);
    const cards = await q(`select id from score_cards where id = $1`, [card[0]!.id]);
    assert.equal(cards.length, 0);
    const doc = await q<{ filename: string }>(`select filename from documents where filename = 'old.pdf'`);
    assert.equal(doc[0]?.filename, "old.pdf");
  });

  it("blocks delete when a past bid review still uses the card", async () => {
    const ind = await q<{ id: number }>(
      `insert into industry_types (user_id, name, locked) values ('ada', 'HVAC', false) returning id`,
    );
    const card = await q<{ id: number }>(
      `insert into score_cards (user_id, industry_id, name) values ('ada', $1, 'HVAC bid score') returning id`,
      [ind[0]!.id],
    );
    const line = await q<{ id: number }>(
      `insert into score_card_lines (user_id, card_id, name, weight) values ('ada', $1, 'Unit schedule', 100) returning id`,
      [card[0]!.id],
    );
    const review = await q<{ id: number }>(
      `insert into bid_reviews (user_id, card_id, overall, status, title, client)
       values ('ada', $1, 7.5, 'scored', 'Old station', '') returning id`,
      [card[0]!.id],
    );
    await q(
      `insert into bid_review_scores (user_id, review_id, line_id, score) values ('ada', $1, $2, 8)`,
      [review[0]!.id, line[0]!.id],
    );
    await assert.rejects(() => deleteUnlockedIndustry(q, "ada", ind[0]!.id), new RegExp(INDUSTRY_HAS_REVIEWS));
    const still = await q<{ name: string; overall: number; score: number }>(
      `select i.name, r.overall, s.score
         from bid_reviews r
         join score_cards c on c.id = r.card_id
         join industry_types i on i.id = c.industry_id
         join bid_review_scores s on s.review_id = r.id
        where r.id = $1`,
      [review[0]!.id],
    );
    assert.equal(still[0]?.name, "HVAC");
    assert.equal(Number(still[0]?.overall), 7.5);
    assert.equal(Number(still[0]?.score), 8);
  });

  it("refuses a locked industry until it is unlocked", async () => {
    const ind = await q<{ id: number }>(
      `insert into industry_types (user_id, name, locked) values ('ada', 'Fire Protection', true) returning id`,
    );
    await assert.rejects(() => deleteUnlockedIndustry(q, "ada", ind[0]!.id), /Unlock this industry first/);
  });
});

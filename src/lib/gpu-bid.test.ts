import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyGpuBidResult, claimBidDocument } from "./gpu-bid.ts";
import { readGpuLease, releaseGpuLease, GPU_BID_HOLDER, type Query } from "./gpu-lease.ts";

const FIXTURE = join(import.meta.dirname, "fixtures", "cedar-slate-pump-bid.txt");

function asText(data: unknown): string {
  if (typeof data === "string") {
    if (data.startsWith("\\x")) return Buffer.from(data.slice(2), "hex").toString("utf8");
    return data;
  }
  if (data instanceof Uint8Array) return Buffer.from(data).toString("utf8");
  return "";
}

describe("synthetic bid packet", () => {
  let q: Query;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table gpu_lease (
        id smallint primary key,
        holder text not null default '',
        purpose text not null default '',
        job_ref text not null default '',
        acquired_at timestamptz,
        expires_at timestamptz
      );
      insert into gpu_lease (id) values (1);
      create table industry_types (
        id serial primary key,
        user_id text not null,
        name text not null,
        locked boolean not null default true
      );
      create table score_cards (
        id serial primary key,
        user_id text not null,
        industry_id int not null references industry_types(id) on delete cascade,
        name text not null,
        description text not null default ''
      );
      create table score_card_lines (
        id serial primary key,
        user_id text not null,
        card_id int not null references score_cards(id) on delete cascade,
        name text not null,
        weight int not null default 0,
        sort_order int not null default 0,
        notes text not null default ''
      );
      create table documents (
        id serial primary key,
        user_id text not null,
        shop_id text not null default 'shop-a',
        kind text,
        status text not null default 'queued',
        filename text not null,
        facts text not null default '{}',
        ocr_text text not null default '',
        page_text text not null default '',
        file_data bytea,
        storage_key text,
        score_card_id int,
        industry_id int,
        project_id int,
        digest_device text not null default '',
        read_errors int not null default 0,
        updated_at timestamptz not null default now()
      );
      create table bid_reviews (
        id serial primary key,
        user_id text not null,
        project_id int,
        card_id int not null references score_cards(id) on delete restrict,
        document_id int,
        overall double precision not null default 0,
        status text not null default 'draft',
        notes text not null default '',
        title text not null default '',
        client text not null default ''
      );
      create table bid_review_scores (
        id serial primary key,
        user_id text not null,
        review_id int not null references bid_reviews(id) on delete cascade,
        line_id int not null references score_card_lines(id) on delete cascade,
        score double precision not null default 0,
        notes text not null default ''
      );
    `);
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("queues the fixture, scores it with a mocked model, and reaches scored", async () => {
    const packet = readFileSync(FIXTURE, "utf8");
    assert.match(packet, /Cedar & Slate Water/);
    assert.match(packet, /Confined-space/);
    assert.doesNotMatch(packet, /Harbor & Pine/);
    assert.equal(packet.includes("UTC"), false);

    const ind = await q<{ id: number }>(
      `insert into industry_types (user_id, name) values ('ada', 'Water / Waste Water') returning id`,
    );
    const card = await q<{ id: number }>(
      `insert into score_cards (user_id, industry_id, name, description)
       values ('ada', $1, 'Water / waste water bid score', 'Process and SCADA') returning id`,
      [ind[0]!.id],
    );
    const lineNames = ["Process / P&ID match", "SCADA / telemetry scope", "Instrumentation takeoff"];
    const weights = [40, 30, 30];
    for (let i = 0; i < lineNames.length; i += 1) {
      await q(
        `insert into score_card_lines (user_id, card_id, name, weight, sort_order)
         values ('ada', $1, $2, $3, $4)`,
        [card[0]!.id, lineNames[i], weights[i], i + 1],
      );
    }
    const facts = JSON.stringify({ bidName: "North Glass Pump Station", client: null, docKind: "bid-packet" });
    await q(
      `insert into documents (user_id, shop_id, kind, status, filename, facts, file_data, industry_id, score_card_id)
       values ('ada', 'shop-a', 'bid', 'queued', 'north-glass.txt', $1, $2, $3, $4)`,
      [facts, new Uint8Array(Buffer.from(packet, "utf8")), ind[0]!.id, card[0]!.id],
    );
    await q(
      `insert into documents (user_id, shop_id, kind, status, filename, facts, industry_id, score_card_id)
       values ('ada', 'shop-a', 'bid', 'queued', 'second.txt', $1, $2, $3)`,
      [JSON.stringify({ bidName: "Second packet", client: null }), ind[0]!.id, card[0]!.id],
    );

    const first = await claimBidDocument(q);
    assert.equal(first.empty, false);
    if (first.empty) return;
    assert.equal(first.filename, "north-glass.txt");
    const busy = await claimBidDocument(q);
    assert.equal(busy.empty, true);
    if (!busy.empty) return;
    assert.match(busy.busyWith, /North Glass/);
    const lease = await readGpuLease(q);
    assert.equal(lease.holder, GPU_BID_HOLDER);
    assert.equal(lease.jobRef, `bid:${first.id}`);

    const stored = await q<{
      facts: string;
      file_data: unknown;
      user_id: string;
      score_card_id: number;
      project_id: number | null;
      filename: string;
      status: string;
    }>(`select facts, file_data, user_id, score_card_id, project_id, filename, status from documents where id = $1`, [
      first.id,
    ]);
    assert.equal(stored[0]?.status, "ocr");
    const text = asText(stored[0]?.file_data);
    assert.match(text, /North Glass Pump Station/);
    const seen: string[] = [];
    const model = (body: string) => {
      seen.push(body);
      return {
        summary: "Synthetic score for the pump station packet.",
        matched: ["SCADA telemetry to the owner's existing radio"],
        gaps: ["Bypass pumping beyond eight hours"],
        scores: lineNames.map((name) => ({ name, score: 8, notes: "Supported in the packet." })),
      };
    };
    const scored = model(text);
    assert.equal(seen.length, 1);
    const ignored = await applyGpuBidResult(
      q,
      {
        id: first.id,
        user_id: stored[0]!.user_id,
        facts: stored[0]!.facts,
        score_card_id: stored[0]!.score_card_id,
        project_id: stored[0]!.project_id,
        filename: stored[0]!.filename,
      },
      { claim: "stale-worker", error: "should not land" },
    );
    assert.equal(ignored.release, false);
    const still = await q<{ status: string }>(`select status from documents where id = $1`, [first.id]);
    assert.equal(still[0]?.status, "ocr");

    const applied = await applyGpuBidResult(
      q,
      {
        id: first.id,
        user_id: stored[0]!.user_id,
        facts: stored[0]!.facts,
        score_card_id: stored[0]!.score_card_id,
        project_id: stored[0]!.project_id,
        filename: stored[0]!.filename,
      },
      { claim: first.claim, ...scored },
    );
    assert.equal(applied.release, true);
    assert.equal(applied.scored, true);
    await releaseGpuLease(q, GPU_BID_HOLDER);

    const doc = await q<{ status: string; facts: string }>(`select status, facts from documents where id = $1`, [first.id]);
    assert.equal(doc[0]?.status, "extracted");
    const saved = JSON.parse(doc[0]!.facts) as { overall?: number; client?: string | null };
    assert.equal(saved.overall, 8);
    assert.equal(saved.client, null);
    const review = await q<{ status: string; overall: number; title: string }>(
      `select status, overall, title from bid_reviews where document_id = $1`,
      [first.id],
    );
    assert.equal(review[0]?.status, "scored");
    assert.equal(Number(review[0]?.overall), 8);
    assert.equal(review[0]?.title, "North Glass Pump Station");

    const second = await claimBidDocument(q);
    assert.equal(second.empty, false);
    if (!second.empty) assert.equal(second.filename, "second.txt");
    await releaseGpuLease(q, GPU_BID_HOLDER);
  });
});

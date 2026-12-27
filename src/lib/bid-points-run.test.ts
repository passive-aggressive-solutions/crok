import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as XLSX from "xlsx";
import { FILE_INFECTED } from "./file-scan.ts";
import { installFileScan } from "./file-scan.ts";
import {
  acceptBidPointsFile,
  listBidPointDrafts,
  readBidPointsPreview,
  saveBidPointsMapping,
  startBidPointsBatch,
  type BidPointsActor,
  type Q,
} from "./bid-points-run.ts";
import { CONTROLLED_PACKAGES } from "./bid-points-core.ts";

const shopA: BidPointsActor = { userId: "est-a", shopId: "shop-a", role: "estimator", isOwner: false };
const chief: BidPointsActor = { userId: "est-a", shopId: "shop-a", role: "chief-estimator", isOwner: false };
const viewer: BidPointsActor = { userId: "view-a", shopId: "shop-a", role: "viewer", isOwner: false };
const shopB: BidPointsActor = { userId: "est-b", shopId: "shop-b", role: "admin", isOwner: false };

const csv = [
  "Tag,Type,Equipment,Area,System,Zone,Qty,Description",
  "PT-100,AI,Fan 1,West,Air,Roof,1,Supply temp",
  "PT-101,AO,Fan 1,West,Air,Roof,1,Damper",
  "PT-200,DI,Pump 1,East,Water,Pit,2,Run status",
  ",AI,Pump 1,East,Water,Pit,1,Orphan",
  "PT-300,XX,Valve,West,Air,Roof,1,Bad type",
].join("\n");

function setup(projectId: number) {
  return {
    projectId,
    marking: "Internal" as const,
    documents: { points: true, equipment: true, specs: false, drawings: false },
    primary: "points" as const,
    definitions: { area: "A wing of the building", system: "One mechanical train", zone: "A room or a level" },
    buildType: "external" as const,
  };
}

describe("staged points import", { concurrency: false }, () => {
  let q: Q;
  let draftA = 0;
  let wonA = 0;
  let acceptedA = 0;
  let draftB = 0;

  before(async () => {
    installFileScan(async () => "clean");
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    draftA = await insertProject(q, "shop-a", "999901-2026", 1, "estimate", "draft");
    wonA = await insertProject(q, "shop-a", "999903-2026", 3, "won", "draft");
    acceptedA = await insertProject(q, "shop-a", "999904-2026", 4, "estimate", "accepted");
    draftB = await insertProject(q, "shop-b", "999902-2026", 2, "estimate", "draft");
  });

  after(() => installFileScan(null));

  it("refuses a viewer, a controlled marking, and an estimate that is not a draft", async () => {
    await assert.rejects(startBidPointsBatch(q, viewer, setup(draftA)), /Estimator, Chief estimator, Admin, or Owner/);
    await assert.rejects(startBidPointsBatch(q, shopA, { ...setup(draftA), marking: "CUI//SP-EXPT" }), new Error(CONTROLLED_PACKAGES));
    await assert.rejects(startBidPointsBatch(q, shopA, { ...setup(draftA), marking: "EAR" }), new Error(CONTROLLED_PACKAGES));
    await assert.rejects(startBidPointsBatch(q, shopA, setup(wonA)), /won/);
    await assert.rejects(startBidPointsBatch(q, shopA, setup(acceptedA)), /accepted/);
    await assert.rejects(startBidPointsBatch(q, shopA, setup(draftB)), /draft/);
    const drafts = await listBidPointDrafts(q, shopA);
    assert.deepEqual(drafts.map((row) => row.number), ["999901-2026"]);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from shop_import_batches`))[0]?.n, 0);
  });

  it("stages a scanned spreadsheet for one shop and leaves the estimate alone", async () => {
    const started = await startBidPointsBatch(q, chief, setup(draftA));
    const preview = await acceptBidPointsFile(q, shopA, {
      batchId: started.batchId,
      filename: "points.csv",
      bytes: new TextEncoder().encode(csv),
    });
    assert.equal(preview.previewOnly, true);
    assert.equal(preview.setup.projectNumber, "999901-2026");
    assert.equal(preview.setup.buildType, "external");
    assert.deepEqual(preview.tree.counts, { areas: 2, systems: 2, zones: 2, shells: 2, points: 3 });
    assert.equal(preview.tree.unmapped.length, 1);
    assert.equal(preview.tree.ambiguous.length, 1);
    assert.equal(formatRow(preview, "West"), "csv rows 2, 3");
    const stored = await q<{ kind: string; source_format: string; status: string; shop_id: string }>(
      `select kind, source_format, status, shop_id from shop_import_batches where id = $1`,
      [started.batchId],
    );
    assert.equal(stored[0]?.kind, "bid_points");
    assert.equal(stored[0]?.source_format, "crok");
    assert.equal(stored[0]?.status, "staged");
    assert.equal(stored[0]?.shop_id, "shop-a");
    const file = await q<{ scan_status: string; shop_id: string }>(
      `select scan_status, shop_id from shop_import_files where batch_id = $1`,
      [started.batchId],
    );
    assert.equal(file[0]?.scan_status, "clean");
    assert.equal(file[0]?.shop_id, "shop-a");
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from estimate_builder_areas`))[0]?.n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from estimate_builder_shells`))[0]?.n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from line_items`))[0]?.n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from projects where user_id = 'shop-a'`))[0]?.n, 3);

    await assert.rejects(readBidPointsPreview(q, shopB, started.batchId), /not found/);
    await assert.rejects(
      saveBidPointsMapping(q, shopB, started.batchId, { ...preview.mapping }),
      /not found/,
    );
    const again = await readBidPointsPreview(q, shopA, started.batchId);
    assert.equal(again.tree.counts.points, 3);
  });

  it("remembers the last column names for that user", async () => {
    const first = await q<{ id: number }>(`select id from shop_import_batches where shop_id = 'shop-a' and kind = 'bid_points' and status = 'staged'`);
    const current = await readBidPointsPreview(q, shopA, Number(first[0]?.id));
    const forced = { ...current.mapping, description: current.mapping.qty, qty: current.mapping.description };
    await saveBidPointsMapping(q, shopA, Number(first[0]?.id), forced);
    const next = await startBidPointsBatch(q, shopA, setup(draftA));
    const book = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Description", "Qty", "Zone", "System", "Area", "Equipment", "Type", "Tag"],
      ["Supply temp", "1", "Roof", "Air", "West", "Fan 1", "AI", "PT-100"],
    ]);
    XLSX.utils.book_append_sheet(book, sheet, "Points");
    const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
    const preview = await acceptBidPointsFile(q, shopA, { batchId: next.batchId, filename: "points.xlsx", bytes });
    assert.equal(preview.remembered, true);
    assert.equal(preview.headers[preview.mapping.tag ?? -1], "Tag");
    assert.equal(preview.headers[preview.mapping.area ?? -1], "Area");
    assert.equal(preview.headers[preview.mapping.description ?? -1], "Qty");
    assert.equal(preview.tree.areas[0]?.name, "West");
    assert.equal(preview.tree.counts.points, 1);
    const cite = preview.tree.areas[0]?.cites[0];
    assert.equal(cite?.sheet, "Points");
    assert.equal(cite?.row, 2);
  });

  it("refuses the file when the scanner is down or the file is infected", async () => {
    const started = await startBidPointsBatch(q, shopA, setup(draftA));
    const bytes = new TextEncoder().encode("Tag,Area\nPT-100,West\n");
    installFileScan(async () => "unavailable");
    try {
      await assert.rejects(
        acceptBidPointsFile(q, shopA, { batchId: started.batchId, filename: "points.csv", bytes }),
        /Virus scanner unavailable, try again/,
      );
    } finally {
      installFileScan(async () => "clean");
    }
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from shop_import_files where batch_id = $1`, [started.batchId]))[0]?.n, 0);

    installFileScan(async () => "infected");
    try {
      await assert.rejects(
        acceptBidPointsFile(q, shopA, { batchId: started.batchId, filename: "points.csv", bytes }),
        (err: unknown) => err instanceof Error && err.message === FILE_INFECTED,
      );
    } finally {
      installFileScan(async () => "clean");
    }
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from shop_import_rows where batch_id = $1`, [started.batchId]))[0]?.n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from line_items`))[0]?.n, 0);
  });
});

async function insertProject(q: Q, shopId: string, number: string, seq: number, status: string, bidState: string): Promise<number> {
  const rows = await q<{ id: number | string }>(
    `insert into projects (user_id, year, seq, number, name, client, description, status, bid_state)
     values ($1, 2026, $2, $3, 'North panel', '', '', $4, $5)
     returning id`,
    [shopId, seq, number, status, bidState],
  );
  return Number(rows[0]?.id);
}

function formatRow(preview: { tree: { areas: { name: string; cites: { sheet: string; row: number }[] }[] } }, area: string): string {
  const node = preview.tree.areas.find((item) => item.name === area);
  const rows = (node?.cites ?? []).map((cite) => cite.row).join(", ");
  return `${node?.cites[0]?.sheet ?? ""} rows ${rows}`;
}

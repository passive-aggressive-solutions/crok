/**
 * Estimators may read scanned bid text for their own shop.
 * Digest debug and Modalix reads stay owner, developer, and IT.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BID_SCAN_DENIED,
  assertDigestDebug,
  assertModalixReads,
  canSeeBidScanText,
  canSeeDigestDebug,
  readBidScanFor,
  type BidScanActor,
  type BidScanQuery,
} from "./bid-scan-core.ts";

const HARBOR = ["Harbor pump schedule", "Page two"];
const PINE = "Pine foreign bid text";

describe("scanned bid text", () => {
  let q: BidScanQuery;
  let harborId: number;
  let otherId: number;
  let blankId: number;

  const estimator: BidScanActor = { role: "estimator", isOwner: false, isDeveloper: false, shopId: "harbor" };
  const chief: BidScanActor = { role: "chief_estimator", isOwner: false, isDeveloper: false, shopId: "harbor" };
  const viewer: BidScanActor = { role: "viewer", isOwner: false, isDeveloper: false, shopId: "harbor" };
  const admin: BidScanActor = { role: "admin", isOwner: false, isDeveloper: false, shopId: "harbor" };
  const itRole: BidScanActor = { role: "it", isOwner: false, isDeveloper: false, shopId: "harbor" };

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table documents (
        id serial primary key,
        user_id text not null,
        shop_id text not null,
        kind text,
        filename text not null default '',
        page_text text not null default ''
      );
    `);
    const ins = async (userId: string, shopId: string, pageText: string) => {
      const rows = (
        await db.query<{ id: number }>(
          `insert into documents (user_id, shop_id, kind, filename, page_text)
           values ($1, $2, 'bid', 'packet.pdf', $3) returning id`,
          [userId, shopId, pageText],
        )
      ).rows;
      return rows[0]!.id;
    };
    harborId = await ins("owner-user", "harbor", JSON.stringify(HARBOR));
    otherId = await ins("estimator-user", "pine", JSON.stringify([PINE]));
    blankId = await ins("owner-user", "harbor", "");
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("estimator and chief estimator read their own shop's bid", async () => {
    const est = await readBidScanFor(q, estimator, harborId);
    const lead = await readBidScanFor(q, chief, harborId);
    const tech = await readBidScanFor(q, itRole, harborId);
    assert.deepEqual(est.pages, HARBOR);
    assert.equal(est.note, "");
    assert.equal(est.tryFile, false);
    assert.deepEqual(lead.pages, HARBOR);
    assert.deepEqual(tech.pages, HARBOR);
  });

  it("viewer and other roles are refused before a read", async () => {
    await assert.rejects(() => readBidScanFor(q, viewer, harborId), new RegExp(BID_SCAN_DENIED));
    await assert.rejects(() => readBidScanFor(q, admin, harborId), new RegExp(BID_SCAN_DENIED));
    let queried = false;
    const spy: BidScanQuery = async () => {
      queried = true;
      return [];
    };
    await assert.rejects(() => readBidScanFor(spy, viewer, harborId), /limited to estimators and IT/);
    assert.equal(queried, false);
  });

  it("a cross-shop read is refused", async () => {
    const got = await readBidScanFor(q, estimator, otherId);
    assert.deepEqual(got, { pages: [], note: "That scan is not on this account.", tryFile: false });
    assert.equal(JSON.stringify(got).includes(PINE), false);
    const row = await q<{ page_text: string }>(`select page_text from documents where id = $1`, [otherId]);
    assert.equal(row[0]?.page_text.includes(PINE), true);
    const blank = await readBidScanFor(q, { ...estimator, shopId: "  " }, harborId);
    assert.deepEqual(blank.pages, []);
    assert.equal(blank.tryFile, false);
  });

  it("an empty stored scan in this shop still asks for the file", async () => {
    const got = await readBidScanFor(q, estimator, blankId);
    assert.deepEqual(got, { pages: [], note: "", tryFile: true });
  });

  it("digest debug and Modalix reads still refuse an estimator", () => {
    const estimatorOnly = { role: "estimator", isOwner: false, isDeveloper: false };
    const chiefOnly = { role: "chief_estimator", isOwner: false, isDeveloper: false };
    assert.equal(canSeeDigestDebug(estimatorOnly), false);
    assert.equal(canSeeDigestDebug(chiefOnly), false);
    assert.equal(canSeeBidScanText(estimatorOnly), true);
    assert.equal(canSeeBidScanText(chiefOnly), true);
    assert.equal(canSeeBidScanText({ role: "viewer", isOwner: false, isDeveloper: false }), false);
    assert.equal(canSeeBidScanText({ role: "admin", isOwner: false, isDeveloper: false }), false);
    assert.equal(canSeeDigestDebug({ role: "it", isOwner: false, isDeveloper: false }), true);
    assert.equal(canSeeDigestDebug({ role: "it_admin", isOwner: false, isDeveloper: false }), true);
    assert.equal(canSeeBidScanText({ role: "owner", isOwner: true, isDeveloper: false }), true);
    assert.throws(() => assertDigestDebug(estimatorOnly), /Digest debug is IT only/);
    assert.throws(() => assertDigestDebug(chiefOnly), /Digest debug is IT only/);
    assert.throws(() => assertModalixReads(estimatorOnly), /Modalix reads are IT only/);
    assert.throws(() => assertModalixReads(chiefOnly), /Modalix reads are IT only/);
    assert.doesNotThrow(() => assertDigestDebug({ role: "it", isOwner: false, isDeveloper: false }));
    assert.doesNotThrow(() => assertModalixReads({ role: "developer", isOwner: false, isDeveloper: true }));
  });

  it("the page read stays signed in and shop scoped, and the checkbox uses the scan helper", () => {
    const root = join(import.meta.dirname, "..", "..");
    const ingest = readFileSync(join(root, "src/lib/ingest.ts"), "utf8");
    const panel = readFileSync(join(root, "src/components/bid-packet.tsx"), "utf8");
    assert.match(ingest, /readBidPages = createServerFn\(\{ method: "GET" \}\)\s*\.middleware\(\[authMiddleware\]\)/);
    assert.match(ingest, /listModalixReads = createServerFn\(\{ method: "GET" \}\)\s*\.middleware\(\[authMiddleware\]\)/);
    assert.match(ingest, /readBidScanFor\(/);
    assert.match(ingest, /shopIdFor\(context\.userId\)/);
    assert.match(ingest, /shop_id = \$2 and kind = 'bid'/);
    assert.match(ingest, /shop_id = \$3 and kind = 'bid'/);
    assert.match(ingest, /assertModalixReads\(access\)/);
    assert.doesNotMatch(ingest, /canSeeDigestDebug/);
    assert.doesNotMatch(ingest, /canSeeBidScanText/);
    const modalix = ingest.slice(ingest.indexOf("export const listModalixReads"));
    assert.match(modalix, /assertModalixReads\(access\)/);
    assert.doesNotMatch(modalix, /canSeeBidScanText/);
    assert.match(panel, /canSeeBidScanText\(me\)/);
    assert.match(panel, /Show scanned text/);
    assert.doesNotMatch(panel, /canSeeDigestDebug/);
  });
});

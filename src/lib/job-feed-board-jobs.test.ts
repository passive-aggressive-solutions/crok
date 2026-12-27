/**
 * Saved jobs for one job-feed board. Listings already point at the board
 * through recruit_feed_listing.board_id. Active means listed and not expired.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { boardJobQuery } from "./job-feed-core.ts";
import { readActiveJobCounts, readBoardJobs } from "./job-feed-sync.ts";

const root = new URL("../..", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

describe("board job filter", () => {
  it("keeps a plain substring and a page inside the feed cap", () => {
    assert.deepEqual(boardJobQuery({ q: "  a_b%  ", page: 2.9 }), { q: "ab", page: 2 });
    assert.deepEqual(boardJobQuery({ q: null, page: 0 }), { q: "", page: 1 });
    assert.equal(boardJobQuery({ page: 9999 }).page, 400);
    assert.equal(boardJobQuery({}).q, "");
    assert.equal(boardJobQuery({ q: "100%" }).q, "100");
  });
});

describe("board saved jobs", () => {
  it("returns one board's active jobs, filtered and paged", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(read("migrations/0153_recruit_job_feed.sql"));
    const sql = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    await sql.query(
      `insert into recruit_feed_board (source, board_token, employer_name, enabled)
       values ('greenhouse', 'northwind-test', 'Northwind Electric', true),
              ('lever', 'other-test', 'Other Shop', true)`,
    );
    const boards = await sql.query<{ id: number; board_token: string }>(
      `select id, board_token from recruit_feed_board where board_token in ('northwind-test', 'other-test')`,
    );
    const boardId = boards.find((row) => row.board_token === "northwind-test")!.id;
    const otherId = boards.find((row) => row.board_token === "other-test")!.id;
    const rows: unknown[][] = [
      [boardId, "journeyman", "Journeyman electrician", "Northwind Electric", "Louisville", "KY", "2026-10-01T15:00:00Z", "uniquezebra", "https://jobs.example.com/journeyman", true, null, ""],
      [boardId, "controls", "Controls technician", "Fabrikam Controls", "Nashville", "TN", "2026-10-20T15:00:00Z", "Panels.", "https://jobs.example.com/controls", true, null, ""],
      [boardId, "helper", "Shop helper", "Northwind Electric", "", "KY", null, "Sweep.", "https://jobs.example.com/helper", true, null, ""],
      [boardId, "ab", "wirelabel job", "Northwind Electric", "Lexington", "KY", "2026-09-01T15:00:00Z", "Labels.", "https://jobs.example.com/ab", true, null, ""],
      [boardId, "axb", "wirexlabel job", "Northwind Electric", "Lexington", "KY", "2026-08-01T15:00:00Z", "No match.", "https://jobs.example.com/axb", true, null, ""],
      [boardId, "bad", "Bad link", "Northwind Electric", "Frankfort", "KY", "2026-07-01T15:00:00Z", "Skip.", "javascript:alert(1)", true, null, ""],
      [boardId, "old", "Retired fitter", "Northwind Electric", "Louisville", "KY", "2026-06-01T15:00:00Z", "Gone.", "https://jobs.example.com/old", false, "2026-10-02T15:00:00Z", "age"],
      [boardId, "dup", "Duplicate apprentice", "Northwind Electric", "Louisville", "KY", "2026-06-02T15:00:00Z", "Hidden.", "https://jobs.example.com/dup", false, null, "duplicate"],
      [otherId, "other", "Other board electrician", "Other Shop", "Louisville", "KY", "2026-10-21T15:00:00Z", "Elsewhere.", "https://jobs.example.com/other", true, null, ""],
    ];
    for (const row of rows) {
      await sql.query(
        `insert into recruit_feed_listing
           (board_id, source, external_id, title, employer, city, state, posted_at, summary, apply_url, dedupe_key, listed, expired_at, expire_reason)
         values ($1, 'greenhouse', $2, $3, $4, $5, $6, $7, $8, $9, $2, $10, $11, $12)`,
        row,
      );
    }

    const missing = await readBoardJobs(sql, { boardId: 999999, q: "", page: 1 });
    assert.equal(missing, null);

    const page = await readBoardJobs(sql, { boardId, q: "", page: 1 }, 2);
    assert.ok(page);
    assert.equal(page.employer, "Northwind Electric");
    assert.equal(page.activeCount, 6);
    assert.equal(page.total, 6);
    assert.equal(page.page, 1);
    assert.equal(page.pageSize, 2);
    assert.deepEqual(page.rows.map((row) => row.title), ["Controls technician", "Journeyman electrician"]);
    assert.equal(page.rows[0]!.employer, "Fabrikam Controls");
    assert.equal(page.rows[0]!.city, "Nashville");
    assert.equal(page.rows[0]!.state, "TN");
    assert.match(page.rows[0]!.postedAt ?? "", /^2026-10-20/);
    assert.equal(page.rows[0]!.applyUrl, "https://jobs.example.com/controls");

    const last = await readBoardJobs(sql, { boardId, q: "", page: 3 }, 2);
    assert.deepEqual(last?.rows.map((row) => row.title), ["Bad link", "Shop helper"]);
    assert.equal(last?.rows[1]!.postedAt, null);
    assert.equal(last?.rows[0]!.applyUrl, "");

    const louisville = await readBoardJobs(sql, { boardId, q: "louisville", page: 1 }, 10);
    assert.deepEqual(louisville?.rows.map((row) => row.title), ["Journeyman electrician"]);
    const fabrikam = await readBoardJobs(sql, { boardId, q: "FABRIKAM", page: 1 }, 10);
    assert.deepEqual(fabrikam?.rows.map((row) => row.title), ["Controls technician"]);
    const ky = await readBoardJobs(sql, { boardId, q: "ky", page: 1 }, 10);
    assert.equal(ky?.total, 5);
    assert.equal(ky?.activeCount, 6);
    assert.ok(ky?.rows.every((row) => row.state === "KY"));
    const summaryOnly = await readBoardJobs(sql, { boardId, q: "uniquezebra", page: 1 }, 10);
    assert.equal(summaryOnly?.total, 0);
    assert.equal(summaryOnly?.activeCount, 6);
    const wildcard = await readBoardJobs(sql, { boardId, q: "wire_label", page: 1 }, 10);
    assert.deepEqual(wildcard?.rows.map((row) => row.title), ["wirelabel job"]);
    const all = await readBoardJobs(sql, { boardId, q: "%", page: 9 }, 2);
    assert.equal(all?.total, 6);
    assert.deepEqual(all?.rows, []);

    const counts = await readActiveJobCounts(sql);
    assert.equal(counts.get(boardId), 6);
    assert.equal(counts.get(otherId), 1);
    assert.equal(counts.get(999999), undefined);
  });

  it("opens the board from the admin list and keeps the posting link on a new tab", () => {
    const ui = read("src/components/recruit-job-feed.tsx");
    assert.match(ui, /View jobs \(/);
    assert.match(ui, /getJobFeedBoardJobs/);
    assert.match(ui, /target="_blank"/);
    assert.match(ui, /rel="noopener noreferrer"/);
    assert.match(ui, /DeviceStamp/);
    assert.doesNotMatch(ui, /\bUTC\b/);
    assert.doesNotMatch(ui, /timeZone/);
    const admin = read("src/lib/job-feed.ts");
    const start = admin.indexOf("export const getJobFeedBoardJobs");
    assert.ok(start >= 0);
    const next = admin.indexOf("\nexport const ", start + 10);
    const slice = admin.slice(start, next === -1 ? undefined : next);
    assert.match(slice, /authMiddleware/);
    assert.match(slice, /adminSql/);
    assert.match(slice, /readBoardJobs/);
    const save = admin.slice(admin.indexOf("export const saveJobFeedPriority"));
    assert.match(save, /max\(US_STATE_CODES\.length\)/);
    assert.doesNotMatch(save.slice(0, save.indexOf("export const queueJobFeed")), /\.max\(8\)/);
  });

  it("lists each state once with its count and a priority checkbox under the save bar", () => {
    const ui = read("src/components/recruit-job-feed.tsx");
    const coverage = ui.slice(ui.indexOf("function Coverage"), ui.indexOf("function AddBoard"));
    assert.ok(coverage.length > 0);
    assert.equal(coverage.match(/US_STATES\.map/g)?.length, 1);
    assert.match(coverage, /data-testid="coverage-state-list"/);
    assert.match(coverage, /type="checkbox"/);
    assert.match(coverage, /aria-label=\{`Priority \$\{name\}`\}/);
    assert.match(coverage, /byState\.get\(code\) \?\? 0/);
    assert.match(coverage, /StickySaveBar/);
    assert.match(coverage, /edge="inline"/);
    assert.match(coverage, /saveLabel="Save priority states"/);
    assert.match(coverage, /onDiscard=\{\(\) => setDraft\(priority\)\}/);
    assert.doesNotMatch(coverage, /cur\.length >= 8/);
    assert.doesNotMatch(coverage, /Keep it to eight states/);
    assert.doesNotMatch(coverage, /Up to eight/);
    assert.match(coverage, /Pick at least one state/);
    assert.match(coverage, /All 50 states and DC can be priority/);
    assert.match(coverage, /Default is Kentucky and Tennessee/);
    assert.match(coverage, /overflow-y-auto/);
    assert.match(coverage, /grid-rows-\[auto_auto_minmax\(0,1fr\)\]/);
    assert.doesNotMatch(coverage, /<legend className="text-sm font-medium text-fg">Priority states<\/legend>/);
    assert.doesNotMatch(coverage, /overflow-auto"/);
  });
});

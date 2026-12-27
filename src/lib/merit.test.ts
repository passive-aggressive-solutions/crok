import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";
import { awardAcceptedEstimate, notePrinted, readStanding, revertWiki, saveWiki, type Db } from "./merit-db.ts";
import { badgeTier, countedPoints } from "./merit-core.ts";

const root = join(import.meta.dirname, "..", "..");

describe("merit stays behind sign-in and off the AI log", () => {
  const src = readFileSync(join(import.meta.dirname, "merit.ts"), "utf8");
  const helper = readFileSync(join(import.meta.dirname, "helper-brain.ts"), "utf8");
  const ui = [
    "src/components/merit-badge.tsx",
    "src/components/badge-thresholds.tsx",
    "src/components/kettle-wiki.tsx",
    "src/components/company-modules-pane.tsx",
    "src/components/shop-access.tsx",
  ].map((file) => readFileSync(join(root, file), "utf8")).join("\n");

  it("every merit server function requires sign-in", () => {
    for (const name of ["listMyBadges", "listShopMerit", "listBadgeThresholds", "saveBadgeThresholds", "listWikiRevisions", "saveWikiEdit", "revertWikiEdit", "noteProposalPrinted"]) {
      const start = src.indexOf(`export const ${name} = createServerFn`);
      assert.ok(start >= 0, name);
      const body = src.slice(start, src.indexOf("export ", start + 20));
      assert.match(body, /authMiddleware/);
    }
  });

  it("only IT Admin saves thresholds", () => {
    const start = src.indexOf("export const saveBadgeThresholds");
    const body = src.slice(start, src.indexOf("export const listWikiRevisions"));
    assert.match(body, /isItAdminRole\(me\)/);
    assert.match(body, /Only IT Admin can change badge thresholds/);
    assert.doesNotMatch(body, /isOwner/);
    assert.doesNotMatch(body, /crokpitMiddleware/);
  });

  it("does not put message text on a point event or in the helper log", () => {
    assert.doesNotMatch(src, /noteAccess/);
    const cols = /create table if not exists crok_point_event \([\s\S]*?\);/.exec(
      readFileSync(join(root, "migrations/0171_assistant_wiki.sql"), "utf8"),
    )?.[0] ?? "";
    assert.doesNotMatch(cols, /\b(body|question|title|message)\b/);
    const at = helper.indexOf("const wiki = await standingAnswer");
    const wiki = helper.slice(at, at + 500);
    assert.match(wiki, /sourceId: "helper:wiki"/);
    assert.doesNotMatch(wiki, /question: text|sourceId: text/);
    assert.doesNotMatch(ui, /\bUTC\b/);
    assert.doesNotMatch(ui, /BOSS/);
    assert.doesNotMatch(ui, /Mr B/);
    assert.match(readFileSync(join(root, "src/components/kettle-wiki.tsx"), "utf8"), /DeviceStamp/);
    assert.match(readFileSync(join(root, "src/components/merit-badge.tsx"), "utf8"), /formatDeviceDateTime/);
  });
});

describe("points and wiki edits", { concurrency: 1 }, () => {
  let q: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
  let sql: Db;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(root, "migrations");
    for (const name of readdirSync(dir).filter((file) => file.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, name), "utf8"));
    }
    q = async <T,>(text: string, params: unknown[] = []) => (await db.query(text, params)).rows as T[];
    sql = { query: q };
    await q(
      `insert into employees (shop_id, user_id, name, role) values
        ('harbor', 'ada', 'Ada Lopes', 'estimator'),
        ('harbor', 'bea', 'Bea Cole', 'it_admin')`,
    );
    await q(
      `insert into projects (user_id, year, seq, number, name, client, status, created_by)
       values ('ada', 2026, 1, 'E-1', 'Panel', 'Acme', 'estimate', 'ada')`,
    );
  });

  async function shop<T>(shopId: string, userId: string, fn: () => Promise<T>): Promise<T> {
    await q(`select set_config('crok.shop_id', $1, false), set_config('crok.user_id', $2, false)`, [shopId, userId]);
    try {
      return await fn();
    } finally {
      await q(`select set_config('crok.shop_id', '', false), set_config('crok.user_id', '', false)`);
    }
  }

  async function totals(shopId: string, userId: string) {
    return shop(shopId, userId, () =>
      q<{ kind: string; points: number; undone_at: string | null }>(
        `select kind, points, undone_at from crok_point_event where shop_id = $1 and user_id = $2 order by id`,
        [shopId, userId],
      ),
    );
  }

  it("pays the estimate badge when the creator printed and the proposal is accepted", async () => {
    const [project] = await q<{ id: number }>(`select id from projects where number = 'E-1'`);
    await shop("harbor", "bea", () => notePrinted(sql, "harbor", "bea", project.id));
    await awardAcceptedEstimate(q, "harbor", "bea", project.id);
    assert.equal(countedPoints((await totals("harbor", "ada")).map((row) => ({ points: row.points, undone: row.undone_at != null }))), 0);
    await shop("harbor", "ada", () => notePrinted(sql, "harbor", "ada", project.id));
    assert.equal(countedPoints((await totals("harbor", "ada")).map((row) => ({ points: row.points, undone: row.undone_at != null }))), 0);
    await awardAcceptedEstimate(q, "harbor", "ada", project.id);
    await awardAcceptedEstimate(q, "harbor", "ada", project.id);
    const rows = await totals("harbor", "ada");
    assert.equal(countedPoints(rows.map((row) => ({ points: row.points, undone: row.undone_at != null }))), 1);
    assert.equal(rows.some((row) => row.kind === "estimate_accepted" && row.points === 1), true);
    assert.equal(badgeTier(1), "bronze");
  });

  it("credits a kept wiki edit and drops it when reverted", async () => {
    const first = await shop("harbor", "ada", () =>
      saveWiki(sql, "harbor", "ada", {
        screenId: "estimates",
        question: "How do I print the Harbor proposal?",
        base: "Open the proposal.",
        body: "Open the proposal, then click Print.",
      }),
    );
    assert.equal(first.revisions.length, 1);
    assert.equal(first.revisions[0]?.editorName, "Ada Lopes");
    assert.equal(first.revisions[0]?.body.includes("Harbor"), false);
    const again = await shop("harbor", "ada", () =>
      saveWiki(sql, "harbor", "ada", {
        screenId: "estimates",
        question: "How do I print the Harbor proposal?",
        base: first.body,
        body: first.body,
      }),
    );
    assert.equal(again.revisions.length, 1);
    const points = await totals("harbor", "ada");
    assert.equal(points.filter((row) => row.kind === "wiki_edit" && row.undone_at == null).length, 1);
    const standing = await shop("harbor", "ada", () => readStanding(sql, "harbor", "estimates", "How do I print the Harbor proposal?"));
    assert.match(standing ?? "", /click Print/);
    const hidden = await shop("other", "zed", () => readStanding(sql, "other", "estimates", "How do I print the Harbor proposal?"));
    assert.equal(hidden, null);
    await shop("harbor", "bea", () => revertWiki(sql, "harbor", "bea", first.revisions[0]!.id));
    const after = await totals("harbor", "ada");
    assert.equal(after.filter((row) => row.kind === "wiki_edit" && row.undone_at == null).length, 0);
    const cleared = await shop("harbor", "ada", () => readStanding(sql, "harbor", "estimates", "How do I print the Harbor proposal?"));
    assert.equal(cleared, null);
  });
});

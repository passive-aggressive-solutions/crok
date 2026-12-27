/**
 * Locking a section is one row update. It does not reload the estimate
 * and it does not reprice lines.
 *
 * Query count on this fixture (one draft, one section, one material line):
 *   before: setSectionLock called loadJob twice, then one update.
 *           Each draft loadJob ran refreshDraftLineMisc (3 information_schema
 *           probes + the assembly rewrite) and readShopHourPricing /
 *           loadEstimateCostState (1 combined to_regclass, 6 to_regclass,
 *           2 information_schema). 12 schema probes and 1 line rewrite per
 *           load, so a lock paid that twice, plus the rest of each load.
 *   after: 1 statement. The spy below requires queries === 1 and zero hits
 *          on information_schema, to_regclass, or the misc rewrite.
 *   A later load of the same connection skips the catalog read. Measured
 *   misc/pricing/cost tail: first pass 11 queries (1 catalog, 1 rewrite);
 *   second pass 10 queries (0 schema, the rewrite still runs).
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it, mock } from "node:test";
import {
  ACCEPTED_ESTIMATE_LOCK,
  EstimateLockError,
  PUBLISHED_REVISION_LOCK,
  WON_ESTIMATE_LOCK,
} from "./accepted-estimate-lock.ts";
import { ESTIMATE_READ_ONLY_MESSAGE, resolveEstimateScope } from "./estimate-scope-core.ts";
import { applySectionLock } from "./estimate-section-lock.ts";
import { sectionLockPatch } from "./estimate-sections-core.ts";
import { ZERO_MANAGEMENT_RATES } from "./management-core.ts";
import { ZERO_HOUR_ADJUSTMENTS, ZERO_HOUR_RATES } from "./parts-labor.ts";
import { computeTotals } from "./totals.ts";
import type { LineItem } from "./types.ts";

const root = join(import.meta.dirname, "..", "..");

type Db = {
  query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  exec: (text: string) => Promise<unknown>;
  close: () => Promise<void>;
};

type Q = <T>(text: string, params?: unknown[]) => Promise<T[]>;

let db: Db;
let baseQuery: Q;
let seq = 0;

before(async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  db = new PGlite() as unknown as Db;
  const dir = join(root, "migrations");
  const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  for (const name of names) await db.exec(readFileSync(join(dir, name), "utf8"));
  baseQuery = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
});

after(async () => {
  await db?.close();
});

function flagOn(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

function lineOf(row: { id: number; qty: number; unit_cost: number; misc_applies: unknown; misc_base: number | null }, sectionId: number): LineItem {
  const applies = flagOn(row.misc_applies);
  return {
    id: Number(row.id),
    projectId: 1,
    section: "Material",
    partNumber: "WIDGET",
    description: "Widget",
    qty: Number(row.qty),
    unit: "ea",
    unitCost: Number(row.unit_cost),
    sortOrder: 0,
    miscApplies: applies,
    miscBase: row.misc_base == null ? null : Number(row.misc_base),
    estimateSectionId: sectionId,
  };
}

function totalsFor(row: { id: number; qty: number; unit_cost: number; misc_applies: unknown; misc_base: number | null }, sectionId: number) {
  return computeTotals(
    {
      overheadPct: 0.1,
      profitPct: 0.1,
      taxPct: 0.0825,
      taxExempt: false,
      businessPct: 0,
      businessTabs: [],
      overheadMode: "rate",
      overheadAmount: 0,
      profitMode: "rate",
      profitAmount: 0,
      businessMode: "rate",
      businessAmount: 0,
      businessFromSections: false,
      taxScope: "lines",
      taxMaterial: true,
      taxLabor: false,
      laborBasis: "percent",
      laborProfitPct: 0.1,
      materialProfitPct: 0.1,
      miscPct: 0.045,
      hourRates: { ...ZERO_HOUR_RATES },
      hourAdjustments: { ...ZERO_HOUR_ADJUSTMENTS },
      inhouseMethod: "hour",
      inhousePct: 0,
      fieldMethod: "hour",
      fieldPct: 0,
      managementRates: { ...ZERO_MANAGEMENT_RATES },
      sections: [{ id: sectionId, projectId: 1, name: "Gear", sortOrder: 0, isDefault: true }],
    },
    [lineOf(row, sectionId)],
    [],
  );
}

async function seed(input: { userId?: string; number: string; status?: string; bidState?: string; estimateNumber?: string | null }) {
  const userId = input.userId ?? "shop-lock";
  seq += 1;
  const project = (
    await db.query<{ id: number }>(
      `insert into projects (
         user_id, year, seq, number, estimate_number, name, client, description, status, bid_state,
         overhead_pct, profit_pct, tax_pct
       ) values (
         $1, 2026, $2, $3, $4, 'Panel skid', 'Sample Co', 'Scope', 'estimate', 'draft',
         0.1, 0.1, 0.0825
       ) returning id`,
      [userId, seq, input.number, input.estimateNumber ?? null],
    )
  ).rows[0];
  assert.ok(project);
  const section = (
    await db.query<{ id: number }>(
      `insert into estimate_sections (user_id, project_id, name, sort_order, is_default, locked)
       values ($1, $2, 'Gear', 0, true, false) returning id`,
      [userId, project.id],
    )
  ).rows[0];
  assert.ok(section);
  await db.query(
    `insert into parts (user_id, part_number, description, unit_cost, is_assembly, misc_applies)
     values ($1, 'WIDGET', 'Widget', 10, false, false)
     on conflict do nothing`,
    [userId],
  );
  await db.query(
    `insert into line_items (
       user_id, project_id, section, part_number, description, qty, unit, unit_cost,
       estimate_section_id, misc_applies, misc_base
     ) values ($1, $2, 'Material', 'WIDGET', 'Widget', 2, 'ea', 40, $3, true, 12.5)`,
    [userId, project.id, section.id],
  );
  const status = input.status ?? "estimate";
  const bidState = input.bidState ?? "draft";
  if (status !== "estimate" || bidState !== "draft") {
    await db.query(`update projects set status = $2, bid_state = $3 where id = $1`, [project.id, status, bidState]);
  }
  return { userId, projectId: Number(project.id), sectionId: Number(section.id) };
}

async function lineRow(projectId: number) {
  const rows = await baseQuery<{ id: number; qty: number; unit_cost: number; misc_applies: unknown; misc_base: number | null }>(
    `select id, qty, unit_cost, misc_applies, misc_base from line_items where project_id = $1`,
    [projectId],
  );
  assert.equal(rows.length, 1);
  return rows[0]!;
}

function watching() {
  const refreshSpy = mock.fn();
  let queries = 0;
  const query: Q = async <T>(text: string, params: unknown[] = []) => {
    queries += 1;
    if (/information_schema|to_regclass|lower\(btrim\(p\.part_number\)\)|misc_base = case/i.test(text)) refreshSpy(text);
    return baseQuery<T>(text, params);
  };
  return { query, refreshSpy, count: () => queries };
}

describe("section lock", () => {
  it("the edit middleware still refuses a view-only person, and the handler does not reload the estimate", () => {
    assert.throws(
      () => resolveEstimateScope(
        { userId: "person-lock", shopId: "shop-lock", level: "view", isOwner: false, isDeveloper: false },
        "edit",
      ),
      new RegExp(ESTIMATE_READ_ONLY_MESSAGE.replace(/[.]/g, "\\.")),
    );
    const src = readFileSync(join(root, "src/lib/estimate-sections.ts"), "utf8");
    const start = src.indexOf("export const setSectionLock");
    const body = src.slice(start, src.indexOf("export const ", start + 1));
    assert.match(body, /jobEditMiddleware/);
    assert.match(body, /applySectionLock\(sql\.query/);
    assert.doesNotMatch(body, /loadJobForUser|refreshDraftLineMisc|openDraft\(/);
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const lockUi = detail.slice(detail.indexOf("function rememberLock"), detail.indexOf("const rename"));
    assert.match(lockUi, /sectionLockPatch/);
    assert.doesNotMatch(lockUi, /onSuccess:\s*saved/);
    assert.match(detail, /lock\.mutate\(\{ id: block\.sectionId, locked: !rowLocked \}\)/);
  });

  it("patches the cached section and leaves line totals on the same object", () => {
    const items = [{ id: 1, qty: 2, unitCost: 40 }];
    const totals = { direct: 80, revised: 90 };
    const wire = { id: 5, locked: true, name: "Wire" };
    const job = {
      number: "E-LOCK-1",
      items,
      totals,
      sections: [{ id: 4, locked: false, name: "Gear" }, wire],
    };
    const next = sectionLockPatch(job, 4, true);
    assert.equal(next.items, items);
    assert.equal(next.totals, totals);
    assert.equal(next.sections?.[0]?.locked, true);
    assert.equal(next.sections?.[1], wire);
    assert.equal(sectionLockPatch(next, 4, true), next);
  });

  it("toggles the flag in one statement, leaves line totals, and does not refresh misc", async () => {
    const made = await seed({ number: "E-LOCK-1", estimateNumber: "E-ALT-1" });
    const before = await lineRow(made.projectId);
    const beforeTotals = totalsFor(before, made.sectionId);
    assert.ok((beforeTotals.misc ?? 0) > 0);

    const watch = watching();
    const locked = await applySectionLock(watch.query, {
      userId: made.userId,
      ref: "E-LOCK-1",
      sectionId: made.sectionId,
      locked: true,
    });
    assert.equal(watch.count(), 1);
    assert.equal(watch.refreshSpy.mock.calls.length, 0);
    assert.equal(locked.locked, true);
    assert.equal(locked.id, made.sectionId);
    assert.equal(locked.projectId, made.projectId);
    assert.equal(locked.number, "E-LOCK-1");

    const mid = await lineRow(made.projectId);
    assert.deepEqual(totalsFor(mid, made.sectionId), beforeTotals);
    assert.equal(Number(mid.misc_base), 12.5);
    assert.equal(flagOn(mid.misc_applies), true);

    const again = watching();
    const unlocked = await applySectionLock(again.query, {
      userId: made.userId,
      ref: "E-ALT-1",
      sectionId: made.sectionId,
      locked: false,
    });
    assert.equal(again.count(), 1);
    assert.equal(again.refreshSpy.mock.calls.length, 0);
    assert.equal(unlocked.locked, false);
    const after = await lineRow(made.projectId);
    assert.deepEqual(totalsFor(after, made.sectionId), beforeTotals);

    const byId = await applySectionLock(baseQuery, {
      userId: made.userId,
      ref: String(made.projectId),
      sectionId: made.sectionId,
      locked: true,
    });
    assert.equal(byId.locked, true);
  });

  it("refuses another shop, a missing section, and a held or won estimate", async () => {
    const draft = await seed({ number: "E-LOCK-2" });
    await assert.rejects(
      applySectionLock(baseQuery, { userId: "shop-other", ref: "E-LOCK-2", sectionId: draft.sectionId, locked: true }),
      /Job not found/,
    );
    await assert.rejects(
      applySectionLock(baseQuery, { userId: draft.userId, ref: "E-LOCK-2", sectionId: draft.sectionId + 999, locked: true }),
      /Section not found/,
    );
    const still = await baseQuery<{ locked: unknown }>(`select locked from estimate_sections where id = $1`, [draft.sectionId]);
    assert.equal(flagOn(still[0]?.locked), false);

    const published = await seed({ number: "E-LOCK-PUB", bidState: "published" });
    await assert.rejects(
      applySectionLock(baseQuery, { userId: published.userId, ref: "E-LOCK-PUB", sectionId: published.sectionId, locked: true }),
      new RegExp(PUBLISHED_REVISION_LOCK.replace(/[.]/g, "\\.")),
    );
    const accepted = await seed({ number: "E-LOCK-ACC", bidState: "accepted" });
    await assert.rejects(
      applySectionLock(baseQuery, { userId: accepted.userId, ref: "E-LOCK-ACC", sectionId: accepted.sectionId, locked: true }),
      new RegExp(ACCEPTED_ESTIMATE_LOCK.replace(/[.]/g, "\\.")),
    );
    const won = await seed({ number: "E-LOCK-WON", status: "won", bidState: "draft" });
    await assert.rejects(
      applySectionLock(baseQuery, { userId: won.userId, ref: "E-LOCK-WON", sectionId: won.sectionId, locked: true }),
      (err: unknown) => {
        assert.ok(err instanceof EstimateLockError);
        assert.equal(err.status, 409);
        assert.equal(err.message, WON_ESTIMATE_LOCK);
        return true;
      },
    );
    const flags = await baseQuery<{ id: number; locked: unknown }>(
      `select id, locked from estimate_sections where id = any($1::int[]) order by id`,
      [[published.sectionId, accepted.sectionId, won.sectionId]],
    );
    for (const flag of flags) assert.equal(flagOn(flag.locked), false);

    const active = await seed({ number: "E-LOCK-JOB", status: "active", bidState: "draft" });
    const jobLock = await applySectionLock(baseQuery, {
      userId: active.userId,
      ref: "E-LOCK-JOB",
      sectionId: active.sectionId,
      locked: true,
    });
    assert.equal(jobLock.locked, true);
  });
});

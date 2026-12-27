/**
 * A section price edit stays on this draft. Selected sections change.
 * Locked sections, purchased lines, other estimates, published snapshots,
 * and the catalog do not.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { twMerge } from "tailwind-merge";
import { money } from "./money.ts";
import {
  PRICE_POPOVER_GAP,
  PRICE_POPOVER_INSET,
  PRICE_POPOVER_WIDTH,
  pricePopoverFrame,
  pricePopoverPanes,
  priceRowLabel,
  priceRowLabelParts,
} from "./section-price-popover.ts";
import {
  applySectionPriceChange,
  priceChangeIds,
  priceEditorRows,
  priceItemKey,
  type PriceLine,
  type PriceQuery,
  type PriceSection,
} from "./section-prices-core.ts";
import { lineMarkups } from "./totals.ts";
import type { LineItem } from "./types.ts";

const root = join(import.meta.dirname, "../..");

const plate = { partNumber: "PN-1", description: "Sample plate", unit: "ea" };
const plateKey = priceItemKey(plate);

function line(partial: Partial<PriceLine> & Pick<PriceLine, "id" | "unitCost">): PriceLine {
  return {
    partNumber: plate.partNumber,
    description: plate.description,
    unit: plate.unit,
    estimateSectionId: 1,
    purchased: false,
    ...partial,
  };
}

const sections: PriceSection[] = [
  { id: 1, locked: false },
  { id: 2, locked: true },
  { id: 3, locked: false },
];

describe("section price rows", () => {
  const lines: PriceLine[] = [
    line({ id: 1, unitCost: 10, estimateSectionId: 1 }),
    line({ id: 2, unitCost: 10, estimateSectionId: 1 }),
    line({ id: 3, unitCost: 10, estimateSectionId: 3 }),
    line({ id: 4, unitCost: 4, partNumber: "PN-2", description: "Other", estimateSectionId: 1 }),
    line({ id: 5, unitCost: 10, estimateSectionId: 2 }),
    line({ id: 6, unitCost: 10, estimateSectionId: 1, purchased: true }),
  ];

  it("lists one row per item in the chosen sections and skips a locked section", () => {
    const rows = priceEditorRows(lines, sections, [1]);
    assert.deepEqual(
      rows.map((row) => [row.partNumber, row.unitCost, row.lineCount]),
      [
        ["PN-1", 10, 2],
        ["PN-2", 4, 1],
      ],
    );
    const all = priceEditorRows(lines, sections, "all");
    const sample = all.find((row) => row.key === plateKey);
    assert.equal(sample?.lineCount, 3);
    assert.equal(sample?.unitCost, 10);
    assert.equal(priceEditorRows(lines, sections, [2]).length, 0);
  });

  it("names the lines a new price will change", () => {
    assert.deepEqual(priceChangeIds(lines, sections, [1], plateKey, 25), [1, 2]);
    assert.deepEqual(priceChangeIds(lines, sections, "all", plateKey, 25), [1, 2, 3]);
    assert.deepEqual(priceChangeIds(lines, sections, [1], plateKey, 10), []);
    assert.deepEqual(priceChangeIds(lines, sections, [2], plateKey, 25), []);
  });

  it("recomputes material, parts and labor, margin, multiplier, and total from the new unit price", () => {
    const rates = { eng: 50, shop: 0, field: 0 };
    const project = {
      overheadPct: 0,
      profitPct: 0,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [] as string[],
      laborBasis: "hours" as const,
      laborProfitPct: 0.15,
      materialProfitPct: 0.1,
      hourRates: rates,
      hourAdjustments: { eng: 0, shop: 0, field: 0 },
      businessFromSections: true,
      overheadMode: "rate" as const,
      profitMode: "rate" as const,
      businessMode: "rate" as const,
      sections: [{
        id: 1,
        projectId: 1,
        name: "Material",
        sortOrder: 0,
        isDefault: true,
        businessPct: 0.2,
        businessMaterial: true,
        businessLabor: false,
      }],
    };
    const before = lineItem(10);
    const after = lineItem(25);
    const was = lineMarkups(project, before);
    const now = lineMarkups(project, after);
    assert.equal(was.subtotal, 10);
    assert.equal(now.subtotal, 25);
    assert.ok(now.partsLabor > was.partsLabor);
    assert.equal(now.mu, money(25 * 0.1 + was.labor * 0.15));
    assert.notEqual(now.mu, was.mu);
    assert.equal(now.bm, money(25 * 0.2));
    assert.notEqual(now.bm, was.bm);
    assert.equal(now.total, money(now.partsLabor + now.mu + now.bm));
    assert.notEqual(now.total, was.total);
  });
});

function lineItem(unitCost: number): LineItem {
  return {
    id: 1,
    projectId: 1,
    section: "Material",
    partNumber: "PN-1",
    description: "Sample plate",
    qty: 1,
    unit: "ea",
    unitCost,
    engHours: 2,
    sortOrder: 0,
    estimateSectionId: 1,
  };
}

describe("section price writes", () => {
  it("changes the selected sections of this draft and leaves the catalog, the lock, and the other revision alone", async () => {
    const { db, q, finger } = await openDb();
    await seed(q);
    const before = await finger();
    const catalogBefore = await catalog(q);
    const snapBefore = await snapshot(q);

    const selected = await applySectionPriceChange(q, {
      userId: "shop",
      projectId: 1,
      scope: [1],
      key: plateKey,
      unitCost: 25,
    });
    assert.equal(selected.updated, 2);

    const after = await finger();
    assert.equal(cost(after, 1), 25);
    assert.equal(cost(after, 2), 25);
    for (const id of [3, 4, 5, 6, 8, 9]) {
      assert.equal(json(after, id), json(before, id), `line ${id}`);
    }
    assert.equal(rest(after, 1), rest(before, 1));
    assert.equal(rest(after, 2), rest(before, 2));
    assert.deepEqual(await catalog(q), catalogBefore);
    assert.equal(await snapshot(q), snapBefore);

    const whole = await applySectionPriceChange(q, {
      userId: "shop",
      projectId: 1,
      scope: "all",
      key: plateKey,
      unitCost: 30,
    });
    assert.equal(whole.updated, 3);
    const wide = await finger();
    assert.equal(cost(wide, 1), 30);
    assert.equal(cost(wide, 2), 30);
    assert.equal(cost(wide, 3), 30);
    assert.equal(json(wide, 5), json(before, 5));
    assert.equal(json(wide, 6), json(before, 6));
    assert.equal(json(wide, 8), json(before, 8));
    assert.equal(cost(wide, 4), 4);
    assert.deepEqual(await catalog(q), catalogBefore);
    assert.equal(await snapshot(q), snapBefore);

    await assert.rejects(
      () => applySectionPriceChange(q, { userId: "shop", projectId: 3, scope: "all", key: plateKey, unitCost: 1 }),
      /This revision was submitted/,
    );
    await assert.rejects(
      () => applySectionPriceChange(q, { userId: "shop", projectId: 4, scope: "all", key: plateKey, unitCost: 1 }),
      /This estimate was accepted/,
    );
    await assert.rejects(
      () => applySectionPriceChange(q, { userId: "shop", projectId: 5, scope: "all", key: plateKey, unitCost: 1 }),
      /This estimate was won and is locked/,
    );
    await assert.rejects(
      () => applySectionPriceChange(q, { userId: "other-shop", projectId: 1, scope: "all", key: plateKey, unitCost: 1 }),
      /Estimate not found/,
    );
    const end = await finger();
    assert.equal(json(end, 9), json(before, 9));
    assert.equal(json(end, 12), json(before, 12));
    assert.equal(cost(end, 10), 10);
    assert.equal(cost(end, 11), 10);
    assert.deepEqual(await catalog(q), catalogBefore);
    await db.close();
  });

  it("the screen offers Prices on a draft and the write does not touch a price list or a part", () => {
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const pop = readFileSync(join(root, "src/components/section-price-editor.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/section-prices.ts"), "utf8");
    const core = readFileSync(join(root, "src/lib/section-prices-core.ts"), "utf8");
    assert.match(detail, /proposalIsEditable\(job\.status, job\.bidState\)/);
    assert.match(detail, /<SectionPricesButton/);
    assert.match(pop, /data-testid="section-prices"/);
    assert.match(pop, /data-testid="section-prices-pop"/);
    assert.match(pop, /popover="auto"/);
    assert.match(pop, /All sections/);
    assert.match(pop, /data-testid="section-prices-section"/);
    assert.match(pop, /This revision only/);
    assert.match(server, /jobEditMiddleware/);
    assert.match(server, /applySectionPriceChange/);
    assert.doesNotMatch(server, /price_lists|update parts|insert into parts/);
    assert.doesNotMatch(core, /price_lists|update parts|insert into parts|estimate_revisions/);
    const write = core.slice(core.indexOf("update line_items"));
    assert.match(write, /set unit_cost/);
    assert.match(write, /purchased = false/);
    assert.match(write, /s\.locked/);
  });

  it("keeps Prices and Copy section closed until the button opens them", () => {
    const pop = readFileSync(join(root, "src/components/section-price-editor.tsx"), "utf8");
    const clone = readFileSync(join(root, "src/components/section-clone.tsx"), "utf8");
    const css = readFileSync(join(root, "src/styles.css"), "utf8");
    const prices = panelClass(pop, 'data-testid="section-prices-pop"');
    const copy = panelClass(clone, 'data-testid="copy-section-from-proposal-pop"');
    const duplicate = panelClass(clone, 'data-testid="section-clone-pop"');
    // #501 put a bare `flex` on Prices. That utility sets display and beats the
    // user-agent display:none, so the panel is on screen while it is not
    // :popover-open. Escape, an outside click, and the Prices button then do nothing.
    assert.deepEqual(ungatedDisplayUtilities("flex flex-col bg-surface"), ["flex"]);
    assert.deepEqual(ungatedDisplayUtilities("[&:popover-open]:flex flex-col bg-surface"), []);
    assert.deepEqual(ungatedDisplayUtilities(prices), ["flex"]);
    assert.deepEqual(ungatedDisplayUtilities(copy), []);
    assert.deepEqual(ungatedDisplayUtilities(duplicate), []);
    for (const className of [prices, copy, duplicate]) assert.match(className, /\bbg-surface\b/);
    assert.match(pop, /popover="auto"/);
    assert.match(clone, /popover="auto"/);
    assert.doesNotMatch(pop, /popover="manual"|showPopover\(/);
    assert.doesNotMatch(clone, /popover="manual"|showPopover\(/);
    assert.match(pop, /popoverTarget=\{popId\}/);
    assert.match(clone, /popoverTarget=\{popId\}/);
    assert.equal(unlayeredClosedPopoverHide(css), true);
    assert.equal(
      unlayeredClosedPopoverHide(
        "@layer utilities {\n[popover]:not(:popover-open):not(dialog[open]) { display: none }\n}\n",
      ),
      false,
    );
  });

  it("fits the popover to the viewport and scrolls the checklist apart from the items", () => {
    const pop = readFileSync(join(root, "src/components/section-price-editor.tsx"), "utf8");
    assert.match(pop, /pricePopoverFrame\(/);
    assert.match(pop, /pricePopoverPanes\(/);
    assert.match(pop, /PRICE_POPOVER_WIDTH/);
    assert.match(pop, /max-h-\[calc\(100dvh-1rem\)\]/);
    assert.match(pop, /overflow-hidden/);
    assert.match(pop, /addEventListener\("resize"/);
    assert.doesNotMatch(pop, /sticky/);
    assert.doesNotMatch(pop, /max-h-\[70vh\]/);
    const sectionsAt = pop.search(/data-testid="section-prices-sections" className=/);
    const itemsAt = pop.search(/data-testid="section-prices-items"\s+className=/);
    const noteAt = pop.search(/data-testid="section-prices-note" className=/);
    assert.ok(sectionsAt > 0 && itemsAt > sectionsAt && noteAt > itemsAt);
    assert.match(pop.slice(sectionsAt, pop.indexOf(">", sectionsAt)), /overflow-y-auto/);
    assert.match(pop.slice(itemsAt, pop.indexOf(">", itemsAt)), /overflow-y-auto/);
    assert.match(pop, /priceRowLabelParts\(row\.partNumber, row\.description\)/);
    assert.doesNotMatch(pop, /\{row\.partNumber\}/);
  });

  it("locks every price box to one column width", () => {
    const pop = readFileSync(join(root, "src/components/section-price-editor.tsx"), "utf8");
    const input = readFileSync(join(root, "src/components/ui/input.tsx"), "utf8");
    const field = /const field =\s*\n?\s*"([^"]+)"/.exec(input)?.[1];
    const price = /const PRICE_INPUT_CLASS =\s*\n?\s*"([^"]+)"/.exec(pop)?.[1];
    assert.ok(field);
    assert.ok(price);
    const merged = twMerge(field, price);
    for (const token of ["w-24", "min-w-24", "max-w-24", "flex-none"]) {
      assert.match(merged, new RegExp(`\\b${token}\\b`));
    }
    assert.doesNotMatch(merged, /\b(?:w-full|min-w-0|max-w-full)\b/);
  });
});

describe("price popover layout", () => {
  it("clamps the frame inside the viewport and widens it until the inset", () => {
    const wide = pricePopoverFrame({
      anchorTop: 40,
      anchorBottom: 72,
      anchorLeft: 16,
      viewportWidth: 1200,
      viewportHeight: 800,
    });
    assert.equal(wide.width, PRICE_POPOVER_WIDTH);
    assert.equal(wide.left, 16);
    assert.equal(wide.top, 72 + PRICE_POPOVER_GAP);
    assert.equal(wide.bottom, null);
    assert.equal(wide.maxHeight, 800 - wide.top! - PRICE_POPOVER_INSET);
    assert.ok(wide.top! + wide.maxHeight <= 800 - PRICE_POPOVER_INSET);

    const mid = pricePopoverFrame({
      anchorTop: 280,
      anchorBottom: 320,
      anchorLeft: 24,
      viewportWidth: 1000,
      viewportHeight: 800,
    });
    assert.equal(mid.top, 320 + PRICE_POPOVER_GAP);
    assert.equal(mid.bottom, null);
    assert.equal(mid.maxHeight, 800 - mid.top! - PRICE_POPOVER_INSET);
    assert.ok(mid.top! + mid.maxHeight <= 800 - PRICE_POPOVER_INSET);
    assert.ok(mid.maxHeight < 800 * 0.7);

    const narrow = pricePopoverFrame({
      anchorTop: 40,
      anchorBottom: 72,
      anchorLeft: 300,
      viewportWidth: 400,
      viewportHeight: 640,
    });
    assert.equal(narrow.width, 400 - PRICE_POPOVER_INSET * 2);
    assert.ok(narrow.width > 320);
    assert.equal(narrow.left, PRICE_POPOVER_INSET);
    assert.ok(narrow.left + narrow.width <= 400 - PRICE_POPOVER_INSET);
    assert.ok(narrow.top! + narrow.maxHeight <= 640 - PRICE_POPOVER_INSET);

    const low = pricePopoverFrame({
      anchorTop: 700,
      anchorBottom: 732,
      anchorLeft: 100,
      viewportWidth: 900,
      viewportHeight: 800,
    });
    assert.equal(low.top, null);
    assert.equal(low.bottom, 800 - 700 + PRICE_POPOVER_GAP);
    assert.equal(low.maxHeight, 700 - PRICE_POPOVER_GAP - PRICE_POPOVER_INSET);
    assert.ok(low.bottom! >= PRICE_POPOVER_INSET);
    assert.ok(800 - low.bottom! - low.maxHeight >= PRICE_POPOVER_INSET);
  });

  it("gives a short pane its content and scrolls the pane that does not fit", () => {
    assert.deepEqual(
      pricePopoverPanes({ maxHeight: 500, chrome: 40, sectionsHeight: 100, itemsHeight: 120 }),
      { sectionsMax: null, itemsMax: null },
    );
    const itemsScroll = pricePopoverPanes({ maxHeight: 500, chrome: 40, sectionsHeight: 80, itemsHeight: 400 });
    assert.equal(itemsScroll.sectionsMax, null);
    assert.ok(itemsScroll.itemsMax != null && itemsScroll.itemsMax < 400);
    assert.ok(80 + itemsScroll.itemsMax! <= 500 - 40);

    const sectionsScroll = pricePopoverPanes({ maxHeight: 500, chrome: 40, sectionsHeight: 400, itemsHeight: 80 });
    assert.equal(sectionsScroll.itemsMax, null);
    assert.ok(sectionsScroll.sectionsMax != null && sectionsScroll.sectionsMax < 400);
    assert.ok(sectionsScroll.sectionsMax! + 80 <= 500 - 40);

    const both = pricePopoverPanes({ maxHeight: 500, chrome: 40, sectionsHeight: 280, itemsHeight: 400 });
    assert.ok(both.sectionsMax != null && both.itemsMax != null);
    assert.ok(both.sectionsMax! + both.itemsMax! <= 500 - 40);
    assert.ok(both.sectionsMax! > 0 && both.itemsMax! > 0);

    const empty = pricePopoverPanes({ maxHeight: 10, chrome: 40, sectionsHeight: 20, itemsHeight: Number.NaN });
    assert.equal(empty.sectionsMax, 0);
    assert.equal(empty.itemsMax, null);
  });

  it("prints a matching part and description once and keeps a distinct pair", () => {
    assert.equal(priceRowLabel("Plate", "Plate"), "Plate");
    assert.deepEqual(priceRowLabelParts("Plate", "Plate"), { part: "", description: "Plate" });
    assert.equal(priceRowLabel("ec-1", "EC-1"), "EC-1");
    assert.equal(priceRowLabel("  Pin   stop ", "pin stop"), "pin stop");
    assert.equal(priceRowLabel("PN-9", "Wall bracket"), "PN-9 Wall bracket");
    assert.deepEqual(priceRowLabelParts("PN-9", "Wall bracket"), { part: "PN-9", description: "Wall bracket" });
    assert.equal(priceRowLabel("Base", "Base unit"), "Base Base unit");
    assert.equal(priceRowLabel("", "Wall bracket"), "Wall bracket");
    assert.equal(priceRowLabel("PN-9", " "), "PN-9");
    assert.equal(priceRowLabel("  ", ""), "Item");
  });
});

const DISPLAY_UTILITIES = new Set([
  "block",
  "inline",
  "inline-block",
  "flex",
  "inline-flex",
  "grid",
  "inline-grid",
  "contents",
  "flow-root",
  "table",
  "inline-table",
  "list-item",
]);

/** Display utilities that apply while a popover is closed. `flex-col` is not one. */
function ungatedDisplayUtilities(className: string): string[] {
  return className.split(/\s+/).filter((token) => {
    if (!token) return false;
    const utility = token.slice(token.lastIndexOf(":") + 1);
    if (!DISPLAY_UTILITIES.has(utility)) return false;
    return !token.includes("popover-open");
  });
}

function panelClass(source: string, marker: string): string {
  const at = source.indexOf(marker);
  assert.ok(at >= 0, marker);
  const slice = source.slice(at, at + 800);
  const literalAt = slice.search(/className="/);
  const identAt = slice.search(/className=\{/);
  assert.ok(literalAt >= 0 || identAt >= 0, marker);
  if (identAt >= 0 && (literalAt < 0 || identAt < literalAt)) {
    const ident = /className=\{([A-Z0-9_]+)\}/.exec(slice);
    assert.ok(ident, marker);
    const decl = new RegExp(`const ${ident[1]} =\\s*"([^"]+)"`);
    const found = decl.exec(source);
    assert.ok(found, ident[1]);
    return found[1]!;
  }
  const literal = /className="([^"]+)"/.exec(slice);
  assert.ok(literal, marker);
  return literal[1]!;
}

/** The hide rule has to sit outside @layer. A layered display:none loses to utilities. */
function unlayeredClosedPopoverHide(css: string): boolean {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let rest = "";
  let i = 0;
  while (i < stripped.length) {
    const layer = stripped.indexOf("@layer", i);
    if (layer < 0) {
      rest += stripped.slice(i);
      break;
    }
    rest += stripped.slice(i, layer);
    let j = layer + "@layer".length;
    while (j < stripped.length && stripped[j] !== "{" && stripped[j] !== ";") j += 1;
    if (stripped[j] === ";") {
      i = j + 1;
      continue;
    }
    let depth = 0;
    for (; j < stripped.length; j += 1) {
      if (stripped[j] === "{") depth += 1;
      else if (stripped[j] === "}") {
        depth -= 1;
        if (depth === 0) {
          j += 1;
          break;
        }
      }
    }
    i = j;
  }
  return /\[popover\]:not\(:popover-open\):not\(dialog\[open\]\)\s*\{[^}]*display:\s*none/.test(rest);
}

type Finger = { id: number; fp: string; unit_cost: number };

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create table projects (
      id int primary key,
      user_id text not null,
      number text not null,
      status text not null,
      bid_state text
    );
    create table estimate_sections (
      id int primary key,
      user_id text not null,
      project_id int not null,
      name text not null,
      locked boolean not null default false
    );
    create table line_items (
      id int primary key,
      user_id text not null,
      project_id int not null,
      section text not null default 'Material',
      part_number text not null default '',
      description text not null default '',
      qty double precision not null default 1,
      unit text not null default 'ea',
      unit_cost double precision not null default 0,
      estimate_section_id int,
      price_list text,
      purchased boolean not null default false,
      eng_hours double precision not null default 0
    );
    create table parts (
      id int primary key,
      user_id text not null,
      part_number text not null,
      unit_cost double precision not null,
      description text not null
    );
    create table price_lists (
      id int primary key,
      user_id text not null,
      name text not null,
      part_number text not null,
      unit_cost double precision not null
    );
    create table estimate_revisions (
      id int primary key,
      project_id int not null,
      rev int not null,
      snapshot text not null
    );
  `);
  const q: PriceQuery = async <T>(text: string, params?: unknown[]) =>
    (await db.query<T>(text, params)).rows;
  async function finger(): Promise<Finger[]> {
    const rows = await q<{ id: number; fp: unknown; unit_cost: number }>(
      `select id, to_jsonb(line_items) as fp, unit_cost from line_items order by id`,
    );
    return rows.map((row) => ({ id: Number(row.id), fp: JSON.stringify(row.fp), unit_cost: Number(row.unit_cost) }));
  }
  return { db, q, finger };
}

async function seed(q: PriceQuery) {
  await q(
    `insert into projects (id, user_id, number, status, bid_state) values
      (1, 'shop', 'E-1', 'estimate', 'draft'),
      (2, 'shop', 'E-2', 'estimate', 'draft'),
      (3, 'shop', 'E-3', 'estimate', 'published'),
      (4, 'shop', 'E-4', 'estimate', 'accepted'),
      (5, 'shop', 'E-5', 'won', 'accepted'),
      (6, 'other-shop', 'E-9', 'estimate', 'draft')`,
  );
  await q(
    `insert into estimate_sections (id, user_id, project_id, name, locked) values
      (1, 'shop', 1, 'Material', false),
      (2, 'shop', 1, 'Locked', true),
      (3, 'shop', 1, 'Field', false),
      (7, 'shop', 3, 'Material', false),
      (8, 'shop', 4, 'Material', false),
      (9, 'shop', 5, 'Material', false)`,
  );
  await q(
    `insert into line_items
      (id, user_id, project_id, part_number, description, unit, unit_cost, estimate_section_id, price_list, purchased, eng_hours)
     values
      (1, 'shop', 1, 'PN-1', 'Sample plate', 'ea', 10, 1, 'Vendor book', false, 2),
      (2, 'shop', 1, 'PN-1', 'Sample plate', 'ea', 10, 1, 'Vendor book', false, 2),
      (3, 'shop', 1, 'PN-1', 'Sample plate', 'ea', 10, 3, 'Vendor book', false, 1),
      (4, 'shop', 1, 'PN-2', 'Other', 'ea', 4, 1, 'Vendor book', false, 0),
      (5, 'shop', 1, 'PN-1', 'Sample plate', 'ea', 10, 2, 'Vendor book', false, 2),
      (6, 'shop', 1, 'PN-1', 'Sample plate', 'ea', 10, 1, 'Vendor book', true, 2),
      (8, 'shop', 2, 'PN-1', 'Sample plate', 'ea', 10, null, 'Vendor book', false, 2),
      (9, 'shop', 3, 'PN-1', 'Sample plate', 'ea', 10, 7, 'Vendor book', false, 2),
      (10, 'shop', 4, 'PN-1', 'Sample plate', 'ea', 10, 8, 'Vendor book', false, 2),
      (11, 'shop', 5, 'PN-1', 'Sample plate', 'ea', 10, 9, 'Vendor book', false, 2),
      (12, 'other-shop', 6, 'PN-1', 'Sample plate', 'ea', 10, null, 'Vendor book', false, 2)`,
  );
  await q(
    `insert into parts (id, user_id, part_number, unit_cost, description) values (1, 'shop', 'PN-1', 99, 'Catalog plate')`,
  );
  await q(
    `insert into price_lists (id, user_id, name, part_number, unit_cost) values (1, 'shop', 'Vendor book', 'PN-1', 99)`,
  );
  await q(
    `insert into estimate_revisions (id, project_id, rev, snapshot) values (1, 1, 1, '{"items":[{"unitCost":10}]}')`,
  );
}

function cost(rows: Finger[], id: number): number {
  return rows.find((row) => row.id === id)!.unit_cost;
}

function json(rows: Finger[], id: number): string {
  return rows.find((row) => row.id === id)!.fp;
}

function rest(rows: Finger[], id: number): string {
  const parsed = JSON.parse(json(rows, id)) as Record<string, unknown>;
  delete parsed.unit_cost;
  return JSON.stringify(parsed);
}

async function catalog(q: PriceQuery) {
  const parts = await q<{ unit_cost: number; description: string }>(`select unit_cost, description from parts order by id`);
  const lists = await q<{ unit_cost: number; name: string }>(`select unit_cost, name from price_lists order by id`);
  return {
    parts: parts.map((row) => ({ unit_cost: Number(row.unit_cost), description: row.description })),
    lists: lists.map((row) => ({ unit_cost: Number(row.unit_cost), name: row.name })),
  };
}

async function snapshot(q: PriceQuery) {
  const rows = await q<{ snapshot: string }>(`select snapshot from estimate_revisions order by id`);
  return rows.map((row) => row.snapshot).join("\n");
}

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseRevisionSnapshot } from "./revision-proposal-core.ts";
import {
  PROPOSAL_COLUMN_LABEL,
  PROPOSAL_PRINT_DEFAULTS,
  PROPOSAL_PRINT_VIEW_KEY,
  normalizeProposalPrintView,
  parseProposalPrintView,
  printedProposalTotal,
  proposalColumns,
  proposalCostColumnsVisible,
  proposalSectionSubtotalsVisible,
  proposalTotalsLines,
  readProposalPrintView,
  serializeProposalPrintView,
  writeProposalPrintView,
  type ProposalPrintView,
} from "./proposal-print-view.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const on: ProposalPrintView = {
  hideAllCosts: false,
  showOverhead: true,
  showProfit: true,
  showTax: true,
};

describe("proposal print view", () => {
  it("defaults to the full schedule and every totals line", () => {
    assert.deepEqual(normalizeProposalPrintView(null), PROPOSAL_PRINT_DEFAULTS);
    assert.deepEqual(normalizeProposalPrintView({}), on);
    assert.equal(proposalCostColumnsVisible(on), true);
    assert.equal(proposalSectionSubtotalsVisible(on), true);
    assert.deepEqual(proposalColumns(on, true), ["part", "description", "qty", "unit", "unitPrice", "amount"]);
    assert.deepEqual(proposalColumns(on, false), ["description", "qty", "unit", "unitPrice", "amount"]);
    assert.deepEqual(proposalTotalsLines(on, { showBusiness: false }), [
      "subtotal",
      "overhead",
      "profit",
      "tax",
      "total",
    ]);
    assert.deepEqual(proposalTotalsLines(on, { showBusiness: true }), [
      "subtotal",
      "business",
      "overhead",
      "profit",
      "tax",
      "total",
    ]);
    assert.equal(PROPOSAL_COLUMN_LABEL.qty, "Qty");
    assert.equal(PROPOSAL_COLUMN_LABEL.unitPrice, "Unit price");
    assert.equal(PROPOSAL_COLUMN_LABEL.amount, "Amount");
  });

  it("hides qty, unit price, amount, section subtotals, and the whole totals block", () => {
    const hidden: ProposalPrintView = { ...on, hideAllCosts: true };
    assert.equal(proposalCostColumnsVisible(hidden), false);
    assert.equal(proposalSectionSubtotalsVisible(hidden), false);
    assert.deepEqual(proposalColumns(hidden, true), ["part", "description", "unit"]);
    assert.deepEqual(proposalColumns(hidden, false), ["description", "unit"]);
    assert.deepEqual(proposalTotalsLines(hidden, { showBusiness: true }), []);
    assert.deepEqual(proposalTotalsLines({ ...hidden, showOverhead: true, showProfit: true, showTax: true }, { showBusiness: true }), []);
  });

  it("hides overhead, profit, and tax on their own and keeps subtotal and proposal total", () => {
    assert.deepEqual(proposalTotalsLines({ ...on, showOverhead: false }, { showBusiness: false }), [
      "subtotal",
      "profit",
      "tax",
      "total",
    ]);
    assert.deepEqual(proposalTotalsLines({ ...on, showProfit: false }, { showBusiness: true }), [
      "subtotal",
      "business",
      "overhead",
      "tax",
      "total",
    ]);
    assert.deepEqual(proposalTotalsLines({ ...on, showTax: false }, { showBusiness: false }), [
      "subtotal",
      "overhead",
      "profit",
      "total",
    ]);
    assert.deepEqual(
      proposalTotalsLines({ ...on, showOverhead: false, showProfit: false, showTax: false }, { showBusiness: false }),
      ["subtotal", "total"],
    );
    assert.equal(proposalCostColumnsVisible({ ...on, showOverhead: false, showProfit: false, showTax: false }), true);
    assert.equal(proposalSectionSubtotalsVisible({ ...on, showTax: false }), true);
  });

  it("keeps the stored proposal total when a line is hidden", () => {
    const baseline = 26178.04;
    assert.equal(printedProposalTotal(baseline), baseline);
    for (const view of [
      on,
      { ...on, hideAllCosts: true },
      { ...on, showOverhead: false },
      { ...on, showProfit: false, showTax: false },
    ]) {
      assert.equal(printedProposalTotal(baseline), 26178.04, JSON.stringify(view));
      assert.equal(proposalTotalsLines(view, { showBusiness: false }).includes("total") || view.hideAllCosts, true);
    }
  });

  it("remembers the choice on this device and ignores a broken value", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (key: string) => mem.get(key) ?? null,
      setItem: (key: string, value: string) => {
        mem.set(key, value);
      },
    };
    assert.deepEqual(readProposalPrintView(storage), on);
    const next: ProposalPrintView = { hideAllCosts: false, showOverhead: false, showProfit: true, showTax: false };
    writeProposalPrintView(storage, next);
    assert.equal(mem.has(PROPOSAL_PRINT_VIEW_KEY), true);
    assert.deepEqual(readProposalPrintView(storage), next);
    assert.equal(parseProposalPrintView(null).showOverhead, true);
    assert.equal(parseProposalPrintView("{").hideAllCosts, false);
    assert.equal(parseProposalPrintView("[]").showProfit, true);
    assert.equal(parseProposalPrintView('{"hideAllCosts":true}').hideAllCosts, true);
    assert.equal(parseProposalPrintView('{"showOverhead":false,"showProfit":false}').showTax, true);
    assert.equal(serializeProposalPrintView(next), JSON.stringify(next));
    assert.doesNotThrow(() => writeProposalPrintView({ setItem() { throw new Error("private"); } }, next));
    assert.deepEqual(readProposalPrintView(null), on);
  });
});

describe("proposal print wiring", () => {
  it("reuses the proposal settings boxes and adds the new ones beside them", () => {
    const settings = read("src/routes/print-options.tsx");
    const options = read("src/components/proposal-print-options.tsx");
    assert.match(settings, /Show part numbers/);
    assert.match(settings, /Show notes/);
    assert.match(settings, /Show signature lines/);
    assert.match(settings, /<ProposalPrintOptions \/>/);
    assert.match(options, /Hide all costs/);
    assert.match(options, /Show overhead/);
    assert.match(options, /Show profit/);
    assert.match(options, /Show tax/);
    assert.match(options, /disabled=\{view\.hideAllCosts\}/);
    assert.match(settings, /settings-fit-fields/);
    assert.match(settings, /settings-fit-select/);
    assert.match(settings, /settings-fit-days/);
    assert.match(settings, /settings-check-row/);
    assert.match(settings, /letterhead-marks/);
    assert.match(settings, /letterhead-mark/);
    assert.match(options, /settings-check-row/);
    assert.match(options, /settings-note/);
    assert.doesNotMatch(settings, /max-w-\[10rem\]/);
    assert.doesNotMatch(settings, /sm:grid-cols-2/);
    assert.doesNotMatch(options, /sm:grid-cols-2/);
    const payload = settings.slice(settings.indexOf("const payload = {"), settings.indexOf("return setPrintPrefs"));
    assert.doesNotMatch(payload, /hideAllCosts|showOverhead|showProfit|showTax/);
    assert.match(payload, /printShowParts/);
    assert.match(payload, /printShowNotes/);
    assert.match(payload, /printShowSigs/);
    assert.doesNotMatch(settings, /patchJob/);
  });

  it("prints from the device choice and does not write the estimate or the snapshot", () => {
    const doc = read("src/components/proposal-doc.tsx");
    const page = read("src/routes/print.$ref.tsx");
    const snap = read("src/lib/revision-proposal-core.ts");
    const math = read("src/lib/math-invariants.ts");
    assert.match(doc, /proposalColumns\(printView, showPart\)/);
    assert.match(doc, /showPart = job\.printShowParts/);
    assert.match(doc, /job\.printShowNotes/);
    assert.match(doc, /job\.printShowSigs/);
    assert.match(doc, /proposalSectionSubtotalsVisible\(printView\)/);
    assert.match(doc, /proposalTotalsLines\(printView, \{ showBusiness \}\)/);
    assert.match(doc, /printedProposalTotal\(t\.baseline\)/);
    assert.match(doc, /\{BUSINESS_MULTIPLIER_LABEL\}/);
    assert.match(doc, /className="pp-accept"/);
    assert.match(doc, /Terms &amp; conditions/);
    assert.match(doc, /job\.printValidDays/);
    assert.match(doc, /<th>Subtotal<\/th>/);
    assert.match(doc, /<th>Proposal total<\/th>/);
    assert.match(doc, /<th>Overhead/);
    assert.match(doc, /<th>Profit/);
    assert.match(doc, /<th>Tax /);
    assert.doesNotMatch(doc, /getPrintPrefs|readPrintPrefs|patchJob|update projects/);
    assert.match(page, /printView=\{printViewState\.view\}/);
    assert.match(page, /printViewState\.ready/);
    assert.doesNotMatch(page, /patchJob|publishRevision|createRevision|<input|<textarea/);
    assert.doesNotMatch(page, /getPrintPrefs|readPrintPrefs/);
    const guides = read("src/components/proposal-page-guides.tsx");
    assert.match(guides, /seatSignature/);
    assert.match(guides, /signatureDropPx/);
    const typeBlock = snap.slice(snap.indexOf("export type RevisionSnapshot = {"), snap.indexOf("export type RevisionPrintSearch"));
    assert.doesNotMatch(typeBlock, /hideAllCosts|showOverhead|showProfit|showTax/);
    assert.match(typeBlock, /printShowParts: boolean/);
    assert.match(math, /export function baselineDrift/);
    assert.doesNotMatch(math, /hideAllCosts|showOverhead/);
    for (const file of [doc, page, optionsSource(), snap]) {
      assert.doesNotMatch(file, /BOSS/i);
    }
  });

  it("leaves a revision snapshot unchanged when the print choice is present in the text", () => {
    const snap = parseRevisionSnapshot({
      items: [{ section: "Labor", description: "Controls Engineer", qty: 10, unit: "hr", unitCost: 95 }],
      overheadPct: 0.1,
      profitPct: 0.15,
      taxPct: 0,
      taxExempt: true,
      businessPct: 0,
      businessTabs: [],
      printShowParts: true,
      printShowNotes: true,
      printShowSigs: true,
      printValidDays: 30,
      termsId: null,
      hideAllCosts: true,
      showOverhead: false,
      showProfit: false,
      showTax: false,
    });
    assert.ok(snap);
    assert.equal("hideAllCosts" in snap, false);
    assert.equal("showOverhead" in snap, false);
    assert.equal(snap.printShowParts, true);
    assert.equal(snap.items[0]?.qty, 10);
    assert.equal(snap.items[0]?.unitCost, 95);
    assert.equal(snap.overheadPct, 0.1);
    assert.equal(snap.profitPct, 0.15);
    assert.equal(printedProposalTotal(26178.04), 26178.04);
  });
});

function optionsSource() {
  return read("src/components/proposal-print-options.tsx");
}

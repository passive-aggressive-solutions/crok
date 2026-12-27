import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { isProposalLockedError, PROPOSAL_LOCKED_CODE, proposalLockedError } from "./accepted-estimate-lock.ts";
import { catalogDescription, descriptionDuplicatesPart, mergePrintedLines, printedLineNote } from "./proposal-line-print.ts";

const root = join(import.meta.dirname, "../..");

describe("printed line notes", () => {
  it("omits a description that repeats the part, including case and underscores", () => {
    assert.equal(descriptionDuplicatesPart("PART-123", "part-123"), true);
    assert.equal(descriptionDuplicatesPart("PART 123", "PART_123"), true);
    assert.equal(descriptionDuplicatesPart("  Stack_Light  ", "stack light"), true);
    assert.equal(descriptionDuplicatesPart("PART-123", "PART123"), false);
    assert.equal(descriptionDuplicatesPart("Panel layout", "PART-123"), false);
    assert.equal(descriptionDuplicatesPart("", "PART-123"), false);
    const same = printedLineNote({ description: "StackLight 1734 / Panel wPB", partNumber: "StackLight 1734 / Panel wPB" });
    assert.equal(same.description, "");
    const kept = printedLineNote({ description: "Panel layout", partNumber: "PART-123", notes: "Stay with this line." });
    assert.equal(kept.description, "Panel layout");
    assert.equal(kept.notes, "Stay with this line.");
  });

  it("replaces a stored letter L from the catalog and otherwise omits it", () => {
    assert.equal(
      printedLineNote({ description: "L", partNumber: "PART-123", catalogDescription: "Panel layout" }).description,
      "Panel layout",
    );
    assert.equal(printedLineNote({ description: " L ", partNumber: "PART-123", catalogDescription: "L" }).description, "");
    assert.equal(printedLineNote({ description: "L", partNumber: "PART-123" }).description, "");
    assert.equal(printedLineNote({ description: "Large panel", partNumber: "PART-123" }).description, "Large panel");
    assert.equal(catalogDescription({ "part-123": "Panel layout" }, " PART-123 "), "Panel layout");
    assert.equal(catalogDescription(undefined, "PART-123"), "");
  });

  it("prints section notes and line text without wrapping quotes", () => {
    const printed = printedLineNote({
      description: '"VL-B107 panel per the layout and location"',
      partNumber: "PART-123",
      notes: '"Keep 1\'-7" clearance"',
    });
    assert.equal(printed.description, "VL-B107 panel per the layout and location");
    assert.equal(printed.notes, 'Keep 1\'-7" clearance');
  });

  it("the print layout keeps a line together, widens the part column, and holds the summary", () => {
    const doc = readFileSync(join(root, "src/components/proposal-doc.tsx"), "utf8");
    const css = readFileSync(join(root, "src/styles.css"), "utf8");
    const row = doc.slice(doc.indexOf("function LineRow"), doc.indexOf("function sectionAttachments"));
    assert.match(row, /<tbody className="pp-item"/);
    assert.match(row, /printedLineNote/);
    assert.match(css, /\.pp-table col\.col-pn \{ width: 30%; \}/);
    assert.match(css, /\.pp-table td\.pn \{[^}]*font-size:\s*9\.5pt/s);
    assert.match(css, /\.pp-table td\.pn \{[^}]*color:\s*var\(--pp-ink\)/s);
    assert.match(css, /\.pp-table td\.pn \{[^}]*overflow-wrap:\s*normal/s);
    assert.match(css, /\.pp-table tr\.pp-line-note > td \{[^}]*font-size:\s*7\.5pt/s);
    assert.match(css, /\.pp-table tr\.pp-line-note > td \{[^}]*color:\s*var\(--pp-sub\)/s);
    assert.match(css, /\.pp-table tr\.pp-line-note \.pp-note \{[^}]*font-size:\s*7\.5pt/s);
    const title = css.slice(css.indexOf(".pp-titleblock {"), css.indexOf(".pp-tb-cell"));
    assert.match(title, /\.pp-titleblock \{[^}]*display:\s*grid/s);
    assert.doesNotMatch(title, /border\s*:/);
    assert.match(css, /\.pp-docmark \{[^}]*border-left:\s*2px solid var\(--pp-accent\)/s);
    assert.match(css, /\.pp-tb-cell \{[^}]*padding:\s*9px 12px 9px 16px/s);
    assert.doesNotMatch(css, /\.pp-tb-cell \{[^}]*border/s);
    assert.match(css, /\.pp-tb-cell::before \{[^}]*width:\s*2px/s);
    assert.match(css, /\.pp-tb-cell::before \{[^}]*background:\s*var\(--pp-accent\)/s);
    assert.match(css, /\.pp-tb-cell::before \{[^}]*border-radius:\s*2px/s);
    assert.match(css, /\.pp-tb-cell::before \{[^}]*top:\s*0/s);
    assert.match(css, /\.pp-tb-cell::before \{[^}]*bottom:\s*0/s);
    assert.doesNotMatch(css, /\.pp-tb-cell::before \{[^}]*(?:box-shadow|linear-gradient)/s);
    assert.match(css, /\.pp-compact \.pp-tb-cell \{[^}]*padding:\s*6px 12px 6px 16px/s);
    assert.doesNotMatch(css, /\.pp-tb-cell \+ \.pp-tb-cell/);
    assert.match(css, /\.pp-table \.num \{[^}]*text-align:\s*right/s);
    assert.match(css, /\.pp-table tbody\.pp-item \{[^}]*break-inside:\s*avoid/s);
    assert.match(css, /\.pp-grp-row th \{[^}]*break-after:\s*avoid/s);
    assert.match(css, /\.pp-table tr\.pp-grp-total \{[^}]*break-before:\s*avoid/s);
    assert.match(css, /\.pp-close \{[^}]*break-inside:\s*avoid/s);
    assert.match(css, /\.pp-summary \{[^}]*break-inside:\s*avoid/s);
    assert.match(css, /\.pp-grp-row th \{[^}]*font-size:\s*12pt/s);
    assert.match(css, /\.pp-grp-row th \{[^}]*font-weight:\s*700/s);
    assert.match(css, /\.pp-table tbody\.pp-section-page \{[^}]*break-before:\s*page/s);
    assert.match(css, /\.pp-accept \{[^}]*break-inside:\s*avoid/s);
    assert.doesNotMatch(css, /\.pp-accept \{[^}]*break-before:\s*page/s);
    assert.match(css, /\.pp-note p,[\s\S]*?break-inside:\s*avoid/);
    assert.match(css, /\.pp-section-note,[\s\S]*?break-inside:\s*auto/);
    assert.match(doc, /pp-section-page/);
    assert.match(doc, /className="pp-colhead"/);
    assert.match(doc, /mergePrintedLines\(g\.items, partCatalog\)/);
    assert.match(doc, /amount=\{g\.amount\}/);
    assert.doesNotMatch(doc, /<thead>/);
    const guides = readFileSync(join(root, "src/components/proposal-page-guides.tsx"), "utf8");
    assert.match(guides, /tr\.pp-colhead/);
    assert.match(guides, /function partRowRepeat/);
    assert.match(guides, /function pushSectionHeading/);
    assert.match(guides, /repeatHeader: headH, keepWhole: true, guards: \[whole\]/);
    assert.match(guides, /function pushTallItem/);
  });

  it("merges identical printed rows and leaves a different price or note alone", () => {
    const rows = [
      { id: 1, partNumber: "PS-8A", description: "Rack supply", unit: "ea", unitCost: 12, qty: 2, notes: "" },
      { id: 2, partNumber: "ps-8a", description: "Rack supply", unit: "EA", unitCost: 12, qty: 3, notes: "" },
      { id: 3, partNumber: "PS-8A", description: "Rack supply", unit: "ea", unitCost: 14, qty: 1, notes: "" },
      { id: 4, partNumber: "NET-16", description: "L", unit: "ea", unitCost: 8, qty: 1, notes: "" },
      { id: 5, partNumber: "NET-16", description: "Sixteen port switch", unit: "ea", unitCost: 8, qty: 4, notes: "" },
      { id: 6, partNumber: "NET-16", description: "Sixteen port switch", unit: "ea", unitCost: 8, qty: 1, notes: "Keep this note." },
    ];
    const merged = mergePrintedLines(rows, { "net-16": "Sixteen port switch" });
    const supply = merged.filter((row) => row.partNumber.toLowerCase() === "ps-8a");
    assert.equal(supply.length, 2);
    assert.equal(supply.find((row) => row.unitCost === 12)?.qty, 5);
    assert.equal(supply.find((row) => row.unitCost === 14)?.qty, 1);
    const network = merged.filter((row) => row.partNumber === "NET-16");
    assert.equal(network.length, 2);
    assert.equal(network.find((row) => !row.notes)?.qty, 5);
    assert.equal(network.find((row) => row.notes)?.qty, 1);
    assert.equal(rows[0]?.qty, 2);
  });

  it("a locked proposal disables the notes checkbox and names the lock", () => {
    const err = proposalLockedError() as Error & { code: string };
    assert.equal(err.message, "Proposal is locked. Unlock the proposal to change this.");
    assert.equal(err.code, PROPOSAL_LOCKED_CODE);
    assert.equal(isProposalLockedError(err), true);
    assert.equal(isProposalLockedError({ message: err.message }), true);
    assert.equal(isProposalLockedError(new Error("Couldn't save")), false);
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const blurb = detail.slice(detail.indexOf("function SectionBlurb"), detail.indexOf("function MoneyHead"));
    assert.match(blurb, /disabled=\{locked\}/);
    assert.match(blurb, /data-testid="section-proposal-notes-lock"/);
    assert.match(blurb, /isProposalLockedError/);
    const sections = readFileSync(join(root, "src/lib/estimate-sections.ts"), "utf8");
    const save = sections.slice(sections.indexOf("export const saveSectionProposalNotes"), sections.indexOf("export const saveSectionMultiplier"));
    assert.match(save, /proposalLockedError\(\)/);
    assert.match(save, /section\.locked\) throw proposalLockedError/);
  });
});

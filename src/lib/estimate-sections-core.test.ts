import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { copyPurchasableMaterials } from "./accept-estimate-core.ts";
import {
  PROPOSAL_SHOW_LABEL,
  canonicalSectionName,
  cleanSectionName,
  bubbleSelectedSection,
  collapsedIdsForOpen,
  defaultSection,
  openSectionFromCollapsed,
  estimateDetailBlocks,
  proposalBlocks,
  proposalSectionSchedule,
  proposalShowOf,
  purchasableLines,
  canEditEstimateSections,
  parseSectionRollup,
  SECTION_ROLLUP_ALL,
  sectionLinesEditable,
  sectionListControls,
  sectionRollupOpenIds,
  linesHeldBySection,
  moveSection,
  moveSectionBy,
  nextSectionMenuIndex,
  orderKeepsLocks,
  sectionMoveEnabled,
  sectionAfterRemove,
  sectionMenuEnds,
  sectionRemoveConfirmed,
  sectionRemovePlan,
  grandSectionSummary,
  sectionShownHour,
  sectionStatCell,
  sectionSummaryText,
  sectionSummary,
  type EstimateSection,
  type SectionLine,
} from "./estimate-sections-core.ts";

const sections: EstimateSection[] = [
  { id: 1, projectId: 9, name: "Labor", sortOrder: 0, isDefault: true },
  { id: 2, projectId: 9, name: "Control panel", sortOrder: 1, isDefault: false },
  { id: 3, projectId: 9, name: "Field wiring", sortOrder: 2, isDefault: false },
];

const lines: SectionLine[] = [
  { id: 10, section: "Labor", estimateSectionId: 1, estimateSectionName: "Labor", qty: 2, unit: "hr", unitCost: 80, partNumber: "", description: "Foreman" },
  { id: 11, section: "Material", estimateSectionId: 2, estimateSectionName: "Control panel", qty: 1, unit: "ea", unitCost: 400, partNumber: "PN-1", description: "PLC" },
  { id: 12, section: "Material", estimateSectionId: 2, estimateSectionName: "Control panel", qty: 4, unit: "ea", unitCost: 10, partNumber: "PN-2", description: "Relay" },
  { id: 13, section: "Labor", estimateSectionId: 3, estimateSectionName: "Field wiring", qty: 8, unit: "hr", unitCost: 70, partNumber: "", description: "Pull wire" },
];

describe("estimate sections", () => {
  it("keeps a default and names a new section", () => {
    assert.equal(defaultSection(sections)?.name, "Labor");
    assert.equal(canonicalSectionName("Labor (default)"), "Labor");
    assert.equal(canonicalSectionName("Default labor"), "Labor");
    assert.equal(canonicalSectionName("Default (Labor)"), "Labor");
    assert.equal(canonicalSectionName("Control panel"), "Control panel");
    const named = cleanSectionName("  Field   wiring ");
    assert.equal(named.ok, true);
    if (named.ok) assert.equal(named.name, "Field wiring");
    assert.equal(cleanSectionName("   ").ok, false);
  });

  it("a lone section keeps lines that have no section, and stays a real section", () => {
    const only = [sections[0]];
    const loose = { ...lines[0], estimateSectionId: null, description: "Unassigned" };
    const blocks = estimateDetailBlocks(only, [lines[0], loose]);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].sectionId, only[0].id);
    assert.equal(blocks[0].sectionId > 0, true);
    assert.equal(blocks[0].items.length, 2);
  });

  it("bubbles only the selected section to the top of the on-screen list", () => {
    const blocks = [
      { sectionId: 1, name: "Panel" },
      { sectionId: 2, name: "Feeders" },
      { sectionId: 3, name: "Lighting" },
    ];
    assert.deepEqual(
      bubbleSelectedSection(blocks, 2).map((block) => block.name),
      ["Feeders", "Panel", "Lighting"],
    );
    assert.deepEqual(blocks.map((block) => block.name), ["Panel", "Feeders", "Lighting"]);
    assert.deepEqual(
      bubbleSelectedSection(blocks, 1).map((block) => block.sectionId),
      [1, 2, 3],
    );
    assert.deepEqual(
      bubbleSelectedSection(blocks, 99).map((block) => block.sectionId),
      [1, 2, 3],
    );
    assert.deepEqual(
      bubbleSelectedSection(blocks, null).map((block) => block.sectionId),
      [1, 2, 3],
    );
    assert.deepEqual(
      bubbleSelectedSection([...blocks, { sectionId: 0, name: "Loose" }], 3).map((block) => block.sectionId),
      [3, 1, 2, 0],
    );
    const detail = readFileSync(join(import.meta.dirname, "..", "components", "estimate-detail.tsx"), "utf8");
    assert.match(detail, /bubbleSelectedSection\(blocks, bubbledId\)/);
    assert.doesNotMatch(detail, /rollup\.focus|scrollIntoView/);
    const tabs = readFileSync(join(import.meta.dirname, "..", "components", "section-tabs.tsx"), "utf8");
    assert.match(tabs, /function selectSection/);
    assert.match(tabs, /focusEstimateSection\(id\)/);
    const lines = readFileSync(join(import.meta.dirname, "..", "components", "line-items.tsx"), "utf8");
    const form = lines.slice(lines.indexOf('data-help="est-add-line"'), lines.indexOf("function LineRow"));
    assert.match(form, /data-testid="add-line-row"/);
    assert.match(form, /items-center/);
    assert.match(form, /sm:w-\[13rem\] sm:max-w-\[13rem\]/);
    assert.match(form, /sm:min-w-\[10rem\] sm:flex-1/);
    assert.match(form, /lockHeight/);
    assert.match(form, /h-11/);
    assert.match(lines, /function AddLineSelect/);
    assert.match(lines, /appearance-none/);
    const select = tabs.slice(tabs.indexOf("function selectSection"), tabs.indexOf("const reorder"));
    assert.match(select, /onSelect\(id\)/);
    assert.match(select, /focusEstimateSection\(id\)/);
    assert.doesNotMatch(select, /reorderEstimateSections/);
    assert.match(detail, /openOnly\(String\(id\)\)/);
    assert.match(detail, /if \(open\) \{\s*rollup\.collapse\(\)/);
    assert.match(detail, /rollup\.openOnly\(block\.id\)/);
    assert.match(detail, /targetEstimateSection\(block\.sectionId\)/);
    assert.match(detail, /data-testid="estimate-expand-all"/);
    assert.match(detail, /rollup\.expandAll\(\)/);
    assert.match(detail, /data-testid="estimate-section-toggle"/);
    assert.match(detail, /data-testid="estimate-section-list"/);
    assert.match(detail, /data-testid="estimate-collapse-all"/);
    const toggleAt = detail.indexOf('data-testid="estimate-section-toggle"');
    const toggleButton = detail.slice(detail.lastIndexOf("<button", toggleAt), detail.indexOf("</button>", toggleAt));
    assert.doesNotMatch(toggleButton, /reorderEstimateSections/);
    assert.match(lines, /SECTION_TARGET_EVENT/);
    assert.match(lines, /setSectionId\(id\)/);
    assert.match(lines, /estimateSectionId: sectionId === "" \? null : sectionId/);
  });

  it("leaves one section open when an older visit had several open", () => {
    assert.equal(openSectionFromCollapsed(["1", "2", "3"], [], "2"), "2");
    assert.equal(openSectionFromCollapsed(["1", "2", "3"], ["1", "3"], null), "2");
    assert.equal(openSectionFromCollapsed(["1", "2", "3"], ["1", "2", "3"], "1"), null);
    assert.equal(openSectionFromCollapsed(["1", "2", "3"], ["2"], "9"), "1");
    assert.equal(openSectionFromCollapsed(["1"], [], null), "1");
    assert.deepEqual(collapsedIdsForOpen(["1", "2", "3"], "2"), ["1", "3"]);
    assert.deepEqual(collapsedIdsForOpen(["1", "2", "3"], null), ["1", "2", "3"]);
    assert.deepEqual(collapsedIdsForOpen(["1"], "1"), []);
  });

  it("lets a view-only person expand every section without editing a line", () => {
    const viewer = { role: "viewer", isOwner: false, isDeveloper: false, access: { estimate: "view" } };
    const editor = { role: "estimator", isOwner: false, isDeveloper: false, access: { estimate: "edit" } };
    assert.equal(canEditEstimateSections(viewer), false);
    assert.equal(canEditEstimateSections(editor), true);
    assert.equal(sectionLinesEditable({ canEdit: canEditEstimateSections(viewer), recordLocked: false }), false);
    assert.equal(sectionLinesEditable({ canEdit: false, recordLocked: true }), false);
    assert.equal(sectionLinesEditable({ canEdit: true, recordLocked: true }), false);
    assert.equal(sectionLinesEditable({ canEdit: true, recordLocked: false, sectionLocked: true }), false);
    assert.equal(sectionLinesEditable({ canEdit: canEditEstimateSections(editor), recordLocked: false, sectionLocked: false }), true);

    const held = sectionListControls({ proposalEditable: false });
    assert.equal(held.expandAll, true);
    assert.equal(held.collapseAll, true);
    assert.equal(held.prices, false);
    assert.equal(held.copySection, false);
    const draft = sectionListControls({ proposalEditable: true });
    assert.equal(draft.expandAll, true);
    assert.equal(draft.collapseAll, true);
    assert.equal(draft.prices, true);
    assert.equal(draft.copySection, true);

    const ids = ["panel", "feeders", "lighting"];
    assert.deepEqual(sectionRollupOpenIds(ids, { v: 2, open: SECTION_ROLLUP_ALL }, "feeders"), ids);
    assert.deepEqual(sectionRollupOpenIds(ids, { v: 2, open: ["panel", "lighting"] }, "feeders"), ["panel", "lighting"]);
    assert.deepEqual(sectionRollupOpenIds(ids, ["panel", "lighting"], "panel"), ["feeders"]);
    assert.deepEqual(sectionRollupOpenIds(ids, null, "feeders"), ["feeders"]);
    assert.deepEqual(parseSectionRollup({ v: 2, open: SECTION_ROLLUP_ALL }), { v: 2, open: SECTION_ROLLUP_ALL });
    assert.deepEqual(parseSectionRollup(["panel"]), ["panel"]);
    assert.equal(parseSectionRollup({ v: 1, open: SECTION_ROLLUP_ALL }), null);

    const detail = readFileSync(join(import.meta.dirname, "..", "components", "estimate-detail.tsx"), "utf8");
    const bar = detail.slice(detail.indexOf('data-testid="estimate-detail"'), detail.indexOf('id="estimate-catalog-slot"'));
    const expandAt = bar.indexOf('data-testid="estimate-expand-all"');
    const collapseAt = bar.indexOf('data-testid="estimate-collapse-all"');
    const pricesAt = bar.indexOf("<SectionPricesButton");
    const copyAt = bar.indexOf("<CopySectionFromProposal");
    assert.ok(expandAt >= 0 && collapseAt > expandAt && pricesAt > collapseAt && copyAt > pricesAt);
    assert.match(bar, /Expand all/);
    assert.match(bar, /controls\.expandAll/);
    assert.match(bar, /controls\.collapseAll/);
    assert.match(bar, /controls\.prices/);
    assert.match(bar, /controls\.copySection/);
    assert.doesNotMatch(bar, /canEdit \?/);

    const toggleStart = detail.lastIndexOf("<button", detail.indexOf('data-testid="estimate-section-toggle"'));
    const toggle = detail.slice(toggleStart, detail.indexOf("</button>", toggleStart));
    assert.match(toggle, /aria-expanded=\{open\}/);
    assert.match(toggle, /rollup\.openOnly\(block\.id\)/);
    assert.doesNotMatch(toggle, /disabled|canEdit|proposalEditable/);

    const sectionLine = detail.slice(detail.indexOf("function SectionLine"), detail.indexOf("function SectionTable"));
    assert.match(sectionLine, /\{locked \?/);
    assert.match(sectionLine, /data-testid="section-line-qty"/);
    assert.match(sectionLine, /data-testid="section-line-delete"/);
    assert.match(detail, /access\.data \? canEditEstimateSections\(access\.data\) : false/);
    assert.match(detail, /locked=\{!sectionLinesEditable\(\{ canEdit, recordLocked: locked, sectionLocked: rowLocked \}\)\}/);
    assert.match(detail, /proposalIsEditable\(job\.status, job\.bidState\)/);
    const lockWrap = detail.slice(detail.indexOf("block.sectionId > 0 && !locked ?"), detail.indexOf('data-testid="section-lock"'));
    assert.match(lockWrap, /block\.sectionId > 0 && !locked \?/);
    assert.doesNotMatch(lockWrap, /canEdit/);
    assert.match(detail, /<SectionCloneButton/);
    assert.match(detail, /proposalEditable \?/);
  });

  it("a second section leaves unassigned lines in a block that is not a section row", () => {
    const loose = { ...lines[0], estimateSectionId: null, description: "Unassigned" };
    const blocks = estimateDetailBlocks(sections, [loose]);
    const named = blocks.filter((block) => block.sectionId > 0);
    assert.equal(named.length, sections.length);
    assert.ok(named.every((block) => block.sectionId > 0));
    assert.equal(blocks.at(-1)?.id, "loose");
    assert.equal(blocks.at(-1)?.sectionId, 0);
    assert.equal(blocks.at(-1)?.items.length, 1);
  });

  it("moves lines to the default when a section is removed, and refuses the last one", () => {
    assert.equal(sectionAfterRemove(sections, 2)?.name, "Labor");
    assert.equal(sectionAfterRemove(sections, 1)?.name, "Control panel");
    assert.equal(sectionAfterRemove([sections[0]], sections[0].id), null);
    assert.equal(linesHeldBySection(lines, 2), 2);
    const blocked = sectionRemovePlan(sections, 1, 1);
    assert.equal(blocked.ok, true);
    if (blocked.ok) assert.match(blocked.confirm ?? "", /move to Control panel/);
    const last = sectionRemovePlan([sections[0]], sections[0].id, 2);
    assert.equal(last.ok, false);
    const empty = sectionRemovePlan(sections, 3, 0);
    assert.equal(empty.ok, true);
    if (empty.ok) assert.equal(empty.confirm, null);
    assert.deepEqual(moveSection([1, 2, 3], 1, 2), [2, 3, 1]);
    assert.deepEqual(moveSectionBy([1, 2, 3], 2, -1), [2, 1, 3]);
    assert.equal(moveSectionBy([1, 2, 3], 1, -1), null);
    const locked = [
      { id: 1, locked: true },
      { id: 2, locked: false },
      { id: 3, locked: false },
    ];
    assert.equal(orderKeepsLocks(locked, [1, 3, 2]), true);
    assert.equal(orderKeepsLocks(locked, [2, 1, 3]), false);
    assert.equal(sectionMoveEnabled(locked, 1, 1), false);
    assert.equal(sectionMoveEnabled(locked, 2, -1), false);
    assert.equal(sectionMoveEnabled(locked, 2, 1), true);
    assert.equal(sectionMoveEnabled(locked, 3, -1), true);
    assert.deepEqual(sectionMenuEnds(0, 3), { left: false, right: true });
    assert.deepEqual(sectionMenuEnds(1, 3), { left: true, right: true });
    assert.deepEqual(sectionMenuEnds(2, 3), { left: true, right: false });
    assert.deepEqual(sectionMenuEnds(0, 1), { left: false, right: false });
    const enabled = [true, false, true, true];
    assert.equal(nextSectionMenuIndex(0, enabled, "ArrowDown"), 2);
    assert.equal(nextSectionMenuIndex(2, enabled, "ArrowUp"), 0);
    assert.equal(nextSectionMenuIndex(0, enabled, "ArrowUp"), 3);
    assert.equal(nextSectionMenuIndex(3, enabled, "Home"), 0);
    assert.equal(nextSectionMenuIndex(0, enabled, "End"), 3);
    assert.equal(nextSectionMenuIndex(1, enabled, "Enter"), "activate");
    assert.equal(nextSectionMenuIndex(1, enabled, " "), "activate");
    assert.equal(nextSectionMenuIndex(1, enabled, "Escape"), "close");
    assert.equal(nextSectionMenuIndex(1, enabled, "a"), null);
    assert.equal(canEditEstimateSections({ isOwner: true, access: { estimate: "view" } }), true);
    assert.equal(canEditEstimateSections({ role: "developer", access: { estimate: "view" } }), true);
    assert.equal(canEditEstimateSections({ access: { estimate: "edit" } }), true);
    assert.equal(canEditEstimateSections({ access: { estimate: "admin" } }), true);
    assert.equal(canEditEstimateSections({ access: { estimate: "none" } }), true);
    assert.equal(canEditEstimateSections({ role: "viewer", access: { estimate: "view" } }), false);
  });

  it("rolls a section up with a count, qty, and subtotal", () => {
    const panel = lines.filter((line) => line.estimateSectionId === 2);
    const summary = sectionSummary(panel);
    assert.equal(summary.lineCount, 2);
    assert.equal(summary.qty, 5);
    assert.equal(summary.unit, "ea");
    assert.equal(summary.amount, 440);
    assert.match(sectionSummaryText(summary), /2 lines/);
    assert.match(sectionSummaryText(summary), /qty 5 ea/);
    assert.equal(sectionStatCell(summary.lineCount, "count"), "2");
    assert.equal(sectionStatCell(summary.qty, "qty", summary.unit), "5 ea");
    assert.equal(sectionStatCell(0, "hours"), "—");
    assert.equal(sectionStatCell(summary.shopHours, "hours"), "—");
    const hours = sectionSummary([
      {
        qty: 2,
        unit: "ea",
        unitCost: 10,
        engHours: 1.5,
        engOtHours: 0.5,
        shopHours: 1,
        shopWireHours: 0.25,
        sbHours: 4,
        sbOtHours: 0.5,
        suDbHours: 0.5,
      },
    ]);
    assert.equal(hours.hours.shopHours, 2);
    assert.equal(hours.hours.shopWireHours, 0.5);
    assert.equal(hours.shopHours, 2.5);
    assert.equal(sectionShownHour(hours, "shopHours"), 2.5);
    assert.equal(sectionShownHour(hours, "shopWireHours"), 0.5);
    assert.equal(sectionShownHour(hours, "sbHours"), 8);
    assert.equal(sectionShownHour(hours, "sbOtHours"), 1);
    assert.equal(sectionShownHour(hours, "engHours"), 3);
    assert.equal(hours.engHours, 3);
    assert.equal(sectionStatCell(hours.shopHours, "hours"), "2.50");
    assert.equal(sectionStatCell(1.5, "hours"), "1.50");
    assert.equal(sectionStatCell(0, "money"), "—");
    assert.equal(sectionStatCell(summary.amount, "money"), "$440.00");
    const total = grandSectionSummary([{ items: panel }, { items: lines.filter((line) => line.estimateSectionId !== 2) }]);
    assert.equal(total.lineCount, lines.length);
    assert.equal(total.amount, lines.reduce((sum, line) => sum + line.qty * line.unitCost, 0));
  });

  it("prints lump sum with no lines, by section without rows, and itemized with every line", () => {
    assert.equal(proposalShowOf(null), "itemized");
    assert.equal(proposalShowOf("lump"), "lump");
    assert.deepEqual(Object.values(PROPOSAL_SHOW_LABEL), ["Lump sum", "By section", "Itemized lines"]);
    const blocks = proposalBlocks(lines, sections);
    assert.deepEqual(blocks.map((block) => block.name), ["Labor", "Control panel", "Field wiring"]);
    assert.equal(blocks[1].items.length, 2);
    assert.equal(blocks[1].amount, 440);
    const itemized = blocks.flatMap((block) => block.items);
    const bySection = blocks.map((block) => ({ name: block.name, amount: block.amount }));
    assert.equal(itemized.length, 4);
    assert.equal(bySection.length, 3);
    assert.equal(proposalShowOf("lump") === "lump" ? 0 : itemized.length, 0);
    assert.equal(proposalShowOf("section") === "section" ? bySection.length : 0, 3);
    assert.equal(proposalShowOf("itemized") === "itemized" ? itemized.length : 0, 4);
  });

  it("by section prints each section's own description and one combined total", () => {
    const withBlurb: EstimateSection[] = [
      { ...sections[0], description: "Crew on site." },
      { ...sections[1], name: "VL B-107", description: "Feeders and gear for this room." },
      { ...sections[2], description: "   " },
      { id: 4, projectId: 9, name: "Spare", sortOrder: 3, isDefault: false, description: "Nothing to print." },
    ];
    const rows = proposalSectionSchedule(
      [
        { ...lines[0], description: "Foreman" },
        { ...lines[1], estimateSectionName: "VL B-107", description: "PLC" },
        { ...lines[2], estimateSectionName: "VL B-107", section: "Labor", description: "Relay" },
        { ...lines[3], description: "Pull wire" },
        { section: "Material", qty: 9, unitCost: 50, description: "Loose lug" },
      ],
      withBlurb,
    );
    assert.deepEqual(rows.map((row) => row.name), ["Labor", "VL B-107", "Field wiring"]);
    assert.equal(rows[0]?.description, "Crew on site.");
    assert.equal(rows[0]?.amount, 160);
    assert.equal(rows[1]?.description, "Feeders and gear for this room.");
    assert.equal(rows[1]?.amount, 440);
    assert.equal(rows[2]?.description, "");
    assert.equal(rows[2]?.amount, 560);
    assert.equal(rows.some((row) => row.description === "PLC" || row.description === "Relay" || row.description === "Loose lug"), false);
    assert.equal(rows.some((row) => row.name === "Material"), false);

    const fromNames = proposalSectionSchedule(
      [
        { section: "Material", estimateSectionName: "VL B-107", qty: 2, unitCost: 25, description: "Copper lug" },
        { section: "Labor", estimateSectionName: "VL B-107", qty: 4, unitCost: 15, description: "Journeyman" },
      ],
      [
        { id: 1, projectId: 9, name: "Labor", sortOrder: 0, isDefault: true },
        { id: 2, projectId: 9, name: "Material", sortOrder: 1, isDefault: false },
      ],
    );
    assert.deepEqual(fromNames, [{ name: "VL B-107", description: "", amount: 110 }]);

    const unnamed = proposalSectionSchedule(
      [{ section: "Material", qty: 1, unitCost: 10, description: "Wire" }],
      [],
    );
    assert.deepEqual(unnamed, []);

    const migration = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0199_section_description.sql"), "utf8");
    assert.match(migration, /estimate_sections/);
    assert.match(migration, /description text not null default ''/);
    assert.match(migration, /to_regclass\('public\.estimate_sections'\) is null/);
    assert.doesNotMatch(migration, /line_items/);
    const blurb = readFileSync(join(import.meta.dirname, "..", "components", "estimate-detail.tsx"), "utf8");
    const sectionBlurb = blurb.slice(blurb.indexOf("function SectionBlurb"), blurb.indexOf("function HourCell"));
    assert.match(sectionBlurb, /saveSectionDescription/);
    assert.match(sectionBlurb, /section\?\.description/);
    assert.doesNotMatch(sectionBlurb, /updateLine|addLine/);
    const save = readFileSync(join(import.meta.dirname, "estimate-sections.ts"), "utf8");
    const handler = save.slice(save.indexOf("export const saveSectionDescription"), save.indexOf("export const saveSectionMultiplier"));
    assert.match(handler, /jobEditMiddleware/);
    assert.match(handler, /update estimate_sections set description/);
    assert.doesNotMatch(handler, /line_items/);
  });

  it("copies each estimate line into its own purchasable row and keeps the section", () => {
    const rows = purchasableLines([
      ...lines,
      { section: "Material", qty: 0, unit: "ea", unitCost: 5, description: "Skip zero" },
    ]);
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map((row) => row.section), ["Labor", "Control panel", "Control panel", "Field wiring"]);
    assert.equal(rows[1].partNumber, "PN-1");
    assert.equal(rows[1].qty, 1);
    assert.equal(rows[1].unit, "ea");
  });

  it("the section name is its own control, and a line can move while the bid is open", () => {
    const detail = readFileSync(join(import.meta.dirname, "..", "components", "estimate-detail.tsx"), "utf8");
    const toggle = detail.slice(detail.indexOf('data-testid="estimate-section-toggle"'), detail.indexOf('data-testid="estimate-section-heading"'));
    assert.equal(toggle.includes("estimate-section-heading"), false);
    assert.match(detail, /block\.sectionId > 0 && !locked/);
    assert.match(detail, /data-testid="section-lock"/);
    assert.match(detail, /setSectionLock/);
    const table = detail.slice(detail.indexOf("function SectionTable"));
    assert.doesNotMatch(table, /section-lock|rowLocked/);
    const lockSrc = readFileSync(join(import.meta.dirname, "estimate-sections.ts"), "utf8");
    const renameBody = lockSrc.slice(lockSrc.indexOf("export const renameEstimateSection"), lockSrc.indexOf("export const reorderEstimateSections"));
    const reorderBody = lockSrc.slice(lockSrc.indexOf("export const reorderEstimateSections"), lockSrc.indexOf("export const setSectionLock"));
    assert.match(renameBody, /current\.locked/);
    assert.match(renameBody, /That section is locked/);
    assert.match(reorderBody, /orderKeepsLocks/);
    assert.match(reorderBody, /That section is locked/);
    const tabs = readFileSync(join(import.meta.dirname, "..", "components", "section-tabs.tsx"), "utf8");
    assert.match(tabs, /section\.locked/);
    assert.match(tabs, /orderKeepsLocks/);
    const labelAt = tabs.indexOf('data-testid="line-section"');
    assert.ok(labelAt > 0);
    assert.match(tabs.slice(labelAt - 2200, labelAt), />\s*Section\s*</);
    assert.match(tabs, /role="tablist"/);
    assert.match(tabs, /draggable/);
    assert.doesNotMatch(tabs, /data-testid="section-edit-menu"/);
    assert.match(tabs, /data-testid="section-delete"/);
    assert.match(tabs, /import \{ Plus, Trash2 \} from "lucide-react"/);
    assert.match(tabs, /aria-label="Delete section"/);
    assert.match(tabs, /title="Delete section"/);
    assert.match(tabs, /<Trash2 className="size-3\.5" aria-hidden \/>/);
    assert.match(tabs, /aria-label="Add section"/);
    assert.match(tabs, /title="Add section"/);
    assert.match(tabs, /<Plus className="size-3\.5" aria-hidden \/>/);
    assert.match(tabs, /h-9 whitespace-nowrap rounded-md border px-3 text-xs font-semibold/);
    const addSectionAt = tabs.indexOf('data-testid="add-section-tab"');
    assert.ok(addSectionAt > 0 && addSectionAt < labelAt);
    assert.doesNotMatch(tabs, /section-remove-proof/);
    assert.doesNotMatch(tabs, />\s*Delete\s*</);
    assert.match(tabs, /flex-wrap/);
    assert.doesNotMatch(tabs, /overflow-x-auto/);
    assert.match(tabs, /canEditEstimateSections/);
    assert.doesNotMatch(tabs, />\s*Menu\s*</);
    assert.doesNotMatch(tabs, /SECTION_MENU_ITEMS/);
    assert.match(tabs, /sectionRemoveConfirmed/);
    assert.match(tabs, /Type YES to remove it/);
    assert.match(tabs, /reorderEstimateSections/);
    assert.equal(sectionRemoveConfirmed("yes"), true);
    assert.equal(sectionRemoveConfirmed(" YES "), true);
    assert.equal(sectionRemoveConfirmed("Yes"), true);
    assert.equal(sectionRemoveConfirmed("Labor"), false);
    const linesUi = readFileSync(join(import.meta.dirname, "..", "components", "line-items.tsx"), "utf8");
    const summary = linesUi.slice(linesUi.indexOf('data-testid="line-summary"'), linesUi.indexOf("function LineRow"));
    assert.match(summary, /readOnly/);
    assert.doesNotMatch(summary, /setEditing\(true\)/);
    const detailUi = readFileSync(join(import.meta.dirname, "..", "components", "estimate-detail.tsx"), "utf8");
    const sectionLine = detailUi.slice(detailUi.indexOf("function SectionLine"), detailUi.indexOf("function SectionTable"));
    assert.match(sectionLine, /data-testid="section-line-qty"/);
    assert.match(sectionLine, /data-testid="section-line-delete"/);
    assert.match(sectionLine, /parseQty/);
    assert.doesNotMatch(sectionLine, /rowLocked/);
    const addForm = readFileSync(join(import.meta.dirname, "..", "components", "line-items.tsx"), "utf8");
    const addAt = addForm.indexOf('data-testid="add-line"');
    assert.ok(addAt > 0);
    const addButton = addForm.slice(addForm.lastIndexOf("<Button", addAt), addForm.indexOf("</Button>", addAt));
    assert.match(addButton, /w-auto/);
    assert.match(addButton, /"Add"/);
    assert.doesNotMatch(addButton, /col-span-6|w-full|\bh-\d|\bpy-|\btext-/);
    assert.match(tabs, /action="section.remove"/);
    assert.match(tabs, /data-testid="remove-section-name"/);
    assert.doesNotMatch(tabs, /Default \(\$\{/);
    assert.doesNotMatch(detail, /Add section/);
    assert.doesNotMatch(detail, /Move \$\{block\.name\} up/);
    const handlerSrc = readFileSync(join(import.meta.dirname, "estimate-sections.ts"), "utf8");
    const removeHandler = handlerSrc.slice(handlerSrc.indexOf("export const removeEstimateSection"), handlerSrc.indexOf("export const addEstimateSections"));
    assert.match(removeHandler, /jobEditMiddleware/);
    assert.match(removeHandler, /applyEstimateSectionRemove\(/);
    assert.match(removeHandler, /context\.actorUserId/);
    assert.ok(removeHandler.indexOf("openDraft(") < removeHandler.indexOf("applyEstimateSectionRemove("));
    assert.ok(removeHandler.indexOf("applyEstimateSectionRemove(") < removeHandler.indexOf("context.actorUserId"));
    const removeBody = readFileSync(join(import.meta.dirname, "estimate-section-remove.ts"), "utf8");
    assert.ok(removeBody.indexOf("sectionRemoveConfirmed") < removeBody.indexOf("commitMajorStep("));
    assert.ok(removeBody.indexOf("commitMajorStep(") < removeBody.indexOf("update line_items"));
    assert.ok(removeBody.indexOf("update line_items") < removeBody.indexOf("delete from estimate_sections"));
    assert.match(removeBody, /"section.remove"/);
    assert.match(removeBody, /sectionRemoveConfirmed/);
    assert.match(removeBody, /Type YES to remove it/);
    assert.doesNotMatch(removeBody, /Type the section name exactly/);
    assert.doesNotMatch(removeBody, /delete from line_items/);
    const lines = readFileSync(join(import.meta.dirname, "..", "components", "line-items.tsx"), "utf8");
    const row = lines.slice(lines.indexOf("function LineRow"));
    const editing = row.slice(row.indexOf("if (editing)"), row.indexOf('aria-label="Delete line"'));
    assert.match(editing, /data-testid="line-edit-section"/);
    assert.match(row, /estimateSectionId: moveSection/);
    assert.doesNotMatch(row.slice(row.indexOf('aria-label="Delete line"')), /line-edit-section/);
    const update = readFileSync(join(import.meta.dirname, "jobs.ts"), "utf8");
    const handler = update.slice(update.indexOf("export const updateLine"), update.indexOf("export const deleteLine"));
    const body = handler.slice(handler.indexOf(".handler"));
    assert.ok(body.indexOf("assertProposalEditable") < body.indexOf("estimate_section_id"));
    assert.ok(body.indexOf("assertProposalEditable") < body.indexOf("Section not found"));
  });

  it("writes each accepted line onto the job as its own material row", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table projects (id serial primary key, number text);
      insert into projects (number) values ('E-1');
      create table estimate_sections (
        id serial primary key, project_id int, name text, sort_order int default 0, is_default boolean default false
      );
      insert into estimate_sections (project_id, name, is_default) values (1, 'Control panel', true);
      create table line_items (
        id serial primary key, project_id int, section text, part_number text, description text,
        qty double precision, unit text, unit_cost double precision, sort_order int default 0, estimate_section_id int
      );
      insert into line_items (project_id, section, part_number, description, qty, unit, unit_cost, sort_order, estimate_section_id)
      values (1, 'Material', 'PN-1', 'PLC', 2, 'ea', 40, 1, 1),
             (1, 'Labor', '', 'Skip', 0, 'hr', 10, 2, null);
      create table field_jobs (id serial primary key, number text, source_project_id int);
      insert into field_jobs (number, source_project_id) values ('000001-2026', 1);
      create table job_cost_codes (
        id serial primary key, field_job_id int, code text, description text default '',
        active boolean default true, sort_order double precision default 0, is_default boolean default false, created_by text default ''
      );
      insert into job_cost_codes (field_job_id, code, description, is_default) values (1, 'MAT', 'Material', false);
      create table job_materials (
        id serial primary key, field_job_id int, part_number text, description text, unit text,
        qty double precision, unit_cost double precision, cost_code_id int, cost_code text,
        created_by text default '', section text default ''
      );
    `);
    const query = <T>(text: string, params?: unknown[]) => db.query<T>(text, params).then((result) => result.rows);
    const n = await copyPurchasableMaterials(query, 1, "000001-2026", "ada");
    assert.equal(n, 1);
    const material = (await db.query<{ part_number: string; qty: number; unit: string; section: string; cost_code: string }>(
      `select part_number, qty, unit, section, cost_code from job_materials`,
    )).rows[0];
    assert.equal(material.part_number, "PN-1");
    assert.equal(Number(material.qty), 2);
    assert.equal(material.unit, "ea");
    assert.equal(material.section, "Control panel");
    assert.equal(material.cost_code, "MAT");
    await db.close();
  });
});

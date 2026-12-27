import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { materialSlicerLines, materialSlicerSectionOrder } from "./material-slicer.ts";
import {
  buildMaterialSummary,
  defaultMaterialSummaryControls,
  materialSummaryCsv,
  materialSummarySections,
  nextMaterialSummarySort,
  toggleMaterialSection,
  type MaterialSummaryControls,
  type MaterialSummarySource,
} from "./material-summary.ts";
import type { Job } from "./types.ts";

const lines: MaterialSummarySource[] = [
  { id: 1, section: "Feeders", partNumber: "PN-2", description: "Relay", qty: 4, unit: "ea", unitCost: 10 },
  { id: 2, section: "Panel", partNumber: "PN-1", description: "Block", qty: 1, unit: "ea", unitCost: 20 },
  { id: 3, section: "Panel", partNumber: "PN-1", description: "Block, spare", qty: 2, unit: "ea", unitCost: 20 },
  { id: 4, section: "Panel", partNumber: "PN-2", description: "Relay", qty: 1, unit: "ft", unitCost: 12 },
  { id: 5, section: "Panel", partNumber: "", description: "Foreman", qty: 3, unit: "hr", unitCost: 40 },
  { id: 6, section: "Panel", partNumber: "  ", description: "Apprentice", qty: 2, unit: "hr", unitCost: 30 },
  { id: 7, section: "Feeders", partNumber: "=PN-9", description: "Wire", qty: 1, unit: "ea", unitCost: 5 },
];

function controls(patch: Partial<MaterialSummaryControls> = {}): MaterialSummaryControls {
  return { ...defaultMaterialSummaryControls(), ...patch };
}

describe("material summary review", () => {
  it("groups by section in estimate order, filters, and totals what is on screen", () => {
    const view = buildMaterialSummary(lines, controls(), ["Panel", "Feeders"]);
    assert.deepEqual(view.sections, ["Panel", "Feeders"]);
    assert.deepEqual(materialSummarySections(lines, ["Panel", "Feeders"]), ["Panel", "Feeders"]);
    assert.deepEqual(
      view.groups.map((group) => group.label),
      ["Panel", "Feeders"],
    );
    assert.equal(view.filtered, false);
    assert.equal(view.sourceCount, lines.length);
    const panel = view.groups[0];
    assert.deepEqual(
      panel.rows.map((row) => row.partNumber),
      ["", "", "PN-1", "PN-1", "PN-2"],
    );
    const feeders = buildMaterialSummary(lines, controls({ sections: ["Feeders"] }), ["Panel", "Feeders"]);
    assert.equal(feeders.filtered, true);
    assert.equal(feeders.sourceCount, 2);
    assert.deepEqual(feeders.sections, ["Panel", "Feeders"]);
    assert.equal(feeders.ext, 45);
    const named = buildMaterialSummary(lines, controls({ text: "block" }), ["Panel", "Feeders"]);
    assert.equal(named.filtered, true);
    assert.equal(named.sourceCount, 2);
    assert.equal(named.qty, 3);
    assert.equal(named.ext, 60);
    assert.deepEqual(toggleMaterialSection(["Panel"], "Feeders"), ["Panel", "Feeders"]);
    assert.deepEqual(toggleMaterialSection(["Panel", "Feeders"], "Panel"), ["Feeders"]);
    assert.deepEqual(nextMaterialSummarySort(controls(), "qty"), { sortKey: "qty", sortDir: 1 });
    assert.deepEqual(nextMaterialSummarySort({ sortKey: "qty", sortDir: 1 }, "qty"), { sortKey: "qty", sortDir: -1 });
  });

  it("rolls up the same part number, sums qty, and leaves a blank part number alone", () => {
    const rolled = buildMaterialSummary(lines, controls({ rollup: true }), ["Panel", "Feeders"]);
    const panel = rolled.groups.find((group) => group.label === "Panel");
    assert.ok(panel);
    const block = panel.rows.find((row) => row.partNumber === "PN-1");
    assert.equal(block?.qty, 3);
    assert.equal(block?.ext, 60);
    assert.equal(block?.unitCost, 20);
    assert.equal(block?.description, "Block · Block, spare");
    const relay = panel.rows.find((row) => row.partNumber === "PN-2");
    assert.equal(relay?.qty, 1);
    assert.equal(relay?.section, "Panel");
    const blanks = panel.rows.filter((row) => row.partNumber === "");
    assert.equal(blanks.length, 2);
    assert.deepEqual(blanks.map((row) => row.description).sort(), ["Apprentice", "Foreman"]);

    const byPart = buildMaterialSummary(lines, controls({ groupBy: "part", rollup: true }), ["Panel", "Feeders"]);
    const both = byPart.groups.find((group) => group.label === "PN-2");
    assert.equal(both?.rows.length, 1);
    assert.equal(both?.rows[0].section, "Multiple");
    assert.equal(both?.rows[0].qty, 5);
    assert.equal(both?.rows[0].unit, "");
    assert.equal(both?.rows[0].unitCost, null);
    assert.equal(both?.rows[0].ext, 52);
    assert.equal(byPart.ext, rolled.ext);
  });

  it("sorts inside a section and writes a flat CSV of the rows on screen", () => {
    const view = buildMaterialSummary(lines, controls({ sections: ["Panel"], sortKey: "qty", sortDir: -1 }), ["Panel", "Feeders"]);
    assert.deepEqual(
      view.groups[0].rows.map((row) => row.qty),
      [3, 2, 2, 1, 1],
    );
    const csv = materialSummaryCsv(view, true);
    assert.match(csv, /^Section,Part #,Description,Qty,UOM,Cost,Ext\n/);
    const withMisc = buildMaterialSummary(
      lines.map((line) => ({ ...line, misc: line.id === 2 ? 12.5 : 0 })),
      controls({ sections: ["Panel"] }),
      ["Panel", "Feeders"],
    );
    assert.equal(withMisc.includeMisc, true);
    assert.match(materialSummaryCsv(withMisc, true), /^Section,Part #,Description,Qty,UOM,Cost,Ext,MISC\n/);
    assert.match(materialSummaryCsv(withMisc, true), /12\.50/);
    assert.match(csv, /"Block, spare"/);
    assert.equal(materialSummaryCsv(view, false).includes("Cost"), false);
    const wire = buildMaterialSummary(lines, controls({ text: "=PN-9" }), ["Panel", "Feeders"]);
    assert.match(materialSummaryCsv(wire, true), /'=PN-9/);
    assert.doesNotMatch(materialSummaryCsv(wire, true), /(?<!'|")=PN-9/);
  });

  it("keeps estimate lines and in-use material cost rows on the slicer", () => {
    const job = {
      id: 4,
      items: [
        {
          id: 7,
          projectId: 4,
          section: "Material",
          partNumber: "PN-1",
          description: "Gear",
          qty: 2,
          unit: "ea",
          unitCost: 40,
          sortOrder: 0,
          estimateSectionName: "Panel",
        },
      ],
      sections: [
        { id: 2, projectId: 4, name: "Feeders", sortOrder: 1, isDefault: false },
        { id: 1, projectId: 4, name: "Panel", sortOrder: 0, isDefault: true },
      ],
      costBlocks: {
        project: {
          enabled: true,
          kind: "project",
          total: 12,
          rows: [{ pricedCategory: "material", total: 12, description: "Freight" }],
        },
        field: { enabled: false, kind: "field", total: 0, rows: [] },
      },
    } as unknown as Job;
    const rows = materialSlicerLines(job);
    assert.equal(rows[0]?.section, "Panel");
    assert.equal(rows[0]?.partNumber, "PN-1");
    assert.equal(rows[0]?.qty, 2);
    assert.equal(rows[0]?.misc, 0);
    assert.equal(rows.at(-1)?.description, "Freight");
    assert.equal(rows.at(-1)?.section, "Misc");
    assert.deepEqual(materialSlicerSectionOrder(job), ["Panel", "Feeders"]);
  });

  it("opens a read-only pop-out and shows every picked hour on the material add row", () => {
    const ui = readFileSync(join(import.meta.dirname, "../components/line-items.tsx"), "utf8");
    const pop = readFileSync(join(import.meta.dirname, "../components/material-summary-popout.tsx"), "utf8");
    const detail = readFileSync(join(import.meta.dirname, "../components/estimate-detail.tsx"), "utf8");
    assert.match(ui, /data-testid="material-summary-popout"/);
    assert.match(ui, /<MaterialSummaryPopout/);
    assert.match(ui, /pane === "summary" && summaryPopout/);
    assert.match(pop, /aria-label="Material Slicer"/);
    assert.match(pop, /Filter Material Slicer/);
    assert.match(pop, /Group Material Slicer/);
    assert.doesNotMatch(pop, /Material summary/);
    assert.doesNotMatch(ui, /Material summary/);
    assert.match(pop, /Roll up duplicate part #s/);
    assert.match(pop, /Export CSV/);
    assert.match(pop, /MISC/);
    const slicer = readFileSync(join(import.meta.dirname, "./material-slicer.ts"), "utf8");
    assert.match(slicer, /misc: lineMarkups/);
    assert.match(ui, /materialSlicerLines\(job\)/);
    assert.match(pop, /Filtered total/);
    assert.match(pop, /if \(event\.key !== "Escape"\) return/);
    assert.doesNotMatch(pop, /updateLine|deleteLine|addLine/);
    const hours = ui.slice(ui.indexOf("function AddLineHours"), ui.indexOf("function LineRow"));
    assert.match(hours, /data-testid="add-line-hours"/);
    assert.match(hours, /LINE_HOUR_COLUMNS\.map/);
    assert.match(hours, /displayHours\(hours\[col\.key\]/);
    assert.doesNotMatch(hours, /<Input/);
    assert.doesNotMatch(hours, /aria-label="Eng hours"/);
    assert.doesNotMatch(hours, /placeholder="EN"/);
    assert.doesNotMatch(hours, /placeholder="SH"/);
    assert.match(ui, /tab === "Material" \? <AddLineHours hours=\{draft\.hours\} \/> : null/);
    assert.match(detail, /<SectionHourHeads \/>/);
    assert.match(detail, /sectionShownHour\(summary, col\.key\)/);
    assert.match(detail, /function HourCell/);
    assert.match(detail, /data-testid="section-line-hours"/);
  });
});

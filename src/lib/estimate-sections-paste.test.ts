import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  SECTION_PASTE_CAP,
  defaultDroppedLines,
  inspectSectionName,
  parseSectionPaste,
  planSectionBatch,
  sectionNamesFromInput,
  sectionPasteSelection,
  togglePasteLine,
} from "./estimate-sections-core.ts";

/** 15 names from a spreadsheet column. Some lines keep the trailing spaces and tabs Excel leaves on. */
const SAMPLE_LINES = [
  "BPC-P10   ",
  "BFC-P6\t",
  "Demo VL B-107",
  "VL B107  ",
  "PNL-B107",
  "Demo Deskid 302",
  "Demo Scissors Lift",
  "Demo Hydraulic Lift",
  "VL-Fork - 302\t  ",
  "PRB302 Deskid-302",
  "Scissor Arm Lift with PRB",
  "PNL-Deskid-302",
  "STDBY-01",
  "SHOP-SETUP",
  "Alternates",
];

const SAMPLE_NAMES = [
  "BPC-P10",
  "BFC-P6",
  "Demo VL B-107",
  "VL B107",
  "PNL-B107",
  "Demo Deskid 302",
  "Demo Scissors Lift",
  "Demo Hydraulic Lift",
  "VL-Fork - 302",
  "PRB302 Deskid-302",
  "Scissor Arm Lift with PRB",
  "PNL-Deskid-302",
  "STDBY-01",
  "SHOP-SETUP",
  "Alternates",
];

describe("section paste parser", () => {
  it("turns the sample paste into 15 names, in order, with the spreadsheet padding removed", () => {
    const raw = SAMPLE_LINES.join("\r\n");
    const parsed = parseSectionPaste(raw, ["Labor", "Material"]);
    assert.equal(parsed.overCap, false);
    assert.equal(parsed.nonEmpty, 15);
    assert.deepEqual(parsed.lines.map((line) => line.name), SAMPLE_NAMES);
    assert.deepEqual(parsed.lines.map((line) => line.error), Array(15).fill(null));
    assert.deepEqual(parsed.lines.map((line) => line.duplicate), Array(15).fill(null));
    const picked = sectionPasteSelection(parsed.lines, new Set(defaultDroppedLines(parsed.lines)), parsed.overCap);
    assert.equal(picked.problem, null);
    assert.deepEqual(picked.names, SAMPLE_NAMES);
  });

  it("skips blank lines and collapses runs of spaces and tabs", () => {
    const raw = ["  \t", "Demo\t\tVL   B-107", "", "  Panel\u00a0\u00a0A  ", " \t "].join("\n");
    const parsed = parseSectionPaste(raw, []);
    assert.deepEqual(parsed.lines.map((line) => line.name), ["Demo VL B-107", "Panel A"]);
    assert.equal(parsed.nonEmpty, 2);
    assert.equal(inspectSectionName("   \t  ").ok, false);
  });

  it("flags duplicates of existing tabs and of earlier lines, without regard to case", () => {
    const raw = ["Panel", " panel ", "Other", "OTHER", "Labor (default)", "Unique"].join("\n");
    const parsed = parseSectionPaste(raw, ["labor", "Panel"]);
    assert.deepEqual(
      parsed.lines.map((line) => [line.name, line.duplicate]),
      [
        ["Panel", "existing"],
        ["panel", "existing"],
        ["Other", null],
        ["OTHER", "earlier"],
        ["Labor", "existing"],
        ["Unique", null],
      ],
    );
    const dropped = new Set(defaultDroppedLines(parsed.lines));
    const first = sectionPasteSelection(parsed.lines, dropped, false);
    assert.equal(first.problem, null);
    assert.deepEqual(first.names, ["Other", "Unique"]);

    const keptOther = new Set(togglePasteLine(parsed.lines, dropped, parsed.lines[3]!.sourceLine, true));
    const second = sectionPasteSelection(parsed.lines, keptOther, false);
    assert.equal(second.problem, null);
    assert.deepEqual(second.names, ["OTHER", "Unique"]);

    const keptExisting = new Set(togglePasteLine(parsed.lines, dropped, parsed.lines[0]!.sourceLine, true));
    const blocked = sectionPasteSelection(parsed.lines, keptExisting, false);
    assert.equal(blocked.problem, "That section is already on this estimate.");
    assert.deepEqual(blocked.names, ["Other", "Unique"]);
  });

  it("shows a length error and a control-character error on that line", () => {
    const long = "P".repeat(81);
    const parsed = parseSectionPaste(["OK", long, "Bad\u0001Name", "After"].join("\n"), []);
    assert.equal(parsed.lines[1]?.error, "Use 80 characters or fewer.");
    assert.equal(parsed.lines[2]?.error, "Remove control characters.");
    assert.equal(inspectSectionName("P".repeat(80)).ok, true);
    const blocked = sectionPasteSelection(parsed.lines, new Set(), false);
    assert.equal(blocked.problem, "Use 80 characters or fewer.");
    const dropped = new Set(togglePasteLine(parsed.lines, new Set(), parsed.lines[1]!.sourceLine, false));
    dropped.add(parsed.lines[2]!.sourceLine);
    const picked = sectionPasteSelection(parsed.lines, dropped, false);
    assert.equal(picked.problem, null);
    assert.deepEqual(picked.names, ["OK", "After"]);
  });

  it("stops at 100 names", () => {
    const raw = Array.from({ length: SECTION_PASTE_CAP + 1 }, (_, i) => `S${i}`).join("\n");
    const parsed = parseSectionPaste(raw, []);
    assert.equal(parsed.overCap, true);
    assert.equal(parsed.nonEmpty, 101);
    assert.equal(parsed.lines.length, SECTION_PASTE_CAP);
    const picked = sectionPasteSelection(parsed.lines, new Set(), parsed.overCap);
    assert.match(picked.problem ?? "", /100/);
    assert.deepEqual(picked.names, []);
  });

  it("ignores a client sort index and rejects a bad batch before any name is accepted", () => {
    const names = sectionNamesFromInput({ names: ["Zed", "  Amy  ", ""], indexes: [1, 0], sortOrder: [9, 8] });
    assert.deepEqual(names, ["Zed", "  Amy  ", ""]);
    const plan = planSectionBatch(names, [{ name: "Labor" }]);
    assert.equal(plan.ok, true);
    if (plan.ok) assert.deepEqual(plan.names, ["Zed", "Amy"]);
    const dup = planSectionBatch(["Amy", " amy "], []);
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.match(dup.error, /listed more than once/);
    const taken = planSectionBatch(["labor"], [{ name: "Labor (default)" }]);
    assert.equal(taken.ok, false);
    if (!taken.ok) assert.equal(taken.error, "That section is already on this estimate.");
    const newline = planSectionBatch(["A\nB"], []);
    assert.equal(newline.ok, false);
    const tooMany = planSectionBatch(Array.from({ length: 101 }, (_, i) => `S${i}`), []);
    assert.equal(tooMany.ok, false);
    assert.deepEqual(sectionNamesFromInput({ names: ["A"], sort: 4, namesAreOrdered: false, extra: true }), ["A"]);
    assert.deepEqual(sectionNamesFromInput({ names: ["B", "A"], sort: [2, 1] }), ["B", "A"]);
    assert.throws(() => sectionNamesFromInput({ names: [{ name: "A", sort: 0 }] }), /Name the section/);
    assert.throws(() => sectionNamesFromInput({ names: Array.from({ length: 101 }, () => "A") }), /100/);
  });

  it("the + tab on an estimate and a job offers Add several", () => {
    const root = join(import.meta.dirname, "..", "..");
    const tabs = readFileSync(join(root, "src/components/section-tabs.tsx"), "utf8");
    assert.match(tabs, /Add several/);
    assert.match(tabs, /addEstimateSections/);
    assert.match(tabs, /data-testid="add-several-sections"/);
    assert.match(tabs, /data-testid="section-paste"/);
    const lines = readFileSync(join(root, "src/components/line-items.tsx"), "utf8");
    assert.match(lines, /<SectionTabs/);
    assert.match(readFileSync(join(root, "src/routes/jobs.$ref.tsx"), "utf8"), /<LineItems/);
    assert.match(readFileSync(join(root, "src/components/new-estimate.tsx"), "utf8"), /<LineItems/);
  });
});

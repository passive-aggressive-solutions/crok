import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  SECTION_LINE_QTY_HINT,
  SECTION_LINE_QTY_MAX,
  sectionLineQtyBlocked,
  sectionLineQtyCh,
  sectionLineQtyIssue,
} from "./section-line-qty.ts";

describe("section line qty", () => {
  it("keeps one and two digits compact and grows through four and a stored longer qty", () => {
    assert.equal(sectionLineQtyCh("1"), 2);
    assert.equal(sectionLineQtyCh("12"), 2);
    assert.equal(sectionLineQtyCh("100"), 3);
    assert.equal(sectionLineQtyCh("9999"), 4);
    assert.equal(sectionLineQtyCh("12.5"), 4);
    assert.equal(sectionLineQtyCh("15000"), 5);
    assert.equal(SECTION_LINE_QTY_MAX, 9999);
  });

  it("blocks a new qty above 9999 and still shows a stored qty that is already above it", () => {
    assert.equal(sectionLineQtyBlocked("9999", 1), false);
    assert.equal(sectionLineQtyBlocked("12.5", 1), false);
    assert.equal(sectionLineQtyBlocked("9999.", 1), false);
    assert.equal(sectionLineQtyBlocked("", 1), false);
    assert.equal(sectionLineQtyBlocked("10000", 1), true);
    assert.equal(sectionLineQtyBlocked("9999.5", 1), true);
    assert.equal(sectionLineQtyBlocked("1e4", 1), true);
    assert.equal(sectionLineQtyBlocked("16000", 15000), false);
    assert.equal(sectionLineQtyIssue("12", 1), null);
    assert.equal(sectionLineQtyIssue("9999", 1), null);
    assert.equal(sectionLineQtyIssue("10000", 1), SECTION_LINE_QTY_HINT);
    assert.equal(sectionLineQtyIssue("9999.01", 1), SECTION_LINE_QTY_HINT);
    assert.equal(sectionLineQtyIssue("15000", 15000), null);
    assert.equal(sectionLineQtyIssue("15000.0", 15000), null);
    assert.equal(sectionLineQtyIssue("16000", 15000), SECTION_LINE_QTY_HINT);
    assert.equal(sectionLineQtyIssue("4", 15000), null);
    assert.equal(sectionLineQtyIssue("", 15000), null);
  });

  it("the section line checks the max before it saves and does not trim a stored qty", () => {
    const detail = readFileSync(join(import.meta.dirname, "../components/estimate-detail.tsx"), "utf8");
    const line = detail.slice(detail.indexOf("function SectionLine"), detail.indexOf("function SectionTable"));
    const commit = line.slice(line.indexOf("function commit"), line.indexOf("const priced"));
    assert.match(line, /sectionLineQtyBlocked/);
    assert.match(line, /SECTION_LINE_QTY_HINT/);
    assert.match(commit, /sectionLineQtyIssue/);
    assert.ok(commit.indexOf("sectionLineQtyIssue") < commit.indexOf("save.mutate"));
    assert.match(commit, /setQty\(String\(row\.qty\)\)/);
    assert.doesNotMatch(line, /Math\.min\([^)]*qty/);
    assert.match(line, /sectionLineQtyCh/);
  });
});

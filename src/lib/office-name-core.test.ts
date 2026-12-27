import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { officeBaseName } from "./office-name-core.ts";

describe("office file name", () => {
  it("keeps the real extension and drops a typed copy of it", () => {
    assert.deepEqual(officeBaseName("Doug 9.xlsx", "xlsx"), { ok: true, name: "Doug 9", filename: "Doug 9.xlsx" });
    assert.deepEqual(officeBaseName("Doug 9.XLSX", "xlsx"), { ok: true, name: "Doug 9", filename: "Doug 9.xlsx" });
    assert.deepEqual(officeBaseName("  Doug 9  ", "xlsx"), { ok: true, name: "Doug 9", filename: "Doug 9.xlsx" });
    assert.deepEqual(officeBaseName("Notes", "docx"), { ok: true, name: "Notes", filename: "Notes.docx" });
  });

  it("rejects an empty name, a different extension, and characters a file name can't use", () => {
    assert.equal(officeBaseName("   ", "xlsx").ok, false);
    assert.equal(officeBaseName(".xlsx", "xlsx").ok, false);
    assert.equal(officeBaseName("Doug 9.", "xlsx").ok, false);
    const swapped = officeBaseName("Doug 9.docx", "xlsx");
    assert.equal(swapped.ok, false);
    if (!swapped.ok) assert.match(swapped.error, /\.xlsx/);
    assert.equal(officeBaseName("a/b.xlsx", "xlsx").ok, false);
    assert.equal(officeBaseName("a:b", "xlsx").ok, false);
    assert.equal(officeBaseName("x".repeat(81), "xlsx").ok, false);
    assert.equal(officeBaseName("ok", "xlsx").ok, true);
  });

  it("the tab renames the file, and the toolbar has no filename box", () => {
    const host = readFileSync(join(import.meta.dirname, "../components/office-host.tsx"), "utf8");
    const desk = readFileSync(join(import.meta.dirname, "../components/office-desk.tsx"), "utf8");
    const keep = readFileSync(join(import.meta.dirname, "../components/office-keep.tsx"), "utf8");
    assert.match(desk, /officeBaseName\(name, ext\)/);
    assert.match(desk, /renameOfficeDoc\(docId, parsed\.name\)/);
    assert.match(desk, /Double-click to rename/);
    assert.doesNotMatch(host, /data-testid="office-filename"/);
    assert.doesNotMatch(host, /data-testid="office-save"/);
    assert.doesNotMatch(host, />\s*Save\s*</);
    assert.doesNotMatch(host, /<select/);
    // The autosave note moved from the removed button row to the tab tooltip.
    assert.doesNotMatch(host, /Autosaves to My files/);
    assert.match(readFileSync(join(import.meta.dirname, "office-filemenu-core.ts"), "utf8"), /Autosaves to My files/);
    assert.match(host, /forceSaveOfficeDoc/);
    // Save as to a job stores a new job file; a job file opened from the picker is written back in place.
    const take = host.slice(host.indexOf("async function takeDownload"));
    assert.ok(take.indexOf("storeOfficeToJob") >= 0);
    assert.ok(take.indexOf("saveOfficeToJobFile") >= 0);
    // The host never deletes a file itself; only the desk drops a job working copy after its push.
    assert.doesNotMatch(host, /deleteOfficeDoc/);
    assert.match(keep, /data-office-nav-gap/);
    assert.doesNotMatch(host, /UTC/);
    assert.doesNotMatch(desk, /UTC/);
  });
});

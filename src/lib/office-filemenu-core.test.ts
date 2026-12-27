import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { editorRename, officeTabTip, renameRequestTitle, tabCloseThen } from "./office-filemenu-core.ts";

const src = (p: string) => readFileSync(join(import.meta.dirname, p), "utf8");

describe("office File menu", () => {
  it("reads the new title from Rename… as a string or { title }", () => {
    assert.equal(renameRequestTitle("Budget"), "Budget");
    assert.equal(renameRequestTitle({ title: "Budget" }), "Budget");
    assert.equal(renameRequestTitle(undefined), "");
    assert.equal(renameRequestTitle(42), "");
  });

  it("checks an editor rename with the tab-rename rules", () => {
    assert.deepEqual(editorRename("Budget.xlsx", "xlsx", "Old"), { ok: true, name: "Budget" });
    assert.deepEqual(editorRename("Budget", "xlsx", "Budget"), { ok: false, error: "" });
    assert.equal(editorRename("Budget.docx", "xlsx", "Old").ok, false);
    assert.equal(editorRename("a/b", "xlsx", "Old").ok, false);
    assert.equal(editorRename("", "xlsx", "Old").ok, false);
  });

  it("puts the removed autosave note on the tab tooltip", () => {
    assert.equal(
      officeTabTip(null, false),
      "Autosaves to My files. File → Download keeps a copy on this computer.\nDouble-click the tab name to rename.",
    );
    assert.match(officeTabTip({ number: "12", folder: "Plans", filename: "a.xlsx" }, false) ?? "", /Saves go back to the job/);
    assert.match(officeTabTip({ number: "12", folder: "Plans", filename: "a.xlsx", readOnly: true }, false) ?? "", /^View only/);
    assert.equal(officeTabTip(null, true), undefined);
  });

  it("× closes the tab, and the last tab becomes the empty tab", () => {
    assert.equal(tabCloseThen(1), "empty");
    assert.equal(tabCloseThen(3), "remove");
  });

  it("the button row is gone and the editor File menu is wired", () => {
    const host = src("../components/office-host.tsx");
    assert.doesNotMatch(host, /data-testid="office-toolbar"/);
    assert.doesNotMatch(host, /Save a copy/);
    assert.doesNotMatch(host, />\s*Rename\s*</);
    assert.doesNotMatch(host, /closing \? "Saving…" : "Close"/);
    assert.match(host, /onRequestSaveAs:/);
    assert.match(host, /onRequestRename:/);
    assert.match(host, /onRequestClose:/);
    const desk = src("../components/office-desk.tsx");
    // Every tab has ×, even when it is the only tab.
    assert.doesNotMatch(desk, /\{panes\.length > 1 \? \(\s*<button/);
    assert.match(desk, /data-testid="office-tab-close"/);
    assert.match(desk, /officeTabTip\(/);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  closeOutcome,
  isOfficeAppPath,
  noteOfficeReturnLocation,
  officeCloseTarget,
  OFFICE_RETURN_FALLBACK,
  OFFICE_RETURN_KEY,
  readOfficeReturn,
  usableReturn,
} from "./office-close-return.ts";

const src = (rel: string) => readFileSync(join(import.meta.dirname, rel), "utf8");

function fakeStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
  };
}

describe("closing the last file returns to the prior screen", () => {
  it("knows the editor pages, including the old Excel and Word addresses", () => {
    for (const p of ["/apps/spreadsheet", "/apps/document", "/apps/slides", "/apps/pdf", "/apps/excel", "/apps/word"]) {
      assert.equal(isOfficeAppPath(p), true, p);
      assert.equal(isOfficeAppPath(`${p}?new=1`), true, p);
    }
    assert.equal(isOfficeAppPath("/apps/software"), false);
    assert.equal(isOfficeAppPath("/field?tab=jobs"), false);
  });

  it("Spreadsheet: came from Jobs, Close goes back to Jobs", () => {
    const s = fakeStore();
    noteOfficeReturnLocation("/field?tab=jobs", s);
    noteOfficeReturnLocation("/apps/spreadsheet?new=1", s);
    noteOfficeReturnLocation("/apps/spreadsheet", s);
    assert.equal(officeCloseTarget(readOfficeReturn(s)), "/field?tab=jobs");
  });

  it("Document and PDF: moving between editors keeps the screen before them", () => {
    const s = fakeStore();
    noteOfficeReturnLocation("/me/files", s);
    noteOfficeReturnLocation("/apps/document", s);
    noteOfficeReturnLocation("/apps/pdf?open=1", s);
    assert.equal(officeCloseTarget(readOfficeReturn(s)), "/me/files");
  });

  it("deep link, reload or blocked storage: falls back to the home", () => {
    assert.equal(OFFICE_RETURN_FALLBACK, "/me");
    assert.equal(officeCloseTarget(readOfficeReturn(fakeStore())), "/me");
    assert.equal(officeCloseTarget(null), "/me");
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    noteOfficeReturnLocation("/job", blocked);
    assert.equal(officeCloseTarget(readOfficeReturn(blocked)), "/me");
  });

  it("never returns to an editor, the sign-in screens, or an outside address", () => {
    for (const bad of ["/apps/spreadsheet", "/apps/pdf?open=1", "/login", "/mfa", "/apps", "//evil.example", "https://evil.example", "/a\\b", ""]) {
      assert.equal(usableReturn(bad), null, bad);
      assert.equal(officeCloseTarget(bad), "/me", bad);
    }
    const s = fakeStore();
    noteOfficeReturnLocation("/estimate", s);
    noteOfficeReturnLocation("/login", s);
    assert.equal(s.getItem(OFFICE_RETURN_KEY), "/estimate");
  });

  it("with other tabs open only that tab closes; the last file leaves", () => {
    assert.equal(closeOutcome(3), "remove-tab");
    assert.equal(closeOutcome(2), "remove-tab");
    assert.equal(closeOutcome(1), "leave");
  });

  it("all four editors share the one desk, and the desk and keeper use the helper", () => {
    for (const r of ["spreadsheet", "document", "slides", "pdf"]) {
      assert.match(src(`../routes/apps.${r}.tsx`), /useOfficeRoute\(/, r);
    }
    assert.match(src("../components/office-keep.tsx"), /<OfficeDesk kind=\{kind\} \/>/);
    assert.match(src("../components/office-keep.tsx"), /noteOfficeReturnLocation\(href\)/);
    const desk = src("../components/office-desk.tsx");
    assert.match(desk, /closeOutcome\(panes\.length\) === "leave" && leaveEditorRef\.current\(\)/);
    assert.match(desk, /officeCloseTarget\(readOfficeReturn\(\)\)/);
    assert.match(desk, /router\.history\.replace\(target\)/);
    // The tab x on the last open file asks to "remove"; the desk must not turn that into "picker"
    // before closeDoc can see it is the last file (that left the "No file" screen open).
    assert.match(desk, /opts\.then === "remove" \? "remove" : "picker"/);
    assert.doesNotMatch(desk, /opts\.then === "remove" && tabCloseThen/);
    assert.match(src("../components/nav-flyout.tsx"), /id !== "apps"/);
    assert.match(src("../components/nav-flyout.tsx"), /onClickCapture=/);
  });
});

describe("absolute hrefs from the router", () => {
  it("keeps the path of a same-origin absolute href", () => {
    assert.equal(usableReturn("https://crok.us.com/field?tab=jobs"), "/field?tab=jobs");
    assert.equal(usableReturn("https://crok.us.com/apps/spreadsheet"), null);
    const s = fakeStore();
    noteOfficeReturnLocation("https://crok.us.com/estimate", s);
    assert.equal(officeCloseTarget(readOfficeReturn(s)), "/estimate");
  });
});

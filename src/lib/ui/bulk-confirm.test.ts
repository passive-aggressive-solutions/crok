import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { bulkConfirmView } from "./bulk-confirm.ts";

describe("bulk confirm", () => {
  it("summarizes 500 names and keeps the confirm control outside the list", () => {
    const lines = Array.from({ length: 500 }, (_, index) =>
      index < 250 ? `File 1265E${String(index).padStart(6, "0")}.dwg` : `File 1265E${String(index).padStart(6, "0")}.dwg.pdf`,
    );
    const view = bulkConfirmView(lines);
    assert.equal(view.title, "Delete 500 files (250 drawings + 250 PDFs)");
    assert.equal(view.preview.length, 5);
    assert.equal(view.more.length, 495);
    assert.match(view.preview[0]!, /1265E000000\.dwg$/);

    const list = readFileSync(new URL("../../components/bulk-confirm.tsx", import.meta.url), "utf8");
    const browser = readFileSync(new URL("../../components/file-browser.tsx", import.meta.url), "utf8");
    const rest = list.indexOf('data-testid="bulk-confirm-rest"');
    const footer = list.indexOf('data-testid="bulk-confirm-footer"');
    assert.ok(rest > 0 && footer > rest);
    assert.match(list.slice(rest - 120, rest), /overflow-y-auto/);
    assert.doesNotMatch(list.slice(footer), /overflow-y-auto/);
    assert.match(list, /max-h-\[calc\(100dvh-2rem\)\]/);
    const confirm = browser.indexOf('data-testid="confirm-delete"');
    const step = browser.indexOf("<MajorStepUp");
    const passed = browser.indexOf("<BulkConfirm");
    assert.ok(passed > 0 && step > passed && confirm > step);
    assert.match(browser.slice(confirm, confirm + 900), /Move to Trash/);
  });
});

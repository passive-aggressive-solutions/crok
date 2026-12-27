import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  estimateHeaderStartsOpen,
  estimateHeaderStorageKey,
  estimateHeaderSummary,
  readEstimateHeaderOpen,
} from "./estimate-header-core.ts";

describe("estimate details roll-up", () => {
  it("starts open while the name or client is empty, and closed once both are entered", () => {
    assert.equal(estimateHeaderStartsOpen({ name: "", client: "" }), true);
    assert.equal(estimateHeaderStartsOpen({ name: "Harborlight ballroom", client: "" }), true);
    assert.equal(estimateHeaderStartsOpen({ name: "  ", client: "Harborlight Hotel" }), true);
    assert.equal(estimateHeaderStartsOpen({ name: "Harborlight ballroom", client: "Harborlight Hotel" }), false);
  });

  it("summarizes name, client and PM on one line", () => {
    assert.equal(
      estimateHeaderSummary({ name: "Harborlight ballroom", client: "Harborlight Hotel", pmOwner: "Harper Lin" }),
      "Harborlight ballroom · Harborlight Hotel · Harper Lin",
    );
    assert.equal(estimateHeaderSummary({ name: "Glassboat pier feed", client: "", pmOwner: "  " }), "Glassboat pier feed");
    assert.equal(estimateHeaderSummary({ name: "", client: "", pmOwner: "" }), "");
  });

  it("remembers an explicit choice per person and estimate", () => {
    assert.equal(estimateHeaderStorageKey("ada", "000001-2026"), "crok-estimate-header:v1:ada:000001-2026");
    assert.equal(estimateHeaderStorageKey(" ada ", "000001-2026"), estimateHeaderStorageKey("ada", "000001-2026"));
    assert.notEqual(estimateHeaderStorageKey("ada", "000001-2026"), estimateHeaderStorageKey("beau", "000001-2026"));
    assert.notEqual(estimateHeaderStorageKey("ada", "000001-2026"), estimateHeaderStorageKey("ada", "000002-2026"));
    assert.equal(readEstimateHeaderOpen("open"), true);
    assert.equal(readEstimateHeaderOpen("closed"), false);
    assert.equal(readEstimateHeaderOpen(null), null);
    assert.equal(readEstimateHeaderOpen("1"), null);
  });

  it("the estimate header gives the names room, shortens the draft note, and keeps the job info fields", () => {
    const page = readFileSync(join(import.meta.dirname, "../routes/jobs.$ref.tsx"), "utf8");
    assert.match(page, /data-testid="estimate-identity"/);
    // Wide top bars keep one row; narrower ones let the status chips drop under the names instead of clipping them.
    assert.match(page, /flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold @min-\[80rem\]\/topbar:flex-nowrap/);
    assert.match(page, /<span className="min-w-0 truncate" title=\{job\.name \|\| job\.number\}>/);
    assert.match(page, /<span className="min-w-0 truncate" title=\{job\.client\}>/);
    assert.match(page, /data-testid="estimate-draft-note"/);
    assert.match(page, /title="This draft can be edited\. Publish a revision to submit it\."/);
    assert.match(page, /<span aria-hidden="true">Draft<\/span>/);
    assert.match(page, /<span className="sr-only">This draft can be edited\. Publish a revision to submit it\.<\/span>/);
    assert.doesNotMatch(page, /truncate text-xs font-semibold text-muted">This draft can be edited/);
    const shell = readFileSync(join(import.meta.dirname, "../components/app-shell.tsx"), "utf8");
    assert.match(shell, /@container\/topbar flex flex-col/);
    assert.match(shell, /flex flex-wrap items-center gap-x-2 gap-y-1 @min-\[80rem\]\/topbar:flex-nowrap/);
    assert.match(shell, /basis-full empty:hidden @min-\[80rem\]\/topbar:basis-0/);
    const lines = readFileSync(join(import.meta.dirname, "../components/line-items.tsx"), "utf8");
    assert.match(lines, /text-xs font-semibold/);
    const identity = page.slice(page.indexOf('data-testid="estimate-identity"'), page.indexOf("function JobHeader"));
    assert.doesNotMatch(identity, /estimate-header-summary/);
    assert.doesNotMatch(page, /estimate-header-summary/);
    assert.doesNotMatch(page, /text-xl font-semibold tracking-tight/);
    assert.match(page, /className="grid w-full min-w-0 grid-cols-1 gap-2 p-3 sm:grid-cols-2" data-testid="job-info-fields"/);
    const fields = page.slice(page.indexOf('data-testid="job-info-fields"'), page.indexOf("</fieldset>"));
    assert.match(fields, /data-testid="job-info-name"/);
    assert.doesNotMatch(fields.slice(0, fields.indexOf("ClientCombobox")), /col-span-2/);
    assert.match(fields, /sm:col-span-2" data-testid="job-info-pm"/);
    assert.match(fields, /sm:col-span-2">\s*<div className="flex items-center justify-between gap-2">\s*<Label htmlFor="job-desc">/);
    assert.match(fields, /sm:col-span-2">\s*<Label htmlFor="notes">/);
    const draft = readFileSync(join(import.meta.dirname, "../components/new-estimate.tsx"), "utf8");
    assert.doesNotMatch(draft, /font-mono text-sm tabular-nums/);
  });
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { jobCardStorageKey, readJobCardOpen } from "./job-cards-core.ts";

describe("estimate desk cards", () => {
  it("remembers each card per person", () => {
    assert.equal(jobCardStorageKey("ada", "summary"), "crok.job-card.v1:ada:summary");
    assert.notEqual(jobCardStorageKey("ada", "summary"), jobCardStorageKey("beau", "summary"));
    assert.notEqual(jobCardStorageKey("ada", "summary"), jobCardStorageKey("ada", "schedule"));
    assert.equal(jobCardStorageKey(" ada ", "job-info"), jobCardStorageKey("ada", "job-info"));
    assert.equal(jobCardStorageKey("ada", "markup"), "crok.job-card.v1:ada:markup");
    assert.equal(jobCardStorageKey("ada", "cost"), "crok.job-card.v1:ada:cost");
    assert.notEqual(jobCardStorageKey("ada", "markup"), jobCardStorageKey("ada", "cost"));
    assert.equal(readJobCardOpen("open"), true);
    assert.equal(readJobCardOpen("closed"), false);
    assert.equal(readJobCardOpen(null), null);
    assert.equal(readJobCardOpen("1"), null);
  });

  it("keeps one header style on the cards that still roll up", () => {
    const page = readFileSync(join(import.meta.dirname, "../routes/jobs.$ref.tsx"), "utf8");
    const schedule = readFileSync(join(import.meta.dirname, "../components/schedule-board.tsx"), "utf8");
    const detail = readFileSync(join(import.meta.dirname, "../components/estimate-detail.tsx"), "utf8");
    const lines = readFileSync(join(import.meta.dirname, "../components/line-items.tsx"), "utf8");
    const markup = readFileSync(join(import.meta.dirname, "../components/estimate-markup.tsx"), "utf8");
    const totals = readFileSync(join(import.meta.dirname, "../components/totals-card.tsx"), "utf8");
    const fresh = readFileSync(join(import.meta.dirname, "../components/new-estimate.tsx"), "utf8");
    const header = page.slice(page.indexOf("function JobHeader"), page.indexOf("function Changes"));
    assert.doesNotMatch(page, /Estimate Details/);
    assert.doesNotMatch(page, /estimate-details-card/);
    assert.match(header, /data-testid="job-info-fields"/);
    assert.match(header, /<ScheduleRollup[\s\S]*panel/);
    assert.match(header, /<EstimateMarkupCard job=\{job\} locked=\{markupLocked\} onSaved=\{onSaved\} \/>/);
    assert.match(header, /<TotalsCard job=\{job\} \/>/);
    assert.match(header, /<MaterialSlicerTab/);
    assert.match(header, /pane="lines"/);
    assert.equal((page.match(/<EstimateMarkupCard/g) ?? []).length, 1);
    assert.doesNotMatch(page, /embedded/);
    assert.match(schedule, /estimateDetailRowClass/);
    assert.match(lines, /estimateDetailRowClass/);
    assert.match(markup, /estimateDetailRowClass/);
    assert.match(totals, /estimateDetailRowClass/);
    assert.match(schedule, /<JobCardToggle[\s\S]*Schedule/);
    assert.match(lines, /Material Slicer/);
    assert.match(lines, /Filter Material Slicer/);
    assert.match(lines, />\s*Summary\s*</);
    assert.match(markup, /<JobCardToggle[\s\S]*Markup/);
    assert.match(markup, /This estimate only\. A rate of 0\.10 is 10%/);
    assert.match(markup, /data-testid="estimate-markup"/);
    assert.match(totals, /<JobCardToggle[\s\S]*Cost/);
    assert.match(totals, /data-testid="estimate-cost-summary"/);
    assert.match(totals, /data-testid="cost-by-section"/);
    assert.match(totals, />By section</);
    assert.doesNotMatch(totals, /By group/);
    assert.doesNotMatch(totals, /justify-between/);
    const figures = totals.slice(totals.indexOf('data-testid="cost-figure"'), totals.indexOf("function SectionBreakdown"));
    assert.match(figures, /gap-4/);
    assert.doesNotMatch(figures, /bg-raised/);
    const shaded = totals.slice(totals.indexOf('data-testid="cost-by-section"'));
    assert.match(shaded, />Subtotal</);
    assert.match(shaded, />Parts & labor</);
    assert.match(shaded, /text-right/);
    assert.match(shaded, /tabular-nums/);
    assert.match(shaded, /bg-raised/);
    assert.doesNotMatch(shaded, /border-dotted|leader|\.{3,}/);
    assert.match(fresh, /<TotalsCard job=\{job\} \/>/);
    assert.match(fresh, /<EstimateMarkupCard/);
    assert.doesNotMatch(fresh, /embedded/);
    assert.doesNotMatch(schedule, /font-display text-lg/);
    assert.match(detail, /data-testid="estimate-section-columns"/);
    assert.match(detail, /sticky top-\[var\(--app-header,0px\)\]/);
    assert.match(detail, /data-testid="estimate-section-total"/);
    assert.match(detail, /sectionShownHour\(summary, col\.key\)/);
    assert.match(detail, /<SectionHourHeads \/>/);
    assert.match(detail, /repeat\(8,minmax\(3\.25rem,max-content\)\)/);
    assert.match(detail, /data-testid="section-hours-toggle"/);
    assert.doesNotMatch(detail, /col\.header\} \{displayHours/);
  });

  it("lines the section rollup header, rows, and total up on one inset", () => {
    const detail = readFileSync(join(import.meta.dirname, "../components/estimate-detail.tsx"), "utf8");
    const grid = detail.slice(detail.indexOf("const SECTION_GRID"), detail.indexOf("function storageKey"));
    assert.match(grid, /\bpx-2\b/);

    const panel = detail.slice(detail.indexOf("<section"), detail.indexOf('data-testid="estimate-detail"'));
    assert.match(panel, /\bpx-4\b/);
    assert.match(panel, /\bpt-1\b/);
    assert.match(panel, /\bpb-4\b/);

    const headerAt = detail.indexOf('data-testid="estimate-section-columns"');
    const headerTag = detail.slice(detail.lastIndexOf("<div", headerAt), headerAt);
    assert.match(headerTag, /-mx-4\b/);
    assert.match(headerTag, /\bpx-4\b/);
    assert.doesNotMatch(headerTag, /\bpx-2\b/);
    assert.match(detail.slice(headerAt, headerAt + 250), /SECTION_GRID/);

    const cardAt = detail.indexOf('data-testid="estimate-section"');
    const cardTag = detail.slice(detail.lastIndexOf("<div", cardAt), cardAt);
    assert.match(cardTag, /overflow-hidden/);
    assert.match(cardTag, /\bborder\b/);
    const rowTag = detail.slice(cardAt, detail.indexOf("estimate-section-toggle"));
    assert.match(rowTag, /SECTION_GRID/);
    assert.match(rowTag, /-mx-px/);

    const totalAt = detail.indexOf('data-testid="estimate-section-total"');
    const totalTag = detail.slice(detail.lastIndexOf("<div", totalAt), totalAt);
    assert.match(totalTag, /SECTION_GRID/);
    assert.doesNotMatch(totalTag, /-mx-px|\bpx-4\b|px-\[/);
  });
});

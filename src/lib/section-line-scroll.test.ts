import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  SECTION_LINE_SCROLL_FLOOR_REM,
  SECTION_LINE_SCROLL_RESERVE_REM,
  sectionLineOverscroll,
  sectionLineScrollMaxPx,
  sectionLineScrollStep,
} from "./section-line-scroll.ts";

const root = join(import.meta.dirname, "../..");

describe("open section line scroll", () => {
  it("caps the table to the viewport and keeps a floor on a short window", () => {
    assert.equal(SECTION_LINE_SCROLL_FLOOR_REM, 16);
    assert.equal(SECTION_LINE_SCROLL_RESERVE_REM, 14);
    assert.equal(sectionLineScrollMaxPx(1000, 64), 1000 - 64 - 14 * 16);
    assert.equal(sectionLineScrollMaxPx(900, 72), 900 - 72 - 14 * 16);
    assert.equal(sectionLineScrollMaxPx(500, 80), 16 * 16);
    assert.equal(sectionLineScrollMaxPx(Number.NaN, 64), 16 * 16);
    assert.equal(sectionLineScrollMaxPx(1200, -4), 1200 - 14 * 16);
  });

  it("contains the wheel only when the table overflows", () => {
    assert.equal(sectionLineOverscroll(true), "contain");
    assert.equal(sectionLineOverscroll(false), "auto");
  });

  it("moves the scroller from the keyboard and leaves other keys alone", () => {
    const box = { clientHeight: 400, clientWidth: 320 };
    assert.deepEqual(sectionLineScrollStep("ArrowDown", false, box), { top: 40, left: 0 });
    assert.deepEqual(sectionLineScrollStep("ArrowUp", false, box), { top: -40, left: 0 });
    assert.deepEqual(sectionLineScrollStep("ArrowRight", false, box), { top: 0, left: 160 });
    assert.deepEqual(sectionLineScrollStep("ArrowLeft", false, box), { top: 0, left: -160 });
    assert.deepEqual(sectionLineScrollStep("PageDown", false, box), { top: 352, left: 0 });
    assert.deepEqual(sectionLineScrollStep("PageUp", false, box), { top: -352, left: 0 });
    assert.deepEqual(sectionLineScrollStep(" ", false, box), { top: 352, left: 0 });
    assert.deepEqual(sectionLineScrollStep(" ", true, box), { top: -352, left: 0 });
    assert.equal(sectionLineScrollStep("Home", false, box), "start");
    assert.equal(sectionLineScrollStep("End", false, box), "end");
    assert.equal(sectionLineScrollStep("Enter", false, box), null);
    assert.equal(sectionLineScrollStep("a", false, box), null);
    assert.deepEqual(sectionLineScrollStep("ArrowDown", false, { clientHeight: 20, clientWidth: 10 }), {
      top: 40,
      left: 0,
    });
    assert.deepEqual(sectionLineScrollStep("ArrowRight", false, { clientHeight: 20, clientWidth: 10 }), {
      top: 0,
      left: 40,
    });
    assert.deepEqual(sectionLineScrollStep("PageDown", false, { clientHeight: 20, clientWidth: 10 }), {
      top: 40,
      left: 0,
    });
  });

  it("scrolls the open section's line table and leaves print and the proposal alone", () => {
    const detail = readFileSync(join(root, "src/components/estimate-detail.tsx"), "utf8");
    const css = readFileSync(join(root, "src/styles.css"), "utf8");
    const proposal = readFileSync(join(root, "src/components/proposal-doc.tsx"), "utf8");
    const print = readFileSync(join(root, "src/routes/print.$ref.tsx"), "utf8");
    const tableFn = detail.slice(detail.indexOf("function SectionTable"));
    const scrollAt = tableFn.indexOf('data-testid="section-line-scroll"');
    const openTag = tableFn.slice(tableFn.lastIndexOf("<div", scrollAt), tableFn.indexOf(">", scrollAt) + 1);
    assert.match(openTag, /className="section-line-scroll max-w-full"/);
    assert.match(openTag, /tabIndex=\{0\}/);
    assert.match(openTag, /role="region"/);
    assert.match(openTag, /aria-label=\{`\$\{name\} lines`\}/);
    assert.match(openTag, /onKeyDown=\{onSectionLineScrollKey\}/);
    assert.doesNotMatch(openTag, /overflow-hidden|overflow-x-auto/);
    const tableAt = tableFn.indexOf('data-testid="section-line-table"', scrollAt);
    const tableEnd = tableFn.indexOf("</table>", tableAt);
    const scrollEnd = tableFn.indexOf("</div>", tableEnd);
    assert.ok(scrollAt > 0 && tableAt > scrollAt && tableEnd > tableAt && scrollEnd > tableEnd);
    const inside = tableFn.slice(scrollAt, scrollEnd);
    assert.match(inside, /<SectionLine/);
    assert.match(inside, /<thead>/);
    assert.doesNotMatch(inside, /AssemblyChildRows/);
    const line = detail.slice(detail.indexOf("function SectionLine"), detail.indexOf("function SectionTable"));
    assert.match(line, /<AssemblyExpandButton/);
    assert.match(line, /<AssemblyChildRows/);
    const hoursAt = tableFn.indexOf('data-testid="section-hours-toggle"');
    assert.ok(hoursAt > 0 && hoursAt < scrollAt);
    const heading = detail.indexOf('data-testid="estimate-section-heading"');
    const columns = detail.indexOf('data-testid="estimate-section-columns"');
    assert.ok(columns > 0 && columns < heading && heading < detail.indexOf("function SectionTable"));
    assert.match(detail, /if \(event\.target !== event\.currentTarget\) return/);
    assert.match(detail, /sectionLineOverscroll\(/);
    assert.match(detail, /new ResizeObserver/);
    assert.match(detail, /event\.currentTarget\.scrollTo\(\{ top: 0, left: 0 \}\)/);
    assert.match(detail, /event\.currentTarget\.scrollBy\(step\)/);

    const cap = `max(${SECTION_LINE_SCROLL_FLOOR_REM}rem, calc(100dvh - var(--app-header, 0px) - ${SECTION_LINE_SCROLL_RESERVE_REM}rem))`;
    const rule = css.slice(css.indexOf(".section-line-scroll {"), css.indexOf(".section-line-scroll:focus-visible"));
    assert.match(rule, /overflow:\s*auto/);
    assert.match(rule, /scroll-padding-top:\s*2\.25rem/);
    assert.ok(rule.includes(cap));
    const sticky = css.slice(css.indexOf(".section-line-scroll > table > thead th"), css.indexOf("@media print", css.indexOf(".section-line-scroll {")));
    assert.match(sticky, /position:\s*sticky/);
    assert.match(sticky, /top:\s*0/);
    assert.match(sticky, /background:\s*var\(--color-surface\)/);
    const printed = css.slice(css.lastIndexOf("@media print"));
    assert.match(printed, /\.section-line-scroll \{[^}]*max-height:\s*none/);
    assert.match(printed, /\.section-line-scroll \{[^}]*overflow:\s*visible/);
    assert.match(printed, /\.section-line-scroll > table > thead th \{[^}]*position:\s*static/);

    assert.doesNotMatch(proposal, /section-line-scroll|section-line-table/);
    assert.doesNotMatch(print, /section-line-scroll|EstimateDetail/);
  });
});

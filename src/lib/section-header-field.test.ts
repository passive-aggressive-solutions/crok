import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { sectionHeaderNumberCh } from "./section-header-field.ts";

describe("section header number width", () => {
  it("holds up to three digits and grows when the value is wider", () => {
    assert.equal(sectionHeaderNumberCh(""), 3);
    assert.equal(sectionHeaderNumberCh("0"), 3);
    assert.equal(sectionHeaderNumberCh("12"), 3);
    assert.equal(sectionHeaderNumberCh("999"), 3);
    assert.equal(sectionHeaderNumberCh("0.5"), 3);
    assert.equal(sectionHeaderNumberCh("1000"), 4);
    assert.equal(sectionHeaderNumberCh("12.5"), 4);
    assert.equal(sectionHeaderNumberCh("10000"), 5);
  });

  it("sizes every section's hours and multiplier and centers the value", () => {
    const detail = readFileSync(join(import.meta.dirname, "../components/estimate-detail.tsx"), "utf8");
    const hours = detail.slice(detail.indexOf("function SectionManagementHours"), detail.indexOf("function SectionMultiplier"));
    const multiplier = detail.slice(detail.indexOf("function SectionMultiplier"), detail.indexOf("function SectionBlurb"));
    for (const block of [hours, multiplier]) {
      assert.match(block, /sectionHeaderNumberCh/);
      assert.match(block, /text-center/);
      assert.match(block, /w-auto/);
    }
    assert.match(hours, /data-testid="section-inhouse-hours"/);
    assert.match(hours, /data-testid="section-field-hours"/);
    assert.match(multiplier, /data-testid="section-business-multiplier"/);
    assert.doesNotMatch(hours, /w-20/);
    assert.doesNotMatch(multiplier, /w-24/);
  });

  it("shows a closed padlock when the section is locked and an open padlock when it is not", () => {
    const detail = readFileSync(join(import.meta.dirname, "../components/estimate-detail.tsx"), "utf8");
    const button = detail.slice(detail.indexOf('data-testid="section-lock"'), detail.indexOf('data-testid="estimate-section-summary"'));
    assert.match(detail, /import \{ Lock, LockOpen, Printer, Trash2 \} from "lucide-react"/);
    assert.match(detail, /minmax\(2rem,1fr\)_5\.5rem_3\.25rem/);
    assert.match(detail, /data-testid="section-actions"/);
    assert.match(detail, /data-testid="section-actions-col"/);
    const heading = detail.slice(detail.indexOf('data-testid="estimate-section-heading"'), detail.indexOf('data-testid="section-actions"'));
    assert.match(heading, /truncate/);
    assert.match(heading, /title=\{block\.name\}/);
    assert.ok(detail.indexOf('data-testid="section-actions"') < detail.indexOf('data-testid="estimate-section-summary"'));
    assert.match(button, /aria-label=\{rowLocked \? "Locked" : "Unlocked"\}/);
    assert.match(button, /title=\{rowLocked \? "Locked" : "Unlocked"\}/);
    assert.match(button, /aria-pressed=\{rowLocked\}/);
    assert.match(button, /setSectionLock|lock\.mutate\(\{ id: block\.sectionId, locked: !rowLocked \}\)/);
    assert.match(button, /h-7 w-7/);
    assert.match(button, /bg-warn/);
    assert.match(button, /text-bg/);
    assert.match(button, /bg-ok\/15/);
    assert.match(button, /focus-visible:outline-fg/);
    assert.match(button, /rowLocked \? <Lock /);
    assert.match(button, /size-5/);
    assert.match(button, /\[&_rect\]:fill-current/);
    assert.match(button, /<LockOpen /);
    assert.match(button, /fill-none/);
    assert.doesNotMatch(button, />\s*Unlock\s*</);
    assert.doesNotMatch(button, />\s*Lock\s*</);
  });
});

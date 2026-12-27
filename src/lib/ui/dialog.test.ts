import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { dialogKeyPlan, nextFocusIndex } from "./dialog.ts";

describe("dialog", () => {
  it("closes on Escape and wraps focus with Tab", () => {
    assert.deepEqual(dialogKeyPlan("Escape", false, 3, 1), { type: "close" });
    assert.deepEqual(dialogKeyPlan("Tab", false, 3, 2), { type: "focus", index: 0 });
    assert.deepEqual(dialogKeyPlan("Tab", true, 3, 0), { type: "focus", index: 2 });
    assert.deepEqual(dialogKeyPlan("Tab", false, 3, -1), { type: "focus", index: 0 });
    assert.equal(dialogKeyPlan("ArrowDown", false, 3, 0), null);
    assert.equal(nextFocusIndex(1, 0, false), 0);
    assert.equal(nextFocusIndex(0, -1, true), 0);
  });

  it("is the frame for step-up, with one panel scroller and a page that does not scroll", () => {
    const dialog = readFileSync(new URL("../../components/ui/dialog.tsx", import.meta.url), "utf8");
    const confirm = readFileSync(new URL("../../components/step-confirm.tsx", import.meta.url), "utf8");
    const button = readFileSync(new URL("../../components/step-up-button.tsx", import.meta.url), "utf8");
    assert.match(dialog, /dialogKeyPlan/);
    assert.match(dialog, /overflow-hidden/);
    assert.equal(dialog.split("overflow-y-auto").length - 1, 1);
    assert.match(dialog, /max-w-\[min\(24rem/);
    assert.match(dialog, /max-h-\[min\(40rem/);
    assert.match(confirm, /<Dialog/);
    assert.match(button, /<Dialog/);
    assert.equal(button.includes("overflow-auto"), false);
    assert.equal(button.includes("overflow-y-auto"), false);
    assert.match(dialog, /export function Popover/);
  });
});

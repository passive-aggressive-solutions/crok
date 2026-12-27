import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const popout = readFileSync(new URL("../components/estimate-builder-shell-popout.tsx", import.meta.url), "utf8");
const paneFrame = readFileSync(new URL("../components/ui/pane-frame.tsx", import.meta.url), "utf8");

describe("Builder shell dialog in a split or embedded pane", () => {
  it("mounts in the pane layer, which lets pointer events through", () => {
    assert.match(popout, /dialogHost\(\) \?\? document\.body/);
    assert.match(paneFrame, /data-pane-layer=\{pane\}[\s\S]*?pointer-events-none/);
  });

  it("turns pointer events back on for the dialog overlay", () => {
    const overlay = popout.match(/<div\s+className="([^"]*fixed inset-0 z-50[^"]*)"\s+role="presentation"/);
    assert.ok(overlay, "shell dialog overlay not found");
    assert.match(overlay[1]!, /\bpointer-events-auto\b/);
    assert.match(overlay[1]!, /\boverflow-hidden\b/);
  });

  it("fits the pane instead of the window, with one scroll area for parts and labor", () => {
    const dialog = popout.match(/data-testid="builder-shell-dialog"\s+className="([^"]*)"/);
    assert.ok(dialog, "shell dialog panel not found");
    assert.match(dialog[1]!, /\bmax-h-full\b/);
    assert.match(dialog[1]!, /\bmin-h-0\b/);
    assert.doesNotMatch(dialog[1]!, /100dvh/);
    assert.match(popout, /className="min-h-0 flex-1 overflow-auto px-4" data-reorder-scroll/);
  });

  it("releases canvas pointer capture when the dialog opens", () => {
    assert.match(popout, /useEffect\(\(\) => \{\s+releaseCanvasPointerCapture\(\);\s+\}, \[\]\);/);
  });
});

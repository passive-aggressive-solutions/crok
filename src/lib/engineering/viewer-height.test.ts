import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  availableViewerHeight,
  clampViewerHeight,
  parseStoredViewerHeight,
  VIEWER_HEIGHT_BELOW,
  VIEWER_HEIGHT_HARD_MIN,
  VIEWER_HEIGHT_MIN,
  viewerHeightKeyStep,
} from "./viewer-height.ts";

describe("vault viewer height", () => {
  it("parses a stored height and ignores junk", () => {
    assert.equal(parseStoredViewerHeight("640"), 640);
    assert.equal(parseStoredViewerHeight("640.8"), 641);
    assert.equal(parseStoredViewerHeight(null), null);
    assert.equal(parseStoredViewerHeight(""), null);
    assert.equal(parseStoredViewerHeight("nope"), null);
    assert.equal(parseStoredViewerHeight("-20"), null);
  });

  it("fills the leftover page height and does not grow past the window", () => {
    assert.equal(availableViewerHeight(200, 1000), 1000 - 200 - VIEWER_HEIGHT_BELOW);
    assert.equal(availableViewerHeight(900, 1000), VIEWER_HEIGHT_HARD_MIN);
    const available = 800;
    assert.equal(clampViewerHeight(400, available), 400);
    assert.equal(clampViewerHeight(20, available), VIEWER_HEIGHT_MIN);
    assert.equal(clampViewerHeight(9999, available), 800);
    assert.equal(clampViewerHeight(300, 200), 200);
  });

  it("steps with the arrow keys and Home fills the page", () => {
    assert.equal(viewerHeightKeyStep("ArrowUp", false, 400, 800), 416);
    assert.equal(viewerHeightKeyStep("ArrowDown", true, 400, 800), 336);
    assert.equal(viewerHeightKeyStep("Home", false, 400, 800), 800);
    assert.equal(viewerHeightKeyStep("ArrowLeft", false, 400, 800), null);
  });
});

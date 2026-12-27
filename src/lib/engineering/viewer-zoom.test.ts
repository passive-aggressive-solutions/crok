import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  ZOOM_IN,
  ZOOM_OUT,
  fitAndRender,
  zoomAboutCenter,
  type ToolbarViewer,
  type ViewCamera,
} from "./viewer-zoom.ts";

/**
 * SetView stores the camera the way DxfViewer does and does not draw.
 * Render is the draw the wheel's "change" listener performs.
 */
function viewer(width = 100, x = 40, y = 10) {
  const cam: ViewCamera = {
    left: -width / 2,
    right: width / 2,
    zoom: 1,
    position: { x, y, z: 1 },
  };
  let displayed = { width, x, y };
  let renders = 0;
  let wheels = 0;
  const v: ToolbarViewer = {
    GetCamera: () => cam,
    SetView(center, next) {
      cam.left = -next / 2;
      cam.right = next / 2;
      cam.zoom = 1;
      cam.position.x = center.x;
      cam.position.y = center.y;
      cam.position.z = center.z;
    },
    FitView(minX, maxX, minY, maxY, padding = 0.1) {
      const span = Math.max(maxX - minX, maxY - minY);
      v.SetView({ x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: 1 }, span * (1 + padding));
    },
    Render() {
      renders += 1;
      displayed = {
        width: Math.abs(cam.right - cam.left) / (cam.zoom || 1),
        x: cam.position.x,
        y: cam.position.y,
      };
    },
  };
  return {
    v,
    get displayed() {
      return displayed;
    },
    get renders() {
      return renders;
    },
    get wheels() {
      return wheels;
    },
    /** The wheel both changes the camera and draws. The toolbar tests never call this. */
    wheel(deltaY = -1) {
      wheels += 1;
      const step = deltaY < 0 ? 1.2 : 1 / 1.2;
      cam.zoom *= step;
      v.Render();
    },
  };
}

describe("vault drawing zoom toolbar", () => {
  it("draws a Zoom in click about the center, with no wheel event", () => {
    const view = viewer();
    // The old button only called SetView. The width is stored and the canvas stays put.
    view.v.SetView({ x: 40, y: 10, z: 1 }, 50);
    assert.equal(view.renders, 0);
    assert.equal(view.displayed.width, 100);

    zoomAboutCenter(view.v, ZOOM_IN);
    assert.equal(view.wheels, 0);
    assert.equal(view.renders, 1);
    assert.ok(
      Math.abs(view.displayed.width - 40) < 1e-9,
      "50 stored, then one 0.8 step, drawn now",
    );
    assert.equal(view.displayed.x, 40);
    assert.equal(view.displayed.y, 10);
  });

  it("applies each click as its own step instead of storing them for a later wheel", () => {
    const view = viewer();
    let width = 100;
    for (let click = 1; click <= 3; click += 1) {
      zoomAboutCenter(view.v, ZOOM_IN);
      width = Math.max(1, width * ZOOM_IN);
      assert.equal(view.wheels, 0);
      assert.equal(view.renders, click, `click ${click} drew`);
      assert.ok(Math.abs(view.displayed.width - width) < 1e-9, `click ${click} width ${width}`);
      assert.equal(view.displayed.x, 40, "zoom stays on the viewport center");
      assert.equal(view.displayed.y, 10);
    }
    assert.ok(Math.abs(view.displayed.width - 100 * ZOOM_IN ** 3) < 1e-9);
    assert.notEqual(view.displayed.width, 100 * ZOOM_IN, "three clicks are not one stored step");
  });

  it("zooms out one step per click, and one in plus one out returns to the same width", () => {
    const view = viewer();
    zoomAboutCenter(view.v, ZOOM_OUT);
    zoomAboutCenter(view.v, ZOOM_OUT);
    zoomAboutCenter(view.v, ZOOM_OUT);
    assert.equal(view.renders, 3);
    assert.equal(view.wheels, 0);
    assert.ok(Math.abs(view.displayed.width - 100 * ZOOM_OUT ** 3) < 1e-6);
    const back = viewer();
    zoomAboutCenter(back.v, ZOOM_IN);
    zoomAboutCenter(back.v, ZOOM_OUT);
    assert.equal(back.renders, 2);
    assert.ok(Math.abs(back.displayed.width - 100) < 1e-9);
  });

  it("draws Fit on the click, from the box, without a wheel event", () => {
    const view = viewer();
    view.v.SetView({ x: 9, y: 9, z: 1 }, 20);
    assert.equal(view.displayed.width, 100, "a fit that only calls FitView would still show 100");
    fitAndRender(view.v, { minX: 0, maxX: 200, minY: 0, maxY: 80 }, 0);
    assert.equal(view.wheels, 0);
    assert.equal(view.renders, 1);
    assert.ok(Math.abs(view.displayed.width - 200) < 1e-9);
    assert.equal(view.displayed.x, 100);
    assert.equal(view.displayed.y, 40);
  });

  it("reads a wheel zoom already stored on camera.zoom, then draws the button step", () => {
    const view = viewer();
    view.wheel(-1);
    const afterWheel = view.displayed.width;
    assert.ok(Math.abs(afterWheel - 100 / 1.2) < 1e-9);
    zoomAboutCenter(view.v, ZOOM_IN);
    assert.equal(view.wheels, 1);
    assert.equal(view.renders, 2);
    assert.ok(Math.abs(view.displayed.width - afterWheel * ZOOM_IN) < 1e-9);
  });

  it("names Fit, Zoom in, and Zoom out, and sends each click through the redraw", () => {
    const preview = readFileSync(
      new URL("../../components/drawing-preview.tsx", import.meta.url),
      "utf8",
    );
    const zoomFn = preview.slice(
      preview.indexOf("function zoom("),
      preview.indexOf("const hiddenLayers"),
    );
    assert.match(zoomFn, /zoomAboutCenter\(toolbar\(viewer\), factor\)/);
    assert.doesNotMatch(
      zoomFn,
      /import\("three"\)/,
      "a click draws now, it does not wait on a three import",
    );
    assert.match(preview, /fitAndRender\(toolbar\(viewer\),/);
    for (const label of ["Fit", "Zoom in", "Zoom out"]) {
      assert.match(preview, new RegExp(`aria-label="${label}"`));
      assert.match(preview, new RegExp(`title="${label}"`));
      assert.match(preview, new RegExp(`>\\s*${label}\\s*<`));
    }
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PREVIEW_MESSAGE } from "./preview-limits.ts";
import { viewerFailureReason, webgl2Available, webglAvailable } from "./webgl-support.ts";

function doc(contexts: Record<string, unknown>, throws = false) {
  return {
    createElement: () => ({
      getContext: (kind: string) => {
        if (throws) throw new Error("blocked");
        return contexts[kind] ?? null;
      },
    }),
  };
}

describe("WebGL support for the drawing viewer", () => {
  it("is available when the browser gives a context, and releases the probe context", () => {
    let released = 0;
    const gl = { getExtension: () => ({ loseContext: () => (released += 1) }) };
    assert.equal(webglAvailable(doc({ webgl2: gl })), true);
    assert.equal(webglAvailable(doc({ webgl: gl })), true);
    assert.equal(released, 2);
  });

  it("is not available when every context is refused, a probe throws, or there is no document", () => {
    assert.equal(webglAvailable(doc({})), false);
    assert.equal(webglAvailable(doc({}, true)), false);
    assert.equal(webglAvailable(undefined), false);
  });

  it("names WebGL when the viewer says it has no renderer, and blames the file otherwise", () => {
    const three = new Error("WebGL renderer not available. Probable WebGL context loss, try refreshing the page.");
    assert.equal(viewerFailureReason(three), "webgl_unavailable");
    assert.equal(viewerFailureReason(new Error("THREE.WebGLRenderer: Error creating WebGL context.")), "webgl_unavailable");
    assert.equal(viewerFailureReason(new Error("Cannot parse group code")), "viewer_failed");
    assert.equal(viewerFailureReason(undefined), "viewer_failed");
  });

  it("tells the person what to do, in words", () => {
    assert.match(PREVIEW_MESSAGE.webgl_unavailable, /blocked WebGL/);
    assert.match(PREVIEW_MESSAGE.webgl_unavailable, /^Basic view\./);
    assert.match(PREVIEW_MESSAGE.webgl_unavailable, /full view/);
  });
});

describe("WebGL2 support for the company map globe", () => {
  it("is available only when the browser gives a WebGL2 context", () => {
    let released = 0;
    const gl = { getExtension: () => ({ loseContext: () => (released += 1) }) };
    assert.equal(webgl2Available(doc({ webgl2: gl })), true);
    assert.equal(released, 1);
    assert.equal(webgl2Available(doc({ webgl: gl })), false);
    assert.equal(webgl2Available(doc({})), false);
    assert.equal(webgl2Available(doc({}, true)), false);
    assert.equal(webgl2Available(undefined), false);
  });
});

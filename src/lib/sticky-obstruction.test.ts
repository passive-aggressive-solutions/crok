import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { observeStickyBar, stickyBarRef, stickySpan } from "./sticky-obstruction.ts";

const root = join(import.meta.dirname, "..");

describe("secondary sticky bars clear focused fields", () => {
  it("sums only heights that are showing", () => {
    assert.equal(stickySpan([48, 36]), 84);
    assert.equal(stickySpan([0, -4, Number.NaN, Number.POSITIVE_INFINITY, 12]), 12);
    assert.equal(stickySpan([]), 0);
  });

  it("publishes top and bottom sums and drops a bar when it unmounts", () => {
    const previousObserver = globalThis.ResizeObserver;
    const previousDocument = globalThis.document;
    const props = new Map<string, string>();
    class FakeResizeObserver {
      cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    globalThis.document = {
      documentElement: {
        style: {
          setProperty(name: string, value: string) {
            props.set(name, value);
          },
        },
      },
    } as unknown as Document;

    const bar = (height: number) =>
      ({ getBoundingClientRect: () => ({ height }) }) as unknown as Element;

    try {
      const stopA = observeStickyBar(bar(48), "top");
      const stopB = observeStickyBar(bar(36), "top");
      assert.equal(props.get("--sticky-top"), "84px");
      stopA();
      assert.equal(props.get("--sticky-top"), "36px");
      const stopC = observeStickyBar(bar(20), "bottom");
      assert.equal(props.get("--sticky-bottom"), "20px");
      assert.equal(props.get("--sticky-top"), "36px");
      stopB();
      stopC();
      assert.equal(props.get("--sticky-top"), "0px");
      assert.equal(props.get("--sticky-bottom"), "0px");
      const stopZero = observeStickyBar(bar(0), "top");
      const stopNaN = observeStickyBar(bar(Number.NaN), "bottom");
      assert.equal(props.get("--sticky-top"), "0px");
      assert.equal(props.get("--sticky-bottom"), "0px");
      stopZero();
      stopNaN();
      assert.equal(typeof observeStickyBar(null, "top"), "function");
    } finally {
      globalThis.ResizeObserver = previousObserver;
      globalThis.document = previousDocument;
    }
  });

  it("registers a bar that mounts after the loading shell and drops it when the bar leaves", () => {
    const previousObserver = globalThis.ResizeObserver;
    const previousDocument = globalThis.document;
    const props = new Map<string, string>();
    class FakeResizeObserver {
      cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    globalThis.document = {
      documentElement: {
        style: {
          setProperty(name: string, value: string) {
            props.set(name, value);
          },
        },
      },
    } as unknown as Document;
    const bar = (height: number) =>
      ({ getBoundingClientRect: () => ({ height }) }) as unknown as Element;

    try {
      const attach = stickyBarRef("top");
      // Direct load: the shell is still "Loading desk…", so the strip is not mounted.
      assert.equal(attach(null), undefined);
      assert.equal(props.get("--sticky-top"), undefined);

      const stop = attach(bar(44));
      assert.equal(typeof stop, "function");
      assert.equal(props.get("--sticky-top"), "44px");

      stop?.();
      assert.equal(props.get("--sticky-top"), "0px");

      const inline = stickyBarRef("inline");
      assert.equal(inline(bar(44)), undefined);
      assert.equal(props.get("--sticky-top"), "0px");

      const again = stickyBarRef("top")(bar(18));
      assert.equal(props.get("--sticky-top"), "18px");
      again?.();
      assert.equal(props.get("--sticky-top"), "0px");
    } finally {
      globalThis.ResizeObserver = previousObserver;
      globalThis.document = previousDocument;
    }
  });

  it("wires every named sticky bar without changing its stick or intercepting taps", () => {
    const mod = readFileSync(join(root, "lib", "sticky-obstruction.ts"), "utf8");
    const save = readFileSync(join(root, "components", "save", "sticky-save-bar.tsx"), "utf8");
    const lines = readFileSync(join(root, "components", "line-items.tsx"), "utf8");
    const me = readFileSync(join(root, "components", "me-tabs.tsx"), "utf8");
    const lists = readFileSync(join(root, "routes", "lists.tsx"), "utf8");
    const settings = readFileSync(join(root, "components", "approval-type-settings.tsx"), "utf8");
    const css = readFileSync(join(root, "styles.css"), "utf8");

    assert.match(mod, /if \(edge === "inline" \|\| !node\) return/);
    assert.match(mod, /useCallback\(\(node: HTMLDivElement \| null\)/);
    assert.doesNotMatch(mod, /observeStickyBar\(ref\.current/);
    assert.doesNotMatch(mod, /preventDefault|addEventListener\(\s*"touch|overflow/);
    assert.match(save, /useStickyBar\(barEdge === "top" \|\| barEdge === "bottom" \? barEdge : "inline"\)/);
    assert.match(save, /estimate-save-desktop/);
    assert.match(save, /sticky top-\[var\(--app-header,0px\)\]/);
    assert.match(save, /sticky bottom-0/);
    assert.match(lines, /useStickyBar\("top"\)/);
    assert.match(lines, /sticky top-\[var\(--app-header,0px\)\]/);
    assert.match(lines, /edge="inline"/);
    assert.match(me, /useStickyBar\(inFill \? "inline" : "top"\)/);
    assert.match(me, /sticky top-\[var\(--app-header,0px\)\]/);
    assert.match(lists, /useStickyBar\("top"\)/);
    assert.match(lists, /sticky top-\[var\(--app-header,0px\)\]/);
    assert.match(settings, /useStickyBar\("bottom"\)/);
    assert.match(settings, /sticky bottom-0/);
    assert.match(css, /scroll-padding-top:\s*calc\(var\(--app-header,\s*0px\)\s*\+\s*var\(--sticky-top,\s*0px\)\)/);
    assert.match(css, /scroll-padding-bottom:\s*calc\(var\(--sticky-bottom,\s*0px\)\s*\+\s*var\(--phone-save-bar,\s*0px\)\s*\+\s*var\(--mint-panel,\s*0px\)\)/);
  });
});

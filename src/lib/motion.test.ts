import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { prefersReducedMotion, runViewTransition } from "./motion.ts";

describe("reduced motion", () => {
  it("reads the reduce query", () => {
    assert.equal(prefersReducedMotion(() => false), false);
    assert.equal(prefersReducedMotion((query) => query === "(prefers-reduced-motion: reduce)"), true);
  });

  it("skips the view transition when motion is reduced or the API is missing", () => {
    let paints = 0;
    let started = 0;
    const host = {
      startViewTransition(update: () => void) {
        started += 1;
        update();
      },
    };
    runViewTransition(() => {
      paints += 1;
    }, host, true);
    assert.equal(paints, 1);
    assert.equal(started, 0);

    runViewTransition(() => {
      paints += 1;
    }, null, false);
    assert.equal(paints, 2);
    assert.equal(started, 0);

    runViewTransition(() => {
      paints += 1;
    }, host, false);
    assert.equal(paints, 3);
    assert.equal(started, 1);
  });

  it("does not freeze a tab click inside a view transition", () => {
    const motion = readFileSync(join(import.meta.dirname, "motion.ts"), "utf8");
    const root = readFileSync(join(import.meta.dirname, "..", "routes", "__root.tsx"), "utf8");
    const code = motion.replace(/\/\*[\s\S]*?\*\//g, "");
    // A callback that waits on requestAnimationFrame never settles: Chrome
    // will not paint until it does, and aborts the old snapshot after 4 seconds.
    assert.doesNotMatch(code, /requestAnimationFrame/);
    assert.doesNotMatch(code, /armViewTransition/);
    assert.doesNotMatch(root, /MotionRoot|armViewTransition|startViewTransition/);
    assert.match(motion, /4 second/);
  });

  it("holds the page fade so the previous module does not flash back", () => {
    const css = readFileSync(join(import.meta.dirname, "..", "styles.css"), "utf8");
    const active = css.slice(0, css.lastIndexOf("prefers-reduced-motion: reduce"));
    // The shorthand resets fill-mode to none. `both` keeps the outgoing
    // snapshot at opacity 0 after the 160ms fade. The group must not keep
    // running the browser's longer move, or that snapshot is visible again.
    assert.match(active, /::view-transition-group\(crok-page\)\s*\{\s*animation:\s*none;/);
    assert.match(active, /::view-transition-old\(crok-page\)\s*\{[^}]*crok-fade-out\s+160ms\s+ease\s+both/);
    assert.match(active, /::view-transition-new\(crok-page\)\s*\{[^}]*crok-fade-in\s+160ms\s+ease\s+both/);
    assert.match(active, /@keyframes crok-fade-out\s*\{\s*to\s*\{\s*opacity:\s*0;/);
    assert.match(active, /@keyframes crok-fade-in\s*\{\s*from\s*\{\s*opacity:\s*0;/);
  });

  it("turns the signed-in motion off in CSS when the person asks for less", () => {
    const css = readFileSync(join(import.meta.dirname, "..", "styles.css"), "utf8");
    const block = css.slice(css.lastIndexOf("prefers-reduced-motion: reduce"));
    assert.match(css, /::view-transition-old\(crok-page\)/);
    assert.match(css, /::view-transition-new\(crok-page\)/);
    assert.match(block, /view-transition-old\(crok-page\)/);
    assert.match(block, /view-transition-new\(crok-page\)/);
    assert.match(block, /\.crok-skeleton-row/);
    assert.match(block, /\.save-check/);
    assert.match(block, /\.crok-pulse/);
    assert.match(block, /\.crok-confetti/);
    const motion = readFileSync(join(import.meta.dirname, "motion.ts"), "utf8");
    assert.match(motion, /startViewTransition/);
    assert.match(motion, /prefers-reduced-motion: reduce/);
    const router = readFileSync(join(import.meta.dirname, "..", "router.tsx"), "utf8");
    assert.match(router, /defaultViewTransition/);
    assert.match(router, /prefers-reduced-motion: reduce/);
  });
});

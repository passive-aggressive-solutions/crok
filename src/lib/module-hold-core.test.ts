import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  MODULE_HOLD_STALE_MS,
  MODULE_HOLD_WAIT_MS,
  NAV_PROGRESS_DELAY_MS,
  NAV_ROUTER_OPTIONS,
  moduleHoldKey,
  renderedPathname,
} from "./module-hold-core.ts";
import { analyzeFrames, type Frame } from "../../scripts/nav-flash-frames.mjs";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("router options hold the old screen: preload on intent, no early pending swap", () => {
  assert.equal(NAV_ROUTER_OPTIONS.defaultPreload, "intent");
  assert.ok(
    NAV_ROUTER_OPTIONS.defaultPendingMs >= 5_000,
    "a pending fallback must not replace the old screen within seconds",
  );
  assert.equal(NAV_ROUTER_OPTIONS.defaultPendingMinMs, 0);
  assert.ok(NAV_PROGRESS_DELAY_MS >= 250, "quick clicks must never show the progress bar");
  assert.ok(MODULE_HOLD_WAIT_MS > 0 && MODULE_HOLD_WAIT_MS <= 10_000);
  assert.equal(MODULE_HOLD_STALE_MS, 20_000);
  assert.deepEqual(moduleHoldKey("labor"), ["module-hold", "labor"]);
});

test("router.tsx applies the hold options and owns the query client", () => {
  const router = read("../router.tsx");
  assert.match(router, /\.\.\.NAV_ROUTER_OPTIONS/);
  assert.match(router, /context: \{ queryClient: makeQueryClient\(\) \}/);
  assert.doesNotMatch(router, /defaultPendingComponent|pendingComponent/);
});

test("renderedPathname reads the screen on screen, not the address bar", () => {
  assert.equal(
    renderedPathname({
      matches: [{ pathname: "/" }, { pathname: "/desk" }],
      location: { pathname: "/labor" },
    }),
    "/desk",
  );
  assert.equal(renderedPathname({ matches: [], location: { pathname: "/labor" } }), "/labor");
});

test("HeldOutlet judges the rendered screen and the router warms the answer during the click", () => {
  const hold = read("../components/module-hold.tsx");
  assert.match(hold, /select: renderedPathname/);
  assert.doesNotMatch(hold, /select: \(s\) => s\.location\.pathname/);
  assert.match(hold, /moduleHoldQuery\(/);
  const root = read("../routes/__root.tsx");
  assert.match(root, /createRootRouteWithContext<RouterContext>\(\)/);
  assert.match(root, /warmModuleHold\(context\.queryClient, location\.pathname\)/);
  assert.match(root, /<NavProgress \/>/);
  assert.doesNotMatch(root, /new QueryClient\(/, "the router owns the query client");
  const warm = read("./module-hold-query.ts");
  assert.match(warm, /MODULE_HOLD_WAIT_MS/);
  assert.match(warm, /catch/);
});

test("the progress bar waits before it appears", () => {
  const bar = read("../components/nav-progress.tsx");
  assert.match(bar, /NAV_PROGRESS_DELAY_MS/);
  assert.match(bar, /setShown\(false\)/);
  const css = read("../styles.css");
  assert.match(css, /\.crok-nav-progress\s*\{/);
  const reduced = css.slice(css.lastIndexOf("prefers-reduced-motion: reduce"));
  assert.match(reduced, /\.crok-nav-progress\s*\{\s*animation: none/);
});

const frame = (t: number, over: Partial<Frame>): Frame => ({
  t,
  path: "/desk",
  shell: true,
  rail: true,
  main: true,
  chars: 100,
  head: "Org chart",
  shellId: "a",
  ...over,
});

test("frame analysis flags the old flash and passes a single swap", () => {
  // Before: placeholder shell, then the old page repainted under the new address.
  const flash: Frame[] = [
    frame(0, { path: "/desk", shellId: "a" }),
    frame(60, { path: "/labor", shellId: "b", head: "Checking this module…" }),
    frame(180, { path: "/labor", shellId: "c", head: "Org chart" }),
    frame(240, { path: "/labor", shellId: "d", head: "Labor & Resources" }),
  ];
  const bad = analyzeFrames(flash, { from: "Org chart", to: "Labor & Resources" });
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some((p: string) => /placeholder/i.test(p)));
  assert.ok(bad.problems.some((p: string) => /old screen came back/i.test(p)));

  // After: old screen held, one swap.
  const clean: Frame[] = [
    frame(0, { path: "/desk", shellId: "a" }),
    frame(40, { path: "/labor", shellId: "a" }),
    frame(170, { path: "/labor", shellId: "b", head: "Labor & Resources" }),
    frame(300, { path: "/labor", shellId: "b", head: "Labor & Resources" }),
  ];
  const good = analyzeFrames(clean, { from: "Org chart", to: "Labor & Resources" });
  assert.deepEqual(good.problems, []);
  assert.equal(good.ok, true);

  // A blank frame is also a flash.
  const blank: Frame[] = [
    frame(0, {}),
    frame(50, { shell: false, main: false, chars: 0, head: "", shellId: null }),
    frame(120, { head: "Labor & Resources", shellId: "b" }),
  ];
  assert.equal(analyzeFrames(blank, { from: "Org chart", to: "Labor & Resources" }).ok, false);
});

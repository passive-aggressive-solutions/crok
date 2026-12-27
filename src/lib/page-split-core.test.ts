import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { APP_MODULES, moduleTitle } from "./modules.ts";
import { emptyGrants } from "./screens.ts";
import { headerModules, type NavViewer } from "./nav-rail.ts";
import {
  PAGE_SPLIT_AT_3,
  PAGE_SPLIT_AT_4,
  PAGE_SPLIT_DEFAULT_PERCENT,
  PAGE_SPLIT_EMBED_CAP,
  PAGE_SPLIT_MAX_PANES,
  PAGE_SPLIT_PANE_MIN,
  PAGE_SPLIT_QUERY_MAX,
  PAGE_SPLIT_VIEWPORT_MIN,
  SPLIT_SAME_ID,
  applySplitPick,
  applySplitPickAt,
  assertSplitPickId,
  assertSplitWindowPlaces,
  bumpSplitUsage,
  clampSplitPercent,
  clampSplitWidths,
  embedHref,
  exchangeSplitSlots,
  fitSplitPins,
  readSplitPins,
  splitSlotAtX,
  splitStepTarget,
  hrefWithSplit,
  mergeSplitUsage,
  moduleSplitPath,
  pagePath,
  pageSplitStorageKey,
  parsePageSplitLayout,
  parsePageSplitMemory,
  parseSplitUsage,
  percentFromPointer,
  readSplitMessage,
  readSplitParam,
  readSplitParams,
  rootSplitSearch,
  sanitizeSplitPath,
  serializePageSplitMemory,
  sortSplitChoices,
  insertSplitWidths,
  mergeSplitWindowPlaces,
  openSplitModuleWindow,
  rememberSplitWindowPlace,
  splitAddAvailable,
  splitControlOnPane,
  splitLimitNotice,
  splitModuleFromWindowName,
  splitModuleWindowSize,
  splitPlaceChoices,
  splitPopupHref,
  splitScreenOffers,
  splitWindowBoxFor,
  splitWindowFeatureList,
  splitWindowName,
  splitModuleChoices,
  splitPaneLimit,
  splitPanesFit,
  splitPercentStep,
  closeExtraPanes,
  closeSplitPane,
  hrefForSplitPanes,
  reuseSplitFrames,
  splitPickerAction,
  splitPickerCursor,
  splitPickerItems,
  splitPickerStart,
  splitPicksStorageKey,
  splitPointerAction,
  splitShown,
  splitSignInPath,
  splitTargetFromHref,
  splitToggleAvailable,
  splitViewAvailable,
  splitVisibleCount,
  widthsFromDivider,
  type SplitChoice,
  type SplitModuleInput,
} from "./page-split-core.ts";

const root = join(import.meta.dirname, "..", "..");

test("split opens only wider than 1600px", () => {
  assert.equal(PAGE_SPLIT_VIEWPORT_MIN, 1600);
  assert.equal(splitViewAvailable(1600), false);
  assert.equal(splitViewAvailable(1599), false);
  assert.equal(splitViewAvailable(1601), true);
  assert.equal(splitViewAvailable(1920), true);
  assert.equal(splitViewAvailable(0), false);
  assert.equal(splitViewAvailable(Number.NaN), false);
  assert.equal(splitViewAvailable(Number.POSITIVE_INFINITY), false);
});

test("two panes need 520px each plus the divider", () => {
  assert.equal(PAGE_SPLIT_PANE_MIN, 520);
  const min = 520 * 2 + 12;
  assert.equal(splitPanesFit(min), true);
  assert.equal(splitPanesFit(min - 1), false);
  assert.equal(splitPanesFit(0), false);
  assert.equal(splitPanesFit(Number.NaN), false);
  assert.equal(splitShown({ enabled: true, viewportWidth: 1800, containerWidth: min }), true);
  assert.equal(splitShown({ enabled: true, viewportWidth: 1800, containerWidth: min - 1 }), false);
  assert.equal(splitShown({ enabled: false, viewportWidth: 1800, containerWidth: 2000 }), false);
  assert.equal(splitShown({ enabled: true, viewportWidth: 1600, containerWidth: 2000 }), false);
  assert.equal(splitToggleAvailable(1600, 2000), false);
  assert.equal(splitToggleAvailable(1800, 0), true);
  assert.equal(splitToggleAvailable(1800, min - 1), false);
  assert.equal(splitToggleAvailable(1800, min), true);
});

test("divider percent keeps each pane at least 520px", () => {
  assert.equal(clampSplitPercent(50, 1600), 50);
  assert.equal(clampSplitPercent(10, 1600) >= (520 / (1600 - 12)) * 100 - 0.1, true);
  assert.equal(clampSplitPercent(95, 1600) <= 100 - (520 / (1600 - 12)) * 100 + 0.1, true);
  assert.equal(clampSplitPercent(Number.NaN, 0), PAGE_SPLIT_DEFAULT_PERCENT);
  const min = 520 * 2 + 12;
  assert.equal(clampSplitPercent(10, min), 50);
  assert.equal(clampSplitPercent(90, min), 50);
  const at = percentFromPointer(100 + (1600 - 12) / 2, 100, 1600);
  assert.ok(Math.abs(at - 50) < 0.2);
  assert.equal(splitPercentStep("ArrowLeft", false, 50, 1600)! < 50, true);
  assert.equal(splitPercentStep("ArrowRight", true, 50, 1600)! > 50, true);
  assert.equal(splitPercentStep("Enter", false, 30, 1600), 50);
  assert.equal(splitPercentStep("Tab", false, 50, 1600), null);
  assert.equal(splitPercentStep("Home", false, 80, min), 50);
});

test("split path sanitizer keeps same-origin app paths only", () => {
  assert.equal(sanitizeSplitPath("/jobs/000001-2026"), "/jobs/000001-2026");
  assert.equal(sanitizeSplitPath("/jobs/000001-2026?tab=cost"), "/jobs/000001-2026?tab=cost");
  assert.equal(sanitizeSplitPath("  /me  "), "/me");
  assert.equal(sanitizeSplitPath("/jobs/1?split=/me&tab=cost&embed=1"), "/jobs/1?tab=cost");
  assert.equal(sanitizeSplitPath("/jobs/1/"), "/jobs/1");
  assert.equal(sanitizeSplitPath("/jobs/../time"), "/time");

  for (const bad of [
    null,
    undefined,
    "",
    "   ",
    "jobs",
    "//evil.com",
    "///evil.com",
    "/\\evil.com",
    "\\\\evil.com",
    "https://evil.com/jobs",
    "http://crok.invalid/me",
    "javascript:alert(1)",
    "javascript:alert(1)//",
    "data:text/html,hi",
    "vbscript:msgbox(1)",
    "/javascript:alert(1)",
    "/%2F%2Fevil.com",
    "%2F%2Fevil.com",
    "/login",
    "/mfa",
    "/",
    "/api/health",
    "/api",
    "https://user:pw@crok.invalid/me",
    "/me\n/login",
    "/me\u0000",
    `/${"a".repeat(2100)}`,
  ]) {
    assert.equal(sanitizeSplitPath(bad), null, `expected reject: ${String(bad)}`);
  }
});

test("menu hrefs stay on the given origin", () => {
  const origin = "https://estimate.crok.us.com";
  assert.equal(splitTargetFromHref("/field?tab=jobs", origin), "/field?tab=jobs");
  assert.equal(splitTargetFromHref(`${origin}/time`, origin), "/time");
  assert.equal(splitTargetFromHref("//evil.com/time", origin), null);
  assert.equal(splitTargetFromHref("https://evil.com/time", origin), null);
  assert.equal(splitTargetFromHref("javascript:alert(1)", origin), null);
  assert.equal(splitTargetFromHref("/api/company-export", origin), null);
});

test("embed href is a relative chromeless path", () => {
  assert.equal(embedHref("/jobs/1?tab=cost"), "/jobs/1?tab=cost&embed=1");
  assert.equal(embedHref("/jobs/1?embed=1&split=/me"), "/jobs/1?embed=1");
  assert.equal(embedHref("https://evil.com/jobs"), null);
  assert.equal(embedHref("//evil.com"), null);
  const href = embedHref("/me");
  assert.ok(href?.startsWith("/"));
  assert.equal(href?.startsWith("//"), false);
});

test("query param round-trips and embedded frames drop split", () => {
  const href = hrefWithSplit("/me", "?tab=home", "", "/jobs/1?tab=cost");
  const search = href.slice(href.indexOf("?"));
  assert.equal(readSplitParam(search), "/jobs/1?tab=cost");
  assert.equal(readSplitParam("?embed=1&split=/jobs/1"), null);
  assert.equal(readSplitParam("?embed=%221%22&split=/jobs/1"), null);
  assert.equal(readSplitParam("?split=%22%2Ftime%22"), "/time");
  assert.equal(readSplitParam("?split=https://evil.com"), null);
  assert.equal(readSplitParam("?split=javascript:alert(1)"), null);
  assert.equal(pagePath("/me", "?split=%2Ftime&embed=1", "#top"), "/me#top");
  assert.deepEqual(rootSplitSearch({ split: "/time", embed: "1", tab: "cost" }), { embed: "1" });
  assert.deepEqual(rootSplitSearch({ split: "//evil.com", tab: "cost" }), {});
  assert.deepEqual(rootSplitSearch({ split: "/reports" }), { split: "/reports" });
  assert.deepEqual(rootSplitSearch({ embed: '"1"' }), { embed: "1" });
  assert.deepEqual(rootSplitSearch({ split: '"/time"' }), { split: "/time" });
  assert.equal(hrefWithSplit("/me", "?split=%2Ftime", "", null), "/me");
});

test("modifier clicks open the right pane and shift-click does not", () => {
  assert.equal(splitPointerAction({ type: "click", button: 0, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false }), "open");
  assert.equal(splitPointerAction({ type: "click", button: 0, metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }), "open");
  assert.equal(splitPointerAction({ type: "auxclick", button: 1, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }), "open");
  assert.equal(splitPointerAction({ type: "mousedown", button: 1, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }), "prevent");
  assert.equal(splitPointerAction({ type: "click", button: 0, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }), "ignore");
  assert.equal(splitPointerAction({ type: "click", button: 0, metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }), "ignore");
  assert.equal(splitPointerAction({ type: "auxclick", button: 1, metaKey: false, ctrlKey: false, altKey: true, shiftKey: false }), "ignore");
});

test("layout memory is per person and drops a bad path", () => {
  assert.equal(pageSplitStorageKey("user-1"), "crok-page-split:user-1");
  assert.equal(pageSplitStorageKey(""), "crok-page-split:anon");
  const raw = serializePageSplitMemory({ on: true, percent: 42, path: "/jobs/1" });
  assert.deepEqual(parsePageSplitMemory(raw), { on: true, percent: 42, path: "/jobs/1" });
  assert.deepEqual(parsePageSplitMemory('{"on":true,"percent":140,"path":"javascript:alert(1)"}'), {
    on: false,
    percent: 100,
    path: null,
  });
  assert.deepEqual(parsePageSplitMemory("nope"), { on: false, percent: 50, path: null });
  assert.deepEqual(parsePageSplitMemory(null), { on: false, percent: 50, path: null });
});

test("frame messages require this origin", () => {
  const here = "https://estimate.crok.us.com";
  assert.deepEqual(readSplitMessage({ source: "crok-split", type: "path", path: "/time" }, here, here), {
    type: "path",
    path: "/time",
  });
  assert.deepEqual(readSplitMessage({ source: "crok-split", type: "signed-out" }, here, here), { type: "signed-out" });
  assert.equal(readSplitMessage({ source: "crok-split", type: "path", path: "https://evil.com" }, here, here), null);
  assert.equal(readSplitMessage({ source: "crok-split", type: "signed-out" }, "https://evil.com", here), null);
  assert.equal(readSplitMessage({ source: "other", type: "signed-out" }, here, here), null);
  assert.equal(splitSignInPath("/login"), true);
  assert.equal(splitSignInPath("/me"), false);
  assert.equal(splitSignInPath("/mfa"), false);
});

test("CROK can be framed only by itself, and the public careers host cannot", () => {
  const headers = readFileSync(join(root, "server/middleware/crok-security-headers.ts"), "utf8");
  assert.match(headers, /"x-frame-options": "SAMEORIGIN"/);
  assert.match(headers, /frame-ancestors 'self'/);
  assert.doesNotMatch(headers, /frame-ancestors \*|X-Frame-Options": "ALLOW/i);
  const careers = readFileSync(join(root, "src/lib/careers.server.ts"), "utf8");
  assert.match(careers, /frame-ancestors 'none'/);
  assert.match(careers, /"x-frame-options": "DENY"/);
});

test("the shell wires the split control, the menu capture, and retained search", () => {
  const shell = readFileSync(join(root, "src/components/app-shell.tsx"), "utf8");
  const nav = readFileSync(join(root, "src/components/nav-rail.tsx"), "utf8");
  const rootRoute = readFileSync(join(root, "src/routes/__root.tsx"), "utf8");
  const help = readFileSync(join(root, "src/lib/help/screen-help.ts"), "utf8");
  assert.match(shell, /data-testid="page-split-toggle"|PageSplitControls/);
  assert.match(shell, /data-page-split|PageSplitFrame|PageSplitRow/);
  assert.match(nav, /data-nav-split/);
  assert.match(rootRoute, /retainSearchParams\(\["split", "embed"\]\)/);
  assert.match(rootRoute, /rootSplitSearch/);
  assert.match(help, /data-help="page-split"|page-split/);
  const splitUi = readFileSync(join(root, "src/components/page-split.tsx"), "utf8");
  assert.match(splitUi, /"page-split-toggle"/);
  assert.match(splitUi, /data-testid="page-split-picker"/);
  assert.match(splitUi, /data-testid="page-split-filter"/);
  assert.match(splitUi, /Close extra pages/);
  assert.match(splitUi, /Escape/);
  assert.doesNotMatch(splitUi, /data-testid="page-split-add"/);
  assert.doesNotMatch(splitUi, /PAGE_SPLIT_DEFAULT_PATH/);
  assert.match(splitUi, /data-testid="page-split-close"/);
  assert.doesNotMatch(splitUi, /page-split-swap|ArrowLeftRight/);
  assert.match(splitUi, /data-testid="page-split-grip"/);
  assert.match(splitUi, /data-testid="page-split-pin"/);
  assert.match(splitUi, /data-testid="page-split-drop"/);
  assert.match(splitUi, /page-split-menu-move-left/);
  assert.match(splitUi, /page-split-menu-pin/);
  assert.match(splitUi, /data-testid="page-split-divider"/);
  assert.match(splitUi, /data-testid="page-split-pane-header"/);
  assert.match(splitUi, /pane="main"/);
  assert.match(splitUi, /testId="page-split-menu"/);
  assert.match(splitUi, /Close this page/);
  assert.match(splitUi, /page-split-menu-close-extra/);
  assert.match(splitUi, /page-split-limit-hint/);
  assert.match(splitUi, /page-split-option-locked/);
  assert.match(splitUi, /page-split-pane-toggle/);
  assert.match(splitUi, /page-split-place/);
  assert.match(splitUi, /splitControlOnPane/);
  assert.match(splitUi, /getScreenDetails/);
  assert.match(splitUi, /Open in new window|splitPlaceChoices/);
  assert.match(splitUi, /screen\?\.availWidth/);
  assert.match(splitUi, /splitLimitNotice/);
  const splitCore = readFileSync(join(root, "src/lib/page-split-core.ts"), "utf8");
  assert.match(splitCore, /Open in new window/);
  assert.match(splitCore, /Beside this page/);
  assert.match(splitCore, /Open on /);
  assert.match(help, /Split sits on every page/);
  assert.match(help, /Open in a new window/);
  assert.match(help, /Nothing opens until you pick/);
  assert.match(help, /Zoom out with Ctrl\+minus when the screen is full/);
  assert.match(help, /Four pages is the maximum/);
  assert.doesNotMatch(help, /\+ adds/);
});

test("pane cap follows the viewport, and every pane still needs 520px", () => {
  assert.equal(PAGE_SPLIT_MAX_PANES, 4);
  assert.equal(PAGE_SPLIT_EMBED_CAP, 3);
  assert.equal(PAGE_SPLIT_AT_3, 2400);
  assert.equal(PAGE_SPLIT_AT_4, 3200);
  assert.equal(splitPaneLimit(2399), 2);
  assert.equal(splitPaneLimit(2400), 3);
  assert.equal(splitPaneLimit(3199), 3);
  assert.equal(splitPaneLimit(3200), 4);
  assert.equal(splitPaneLimit(5120), 4);
  assert.equal(splitViewAvailable(1600), false);
  assert.equal(splitAddAvailable({ viewportWidth: 1599, containerWidth: 5000, panes: 1 }), false);
  assert.equal(splitAddAvailable({ viewportWidth: 1601, containerWidth: 1051, panes: 1 }), false);
  assert.equal(splitAddAvailable({ viewportWidth: 1601, containerWidth: 1052, panes: 1 }), true);
  assert.equal(splitAddAvailable({ viewportWidth: 2000, containerWidth: 5000, panes: 2 }), false);
  assert.equal(splitAddAvailable({ viewportWidth: 2400, containerWidth: 5000, panes: 2 }), true);
  assert.equal(splitAddAvailable({ viewportWidth: 2400, containerWidth: 1583, panes: 2 }), false);
  assert.equal(splitAddAvailable({ viewportWidth: 2400, containerWidth: 1584, panes: 2 }), true);
  assert.equal(splitAddAvailable({ viewportWidth: 3200, containerWidth: 2115, panes: 3 }), false);
  assert.equal(splitAddAvailable({ viewportWidth: 3200, containerWidth: 2116, panes: 3 }), true);
  assert.equal(splitAddAvailable({ viewportWidth: 5120, containerWidth: 5000, panes: 4 }), false);
  assert.equal(splitAddAvailable({ viewportWidth: 2400, containerWidth: 0, panes: 2 }), true);
  assert.equal(splitVisibleCount({ viewportWidth: 5120, containerWidth: 5000, embedded: 3 }), 4);
  assert.equal(splitVisibleCount({ viewportWidth: 2000, containerWidth: 5000, embedded: 3 }), 2);
  assert.equal(splitVisibleCount({ viewportWidth: 5120, containerWidth: 1052, embedded: 3 }), 2);
  assert.equal(splitVisibleCount({ viewportWidth: 1600, containerWidth: 5000, embedded: 3 }), 1);
  assert.equal(splitVisibleCount({ viewportWidth: 5120, containerWidth: 0, embedded: 3 }), 4);
});

test("limit notice follows the screen, the window, and the panes that fit", () => {
  const wide = 5000;
  assert.equal(
    splitLimitNotice({ viewportWidth: 2000, containerWidth: wide, screenAvailWidth: 4000, panes: 1 }),
    null,
  );
  assert.equal(
    splitLimitNotice({ viewportWidth: 2400, containerWidth: wide, screenAvailWidth: 2400, panes: 2 }),
    null,
  );
  assert.equal(splitLimitNotice({ viewportWidth: 1500, containerWidth: wide, screenAvailWidth: 4000, panes: 2 }), null);

  const widenFour = splitLimitNotice({ viewportWidth: 1900, containerWidth: wide, screenAvailWidth: 3840, panes: 2 });
  assert.equal(widenFour?.kind, "widen");
  assert.equal(widenFour?.text, "Your screen fits 4 pages - widen this window to use them.");

  const widenThree = splitLimitNotice({ viewportWidth: 2000, containerWidth: wide, screenAvailWidth: 2560, panes: 2 });
  assert.equal(widenThree?.kind, "widen");
  assert.equal(widenThree?.text, "Your screen fits 3 pages - widen this window to use them.");

  const widenFromThree = splitLimitNotice({ viewportWidth: 2500, containerWidth: wide, screenAvailWidth: 3600, panes: 3 });
  assert.equal(widenFromThree?.text, "Your screen fits 4 pages - widen this window to use them.");

  const zoomTwo = splitLimitNotice({ viewportWidth: 1900, containerWidth: wide, screenAvailWidth: 2000, panes: 2 });
  assert.equal(zoomTwo?.kind, "zoom");
  assert.equal(
    zoomTwo?.text,
    "Room for 2 pages at this window width. Widen the window or zoom out (Ctrl+minus) for more.",
  );
  const zoomThree = splitLimitNotice({ viewportWidth: 2500, containerWidth: wide, screenAvailWidth: 2600, panes: 3 });
  assert.equal(zoomThree?.kind, "zoom");
  assert.equal(
    zoomThree?.text,
    "Room for 3 pages at this window width. Widen the window or zoom out (Ctrl+minus) for more.",
  );

  const unknownScreen = splitLimitNotice({ viewportWidth: 1900, containerWidth: wide, screenAvailWidth: 0, panes: 2 });
  assert.equal(unknownScreen?.kind, "zoom");
  assert.match(unknownScreen?.text ?? "", /Room for 2 pages/);

  const scrollbar = splitLimitNotice({ viewportWidth: 2500, containerWidth: 1583, screenAvailWidth: 2516, panes: 2 });
  assert.equal(scrollbar?.kind, "zoom");
  assert.match(scrollbar?.text ?? "", /Room for 2 pages/);

  const narrowerColumn = splitLimitNotice({
    viewportWidth: 2500,
    containerWidth: 1583,
    screenAvailWidth: 3100,
    panes: 2,
  });
  assert.equal(narrowerColumn?.kind, "widen");
  assert.equal(narrowerColumn?.text, "Your screen fits 3 pages - widen this window to use them.");

  const maxed = splitLimitNotice({ viewportWidth: 4000, containerWidth: wide, screenAvailWidth: 4000, panes: 4 });
  assert.equal(maxed?.kind, "max");
  assert.equal(maxed?.text, "Maximum of 4 pages open.");
  const storedMax = splitLimitNotice({ viewportWidth: 1900, containerWidth: wide, screenAvailWidth: 1900, panes: 4 });
  assert.equal(storedMax?.kind, "max");
  assert.equal(
    splitLimitNotice({ viewportWidth: 3600, containerWidth: wide, screenAvailWidth: 5120, panes: 3 }),
    null,
  );
});

test("split query keeps the legacy path and a capped list", () => {
  assert.equal(readSplitParam("?split=/jobs/1?tab=cost".replace("?tab", "%3Ftab")), "/jobs/1?tab=cost");
  const single = hrefWithSplit("/me", "?tab=home", "", "/jobs/1?tab=cost");
  assert.equal(readSplitParam(single.slice(single.indexOf("?"))), "/jobs/1?tab=cost");
  assert.equal(single.includes("split=%2Fjobs%2F1%3Ftab%3Dcost") || single.includes("split=/jobs/1"), true);

  const many = hrefWithSplit("/me", "", "#top", ["/time", "/jobs/1?tab=cost"]);
  assert.equal(many.endsWith("#top"), true);
  const manySearch = many.slice(many.indexOf("?"), many.indexOf("#"));
  assert.deepEqual(readSplitParams(manySearch), ["/time", "/jobs/1?tab=cost"]);
  assert.equal(readSplitParam(manySearch), "/time");

  assert.deepEqual(readSplitParams("?split=/time&split=/jobs"), ["/time", "/jobs"]);
  assert.deepEqual(readSplitParams("?split=/time|/jobs"), ["/time", "/jobs"]);
  assert.deepEqual(readSplitParams('?split=["/time","/me"]'), ["/time", "/me"]);
  assert.deepEqual(readSplitParams("?split=/time&split=/login&split=/jobs"), ["/time", "/jobs"]);
  assert.deepEqual(readSplitParams("?split=/time|/login|/reports"), ["/time", "/reports"]);
  assert.deepEqual(readSplitParams("?split=/api/health&split=javascript:alert(1)&split=/me"), ["/me"]);
  assert.deepEqual(readSplitParams("?embed=1&split=/time&split=/jobs"), []);
  assert.deepEqual(readSplitParams("?split=/time&split=/jobs&split=/me&split=/reports"), ["/time", "/jobs", "/me"]);
  assert.equal(readSplitParams("?split=/time&split=/jobs&split=/me&split=/reports").length, PAGE_SPLIT_EMBED_CAP);

  const junk = "x".repeat(PAGE_SPLIT_QUERY_MAX + 1);
  assert.deepEqual(readSplitParams(`?split=/time&split=${junk}`), ["/time"]);
  assert.deepEqual(readSplitParams(`?split=${junk}&split=/time`), []);
  assert.equal(hrefWithSplit("/me", "?split=/time&split=/jobs", "", null), "/me");

  assert.deepEqual(rootSplitSearch({ split: "/reports" }), { split: "/reports" });
  assert.deepEqual(rootSplitSearch({ split: ["/time", "/jobs"] }), { split: ["/time", "/jobs"] });
  assert.deepEqual(rootSplitSearch({ split: "/time|/jobs" }), { split: ["/time", "/jobs"] });
  assert.deepEqual(rootSplitSearch({ split: ["/login", "/reports"] }), { split: "/reports" });
  assert.deepEqual(rootSplitSearch({ split: ["javascript:alert(1)", "/api/health", "//evil.com"] }), {});
  assert.deepEqual(rootSplitSearch({ split: ["/time", "/jobs"], embed: "1" }), { embed: "1" });
});

test("extra panes cannot shrink below 520px", () => {
  const three = clampSplitWidths([10, 10, 80], 1584);
  assert.equal(three.length, 3);
  assert.ok(three.every((width) => width >= 33.3 - 0.15));
  assert.ok(Math.abs(three.reduce((sum, width) => sum + width, 0) - 100) < 0.11);
  const four = clampSplitWidths([5, 5, 5, 85], 5120);
  const minFour = (520 / (5120 - 36)) * 100;
  assert.ok(four.every((width) => width >= minFour - 0.15));
  const dragged = widthsFromDivider([50, 50], 0, 0, 0, 1600);
  const minTwo = (520 / (1600 - 12)) * 100;
  assert.ok(dragged[0]! >= minTwo - 0.15);
  assert.ok(dragged[1]! >= minTwo - 0.15);
  assert.ok(Math.abs(dragged[0]! + dragged[1]! - 100) < 0.11);
  const mid = widthsFromDivider([40, 30, 30], 1, 2000, 0, 3000);
  assert.equal(mid.length, 3);
  assert.ok(mid.every((width) => width > 0));
});

test("saved split layout migrates the old one-pane shape", () => {
  const old = JSON.stringify({ on: true, percent: 42, path: "/jobs/1" });
  assert.deepEqual(parsePageSplitLayout(old), {
    on: true,
    percent: 42,
    path: "/jobs/1",
    paths: ["/jobs/1"],
    widths: [42, 58],
    pins: [false, false],
  });
  const bad = parsePageSplitLayout(JSON.stringify({ on: true, percent: 140, path: "/login" }));
  assert.equal(bad.on, false);
  assert.equal(bad.path, null);
  assert.deepEqual(bad.paths, []);
  assert.equal(bad.percent, 100);
  const mixed = parsePageSplitLayout(
    JSON.stringify({ on: true, percent: 50, path: "/login", paths: ["/login", "javascript:alert(1)", "/reports"] }),
  );
  assert.equal(mixed.on, true);
  assert.deepEqual(mixed.paths, ["/reports"]);
  assert.equal(mixed.path, "/reports");
  const round = serializePageSplitMemory({
    on: true,
    percent: 40,
    path: "/time",
    paths: ["/time", "/me"],
    widths: [40, 30, 30],
  });
  assert.deepEqual(parsePageSplitMemory(round), { on: true, percent: 40, path: "/time" });
  assert.deepEqual(parsePageSplitLayout(round).paths, ["/time", "/me"]);
  assert.deepEqual(parsePageSplitLayout(round).widths, [40, 30, 30]);
  assert.equal(parsePageSplitLayout(null).on, false);
  assert.deepEqual(parsePageSplitLayout("nope").paths, []);
});

const pickerChoices: SplitChoice[] = [
  { id: "same", label: "Same page as main", path: "/me", order: 0 },
  { id: "estimate", label: "Estimate", path: "/estimates", order: 1 },
  { id: "job", label: "Job", path: "/field", order: 2 },
  { id: "time", label: "Time", path: "/time", order: 3 },
];

test("picker sort is count, then most recent, then nav order", () => {
  assert.deepEqual(
    sortSplitChoices(pickerChoices, {}).map((choice) => choice.id),
    ["same", "estimate", "job", "time"],
  );
  const used = {
    job: { count: 4, at: 10 },
    time: { count: 4, at: 50 },
    estimate: { count: 1, at: 80 },
  };
  assert.deepEqual(
    sortSplitChoices(pickerChoices, used).map((choice) => choice.id),
    ["time", "job", "estimate", "same"],
  );
  const tied = { job: { count: 2, at: 5 }, time: { count: 2, at: 5 } };
  assert.deepEqual(
    sortSplitChoices(pickerChoices, tied).map((choice) => choice.id),
    ["job", "time", "same", "estimate"],
  );
  const bumped = bumpSplitUsage(bumpSplitUsage({}, "job", 10), "job", 20);
  assert.deepEqual(bumped.job, { count: 2, at: 20 });
  assert.equal(bumpSplitUsage(bumped, "nope!", 30).job?.count, 2);
  const merged = mergeSplitUsage({ job: { count: 2, at: 20 } }, { job: { count: 5, at: 1 }, time: { count: 1, at: 9 } });
  assert.equal(merged.job?.count, 5);
  assert.equal(merged.job?.at, 1);
  assert.equal(merged.time?.at, 9);
  assert.deepEqual(parseSplitUsage({ picks: { boss: { count: 3, at: 4 }, "not a module": { count: 1, at: 1 } } }), {
    crok: { count: 3, at: 4 },
  });
  assert.equal(splitPicksStorageKey("ada"), "crok-split-picks:ada");
  assert.throws(() => assertSplitPickId("nope", new Set(["estimate"])), /Unknown module/);
  assert.equal(assertSplitPickId("boss", new Set(["crok"])), "crok");
  assert.equal(assertSplitPickId(SPLIT_SAME_ID, new Set()), SPLIT_SAME_ID);
});

function viewer(patch: Partial<NavViewer> = {}): NavViewer {
  return { isOwner: false, isDeveloper: false, access: {}, canEnterCrokpit: false, grants: emptyGrants(), ...patch };
}

function asPickerInput(mods: ReturnType<typeof headerModules>): SplitModuleInput[] {
  return mods.map((mod) => ({
    id: mod.id,
    label: moduleTitle(mod),
    path: moduleSplitPath(mod),
    open: mod.open,
    locked: mod.locked,
  }));
}

test("picker drops closed, locked, and unauthorized modules", () => {
  const estimator = headerModules(
    viewer({
      access: { estimate: "edit", job: "view", time: "edit", report: "view", material: "view", chat: "edit" },
    }),
  );
  const ids = splitModuleChoices(asPickerInput(estimator), "/estimates").map((choice) => choice.id);
  assert.ok(ids.includes(SPLIT_SAME_ID));
  assert.ok(ids.includes("estimate"));
  assert.ok(ids.includes("job"));
  assert.ok(ids.includes("me"));
  for (const closed of ["manufacture", "engineering", "receiving", "shipping", "crok", "diagnostics"]) {
    assert.equal(ids.includes(closed), false, closed);
  }
  const developer = headerModules(viewer({ isDeveloper: true, access: Object.fromEntries(APP_MODULES.map((mod) => [mod.id, "admin"])), canEnterCrokpit: true }));
  const made = developer.find((mod) => mod.id === "manufacture");
  assert.ok(made);
  assert.equal(made.open, false);
  assert.equal(splitModuleChoices(asPickerInput(developer), "/me").some((choice) => choice.id === "manufacture"), false);
  const hidden = headerModules(viewer({ isOwner: true, access: {}, moduleStatus: { apps: "hidden" }, canEnterCrokpit: true }));
  assert.equal(hidden.some((mod) => mod.id === "apps"), false);
  const forced = splitModuleChoices(
    [
      { id: "manufacture", label: "Manufacture", path: "/manufacture", open: false, locked: false },
      { id: "crok", label: "Pit", path: "/desk", open: true, locked: true },
      { id: "bad", label: "Bad", path: "javascript:alert(1)", open: true, locked: false },
      { id: "estimate", label: "Estimate", path: "/estimates", open: true, locked: false },
    ],
    null,
  );
  assert.deepEqual(forced.map((choice) => choice.id), ["estimate"]);
  assert.equal(moduleSplitPath({ to: "/field", search: { tab: "jobs" } }), "/field?tab=jobs");
});

test("cancel adds no pane, and the viewport cap still holds", () => {
  const paths = ["/time"];
  assert.deepEqual(applySplitPick({ paths, pick: null, room: 3 }), { paths: ["/time"], added: false });
  assert.deepEqual(applySplitPick({ paths, pick: "", room: 3 }), { paths: ["/time"], added: false });
  assert.deepEqual(applySplitPick({ paths, pick: "javascript:alert(1)", room: 3 }), { paths: ["/time"], added: false });
  assert.equal(paths.length, 1);
  assert.equal(splitPickerAction(undefined).type, "cancel");
  assert.equal(splitPickerAction({ kind: "close", id: "close", label: "Close extra pages" }).type, "close");
  assert.equal(
    splitPickerAction({ kind: "locked", id: "job", label: "Job", path: "/field" }).type,
    "cancel",
  );
  const filtered = splitPickerItems({ choices: pickerChoices, query: "job", canAdd: true, extrasOpen: true });
  assert.deepEqual(filtered.map((item) => item.id), ["job", "close"]);
  const full = splitPickerItems({ choices: pickerChoices, query: "", canAdd: false, extrasOpen: true });
  assert.deepEqual(full.map((item) => item.kind), ["close"]);
  const openSplit = splitPickerItems({ choices: pickerChoices, query: "", canAdd: true, extrasOpen: true });
  assert.equal(openSplit.at(-1)?.kind, "close");
  assert.ok(openSplit.length > 1);
  const locked = splitPickerItems({
    choices: pickerChoices,
    query: "",
    canAdd: false,
    extrasOpen: true,
    lockChoices: true,
  });
  assert.deepEqual(
    locked.map((item) => item.kind),
    ["locked", "locked", "locked", "locked", "close"],
  );
  const lockedFilter = splitPickerItems({
    choices: pickerChoices,
    query: "job",
    canAdd: false,
    extrasOpen: true,
    lockChoices: true,
  });
  assert.deepEqual(lockedFilter.map((item) => item.id), ["job", "close"]);
  assert.equal(lockedFilter[0]?.kind, "locked");
  const stillOpen = splitPickerItems({
    choices: pickerChoices,
    query: "",
    canAdd: true,
    extrasOpen: true,
    lockChoices: true,
  });
  assert.equal(stillOpen.some((item) => item.kind === "locked"), false);
  assert.equal(stillOpen[0]?.kind, "open");
  const openRows = [
    { kind: "open" },
    { kind: "open" },
    { kind: "close" },
  ];
  assert.equal(splitPickerCursor(openRows, 0, "ArrowDown"), 1);
  assert.equal(splitPickerCursor(openRows, 2, "ArrowDown"), 0);
  assert.equal(splitPickerCursor(openRows, 0, "ArrowUp"), 2);
  assert.equal(splitPickerStart(locked), 4);
  assert.equal(splitPickerCursor(locked, 0, "ArrowDown"), 4);
  assert.equal(splitPickerCursor(locked, 4, "ArrowDown"), 4);
  assert.equal(splitPickerCursor(locked, 4, "ArrowUp"), 4);
  const empty = splitPickerItems({ choices: pickerChoices, query: "zzz", canAdd: true, extrasOpen: false });
  assert.equal(empty.length, 0);
  assert.equal(applySplitPick({ paths, pick: "/jobs", room: splitPaneLimit(2399) - 1 }).added, false);
  assert.deepEqual(applySplitPick({ paths, pick: "/jobs", room: splitPaneLimit(2400) - 1 }).paths, ["/time", "/jobs"]);
  assert.equal(applySplitPick({ paths: ["/time", "/jobs"], pick: "/me", room: splitPaneLimit(2400) - 1 }).added, false);
  assert.equal(applySplitPick({ paths: ["/time", "/jobs"], pick: "/me", room: splitPaneLimit(3200) - 1 }).added, true);
  assert.equal(
    applySplitPick({ paths: ["/time", "/jobs", "/me"], pick: "/reports", room: splitPaneLimit(5120) - 1 }).added,
    false,
  );
  assert.equal(applySplitPick({ paths: [], pick: "/reports", room: 9 }).paths.length, 1);
});

test("closing the main pane promotes the next page and keeps the other panes", () => {
  const time = { id: "time-frame", path: "/time" };
  const jobs = { id: "jobs-frame", path: "/jobs/1?tab=cost" };
  const reports = { id: "reports-frame", path: "/reports" };
  const closed = closeSplitPane({ mainPath: "/me?tab=home", extraPaths: [time.path, jobs.path, reports.path], index: 0 });
  assert.deepEqual(closed, { mainPath: "/time", extraPaths: ["/jobs/1?tab=cost", "/reports"] });
  const reused = reuseSplitFrames([time, jobs, reports], 0);
  assert.ok(reused);
  assert.equal(reused.promoted, time);
  assert.equal(reused.frames[0], jobs);
  assert.equal(reused.frames[1], reports);
  assert.equal(hrefForSplitPanes(closed.mainPath, closed.extraPaths), hrefWithSplit("/time", "", "", ["/jobs/1?tab=cost", "/reports"]));

  const middle = closeSplitPane({ mainPath: "/me", extraPaths: ["/time", "/jobs", "/reports"], index: 2 });
  assert.deepEqual(middle, { mainPath: "/me", extraPaths: ["/time", "/reports"] });
  const kept = reuseSplitFrames([time, jobs, reports], 2);
  assert.equal(kept?.promoted, null);
  assert.equal(kept?.frames[0], time);
  assert.equal(kept?.frames[1], reports);

  assert.equal(closeSplitPane({ mainPath: "/me", extraPaths: [], index: 0 }), null);
  assert.equal(closeSplitPane({ mainPath: "/login", extraPaths: ["/time"], index: 0 }), null);
  assert.equal(closeSplitPane({ mainPath: "/me", extraPaths: ["/time"], index: 4 }), null);
  assert.equal(reuseSplitFrames([], 0), null);

  const unsafe = closeSplitPane({ mainPath: "/me", extraPaths: ["javascript:alert(1)", "/reports"], index: 0 });
  assert.deepEqual(unsafe, { mainPath: "/reports", extraPaths: [] });
});

test("close extra pages clears every extra and leaves the main path", () => {
  assert.deepEqual(closeExtraPanes({ mainPath: "/me?tab=home#notes", extraPaths: ["/time", "/jobs"] }), {
    mainPath: "/me?tab=home#notes",
    extraPaths: [],
  });
  assert.equal(hrefForSplitPanes("/me?tab=home#notes", []), "/me?tab=home#notes");
  assert.equal(closeExtraPanes({ mainPath: "/me", extraPaths: [] }), null);
  assert.equal(closeExtraPanes({ mainPath: "/me", extraPaths: ["/login", "javascript:alert(1)"] }), null);
  assert.equal(closeExtraPanes({ mainPath: "https://evil.example/me", extraPaths: ["/time"] }), null);
});

test("a split from a pane inserts the new page beside that pane", () => {
  const paths = ["/time", "/reports"];
  const besideMain = applySplitPickAt({ paths, pick: "/field", room: 3, after: 0 });
  assert.equal(besideMain.added, true);
  assert.equal(besideMain.index, 0);
  assert.deepEqual(besideMain.paths, ["/field", "/time", "/reports"]);
  const besideMiddle = applySplitPickAt({ paths, pick: "/me", room: 3, after: 1 });
  assert.deepEqual(besideMiddle.paths, ["/time", "/me", "/reports"]);
  const besideEnd = applySplitPickAt({ paths, pick: "/me", room: 3, after: 2 });
  assert.deepEqual(besideEnd.paths, ["/time", "/reports", "/me"]);
  assert.equal(paths.length, 2);
  assert.equal(applySplitPickAt({ paths, pick: "/me", room: 2, after: 0 }).added, false);
  assert.equal(applySplitPickAt({ paths, pick: "javascript:alert(1)", room: 3, after: 0 }).added, false);
  assert.equal(applySplitPickAt({ paths, pick: null, room: 3, after: 1 }).index, -1);
  const wide = 520 * 4 + 12 * 3;
  const inserted = insertSplitWidths([50, 50], 1, wide);
  assert.equal(inserted.length, 3);
  assert.ok(Math.abs(inserted.reduce((sum, width) => sum + width, 0) - 100) < 0.2);
  assert.ok(inserted[1]! > 20);
});

test("Split stays on every pane until another pane will not fit", () => {
  assert.equal(splitControlOnPane(1, 0, true), false);
  assert.equal(splitControlOnPane(3, 0, true), true);
  assert.equal(splitControlOnPane(3, 1, true), true);
  assert.equal(splitControlOnPane(3, 2, true), true);
  assert.equal(splitControlOnPane(3, 0, false), false);
  assert.equal(splitControlOnPane(3, 1, false), false);
  assert.equal(splitControlOnPane(3, 2, false), true);
  assert.equal(splitControlOnPane(4, 3, false), true);
  assert.equal(splitControlOnPane(3, 4, true), false);
});

test("a new window is a same-origin module path, sized and placed without a new route", () => {
  assert.equal(splitPopupHref("/field?tab=jobs"), "/field?tab=jobs");
  assert.equal(splitPopupHref("/jobs/1?split=/me&embed=1"), "/jobs/1");
  assert.equal(splitPopupHref("/login"), null);
  assert.equal(splitPopupHref("/api/health"), null);
  assert.equal(splitPopupHref("javascript:alert(1)"), null);
  assert.equal(splitPopupHref("https://evil.example/field"), null);
  assert.deepEqual(splitModuleWindowSize("estimate"), { width: 1440, height: 900 });
  assert.deepEqual(splitModuleWindowSize("time"), { width: 1280, height: 860 });
  assert.equal(splitModuleWindowSize("report").width < splitModuleWindowSize("job").width, true);
  assert.equal(splitWindowFeatureList({ width: 1440, height: 900 }), "popup,width=1440,height=900");
  assert.equal(
    splitWindowFeatureList({ left: 5120, top: 0, width: 1920, height: 1080 }),
    "popup,width=1920,height=1080,left=5120,top=0",
  );
  assert.equal(splitWindowFeatureList({ width: 10, height: 10 }), "popup,width=640,height=480");
  assert.deepEqual(splitWindowBoxFor(null, { width: 1100, height: 800 }), {
    left: null,
    top: null,
    width: 1100,
    height: 800,
  });
  const remembered = {
    mode: "window" as const,
    label: "",
    left: 40,
    top: 20,
    width: 1280,
    height: 860,
    at: 5,
  };
  assert.equal(splitWindowBoxFor(remembered, { width: 1100, height: 800 }).left, 40);
  assert.equal(splitWindowName("job"), "crok-split-job");
  assert.equal(splitModuleFromWindowName("crok-split-job"), "job");
  assert.equal(splitModuleFromWindowName("crok-split-boss"), "crok");
  assert.equal(splitModuleFromWindowName(""), null);
  let opened: { href: string; name: string; features: string } | null = null;
  const ok = openSplitModuleWindow({
    href: "/field",
    name: "crok-split-job",
    features: "popup,width=1440,height=900",
    open: (href, name, features) => {
      opened = { href, name, features };
      return { opener: {} };
    },
  });
  assert.equal(ok, "opened");
  assert.deepEqual(opened, { href: "/field", name: "crok-split-job", features: "popup,width=1440,height=900" });
  assert.equal(
    openSplitModuleWindow({
      href: "https://evil.example/field",
      name: "crok-split-job",
      features: "popup",
      open: () => {
        throw new Error("must not open");
      },
    }),
    "refused",
  );
  assert.equal(
    openSplitModuleWindow({
      href: "/field",
      name: "crok-split-job",
      features: "popup,width=1440,height=900",
      open: () => null,
    }),
    "blocked",
  );
});

test("Chromium offers each other screen, and every other browser offers a new window", () => {
  const screens = splitScreenOffers([
    {
      label: "",
      left: 0,
      top: 0,
      width: 5120,
      height: 1440,
      availLeft: 0,
      availTop: 0,
      availWidth: 5120,
      availHeight: 1400,
      isPrimary: true,
      isCurrent: true,
    },
    {
      label: "Dell U3223QE",
      left: 5120,
      top: 0,
      width: 2560,
      height: 1440,
      availLeft: 5120,
      availTop: 0,
      availWidth: 2560,
      availHeight: 1400,
      isPrimary: false,
      isCurrent: false,
    },
  ]);
  assert.equal(screens.length, 1);
  assert.equal(screens[0]!.label, "Open on Dell U3223QE");
  assert.equal(screens[0]!.left, 5120);
  assert.equal(screens[0]!.width, 2560);
  const unlabeled = splitScreenOffers([
    {
      label: "Built-in",
      left: 0,
      top: 0,
      width: 1920,
      height: 1080,
      availLeft: 0,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1040,
      isPrimary: true,
      isCurrent: true,
    },
    {
      label: "  ",
      left: -1920,
      top: 0,
      width: 1920,
      height: 1080,
      availLeft: -1920,
      availTop: 0,
      availWidth: 1920,
      availHeight: 1040,
      isPrimary: false,
      isCurrent: false,
    },
  ]);
  assert.equal(unlabeled[0]!.label, "Open on Screen 2");
  assert.equal(unlabeled[0]!.left, -1920);
  const hereOnly = splitPlaceChoices({ canAdd: true, screenApi: false, screens: null });
  assert.deepEqual(
    hereOnly.map((row) => row.label),
    ["Beside this page", "Open in new window"],
  );
  const asking = splitPlaceChoices({ canAdd: true, screenApi: true, screens: null });
  assert.deepEqual(
    asking.map((row) => row.label),
    ["Beside this page", "Open on another screen", "Open in new window"],
  );
  const placed = splitPlaceChoices({
    canAdd: false,
    screenApi: true,
    screens: screens.map((screen) => ({ id: screen.id, label: screen.label })),
  });
  assert.deepEqual(placed.map((row) => row.label), ["Open on Dell U3223QE", "Open in new window"]);
  const full = splitPlaceChoices({ canAdd: false, screenApi: false, screens: [] });
  assert.deepEqual(full.map((row) => row.label), ["Open in new window"]);
});

test("window placement is remembered per module and junk is dropped", () => {
  const first = rememberSplitWindowPlace(
    {},
    "job",
    { mode: "screen", label: "Dell U3223QE", left: 5120, top: 0, width: 2560, height: 1400, at: 10 },
  );
  assert.equal(first.job?.label, "Dell U3223QE");
  assert.equal(first.job?.mode, "screen");
  const next = rememberSplitWindowPlace(first, "estimate", {
    mode: "window",
    label: "",
    left: 12,
    top: 8,
    width: 1440,
    height: 900,
    at: 20,
  });
  const older = rememberSplitWindowPlace(next, "job", {
    mode: "window",
    label: "",
    left: 1,
    top: 1,
    width: 800,
    height: 600,
    at: 4,
  });
  assert.equal(older.job?.at, 10);
  assert.equal(older.job?.mode, "screen");
  assert.equal(older.estimate?.width, 1440);
  const merged = mergeSplitWindowPlaces(first, {
    job: { mode: "window", label: "", left: 30, top: 10, width: 1100, height: 800, at: 40 },
  });
  assert.equal(merged.job?.at, 40);
  assert.equal(merged.job?.left, 30);
  const known = new Set(["job", "estimate"]);
  const clean = assertSplitWindowPlaces(
    {
      job: next.job,
      estimate: next.estimate,
      nope: { mode: "window", label: "", left: 0, top: 0, width: 1100, height: 800, at: 1 },
      bad: { mode: "nope", width: 1 },
    },
    known,
  );
  assert.deepEqual(Object.keys(clean).sort(), ["estimate", "job"]);
  assert.equal(rememberSplitWindowPlace(first, "not a module!", next.job!).job?.mode, "screen");
});

const SLOTS3 = ["main", "excel", "time"];
const SLOTS4 = ["main", "windows", "excel", "time"];

test("exchangeSplitSlots swaps any two of three panes and keeps identity", () => {
  assert.deepEqual(exchangeSplitSlots(SLOTS3, [], 1, 2)?.items, ["main", "time", "excel"]);
  assert.deepEqual(exchangeSplitSlots(SLOTS3, [], 2, 0)?.items, ["time", "excel", "main"]);
  assert.deepEqual(exchangeSplitSlots(SLOTS3, [], 0, 1)?.items, ["excel", "main", "time"]);
  assert.deepEqual(SLOTS3, ["main", "excel", "time"], "input is not mutated");
});

test("exchangeSplitSlots with four panes only moves the two named slots", () => {
  assert.deepEqual(exchangeSplitSlots(SLOTS4, [], 1, 3)?.items, ["main", "time", "excel", "windows"]);
  assert.deepEqual(exchangeSplitSlots(SLOTS4, [], 3, 0)?.items, ["time", "windows", "excel", "main"]);
  assert.deepEqual(exchangeSplitSlots(SLOTS4, [], 2, 1)?.items, ["main", "excel", "windows", "time"]);
});

test("a pinned slot cannot be dragged and a drop onto it is refused", () => {
  const pins = [false, true, false, false];
  assert.equal(exchangeSplitSlots(SLOTS4, pins, 1, 2), null, "dragging a pinned pane");
  assert.equal(exchangeSplitSlots(SLOTS4, pins, 3, 1), null, "dropping onto a pinned pane");
  assert.deepEqual(exchangeSplitSlots(SLOTS4, pins, 2, 3)?.items, ["main", "windows", "time", "excel"]);
  assert.equal(exchangeSplitSlots(SLOTS3, [true, false, false], 2, 0), null, "a pinned main page stays");
});

test("exchangeSplitSlots moves each pin with its pane and rejects bad input", () => {
  const moved = exchangeSplitSlots(SLOTS4, [false, false, false, false], 1, 3);
  assert.deepEqual(moved?.pins, [false, false, false, false]);
  assert.equal(exchangeSplitSlots(SLOTS3, [], 1, 1), null);
  assert.equal(exchangeSplitSlots(SLOTS3, [], -1, 1), null);
  assert.equal(exchangeSplitSlots(SLOTS3, [], 0, 3), null);
  assert.equal(exchangeSplitSlots(SLOTS3, [], 0.5, 1), null);
});

test("splitStepTarget skips pinned slots and stops at the edges", () => {
  assert.equal(splitStepTarget([], 3, 1, -1), 0);
  assert.equal(splitStepTarget([], 3, 1, 1), 2);
  assert.equal(splitStepTarget([], 3, 0, -1), null);
  assert.equal(splitStepTarget([], 3, 2, 1), null);
  assert.equal(splitStepTarget([false, true, false, false], 4, 2, -1), 0, "steps over a pinned pane");
  assert.equal(splitStepTarget([false, false, true, true], 4, 1, 1), null, "only pinned slots that way");
  assert.equal(splitStepTarget([false, true, false], 3, 1, 1), null, "a pinned slot never moves");
});

test("split pins persist with the memory and fit the pane count", () => {
  const raw = serializePageSplitMemory({
    on: true,
    percent: 40,
    path: "/time",
    paths: ["/time", "/jobs"],
    widths: [40, 30, 30],
    pins: [false, true, false],
  });
  assert.deepEqual(parsePageSplitLayout(raw).pins, [false, true, false]);
  assert.deepEqual(readSplitPins(raw, 4), [false, true, false, false]);
  assert.deepEqual(readSplitPins(raw, 2), [false, true]);
  assert.deepEqual(readSplitPins("not json", 3), [false, false, false]);
  assert.deepEqual(readSplitPins(null, 2), [false, false]);
  assert.deepEqual(parsePageSplitLayout(JSON.stringify({ on: true, percent: 50, path: "/time" })).pins, [false, false]);
  assert.deepEqual(fitSplitPins([true], 3), [true, false, false]);
});

test("splitSlotAtX finds the slot under the pointer", () => {
  const boxes = [
    { left: 0, width: 500 },
    { left: 512, width: 500 },
    { left: 1024, width: 500 },
  ];
  assert.equal(splitSlotAtX(boxes, 10), 0);
  assert.equal(splitSlotAtX(boxes, 700), 1);
  assert.equal(splitSlotAtX(boxes, 1523), 2);
  assert.equal(splitSlotAtX(boxes, 506), null, "the divider gap belongs to no slot");
  assert.equal(splitSlotAtX(boxes, 2000), null);
});

test("the split UI reorders extra panes without rebuilding their frames", () => {
  const ui = readFileSync(join(root, "src/components/page-split.tsx"), "utf8");
  const move = ui.slice(ui.indexOf("const moveSlots = useCallback"), ui.indexOf("const stepSlot = useCallback"));
  assert.match(move, /extraIds\[a\] = extraIds\[b\]/);
  assert.doesNotMatch(move, /createFrame|destroyFrame|\.src =/);
});

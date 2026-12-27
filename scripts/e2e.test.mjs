import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROJECTS, assertLocalBase } from "./e2e-nav.mjs";

test("e2e stays on a local server and never a Vercel preview", () => {
  assert.equal(assertLocalBase("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
  assert.equal(assertLocalBase("http://localhost:8080/desk"), "http://localhost:8080");
  assert.throws(() => assertLocalBase("https://crok.vercel.app"), /Vercel/);
  assert.throws(() => assertLocalBase("https://preview-crok.vercel.sh"), /Vercel/);
  assert.throws(() => assertLocalBase("https://example.com"), /localhost/);
});

test("desktop and mobile projects, and the runner seeds the sample company", () => {
  assert.deepEqual(
    PROJECTS.map((p) => p.name),
    ["desktop", "mobile"],
  );
  assert.equal(PROJECTS.find((p) => p.name === "mobile").viewport.width, 360);
  const runner = readFileSync(new URL("./e2e.mjs", import.meta.url), "utf8");
  assert.match(runner, /seed-sample\.mjs/);
  assert.match(runner, /127\.0\.0\.1:8080/);
  assert.doesNotMatch(runner, /vercel\.app/);
  assert.doesNotMatch(runner, /VERCEL_URL/);
  const spec = readFileSync(new URL("./e2e-nav.mjs", import.meta.url), "utf8");
  assert.match(spec, /tool-strip/);
  assert.match(spec, /nav-page-me-files/);
  assert.doesNotMatch(spec, /baseURL:\s*["']https?:\/\/[^"']*vercel/);
  assert.match(spec, /checkNoReloadAndNewEstimate/);
  assert.match(spec, /10_000/);
  assert.match(spec, /print_logo_id/);
  assert.match(spec, /checkNarrowLayout/);
  assert.match(spec, /\[360, 390, 412\]/);
  assert.match(spec, /mobile-brand/);
  assert.match(spec, /need 24/);
  assert.match(spec, /checkKettleClear\(page, base, 1280\)/);
  assert.match(spec, /checkKettleClear\(page, base, 390\)/);
  assert.match(spec, /crok-kettle/);
  assert.match(spec, /nav-mod-me/);
  assert.match(spec, /checkTapTargets/);
  assert.match(spec, /checkPhoneTaps/);
  assert.match(spec, /elementFromPoint/);
  assert.match(spec, /touchscreen\.tap/);
  assert.match(spec, /Save time/);
  assert.match(spec, /Reject and send back/);
  assert.match(spec, /\[390, 412\]/);
  assert.match(spec, /assertKettleStaysPut/);
  assert.match(spec, /scrollHeight/);
  assert.match(spec, /#tm-note/);
  assert.match(spec, /#exp-job/);
  assert.match(spec, /Needs a real punch/);
  assert.match(spec, /keyboard\.type/);
  assert.match(spec, /\/print-options/);
  assert.match(spec, /Open that page/);
  assert.match(spec, /Edit T&C/);
  assert.match(spec, /sign-in ticket unavailable/);
  assert.match(spec, /checkRailPin/);
  assert.match(spec, /checkFlyout/);
  assert.match(spec, /checkFlyoutTouch/);
  assert.match(spec, /checkUnpinnedFlyoutShift/);
  assert.match(spec, /checkFlyoutTablet/);
  assert.match(spec, /zero layout shift/);
  assert.match(spec, /1180/);
  assert.match(spec, /\(pointer: coarse\)/);
  assert.match(spec, /phone flyout covers the arrow/);
  assert.match(spec, /history\.back\(\)/);
  assert.match(spec, /phone drawer is missing modules the desktop sidebar shows/);
  assert.match(spec, /nav-flyout-estimate/);
  assert.match(spec, /nav-chevron-estimate/);
  assert.match(spec, /checkMenuPinOnPhone/);
  assert.match(spec, /\[1280, 1400\]/);
  assert.match(spec, /Pin menu open/);
  assert.match(spec, /Unpin menu/);
  assert.match(spec, /crok\.nav-menu-pin\.v1/);
  assert.match(spec, /\[360, 390, 412\]/);
});

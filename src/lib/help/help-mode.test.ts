import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_HELP_MODE,
  GLOBAL_HELP_MODULE,
  helpModuleFor,
  helpModuleId,
  isHelpMode,
  levelToMode,
  modeToLevel,
  resolveHelpMode,
  HELP_MODES,
  HELP_MODULES,
} from "./help-mode.ts";
import { SCREENS } from "../screens.ts";

test("old 0-10 levels map to the four modes (10 meant the most help)", () => {
  assert.equal(levelToMode(0), "off");
  for (const n of [1, 2, 3]) assert.equal(levelToMode(n), "expert", `level ${n}`);
  for (const n of [4, 5, 6, 7]) assert.equal(levelToMode(n), "novice", `level ${n}`);
  for (const n of [8, 9, 10]) assert.equal(levelToMode(n), "noob", `level ${n}`);
});

test("unset or junk levels start on Noob", () => {
  assert.equal(levelToMode(null), "noob");
  assert.equal(levelToMode(undefined), "noob");
  assert.equal(levelToMode(Number.NaN), "noob");
  assert.equal(DEFAULT_HELP_MODE, "noob");
});

test("modes round-trip through the legacy level column", () => {
  for (const m of HELP_MODES) assert.equal(levelToMode(modeToLevel(m)), m);
});

test("isHelpMode guards strings", () => {
  assert.ok(isHelpMode("novice"));
  assert.ok(!isHelpMode("verbose"));
  assert.ok(!isHelpMode(5));
});

test("help follows the module the screen belongs to (not always Estimate)", () => {
  assert.equal(helpModuleFor("/me"), "me");
  assert.equal(helpModuleFor("/field"), "job");
  assert.equal(helpModuleFor("/apps/spreadsheet"), "apps");
  assert.equal(helpModuleFor("/reports"), "report");
  assert.equal(helpModuleFor("/"), "home");
  assert.equal(helpModuleFor("/time"), "time");
  assert.equal(helpModuleFor("/new"), "estimate");
  assert.equal(helpModuleFor("/no-such-page"), "home");
});

test("legacy module keys fold into their new home", () => {
  assert.equal(helpModuleId("boss"), "crok");
  assert.equal(helpModuleId("diagnostics"), "estimate");
  assert.equal(helpModuleId("time"), "time");
});

test("a module choice beats the everywhere choice; nothing set means Noob", () => {
  assert.equal(resolveHelpMode({}, "time"), "noob");
  assert.equal(resolveHelpMode({ [GLOBAL_HELP_MODULE]: "expert" }, "time"), "expert");
  assert.equal(resolveHelpMode({ [GLOBAL_HELP_MODULE]: "expert", time: "novice" }, "time"), "novice");
  assert.equal(resolveHelpMode({ material: "off" }, "material"), "off");
  assert.equal(resolveHelpMode({ estimate: "off" }, "material"), "noob");
});

test("material and manufacture are live modules of their own, not folded into estimate", () => {
  assert.equal(helpModuleId("material"), "material");
  assert.equal(helpModuleId("manufacture"), "manufacture");
});

test("every module in the screen list has its own help-level row", () => {
  const rows = new Set(HELP_MODULES.map((m) => m.id));
  const missing = [...new Set(SCREENS.map((s) => s.module))].filter((m) => !rows.has(m));
  assert.deepEqual(missing, []);
});

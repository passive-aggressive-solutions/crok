import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { missingServerImports, specifiersIn } from "./server-output-resolve.mjs";

test("specifiers include static imports and skip dynamic expressions", () => {
  const specs = specifiersIn(`
    import { readFileSync } from "node:fs";
    import { __assign } from "tslib";
    export { join } from "node:path";
    import("./local.mjs");
    import(name);
  `);
  assert.deepEqual(specs.sort(), ["./local.mjs", "node:fs", "node:path", "tslib"]);
});

test("a stub tslib package fails the same way staging did", async () => {
  const root = mkdtempSync(join(tmpdir(), "crok-server-out-"));
  const libs = join(root, "_libs");
  const pkgDir = join(root, "node_modules", "tslib");
  mkdirSync(libs, { recursive: true });
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(libs, "dialog.mjs"), 'import { __assign } from "tslib";\nexport const n = __assign;\n');
  writeFileSync(join(pkgDir, "package.json"), '{"name":"tslib","version":"2.8.1"}\n');
  try {
    const missing = await missingServerImports(root);
    assert.equal(missing.length, 1);
    assert.equal(missing[0].file, "_libs/dialog.mjs");
    assert.equal(missing[0].specifier, "tslib");
    assert.match(missing[0].message, /Cannot find module 'tslib'/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a package entry that exists is accepted", async () => {
  const root = mkdtempSync(join(tmpdir(), "crok-server-out-ok-"));
  const libs = join(root, "_libs");
  const pkgDir = join(root, "node_modules", "tslib");
  mkdirSync(libs, { recursive: true });
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(libs, "dialog.mjs"), 'import { __assign } from "tslib";\nimport { readFileSync } from "node:fs";\n');
  writeFileSync(
    join(pkgDir, "package.json"),
    '{"name":"tslib","version":"2.8.1","type":"module","exports":{".":"./index.js"}}\n',
  );
  writeFileSync(join(pkgDir, "index.js"), "export function __assign() { return {}; }\n");
  try {
    assert.deepEqual(await missingServerImports(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing relative import fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "crok-server-out-rel-"));
  mkdirSync(join(root, "_chunks"), { recursive: true });
  writeFileSync(join(root, "_chunks", "app.mjs"), 'import "./gone.mjs";\n');
  try {
    const missing = await missingServerImports(root);
    assert.equal(missing.length, 1);
    assert.equal(missing[0].specifier, "./gone.mjs");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

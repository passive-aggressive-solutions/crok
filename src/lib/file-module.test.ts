import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileCaps } from "./file-module.ts";
import { PALETTES, contrastRatio } from "./theme.ts";

test("file levels match none, view, edit, and admin", () => {
  const none = fileCaps("none");
  assert.equal(none.browse, false);
  assert.equal(none.download, false);
  const view = fileCaps("view");
  assert.equal(view.browse, true);
  assert.equal(view.download, true);
  assert.equal(view.upload, false);
  assert.equal(view.rename, false);
  assert.equal(view.trash, false);
  assert.equal(view.purge, false);
  const edit = fileCaps("edit");
  assert.equal(edit.upload, true);
  assert.equal(edit.rename, true);
  assert.equal(edit.move, true);
  assert.equal(edit.checkout, true);
  assert.equal(edit.trash, true);
  assert.equal(edit.purge, false);
  assert.equal(edit.restore, false);
  assert.equal(edit.forceUnlock, false);
  assert.equal(edit.emptyTrash, false);
  const admin = fileCaps("admin");
  assert.equal(admin.purge, true);
  assert.equal(admin.restore, true);
  assert.equal(admin.forceUnlock, true);
  assert.equal(admin.folderSettings, true);
});

test("My Files stays on the shared adapter at admin for the signed-in person", () => {
  const text = readFileSync(new URL("./my-files-adapter.ts", import.meta.url), "utf8");
  assert.match(text, /id: "my-files"/);
  assert.match(text, /level: "admin"/);
  assert.match(text, /columns: \[\]/);
  assert.match(text, /list: cubbyIndex/);
  assert.match(text, /delete: op\(purgeMyFile\)/);
  const screen = readFileSync(new URL("../components/my-files.tsx", import.meta.url), "utf8");
  assert.match(screen, /myFilesModule/);
  assert.match(screen, /moduleId="my-files"/);
});

test("status chips use the tone as a fill and stay AA on every shop palette", () => {
  const ui = readFileSync(new URL("../components/file-browser.tsx", import.meta.url), "utf8");
  assert.match(ui, /bg-ok text-primary-fg/);
  assert.match(ui, /bg-assist text-primary-fg/);
  assert.match(ui, /bg-warn text-primary-fg/);
  assert.match(ui, /bg-danger text-primary-fg/);
  assert.match(ui, /border-l-assist/);
  assert.match(ui, /border-l-warn/);
  assert.match(ui, /border-l-danger/);
  for (const palette of Object.values(PALETTES)) {
    assert.ok(contrastRatio(palette.fg, palette.surface) >= 4.5);
    assert.ok(contrastRatio(palette.muted, palette.surface) >= 4.5);
    for (const tone of [palette.ok, palette.assist, palette.warn, palette.danger, palette.muted, palette.primary]) {
      assert.ok(contrastRatio(palette.primaryFg, tone) >= 4.5, tone);
    }
  }
});

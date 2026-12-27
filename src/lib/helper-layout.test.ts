import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");

test("the kettle speech bubble leaves the last list row clickable on a computer", () => {
  const css = readFileSync(join(root, "src", "styles.css"), "utf8");
  const helper = readFileSync(join(root, "src", "components", "crok-helper.tsx"), "utf8");
  assert.match(css, /--crok-helper-space/);
  assert.match(css, /main\.app-main-fill/);
  assert.match(css, /\.crok-corner > \.crok-pill \{[^}]*pointer-events:\s*none/);
  assert.match(css, /\.crok-pill \.crok-x \{[^}]*pointer-events:\s*auto/);
  assert.match(helper, /--crok-helper-space/);
  assert.match(helper, /ResizeObserver/);
  assert.match(helper, /crok-bubble-corner/);
  assert.match(helper, /ref=\{cornerRef\}/);
  assert.match(css, /crok-bubble-corner[\s\S]*nav-rail-offset/);
});

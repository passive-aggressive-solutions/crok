import assert from "node:assert/strict";
import test from "node:test";
import { applyReplacements, buildNorthline, deriveVariant, listFiles, rebase, readMap, readTextFiles, variantBase, LAB_DIR, IMAGE_FILE } from "./lab-sites.mjs";
import { join } from "node:path";

test("rebase prefixes root-absolute links only", () => {
  const base = variantBase("sample");
  assert.equal(base, "/lab/sites/sample/");
  assert.equal(rebase('<a href="/about/">x</a>', base), '<a href="/lab/sites/sample/about/">x</a>');
  assert.equal(rebase('<link href="/_astro/a.css"><form action="/x">', base), '<link href="/lab/sites/sample/_astro/a.css"><form action="/lab/sites/sample/x">');
  assert.equal(rebase('<a href="https://example.com/">x</a><a href="//cdn/x">y</a><a href="mailto:a@b.c">z</a>', base), '<a href="https://example.com/">x</a><a href="//cdn/x">y</a><a href="mailto:a@b.c">z</a>');
});

test("replacements run top to bottom as plain strings", () => {
  const map = { replacements: [{ find: "a.b", replace: "X" }, { find: "X", replace: "Y" }] };
  assert.equal(applyReplacements("a.b a-b", map), "Y a-b");
});

test("a rule that never matches fails loudly", () => {
  const map = { replacements: [{ find: "nothing like this", replace: "x" }] };
  assert.throws(() => deriveVariant({ "index.html": "hello" }, map), /never matched/);
});

test("the committed preview site is exactly what the map makes from the sample site", () => {
  const want = buildNorthline();
  const have = readTextFiles(join(LAB_DIR, "preview"));
  assert.deepEqual(Object.keys(have).sort(), Object.keys(want).sort());
  for (const k of Object.keys(want)) assert.equal(have[k], want[k], k);
});

test("the map is readable: every rule says what it is, and uses only Northline's public business details", () => {
  const map = readMap();
  assert.equal(map.variant, "preview");
  assert.deepEqual(map.rebase, { from: "/lab/sites/sample/", to: "/lab/sites/preview/" });
  for (const rule of map.replacements) {
    assert.ok(rule.why && rule.why.length > 3, JSON.stringify(rule.find.slice(0, 30)));
    assert.ok(rule.find.length > 0);
  }
  const text = JSON.stringify(map);
  assert.ok(!/wp-content|\.avif|\.webp|\.png|\.jpg/i.test(text), "no Northline image or logo files");
});

test("the sample site is text files only", () => {
  for (const name of listFiles(join(LAB_DIR, "sample"))) assert.match(name, /\.(html|css|svg)$/);
});

test("rebase leaves lab-switch links alone and rebases srcset entries", () => {
  const base = variantBase("concept");
  assert.equal(rebase('<a href="/lab/sites/preview/">c</a><a href="/">v2</a>', base), '<a href="/lab/sites/preview/">c</a><a href="/lab/sites/concept/">v2</a>');
  assert.equal(rebase('<img src="/img/a-1280.webp" srcset="/img/a-720.webp 720w, /img/a-1280.webp 1280w">', base), '<img src="/lab/sites/concept/img/a-1280.webp" srcset="/lab/sites/concept/img/a-720.webp 720w, /lab/sites/concept/img/a-1280.webp 1280w">');
});

test("the v2 concept site is text files plus base64 photos under img/ and favicon files under icons/ only", () => {
  for (const name of listFiles(join(LAB_DIR, "concept"))) {
    if (name.endsWith(".b64")) {
      assert.ok((name.startsWith("img/") || name.startsWith("icons/")) && IMAGE_FILE.test(name.slice(0, -4)), name);
    } else {
      assert.match(name, /\.(html|css|svg)$/);
    }
  }
});

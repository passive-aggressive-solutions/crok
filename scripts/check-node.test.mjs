import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { nodeCheck, nodeIsOlder, parseNodeVersion } from "./check-node.mjs";

const root = join(import.meta.dirname, "..");

test("22.14 is the oldest Node this package build accepts", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.engines.node, ">=22.14.0");
  assert.equal(nodeIsOlder(parseNodeVersion("v22.14.0"), [22, 14, 0]), false);
  assert.equal(nodeIsOlder(parseNodeVersion("v22.13.9"), [22, 14, 0]), true);
  assert.equal(nodeIsOlder(parseNodeVersion("22.22.0"), [22, 14, 0]), false);
  const tooOld = nodeCheck("v22.13.0", pkg.engines.node);
  assert.equal(tooOld.ok, false);
  assert.match(tooOld.message, /v22\.13\.0/);
  assert.match(tooOld.message, /22\.14\.0/);
  assert.equal(nodeCheck("v22.14.0", pkg.engines.node).ok, true);
});

test("the build refuses an older Node before Vite starts", () => {
  const build = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts.build;
  assert.match(build, /^node scripts\/check-node\.mjs && /);
  const deb = readFileSync(join(root, "packaging/build-deb.sh"), "utf8");
  const checkAt = deb.indexOf('node "$repo/scripts/check-node.mjs"');
  const viteAt = deb.indexOf("node scripts/with-app-env.mjs vite build");
  assert.ok(checkAt > 0 && viteAt > checkAt);
  const wrapper = readFileSync(join(root, "scripts/with-app-env.mjs"), "utf8");
  assert.match(wrapper, /check-node\.mjs/);
  assert.match(wrapper, /includes\("build"\)/);
  const resolver = readFileSync(join(root, "scripts/server-output-resolve.mjs"), "utf8");
  assert.doesNotMatch(resolver, /import\s*\{[^}]*registerHooks/);
  assert.match(resolver, /createRequire/);
  const vite = readFileSync(join(root, "vite.config.ts"), "utf8");
  assert.doesNotMatch(vite, /import\(["'].*server-output-resolve\.mjs["']\)/);
  assert.match(vite, /server-output-resolve\.mjs/);
});

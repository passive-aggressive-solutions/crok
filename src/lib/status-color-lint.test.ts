import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const SRC = new URL("../", import.meta.url).pathname;

/** Tailwind palette steps that encode status as red, green, amber, or brown. */
const TAILWIND = /\b(?:text|bg|border|fill|stroke|ring|from|to|via)-(?:red|green|emerald|amber|lime|rose|yellow|orange|stone|brown)-\d{2,3}\b/;

/** Status hexes that used to be painted directly. They belong on the theme tokens. */
const STATUS_HEX = /#(?:7d9b84|c17a72|c4b08a|b42318|067647|8a6230|3a2a14|d4c09a|e07a72)\b/i;

const ALLOW_HEX = new Set([
  "lib/theme.ts",
  "lib/theme-cvd.ts",
  "lib/pipeline-core.ts",
  "lib/labor-core.ts",
  "styles.css",
]);

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "ai-map") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.(tsx|ts|css)$/.test(name)) out.push(path);
  }
  return out;
}

test("status colors go through tokens", () => {
  const hits: string[] = [];
  for (const path of files(SRC)) {
    const rel = path.slice(SRC.length).replaceAll("\\", "/");
    if (rel.endsWith(".test.ts") || rel.endsWith(".test.tsx")) continue;
    const text = readFileSync(path, "utf8");
    if (TAILWIND.test(text)) hits.push(`${rel} uses a raw Tailwind status color`);
    if (!ALLOW_HEX.has(rel) && STATUS_HEX.test(text)) hits.push(`${rel} uses a raw status hex`);
  }
  assert.deepEqual(hits, []);
});

test("appearance keeps the switch, the safe tile, and the swatches", () => {
  const settings = readFileSync(new URL("../routes/me.settings.tsx", import.meta.url), "utf8");
  assert.match(settings, /data-testid="color-blind-toggle"/);
  assert.match(settings, /data-testid=\{`palette-\$\{id\}`\}/);
  assert.match(settings, /data-testid="cvd-swatches"/);
  assert.match(settings, /Restore Graphite \(#1\)/);
  const browser = readFileSync(new URL("../components/file-browser.tsx", import.meta.url), "utf8");
  assert.match(browser, /data-rail=/);
  const root = readFileSync(new URL("../components/theme-root.tsx", import.meta.url), "utf8");
  assert.match(root, /colorBlind/);
});

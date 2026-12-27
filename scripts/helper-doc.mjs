#!/usr/bin/env node
/**
 * Writes docs/crok-helper.md from the help content, or checks it with --check.
 *   node --experimental-strip-types scripts/helper-doc.mjs
 *   node --experimental-strip-types scripts/helper-doc.mjs --check
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { helperDocText } from "../src/lib/help/helper-doc-source.ts";
import { HELPER_DOC_PATH } from "../src/lib/help/helper-doc.ts";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const target = join(root, HELPER_DOC_PATH);
const text = helperDocText(root);
if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {
    /* missing */
  }
  if (current !== text) {
    console.error(`${HELPER_DOC_PATH} is out of date. Run: node --experimental-strip-types scripts/helper-doc.mjs`);
    process.exit(1);
  }
  console.log(`${HELPER_DOC_PATH} is up to date.`);
} else {
  writeFileSync(target, text);
  console.log(`wrote ${HELPER_DOC_PATH} (${text.length} bytes)`);
}

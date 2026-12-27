/**
 * Re-download the pinned mcp-builder doc snapshots.
 * Review the diff before you commit it. This script does not commit,
 * and the coder runner does not run it.
 *
 *   node --experimental-strip-types scripts/refresh-coder-skill-docs.mjs
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { skillHoles } from "../src/lib/coder-skills-scan.ts";

const root = join(import.meta.dirname, "..");
const skillRoot = join(root, "ops/coder/skills/mcp-builder");
const pins = JSON.parse(readFileSync(join(skillRoot, "docs/pins.json"), "utf8"));
const dir = mkdtempSync(join(tmpdir(), "crok-skill-docs-"));
const holes = [];

try {
  for (const row of pins.files) {
    const dest = join(dir, row.dest);
    mkdirSync(dirname(dest), { recursive: true });
    execFileSync("curl", ["-fsSL", "-o", dest, row.url], { stdio: "inherit" });
    const text = readFileSync(dest, "utf8");
    holes.push(...skillHoles(row.dest, text));
  }
} finally {
  if (holes.length) rmSync(dir, { recursive: true, force: true });
}

if (holes.length) {
  console.error("Refusing to replace the snapshots. A download still names a hosted model or a fetch:");
  for (const hole of holes.slice(0, 40)) console.error(`${hole.file}:${hole.line} ${hole.kind}`);
  process.exit(1);
}

for (const row of pins.files) {
  const from = join(dir, row.dest);
  const dest = join(skillRoot, row.dest.replace(/^docs\//, "docs/"));
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, readFileSync(from));
}
rmSync(dir, { recursive: true, force: true });
console.log(`Refreshed ${pins.files.length} snapshots. Review the diff. This script did not commit.`);

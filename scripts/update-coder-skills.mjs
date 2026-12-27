/**
 * Re-pin the vendored Anthropic skills to one upstream commit.
 * Review the diff before you commit it. This script does not commit,
 * and nothing in CROK runs it on a timer.
 *
 *   node --experimental-strip-types scripts/update-coder-skills.mjs --commit <40-hex>
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, cpSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODER_SKILLS, ANTHROPIC_SKILLS_COMMIT } from "../src/lib/coder-skills.ts";
import { blockedSkillSlug, licenseAllowsVendor } from "../src/lib/coder-desk-core.ts";

const root = join(import.meta.dirname, "..");
const arg = process.argv.indexOf("--commit");
const commit = arg >= 0 ? process.argv[arg + 1] || "" : "";

if (!/^[0-9a-f]{40}$/.test(commit)) {
  console.error("Pass --commit and the full upstream commit.");
  process.exit(1);
}
if (commit === ANTHROPIC_SKILLS_COMMIT) {
  console.error("That commit is already the pin.");
  process.exit(1);
}

const upstream = CODER_SKILLS.filter((skill) => skill.upstreamPath && !skill.adapted);
const adapted = CODER_SKILLS.filter((skill) => skill.adapted).map((skill) => skill.slug);
if (!upstream.length) {
  console.error("No upstream skills are pinned.");
  process.exit(1);
}
for (const skill of upstream) {
  if (blockedSkillSlug(skill.slug)) {
    console.error(`Refusing ${skill.slug}.`);
    process.exit(1);
  }
}

const dir = mkdtempSync(join(tmpdir(), "crok-skills-"));
try {
  execFileSync("curl", ["-fsSL", "-o", join(dir, "src.tar.gz"), `https://codeload.github.com/anthropics/skills/tar.gz/${commit}`], {
    stdio: "inherit",
  });
  execFileSync("tar", ["-xzf", join(dir, "src.tar.gz"), "-C", dir], { stdio: "inherit" });
  const unpacked = join(dir, `skills-${commit}`);
  for (const skill of upstream) {
    const from = join(unpacked, skill.upstreamPath);
    const licensePath = join(from, "LICENSE.txt");
    if (!existsSync(join(from, "SKILL.md")) || !existsSync(licensePath)) {
      console.error(`${skill.slug} has no SKILL.md or LICENSE.txt at that commit.`);
      process.exit(1);
    }
    const license = readFileSync(licensePath, "utf8");
    if (!licenseAllowsVendor(license)) {
      console.error(`${skill.slug} is not Apache-2.0 or MIT. Left the pin unchanged.`);
      process.exit(1);
    }
    const dest = join(root, skill.path);
    rmSync(dest, { recursive: true, force: true });
    cpSync(from, dest, { recursive: true });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const catalog = join(root, "src/lib/coder-skills.ts");
const source = readFileSync(catalog, "utf8");
const next = source.replace(
  /export const ANTHROPIC_SKILLS_COMMIT = "[0-9a-f]{40}"/,
  `export const ANTHROPIC_SKILLS_COMMIT = "${commit}"`,
);
if (next === source) {
  console.error("Could not find the pin in src/lib/coder-skills.ts.");
  process.exit(1);
}
writeFileSync(catalog, next);
console.log(`Pinned ${upstream.map((skill) => skill.slug).join(", ")} to ${commit}.`);
if (adapted.length) console.log(`Left local adaptations in place: ${adapted.join(", ")}.`);
console.log("Doc snapshots are refreshed only by scripts/refresh-coder-skill-docs.mjs.");
console.log("Review the diff. This script did not commit.");

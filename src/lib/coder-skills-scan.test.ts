import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { CODER_SKILLS } from "./coder-skills.ts";
import { skillHoles } from "./coder-skills-scan.ts";

const root = join(import.meta.dirname, "..", "..");

function filesIn(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) filesIn(path, out);
    else out.push(path);
  }
  return out;
}

describe("vendored skills stay on the machine", () => {
  it("flags a hosted-model call and a web fetch", () => {
    const sample = [
      "Run claude -p on the prompt.",
      "Use WebFetch to load https://example.com/skill.md",
      "curl https://example.com/doc",
    ].join("\n");
    const holes = skillHoles("sample/SKILL.md", sample);
    assert.ok(holes.some((hole) => hole.kind === "hosted model"));
    assert.ok(holes.some((hole) => hole.kind === "web fetch"));
    assert.ok(holes.some((hole) => hole.kind === "curl"));
  });

  it("does not flag the upstream license grant", () => {
    assert.deepEqual(skillHoles("LICENSE.txt", "Copyright 2026 Anthropic, PBC.\nhttp://www.apache.org/licenses/"), []);
  });

  it("the folders in this repo have no hosted-model call and no fetch instruction", () => {
    const holes = [];
    for (const skill of CODER_SKILLS) {
      for (const path of filesIn(join(root, skill.path))) {
        const rel = path.slice(root.length + 1);
        holes.push(...skillHoles(rel, readFileSync(path, "utf8")));
      }
    }
    assert.deepEqual(holes, []);
  });
});

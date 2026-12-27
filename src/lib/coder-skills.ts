/**
 * Curated skills the Developer tab can hand to OpenCode.
 * The folders live in ops/coder/skills. The update script re-pins the
 * Anthropic commit. It does not run on its own.
 */

export const ANTHROPIC_SKILLS_COMMIT = "ca45fc496a3436251f191354091d557da31c15b5";
/** Skills we edited after vendoring. The update script does not overwrite them. */
export const ADAPTED_SKILLS_COMMIT = "ca45fc496a3436251f191354091d557da31c15b5";
const ANTHROPIC_SKILLS_VERSION = ANTHROPIC_SKILLS_COMMIT.slice(0, 8);
const ADAPTED_SKILLS_VERSION = ADAPTED_SKILLS_COMMIT.slice(0, 8);

export type CoderSkillMeta = {
  slug: string;
  name: string;
  description: string;
  source: string;
  /** Upstream commit. Empty when the skill was written in this repository. */
  commit: string;
  license: string;
  version: string;
  /** Directory under the repository root. */
  path: string;
  /** Upstream path inside the source repository. Empty for a CROK skill. */
  upstreamPath: string;
  /** Local edits on top of the upstream folder. The pin script leaves these in place. */
  adapted?: boolean;
};

export const CODER_SKILLS: readonly CoderSkillMeta[] = [
  {
    slug: "frontend-design",
    name: "frontend-design",
    description:
      "Guidance for distinctive, intentional visual design when building new UI or reshaping an existing one. Helps with aesthetic direction, typography, and making choices that don't read as templated defaults.",
    source: "https://github.com/anthropics/skills",
    commit: ANTHROPIC_SKILLS_COMMIT,
    license: "Apache-2.0",
    version: ANTHROPIC_SKILLS_VERSION,
    path: "ops/coder/skills/frontend-design",
    upstreamPath: "skills/frontend-design",
  },
  {
    slug: "webapp-testing",
    name: "webapp-testing",
    description:
      "Toolkit for interacting with and testing local web applications using Playwright. Supports verifying frontend functionality, debugging UI behavior, capturing browser screenshots, and viewing browser logs.",
    source: "https://github.com/anthropics/skills",
    commit: ANTHROPIC_SKILLS_COMMIT,
    license: "Apache-2.0",
    version: ANTHROPIC_SKILLS_VERSION,
    path: "ops/coder/skills/webapp-testing",
    upstreamPath: "skills/webapp-testing",
  },
  {
    slug: "skill-creator",
    name: "skill-creator",
    description:
      "Create new skills, modify and improve existing skills, and measure skill performance. Use when users want to create a skill from scratch, edit, or optimize an existing skill, run evals to test a skill, benchmark skill performance with variance analysis, or optimize a skill's description for better triggering accuracy.",
    source: "https://github.com/anthropics/skills",
    commit: ADAPTED_SKILLS_COMMIT,
    license: "Apache-2.0",
    version: ADAPTED_SKILLS_VERSION,
    path: "ops/coder/skills/skill-creator",
    upstreamPath: "skills/skill-creator",
    adapted: true,
  },
  {
    slug: "mcp-builder",
    name: "mcp-builder",
    description:
      "Guide for creating high-quality MCP (Model Context Protocol) servers that enable LLMs to interact with external services through well-designed tools. Use when building MCP servers to integrate external APIs or services, whether in Python (FastMCP) or Node/TypeScript (MCP SDK).",
    source: "https://github.com/anthropics/skills",
    commit: ADAPTED_SKILLS_COMMIT,
    license: "Apache-2.0",
    version: ADAPTED_SKILLS_VERSION,
    path: "ops/coder/skills/mcp-builder",
    upstreamPath: "skills/mcp-builder",
    adapted: true,
  },
  {
    slug: "crok-review",
    name: "crok-review",
    description:
      "Review local CROK changes before a pull request. Read-only unless the task also asks for a fix. Does not merge, push, or deploy.",
    source: "CROK",
    commit: "",
    license: "CROK original",
    version: "1",
    path: "ops/coder/skills/crok-review",
    upstreamPath: "",
  },
  {
    slug: "crok-change",
    name: "crok-change",
    description:
      "Make a local CROK change and commit it. Find the files first, keep generated files out of the commit, and run typecheck and the relevant tests. Does not push, merge, or deploy.",
    source: "CROK",
    commit: "",
    license: "CROK original",
    version: "1",
    path: "ops/coder/skills/crok-change",
    upstreamPath: "",
  },
];

export function skillBySlug(slug: string): CoderSkillMeta | undefined {
  return CODER_SKILLS.find((skill) => skill.slug === slug);
}

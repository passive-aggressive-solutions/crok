/**
 * Risk level and rollback plan for pull requests the local coder runner opens.
 * Pure: no database, no process.env, no network. scripts/coder-runner.mjs writes
 * coderRiskSection() at the top of every pull request body, and scripts/coder-pr-check.mjs
 * (a CI step) fails a coder pull request whose body has no risk level or no rollback plan.
 */

export const CODER_RISK_LEVELS = ["LOW", "MEDIUM", "HIGH"] as const;
export type CoderRiskLevel = (typeof CODER_RISK_LEVELS)[number];

/** Branches the runner pushes. Only these pull requests must carry the section. */
export const CODER_BRANCH_RE = /^coder\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}$/;

export function isCoderBranch(ref: unknown): boolean {
  return typeof ref === "string" && CODER_BRANCH_RE.test(ref.trim()) && !ref.includes("..");
}

/** Schema, sign-in, packaging, CI, dependencies, infrastructure, and server routes. */
const HIGH: { test: (p: string) => boolean; why: string }[] = [
  { test: (p) => p.startsWith("migrations/") || p.endsWith(".sql"), why: "database migration" },
  { test: (p) => p.startsWith("src/lib/auth/") || p.startsWith("server/middleware/"), why: "sign-in or request middleware" },
  { test: (p) => p.startsWith("packaging/"), why: "installer or package" },
  { test: (p) => p.startsWith(".github/") || p.startsWith(".forgejo/"), why: "CI or deploy workflow" },
  { test: (p) => p === "package.json" || p === "package-lock.json", why: "dependencies" },
  { test: (p) => p.startsWith("infra/") || p.startsWith("ops/"), why: "infrastructure" },
  { test: (p) => p === "opencode.json" || p === "AGENTS.md" || /(^|\/)\.env/.test(p), why: "coder or environment configuration" },
  { test: (p) => p.startsWith("src/routes/api/"), why: "server API route" },
  { test: (p) => /^scripts\/(migrate|deploy-|backup|restore)/.test(p), why: "migration, deploy, backup or restore script" },
];

function isTest(p: string): boolean {
  return /\.test\.(ts|tsx|mjs|js)$/.test(p);
}

/** Server-side logic that is not one of the HIGH areas. */
function isMedium(p: string): boolean {
  if (isTest(p)) return false;
  return (
    p.startsWith("src/lib/") ||
    p.startsWith("server/") ||
    p.startsWith("src/worker/") ||
    p.startsWith("scripts/") ||
    p.startsWith("src/routes/")
  );
}

/**
 * HIGH when any path is in a HIGH area, MEDIUM when any path is server logic,
 * else LOW (screens, styles, docs, tests, static files). An empty list is LOW.
 */
export function classifyCoderRisk(paths: readonly string[]): { level: CoderRiskLevel; reasons: string[] } {
  const clean = paths.map((p) => String(p ?? "").trim().replace(/^\.\//, "")).filter(Boolean);
  const high = new Set<string>();
  for (const p of clean) {
    for (const rule of HIGH) if (rule.test(p)) high.add(rule.why);
  }
  if (high.size) return { level: "HIGH", reasons: [...high].sort() };
  if (clean.some(isMedium)) return { level: "MEDIUM", reasons: ["server logic"] };
  return { level: "LOW", reasons: [clean.length ? "screens, docs or tests only" : "no files"] };
}

/** The rollback plan for each level. Every line is an action someone can take. */
export function coderRollbackPlan(level: CoderRiskLevel): string[] {
  const lines = [
    "- Before merge: close this pull request. Nothing reached main.",
    "- After merge: revert the squash commit on main in a new pull request (git revert <merge sha>).",
    "- After deploy: run crok update rollback --yes on that server, which reinstalls the previous package kept in /var/lib/crok/releases.",
  ];
  if (level === "HIGH") {
    lines.push("- If a migration ran: restore the pre-deploy database dump that crok update wrote before it migrated.");
  }
  return lines;
}

/**
 * The block written at the top of the pull request body, so the body's length cap never cuts it.
 * Format checked by checkCoderPrBody: a "Risk: LEVEL" line and a "Rollback:" line followed by steps.
 * With `extra`, a "Model: <model>" line (when the model is non-empty) and a "Lab GPU: on|off" line
 * (when the boolean is given) sit directly below the "Risk:" line. A one-argument call keeps the
 * old block exactly.
 */
export function coderRiskSection(paths: readonly string[], extra?: { model?: string; labGpu?: boolean }): string {
  const { level, reasons } = classifyCoderRisk(paths);
  const lines = [`Risk: ${level}`];
  const model = typeof extra?.model === "string" ? extra.model.trim() : "";
  if (model) lines.push(`Model: ${model}`);
  if (typeof extra?.labGpu === "boolean") lines.push(`Lab GPU: ${extra.labGpu ? "on" : "off"}`);
  lines.push(`Risk reasons: ${reasons.join(", ")}.`, "", "Rollback:", ...coderRollbackPlan(level));
  return lines.join("\n");
}

export type CoderBodyCheck = { ok: boolean; level: CoderRiskLevel | null; missing: ("risk" | "rollback")[] };

/** A body passes with one "Risk: LOW|MEDIUM|HIGH" line and a "Rollback:" line followed by at least one step. */
export function checkCoderPrBody(body: unknown): CoderBodyCheck {
  const text = typeof body === "string" ? body.replace(/\r\n/g, "\n") : "";
  const risk = /^\s*Risk:\s*(LOW|MEDIUM|HIGH)\s*$/m.exec(text);
  const level = (risk?.[1] as CoderRiskLevel | undefined) ?? null;
  const at = text.search(/^\s*Rollback:\s*$/m);
  let rollback = false;
  if (at >= 0) {
    const after = text.slice(at).split("\n").slice(1);
    rollback = after.some((line) => /^\s*-\s+\S/.test(line));
  }
  const missing: ("risk" | "rollback")[] = [];
  if (!level) missing.push("risk");
  if (!rollback) missing.push("rollback");
  return { ok: missing.length === 0, level, missing };
}

/**
 * Coder autonomy: how far the local coder may carry a change on its own, per company.
 * Pure rules: no database, no process.env, no network.
 *
 * Levels (never past staging, at any level):
 *   0 suggest only: the runner keeps the change on its own checkout and writes the diff to the job log. No push, no pull request.
 *   1 pull request: the runner pushes the job branch and opens a pull request. This is how the coder has always worked.
 *   2 pull request and staging request: as 1, and the pull request and job summary ask for a staging deploy.
 *     A person still approves and runs every deploy. Production is never requested or run by the coder.
 *
 * The level a job runs at is the lower of the company level and the ceiling of the person who queued it,
 * so a setting never lets someone do more than their role already allows.
 *
 * Owner approval categories: when a job touches a flagged category, the runner marks the pull request as
 * needing the owner approval from Diagnostics > Deploys > Approvals (status crok/owner-approval stays pending
 * until the owner approves that exact head commit).
 */

export const AUTONOMY_LEVELS = [0, 1, 2] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

/** Level 1 keeps the behavior the coder had before levels existed. */
export const DEFAULT_AUTONOMY_LEVEL: AutonomyLevel = 1;

/** The install-wide row. A company without its own row uses this one. */
export const INSTALL_DEFAULT_KEY = "*";

export const AUTONOMY_LABELS: Record<AutonomyLevel, string> = {
  0: "Suggest only",
  1: "Open a pull request",
  2: "Pull request and staging request",
};

export const AUTONOMY_HINTS: Record<AutonomyLevel, string> = {
  0: "The coder writes the change and shows the diff. Nothing is pushed.",
  1: "The coder pushes a branch and opens a pull request. Nothing merges by itself.",
  2: "Also asks for a staging deploy. A person still approves and runs it. Never production.",
};

export const OWNER_CATEGORIES = ["schema", "auth", "packaging", "ui"] as const;
export type OwnerCategory = (typeof OWNER_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<OwnerCategory, string> = {
  schema: "Schema and migrations",
  auth: "Sign-in and security",
  packaging: "Packaging, CI and deploy",
  ui: "Screens and cosmetics",
};

const CATEGORY_RULES: Record<OwnerCategory, (p: string) => boolean> = {
  schema: (p) => p.startsWith("migrations/") || p.endsWith(".sql") || /^scripts\/(migrate|schema)/.test(p),
  auth: (p) =>
    p.startsWith("src/lib/auth/") ||
    p.startsWith("server/middleware/") ||
    p.startsWith("src/routes/api/auth") ||
    p === "SECURITY.md" ||
    p.startsWith("ops/coder/egress/") ||
    /(^|\/)\.env/.test(p) ||
    /^src\/lib\/[^/]*(auth|mfa|passkey|session|security|csp|route-guards)[^/]*$/.test(p),
  packaging: (p) =>
    p.startsWith("packaging/") ||
    p.startsWith(".github/") ||
    p.startsWith(".forgejo/") ||
    p.startsWith("infra/") ||
    p.startsWith("ops/") ||
    p === "package.json" ||
    p === "package-lock.json" ||
    p === "startup.sh" ||
    p === "vite.config.ts" ||
    /^scripts\/(deploy-|build-|backup|restore)/.test(p),
  ui: (p) =>
    p.startsWith("src/components/") ||
    p.startsWith("public/") ||
    p.startsWith("src/styles/") ||
    /\.css$/.test(p) ||
    (p.startsWith("src/routes/") && !p.startsWith("src/routes/api/")),
};

export function cleanLevel(value: unknown): AutonomyLevel {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return DEFAULT_AUTONOMY_LEVEL;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  return n === 0 || n === 1 || n === 2 ? n : DEFAULT_AUTONOMY_LEVEL;
}

/** Known categories only, sorted, no repeats. Anything else is dropped. */
export function cleanCategories(value: unknown): OwnerCategory[] {
  const list = Array.isArray(value) ? value : [];
  const known = new Set<string>(OWNER_CATEGORIES);
  const out = new Set<OwnerCategory>();
  for (const item of list) {
    const s = String(item ?? "").trim().toLowerCase();
    if (known.has(s)) out.add(s as OwnerCategory);
  }
  return OWNER_CATEGORIES.filter((c) => out.has(c));
}

/** A company key: the company's shop id, or "*" for the install default. */
export function cleanCompanyKey(value: unknown): string | null {
  const s = String(value ?? "").trim();
  if (s === INSTALL_DEFAULT_KEY) return s;
  return /^[A-Za-z0-9_.:-]{1,80}$/.test(s) ? s : null;
}

/** Every category a set of changed paths touches. */
export function categoriesOf(paths: readonly string[]): OwnerCategory[] {
  const hit = new Set<OwnerCategory>();
  for (const raw of paths) {
    const p = String(raw ?? "").trim().replace(/^\.\//, "");
    if (!p) continue;
    for (const c of OWNER_CATEGORIES) if (CATEGORY_RULES[c](p)) hit.add(c);
  }
  return OWNER_CATEGORIES.filter((c) => hit.has(c));
}

/** The flagged categories this change touches. Empty means no owner approval is forced by category. */
export function ownerApprovalCategories(paths: readonly string[], flagged: readonly string[]): OwnerCategory[] {
  const want = new Set(cleanCategories(flagged));
  return categoriesOf(paths).filter((c) => want.has(c));
}

export type AutonomySeat = { softwareOwner: boolean; role: string; isDeveloper: boolean; canWrite: boolean };

/**
 * The most a person's role allows the coder to do for them.
 * Someone who cannot queue coder jobs gets 0. Admins and developers get pull requests, as today.
 * Only the software owner may let the coder ask for staging.
 */
export function roleCeiling(seat: AutonomySeat): AutonomyLevel {
  if (!seat.canWrite) return 0;
  if (seat.softwareOwner) return 2;
  if (seat.isDeveloper || seat.role === "admin" || seat.role === "it_admin" || seat.role === "it" || seat.role === "developer" || seat.role === "owner") {
    return 1;
  }
  return 0;
}

/** The intersection: never more than the role allows, never more than the company allows. */
export function effectiveLevel(ceiling: AutonomyLevel, company: AutonomyLevel): AutonomyLevel {
  return Math.min(cleanLevel(ceiling), cleanLevel(company)) as AutonomyLevel;
}

export type AutonomySetting = { companyKey: string; level: AutonomyLevel; ownerCategories: OwnerCategory[] };

/** The company's own row, else the install default row, else level 1 with no flags. */
export function settingFor(rows: readonly { companyKey: string; level: unknown; ownerCategories: unknown }[], shopId: string): AutonomySetting {
  const own = rows.find((r) => r.companyKey === shopId && shopId !== "");
  const base = own ?? rows.find((r) => r.companyKey === INSTALL_DEFAULT_KEY);
  if (!base) return { companyKey: INSTALL_DEFAULT_KEY, level: DEFAULT_AUTONOMY_LEVEL, ownerCategories: [] };
  return { companyKey: base.companyKey, level: cleanLevel(base.level), ownerCategories: cleanCategories(base.ownerCategories) };
}

/** What the runner does at one level. Production is false at every level. */
export function runnerPlan(level: unknown): { openPullRequest: boolean; requestStaging: boolean; production: false } {
  const l = cleanLevel(level);
  return { openPullRequest: l >= 1, requestStaging: l >= 2, production: false };
}

/** A job row from before levels existed (null level) runs at level 1, as it always did. */
export function jobAutonomy(row: { autonomy_level?: unknown; owner_categories?: unknown } | null | undefined): {
  level: AutonomyLevel;
  ownerCategories: OwnerCategory[];
} {
  const raw = row?.autonomy_level;
  return {
    level: raw === null || raw === undefined ? DEFAULT_AUTONOMY_LEVEL : cleanLevel(raw),
    ownerCategories: cleanCategories(row?.owner_categories),
  };
}

/** The step-up scope for one autonomy change. The panel and the server build the same string. */
export function autonomyScope(companyKey: string, level: AutonomyLevel, categories: readonly string[]): string {
  return `autonomy:${companyKey}:${level}:${cleanCategories(categories).join(",") || "none"}`;
}

/** Lines the runner adds to the pull request body. */
export function autonomySection(level: unknown, needOwner: readonly OwnerCategory[]): string[] {
  const l = cleanLevel(level);
  const lines = [`Autonomy: level ${l} (${AUTONOMY_LABELS[l]}).`];
  if (needOwner.length) {
    lines.push(`Owner approval required: ${needOwner.map((c) => CATEGORY_LABELS[c]).join(", ")}. Approve this head commit in Diagnostics > Deploys > Approvals.`);
  }
  if (runnerPlan(l).requestStaging) lines.push("Staging deploy requested after merge. A person approves and runs it. Production is never requested.");
  return lines;
}

/** The pending status that marks a pull request as needing the owner. The owner's approval replaces it with success. */
export function ownerRequiredStatusBody(needOwner: readonly OwnerCategory[]): { state: "pending"; context: string; description: string } {
  return {
    state: "pending",
    context: "crok/owner-approval",
    description: `Owner approval required: ${needOwner.join(", ")}`.slice(0, 140),
  };
}

/** The job summary for a suggest-only run. */
export function suggestOnlySummary(fileCount: number): string {
  return `Suggest only: ${fileCount} file${fileCount === 1 ? "" : "s"} changed. The diff is in the log. Nothing was pushed and no pull request was opened.`;
}

/**
 * The built-in role named "admin" is not a superuser.
 * Category access (none/view/edit/admin) grants the category tools.
 * Owner and developer stay the gatekeepers.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { canLockAssemblies } from "./assembly-lock-core.ts";
import { canManageAccred } from "./accreditation-core.ts";
import { canRenameAssemblyTabs } from "./assembly-tabs-core.ts";
import { canManagePasskeys } from "./auth/passkey-policy-core.ts";
import { canEditEstimateSetup } from "./estimate-setup-core.ts";
import { isFeedbackAdmin } from "./feedback-core.ts";
import { canPurgeTrash } from "./folder-trash-core.ts";
import { canEditJobs, jobAccessLevel } from "./job-guard-core.ts";
import { canManageNoteLibrary } from "./proposal-notes-core.ts";
import { isReportManager } from "./report-spec.ts";
import { canIssueDrawings, engineeringDeskLevel } from "./engineering/roles.ts";
import { canSeeIngestFault } from "./writer-fault-core.ts";

const CATEGORIES = [
  "estimate",
  "job",
  "time",
  "labor",
  "recruit",
  "account",
  "report",
  "expense",
  "material",
  "manufacture",
  "storage",
  "chat",
  "mail",
  "surveys",
  "banners",
  "engineering",
  "crok",
] as const;

function levels(level: "edit" | "admin"): Record<string, "edit" | "admin"> {
  return Object.fromEntries(CATEGORIES.map((id) => [id, level]));
}

function person(over: {
  role?: string;
  isOwner?: boolean;
  isDeveloper?: boolean;
  access?: Record<string, string>;
  roleLabel?: string;
} = {}) {
  return {
    userId: "ada",
    role: "admin",
    roleLabel: "Admin",
    isOwner: false,
    isDeveloper: false,
    access: levels("edit"),
    ...over,
  };
}

const named = person();
const category = person({ access: levels("admin") });
const ownerFlag = person({ role: "viewer", isOwner: true });
const ownerRole = person({ role: "owner", isOwner: false });
const developerFlag = person({ role: "viewer", isDeveloper: true });
const developerRole = person({ role: "developer", isDeveloper: false });

describe("admin role name does not grant category admin tools", () => {
  it("a role named admin with every category at edit cannot", () => {
    assert.equal(canEditEstimateSetup(named), false);
    assert.equal(canManageAccred(named), false);
    assert.equal(canManageNoteLibrary(named), false);
    assert.equal(isReportManager(named), false);
    assert.equal(isFeedbackAdmin(named), false);
    assert.equal(canManagePasskeys(named), false);
    assert.equal(canLockAssemblies(named.role, named.access), false);
    assert.equal(canRenameAssemblyTabs(named), false);
    assert.equal(canPurgeTrash(named, "job"), false);
    assert.equal(jobAccessLevel(named), "edit");
    assert.equal(canEditJobs(named), true);
    assert.equal(engineeringDeskLevel(named), "edit");
    assert.equal(canIssueDrawings(named), false);
    assert.equal(canSeeIngestFault(named), false);
  });

  it("the same person can when the category is admin", () => {
    assert.equal(canEditEstimateSetup(category), true);
    assert.equal(canManageAccred(category), true);
    assert.equal(canManageNoteLibrary(category), true);
    assert.equal(isReportManager(category), true);
    assert.equal(isFeedbackAdmin(category), true);
    assert.equal(canLockAssemblies(category.role, category.access), true);
    assert.equal(canRenameAssemblyTabs(category), true);
    assert.equal(canPurgeTrash(category, "job"), true);
    assert.equal(jobAccessLevel(category), "admin");
    assert.equal(engineeringDeskLevel(category), "admin");
    assert.equal(canIssueDrawings(category), true);
    // Passkey reset stays with owner and developer. No category grants it.
    assert.equal(canManagePasskeys(category), false);
    // Ingest faults follow the Diagnostics seat, not a shop category.
    assert.equal(canSeeIngestFault(category), false);
  });

  it("owner and developer can, including passkeys", () => {
    for (const me of [ownerFlag, ownerRole, developerFlag, developerRole]) {
      assert.equal(canEditEstimateSetup(me), true, me.role);
      assert.equal(canManageAccred(me), true, me.role);
      assert.equal(canManageNoteLibrary(me), true, me.role);
      assert.equal(isReportManager(me), true, me.role);
      assert.equal(isFeedbackAdmin(me), true, me.role);
      assert.equal(canManagePasskeys(me), true, me.role);
      assert.equal(canRenameAssemblyTabs(me), true, me.role);
      assert.equal(canPurgeTrash(me, "job"), true, me.role);
      assert.equal(jobAccessLevel(me), "admin", me.role);
      assert.equal(engineeringDeskLevel(me), "admin", me.role);
      assert.equal(canIssueDrawings(me), true, me.role);
      assert.equal(canSeeIngestFault(me), true, me.role);
    }
    assert.equal(canLockAssemblies("owner", levels("edit")), true);
    assert.equal(canLockAssemblies("developer", levels("edit")), true);
    assert.equal(canLockAssemblies("estimator", levels("edit")), true);
    assert.equal(canLockAssemblies("viewer", levels("edit")), false);
  });

  it("the passkey server gate uses the owner and developer check", () => {
    const src = readFileSync(join(import.meta.dirname, "auth/passkey-admin.ts"), "utf8");
    assert.match(src, /canManagePasskeys/);
    assert.doesNotMatch(src, /role === "admin"/);
    const mfa = readFileSync(join(import.meta.dirname, "../routes/mfa.tsx"), "utf8");
    assert.match(mfa, /An owner or developer can reset passkeys/);
    assert.doesNotMatch(mfa, /An owner or admin can reset passkeys/);
  });
});

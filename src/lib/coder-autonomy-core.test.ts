import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_AUTONOMY_LEVEL,
  INSTALL_DEFAULT_KEY,
  autonomyScope,
  autonomySection,
  categoriesOf,
  cleanCategories,
  cleanCompanyKey,
  cleanLevel,
  effectiveLevel,
  jobAutonomy,
  ownerApprovalCategories,
  ownerRequiredStatusBody,
  roleCeiling,
  runnerPlan,
  settingFor,
  suggestOnlySummary,
} from "./coder-autonomy-core.ts";
import { MAJOR_ACTIONS } from "./auth/mfa-methods-core.ts";

describe("coder autonomy levels", () => {
  it("defaults to level 1, the behavior before levels existed", () => {
    assert.equal(DEFAULT_AUTONOMY_LEVEL, 1);
    assert.equal(cleanLevel(undefined), 1);
    assert.equal(cleanLevel("7"), 1);
    assert.equal(cleanLevel("0"), 0);
    assert.equal(cleanLevel(2), 2);
    assert.deepEqual(settingFor([], "shop-a"), { companyKey: INSTALL_DEFAULT_KEY, level: 1, ownerCategories: [] });
    assert.deepEqual(jobAutonomy({ autonomy_level: null }), { level: 1, ownerCategories: [] });
    assert.deepEqual(jobAutonomy(undefined), { level: 1, ownerCategories: [] });
  });

  it("never runs production at any level", () => {
    for (const l of [0, 1, 2]) assert.equal(runnerPlan(l).production, false);
    assert.deepEqual(runnerPlan(0), { openPullRequest: false, requestStaging: false, production: false });
    assert.deepEqual(runnerPlan(1), { openPullRequest: true, requestStaging: false, production: false });
    assert.deepEqual(runnerPlan(2), { openPullRequest: true, requestStaging: true, production: false });
  });

  it("is the intersection of the role ceiling and the company level", () => {
    const owner = { softwareOwner: true, role: "owner", isDeveloper: false, canWrite: true };
    const admin = { softwareOwner: false, role: "admin", isDeveloper: false, canWrite: true };
    const reader = { softwareOwner: false, role: "owner", isDeveloper: false, canWrite: false };
    const estimator = { softwareOwner: false, role: "estimator", isDeveloper: false, canWrite: true };
    assert.equal(roleCeiling(owner), 2);
    assert.equal(roleCeiling(admin), 1);
    assert.equal(roleCeiling(reader), 0);
    assert.equal(roleCeiling(estimator), 0);
    assert.equal(effectiveLevel(roleCeiling(admin), 2), 1);
    assert.equal(effectiveLevel(roleCeiling(owner), 2), 2);
    assert.equal(effectiveLevel(roleCeiling(owner), 0), 0);
    assert.equal(effectiveLevel(roleCeiling(admin), 1), 1);
  });

  it("uses the company row, then the install default", () => {
    const rows = [
      { companyKey: INSTALL_DEFAULT_KEY, level: 2, ownerCategories: ["schema"] },
      { companyKey: "shop-b", level: 0, ownerCategories: ["ui", "bogus"] },
    ];
    assert.deepEqual(settingFor(rows, "shop-b"), { companyKey: "shop-b", level: 0, ownerCategories: ["ui"] });
    assert.deepEqual(settingFor(rows, "shop-c"), { companyKey: INSTALL_DEFAULT_KEY, level: 2, ownerCategories: ["schema"] });
    assert.deepEqual(settingFor(rows, ""), { companyKey: INSTALL_DEFAULT_KEY, level: 2, ownerCategories: ["schema"] });
  });

  it("cleans keys and categories", () => {
    assert.deepEqual(cleanCategories(["UI", "schema", "schema", "nope", 3]), ["schema", "ui"]);
    assert.equal(cleanCompanyKey("*"), "*");
    assert.equal(cleanCompanyKey("shop_1"), "shop_1");
    assert.equal(cleanCompanyKey("a b"), null);
    assert.equal(cleanCompanyKey(""), null);
  });
});

describe("owner approval categories", () => {
  it("sorts changed paths into categories", () => {
    assert.deepEqual(categoriesOf(["migrations/0999_x.sql"]), ["schema"]);
    assert.deepEqual(categoriesOf(["src/lib/auth/passkey.ts"]), ["auth"]);
    assert.deepEqual(categoriesOf(["src/lib/route-guards.ts"]), ["auth"]);
    assert.deepEqual(categoriesOf(["packaging/build-deb.sh", ".forgejo/workflows/ci.yml"]), ["packaging"]);
    assert.deepEqual(categoriesOf(["src/components/button.tsx", "src/routes/index.tsx"]), ["ui"]);
    assert.deepEqual(categoriesOf(["src/routes/api/gpu.ts"]), []);
    assert.deepEqual(categoriesOf(["docs/readme.md"]), []);
  });

  it("forces owner approval only for flagged categories the change touches", () => {
    const paths = ["migrations/0999_x.sql", "src/components/a.tsx"];
    assert.deepEqual(ownerApprovalCategories(paths, []), []);
    assert.deepEqual(ownerApprovalCategories(paths, ["auth"]), []);
    assert.deepEqual(ownerApprovalCategories(paths, ["schema", "ui"]), ["schema", "ui"]);
  });

  it("writes the pull request lines and the pending status", () => {
    const lines = autonomySection(2, ["schema"]);
    assert.match(lines[0]!, /level 2/);
    assert.ok(lines.some((l) => l.startsWith("Owner approval required: Schema and migrations")));
    assert.ok(lines.some((l) => /Staging deploy requested/.test(l) && /never requested/.test(l)));
    assert.equal(autonomySection(1, []).length, 1);
    const status = ownerRequiredStatusBody(["schema", "auth"]);
    assert.equal(status.state, "pending");
    assert.equal(status.context, "crok/owner-approval");
    assert.match(suggestOnlySummary(1), /1 file changed/);
    assert.match(suggestOnlySummary(3), /3 files changed/);
  });

  it("has a step-up action and a stable scope", () => {
    assert.ok("coder.autonomy" in MAJOR_ACTIONS);
    assert.equal(autonomyScope("*", 2, ["ui", "schema"]), "autonomy:*:2:schema,ui");
    assert.equal(autonomyScope("shop-a", 0, []), "autonomy:shop-a:0:none");
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CROKPIT_LOCKED_MESSAGE, CrokpitLockedError, assertCrokpitEmail, canEnterCrokpit } from "./crokpit-core.ts";
import { ownerEmails } from "./shop.ts";
import { APP_MODULES, canSeeModule, crokpitLocked } from "./modules.ts";

const crok = APP_MODULES.find((m) => m.id === "crok")!;
const lib = (f: string) => readFileSync(join(import.meta.dirname, f), "utf8");

/** Every server function that only CROKPIT screens call. */
const CROKPIT_FNS: Record<string, string[]> = {
  "access.ts": [
    "applyRoleDefaults", "countRolePeople", "deleteRole", "getRoleGrants", "saveRoleDefaults",
    "setRoleGrant", "upsertRole", "setEmployeeActive", "moveEmployeeFiles", "upsertEmployee", "setEmployeeAccess",
  ],
  "changelog.ts": ["listChanges"],
  "employee-record.ts": ["getEmployeeRecord", "listEmployeePeople", "saveEmployeeRecord"],
  "pid.ts": ["getPid", "getPidHistory", "listPidAudit", "applyPidTuning", "revertPidTuning", "resetPidTuning", "setPersonScore", "setPidMagnitude"],
  "cockpit-build.ts": ["buildAccounting", "listModuleBuilds", "requestAccountingHost"],
  "storage-volumes.ts": ["addVolume", "setModuleVolumes"],
  "storage-volume-jobs.ts": ["listVolumeJobs", "requestVolumeJob", "decideVolumeJob"],
  "storage-volume-snapshots.ts": ["listVolumeSnapshots", "saveSnapshotPolicy", "requestSnapshotJob"],
  "storage-volume-replication.ts": ["listVolumeReplication", "saveReplicationPolicy", "requestReplicationJob"],
  "company.ts": ["saveCompany"],
  "field-jobs.ts": ["saveFieldIndustry"],
};

describe("CROKPIT owner-only gate", () => {
  it("broker mode keeps the legacy owner; local sign-in has no built-in owner", () => {
    delete process.env.CROK_OWNER_EMAILS;
    delete process.env.CROK_AUTH_BROKER;
    delete process.env.CROK_AUTH_MODE;
    assert.deepEqual(ownerEmails(), []);
    assert.equal(canEnterCrokpit("owner@example.com"), false);
    process.env.CROK_AUTH_MODE = "broker";
    try {
      assert.deepEqual(ownerEmails(), []);
      assert.equal(canEnterCrokpit("owner@example.com"), false);
      assert.equal(canEnterCrokpit("  Owner@Example.com "), false);
      for (const e of ["near@example.com", "doug@example.local", "dev@example.com", "", null, undefined]) {
        assert.equal(canEnterCrokpit(e), false, String(e));
      }
    } finally {
      delete process.env.CROK_AUTH_MODE;
    }
  });

  it("server check rejects a non-owner with the coming-soon message", () => {
    process.env.CROK_AUTH_MODE = "broker";
    try {
      assert.throws(() => assertCrokpitEmail("near@example.com"), (e: unknown) => {
        assert.ok(e instanceof CrokpitLockedError);
        assert.equal((e as Error).message, CROKPIT_LOCKED_MESSAGE);
        return true;
      });
      assert.throws(() => assertCrokpitEmail("owner@example.com"));
    } finally {
      delete process.env.CROK_AUTH_MODE;
    }
  });

  it("the middleware rejects by email before any CROKPIT handler runs", () => {
    const src = lib("crokpit.ts");
    assert.match(src, /\.middleware\(\[authMiddleware\]\)/);
    assert.match(src, /assertCrokpitEmail\(/);
    assert.ok(src.indexOf("assertCrokpitEmail(") < src.indexOf("return next()"));
  });

  for (const [file, fns] of Object.entries(CROKPIT_FNS)) {
    it(`${file}: CROKPIT server functions use crokpitMiddleware`, () => {
      const src = lib(file);
      for (const fn of fns) {
        const start = src.indexOf(`export const ${fn} = createServerFn`);
        assert.ok(start >= 0, `${fn} missing`);
        const next = src.indexOf("export ", start + 10);
        const body = src.slice(start, next < 0 ? undefined : next);
        assert.match(body, /\.middleware\(\[crokpitMiddleware\]\)/, `${file}:${fn} is not owner-gated`);
      }
    });
  }

  it("hides the CROKPIT tile from anyone the page does not allow", () => {
    const viewer = { isOwner: false, isDeveloper: false, access: {}, canEnterCrokpit: false };
    assert.equal(canSeeModule(crok, viewer), false);
    assert.equal(canSeeModule(crok, { ...viewer, isOwner: true }), false);
    assert.equal(canSeeModule(crok, { ...viewer, canEnterCrokpit: true }), true);
    assert.equal(crokpitLocked(crok, { canEnterCrokpit: false }), true);
    assert.equal(crokpitLocked(crok, {}), true);
    assert.equal(crokpitLocked(crok, { canEnterCrokpit: true }), false);
    assert.equal(crokpitLocked(APP_MODULES.find((m) => m.id === "estimate")!, {}), false);
    assert.equal(canSeeModule(crok, { ...viewer, role: "viewer" }), true);
    assert.equal(crokpitLocked(crok, { canEnterCrokpit: false, role: "viewer" }), true);
    assert.equal(canSeeModule(crok, { ...viewer, role: "none" }), false);
  });

  it("the /desk page gates on canEnterCrokpit, not on a role", () => {
    const desk = readFileSync(join(import.meta.dirname, "../routes/desk.tsx"), "utf8");
    assert.match(desk, /accessQ\.data\?\.canEnterCrokpit/);
    assert.doesNotMatch(desk, /isOwner \|\| accessQ\.data\?\.isDeveloper/);
    assert.match(desk, /if \(!allowed\) return <CrokpitLocked \/>/);
  });
});

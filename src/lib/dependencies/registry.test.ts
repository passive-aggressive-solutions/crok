import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MODULE_REGISTRY } from "../modules.ts";
import { DEPENDENCY_IDS, MODULE_DEPENDENCIES, dependencyDecls, maintenanceAllowed, modulesMissingDependencyDecl } from "./registry.ts";
import { moduleSavesFiles } from "../module-files.ts";
import { canSetModuleOffline, hearsDependencyNotice } from "./roles.ts";

describe("dependency registry", () => {
  it("declares every module in the app list", () => {
    assert.deepEqual(modulesMissingDependencyDecl(), []);
    for (const mod of MODULE_REGISTRY) {
      assert.ok(MODULE_DEPENDENCIES[mod.id]?.length, mod.id);
    }
  });

  it("only names real modules and real dependencies", () => {
    const ids = new Set(MODULE_REGISTRY.map((mod) => mod.id));
    for (const [id, decls] of Object.entries(MODULE_DEPENDENCIES)) {
      assert.ok(ids.has(id), id);
      for (const decl of decls) assert.ok(DEPENDENCY_IDS.includes(decl.id), decl.id);
    }
  });

  it("keeps Diagnostics available and lets an owner take Apps offline", () => {
    assert.equal(maintenanceAllowed("diagnostics"), false);
    assert.equal(maintenanceAllowed("apps"), true);
    assert.equal(maintenanceAllowed("not-a-module"), false);
  });

  it("allows Admin rank or higher, and IT Admin", () => {
    const seat = (slug: string, label: string, rank: number | null, stored: boolean) => ({ slug, label, rank, stored });
    assert.equal(canSetModuleOffline({ ...seat("owner", "Owner", null, false), isOwner: false }), true);
    assert.equal(canSetModuleOffline(seat("admin", "Admin", null, false)), true);
    assert.equal(canSetModuleOffline(seat("it_admin", "IT Admin", null, true)), true);
    assert.equal(canSetModuleOffline(seat("it", "IT", null, true)), false);
    assert.equal(canSetModuleOffline(seat("chief_estimator", "Chief Estimator", null, false)), false);
    assert.equal(canSetModuleOffline(seat("president", "President", 80, true)), false);
    assert.equal(canSetModuleOffline(seat("custom", "Lead", 100, true)), true);
    assert.equal(canSetModuleOffline({ ...seat("estimator", "Estimator", 20, true), isOwner: true }), true);
    assert.equal(hearsDependencyNotice(seat("it_admin", "IT Admin", null, false)), true);
    assert.equal(hearsDependencyNotice(seat("it", "IT", null, false)), false);
    assert.equal(hearsDependencyNotice(seat("estimator", "Estimator", null, false)), false);
  });

  it("declares file volumes for exactly the modules the Volumes screen can assign one to", () => {
    const ids = new Set([...MODULE_REGISTRY.map((mod) => mod.id), ...Object.keys(MODULE_DEPENDENCIES)]);
    const declaredButDatabaseOnly: string[] = [];
    const savesFilesButNotDeclared: string[] = [];
    for (const id of ids) {
      const declares = dependencyDecls(id).some((decl) => decl.id === "file_volumes");
      const savesFiles = moduleSavesFiles(id);
      if (declares && !savesFiles) declaredButDatabaseOnly.push(id);
      if (savesFiles && !declares) savesFilesButNotDeclared.push(id);
    }
    assert.deepEqual(declaredButDatabaseOnly, [], "declare file_volumes but are database-only on the Volumes screen");
    assert.deepEqual(savesFilesButNotDeclared, [], "save files but do not declare file_volumes");
  });
});

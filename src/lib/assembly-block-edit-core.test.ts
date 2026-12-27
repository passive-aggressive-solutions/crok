import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { miscFlagActor } from "./misc-flag-core.ts";
import {
  ASSEMBLY_BLOCK_EDIT_DENIED,
  canEditAssemblyBlocks,
  refuseAssemblyBlockEdit,
} from "./assembly-block-edit-core.ts";

const root = join(import.meta.dirname, "../..");

describe("assembly block edit rank", () => {
  it("allows chief estimator and above, including a hyphen slug", () => {
    assert.equal(canEditAssemblyBlocks(miscFlagActor("chief_estimator", "Chief Estimator", null, false)), true);
    assert.equal(canEditAssemblyBlocks(miscFlagActor("chief-estimator", "Chief Estimator", null, false)), true);
    assert.equal(canEditAssemblyBlocks(miscFlagActor("custom", "Chief Estimator", null, false)), true);
    assert.equal(canEditAssemblyBlocks(miscFlagActor("admin", "Admin", null, false)), true);
    assert.equal(canEditAssemblyBlocks(miscFlagActor("owner", "Owner", null, false)), true);
    assert.equal(canEditAssemblyBlocks(miscFlagActor("business-manager", "Business Manager", null, false)), true);
    assert.equal(canEditAssemblyBlocks(miscFlagActor("estimator", "Estimator", 40, true)), true);
  });

  it("denies estimator, viewer, and a chief whose saved rank is below the floor", () => {
    assert.equal(canEditAssemblyBlocks(miscFlagActor("estimator", "Estimator", null, false)), false);
    assert.equal(canEditAssemblyBlocks(miscFlagActor("estimator", "Estimator", 20, true)), false);
    assert.equal(canEditAssemblyBlocks(miscFlagActor("viewer", "Viewer", null, false)), false);
    assert.equal(canEditAssemblyBlocks(miscFlagActor("chief_estimator", "Chief Estimator", 10, true)), false);
    assert.equal(canEditAssemblyBlocks(miscFlagActor("chief-estimator", "", 10, true)), false);
    assert.throws(() => refuseAssemblyBlockEdit(miscFlagActor("estimator", "Estimator", null, false)), new Error(ASSEMBLY_BLOCK_EDIT_DENIED));
  });

  it("checks the rank on create, clone, lock, and edit", () => {
    const server = readFileSync(join(root, "src/lib/assembly-block.ts"), "utf8");
    for (const name of ["createAssemblyBlock", "cloneAssemblyBlock", "setAssemblyBlockLock", "updateAssemblyBlock"]) {
      const body = server.slice(server.indexOf(`export const ${name}`));
      const next = body.indexOf("export const ", 20);
      const fn = next < 0 ? body : body.slice(0, next);
      assert.match(fn, /authMiddleware/);
      assert.match(fn, /assertCanEditAssemblyBlocks/);
    }
    const members = readFileSync(join(root, "src/lib/parts.ts"), "utf8");
    const save = members.slice(members.indexOf("export const setPartMembers"));
    assert.match(save, /assertCanEditAssemblyBlocks/);
    assert.match(save, /ASSEMBLY_BLOCK_LOCKED/);
  });
});

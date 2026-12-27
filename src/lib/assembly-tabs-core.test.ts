import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  ALL_ASSEMBLY_TAB,
  assemblyInTab,
  buildAssemblyTabs,
  canRenameAssemblyTabs,
  GVOSS_TAB,
  OTHER_ASSEMBLY_TAB,
} from "./assembly-tabs-core.ts";
import { catalogListsAssemblies } from "./shop-catalog-core.ts";

test("a catalog does not split parts from items that have sub-parts", () => {
  assert.equal(catalogListsAssemblies("GVOSS All Templates"), false);
  assert.equal(catalogListsAssemblies("PARTLIST"), false);
  assert.equal(catalogListsAssemblies("SpecialPricing"), false);
  assert.equal(catalogListsAssemblies("GVOSS"), false);
});

test("Chief Estimator, Owner, Developer, and an estimate admin can rename assembly tabs", () => {
  assert.equal(canRenameAssemblyTabs({ role: "chief_estimator" }), true);
  assert.equal(canRenameAssemblyTabs({ role: "Chief Estimator" }), true);
  assert.equal(canRenameAssemblyTabs({ role: "admin" }), false);
  assert.equal(canRenameAssemblyTabs({ role: "admin", access: { estimate: "edit" } }), false);
  assert.equal(canRenameAssemblyTabs({ role: "admin", access: { estimate: "admin" } }), true);
  assert.equal(canRenameAssemblyTabs({ role: "owner" }), true);
  assert.equal(canRenameAssemblyTabs({ role: "developer" }), true);
  assert.equal(canRenameAssemblyTabs({ role: "estimator", isOwner: true }), true);
  assert.equal(canRenameAssemblyTabs({ role: "estimator", isDeveloper: true }), true);
  assert.equal(canRenameAssemblyTabs({ role: "estimator" }), false);
  assert.equal(canRenameAssemblyTabs({ role: "viewer" }), false);
  assert.equal(canRenameAssemblyTabs({ role: "it" }), false);
});

test("tabs come from source catalogs, with All and Other, and more than two fit", () => {
  const tabs = buildAssemblyTabs({
    catalogs: [
      ["GVOSS All Templates"],
      ["GVOSS All Templates"],
      ["PARTLIST"],
      [],
    ],
    labels: { [GVOSS_TAB]: "Shop templates" },
  });
  assert.deepEqual(
    tabs.map((tab) => `${tab.key}:${tab.label}:${tab.count}`),
    [
      `${ALL_ASSEMBLY_TAB}:All:4`,
      `${GVOSS_TAB}:Shop templates:2`,
      `PARTLIST:PARTLIST:1`,
      `${OTHER_ASSEMBLY_TAB}:Other:1`,
    ],
  );
  assert.equal(assemblyInTab(["GVOSS All Templates"], GVOSS_TAB), true);
  assert.equal(assemblyInTab(["GVOSS All Templates"], "PARTLIST"), false);
  assert.equal(assemblyInTab([], OTHER_ASSEMBLY_TAB), true);
  assert.equal(assemblyInTab(["PARTLIST"], ALL_ASSEMBLY_TAB), true);
  const page = readFileSync(join(import.meta.dirname, "../routes/material.tsx"), "utf8");
  assert.match(page, /data-testid="rename-catalog"/);
  assert.match(page, /flex-wrap/);
  assert.match(page, /renameAssemblyTab/);
  const server = readFileSync(join(import.meta.dirname, "assembly-tabs.ts"), "utf8");
  assert.match(server, /authMiddleware/);
  assert.match(server, /canRenameAssemblyTabs/);
  assert.match(server, /RENAME_DENIED/);
});

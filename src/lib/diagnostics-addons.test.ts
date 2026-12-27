/**
 * Diagnostics split: core (database, disk, backups, services, mail test) vs the optional
 * Infrastructure add-on (Proxmox, UPS, GPU, rack watcher, storage hosts).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { INFRASTRUCTURE_MODULE_ID, addonVisible, backupState, diskState } from "./diagnostics-core.ts";
import { MODULE_REGISTRY } from "./modules.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

const ADDON = /(infrastructure|cluster|cluster-model|\bups|pings|ingest|storage-usage|storage-volumes|faults|rack|power-one-line|sentinel-board|modalix-receipts|system-map)(\.tsx?)?["']/;
const importsOf = (src: string) => [...src.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1]!);

describe("import check: core Diagnostics never imports the add-on", () => {
  for (const f of ["src/lib/diagnostics.ts", "src/lib/diagnostics-core.ts", "src/components/diagnostics-core.tsx", "src/components/diag-ui.tsx"]) {
    it(`${f} has no add-on import (static or dynamic)`, () => {
      for (const spec of importsOf(read(f))) assert.ok(!ADDON.test(`${spec}"`), `${f} imports ${spec}`);
    });
  }
  it("the /diagnostics page only lazy-loads the add-on", () => {
    const src = read("src/routes/diagnostics.index.tsx");
    const statics = [...src.matchAll(/^import [^;]*from\s+["']([^"']+)["']/gm)].map((m) => m[1]!);
    for (const spec of statics) assert.ok(!ADDON.test(`${spec}"`), `static import of ${spec}`);
    assert.match(src, /lazy\(\(\) =>\s*loadWithTimeout\(import\("@\/components\/infrastructure-diagnostics"\)/);
    assert.doesNotMatch(src, /from\s+["']@\/components\/infrastructure-diagnostics["']/);
  });
  it("the add-on server function checks the module before probing anything", () => {
    const src = read("src/lib/infrastructure.ts");
    const gate = src.indexOf("addonVisible(INFRASTRUCTURE_MODULE_ID");
    assert.ok(gate > 0 && gate < src.indexOf("probeHost()") && gate < src.indexOf("readRackPings()"));
    assert.match(src, /return null;/);
  });
});

describe("Infrastructure module", () => {
  it("is registered, off the tab bar, and visible by default (crok.us.com unchanged)", () => {
    const m = MODULE_REGISTRY.find((x) => x.id === INFRASTRUCTURE_MODULE_ID);
    assert.ok(m);
    assert.equal(m!.tab, false);
    assert.equal(addonVisible(INFRASTRUCTURE_MODULE_ID, {}), true);
  });
  it("can be hidden in Company Modules", () => {
    assert.equal(addonVisible(INFRASTRUCTURE_MODULE_ID, { infrastructure: "hidden" }), false);
    assert.equal(addonVisible(INFRASTRUCTURE_MODULE_ID, { infrastructure: "live" }), true);
  });
  it("unknown add-ons are never visible", () => assert.equal(addonVisible("nope", {}), false));
});

describe("core Diagnostics with Infrastructure hidden", () => {
  const hidden = { infrastructure: "hidden" } as const;
  it("Diagnostics itself stays available", () => {
    assert.equal(addonVisible("diagnostics", hidden), true);
  });
  it("disk: thresholds, and hosted (no local disk) reads as not available", () => {
    assert.equal(diskState(null, "/var/lib/crok").available, false);
    assert.equal(diskState({ totalBytes: 100, freeBytes: 50 }, "/d").tone, "ok");
    assert.equal(diskState({ totalBytes: 100, freeBytes: 10 }, "/d").tone, "warn");
    assert.equal(diskState({ totalBytes: 100, freeBytes: 2 }, "/d").tone, "fault");
  });
  it("backups: not set up, missing, fresh, stale", () => {
    const now = Date.parse("2026-10-14T12:00:00Z");
    assert.equal(backupState("", null, now).configured, false);
    assert.equal(backupState("/b", null, now).tone, "fault");
    assert.equal(backupState("/b", now - 3 * 3_600_000, now).tone, "ok");
    assert.equal(backupState("/b", now - 30 * 3_600_000, now).tone, "warn");
    assert.equal(backupState("/b", now - 72 * 3_600_000, now).tone, "fault");
  });
  it("the core page renders its own tabs (database, system, users) without the add-on", () => {
    const src = read("src/routes/diagnostics.index.tsx");
    assert.match(src, /<CoreDiagnostics d=\{q\.data\} \/>/);
    for (const t of ["DatabaseTab", "SystemTab", "ConfigurationCard", "ShopMfa", "IngestFaultBanner"]) assert.ok(src.includes(`<${t}`), t);
    assert.doesNotMatch(src, /<RemovePeople/);
    assert.doesNotMatch(src, /ShopTab/);
    assert.match(src, /useState<TabId>\("system"\)/);
    const core = read("src/components/diagnostics-core.tsx");
    assert.match(core, /testSystemMail/);
    assert.match(core, /getCoreHealth/);
    assert.match(core, /data-testid="remote-gate"/);
    assert.match(core, /remoteGatePlaceLine/);
    assert.match(core, /remoteGateRecentLine/);
    assert.doesNotMatch(core, /id: "shop"|function ShopTab/);
    const infra = read("src/components/infrastructure-diagnostics.tsx");
    assert.doesNotMatch(infra, /ShopTab|id: "shop"/);
    assert.match(infra, /useState<TabId>\("system"\)/);
    const poll = read("src/lib/diagnostics.ts");
    assert.match(poll, /select 1 as ok/);
    assert.doesNotMatch(poll, /from parts|from assembly_members|from employees|topKits|jobsByStatus/);
  });
});

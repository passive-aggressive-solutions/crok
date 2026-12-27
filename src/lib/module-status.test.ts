import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  APP_MODULES,
  MODULE_GROUPS,
  MODULE_REGISTRY,
  canSeeModule,
  effectiveStatus,
  headerTabOpen,
  modulesByGroup,
  statusChoices,
  withStatus,
  statusDefaultLabel,
  type ModuleStatus,
} from "./modules.ts";
import {
  moduleStatusWrite,
  readModuleOverrides,
  restoreWindowsInstall,
  shouldRestoreWindowsInstall,
  statusColumnReady,
} from "./module-status.ts";
import { canOpenScreen, emptyGrants, screenByNo } from "./screens.ts";
import { canUseWindows, windowsConfig, windowsMode } from "./windows-core.ts";

const by = (id: string) => MODULE_REGISTRY.find((m) => m.id === id)!;
const viewer = (access: Record<string, string>, moduleStatus?: Record<string, ModuleStatus>) => ({ isOwner: false, isDeveloper: false, access, moduleStatus });

describe("module registry statuses (Doug, Oct 13)", () => {
  it("has the agreed status for every module", () => {
    const want: Record<string, ModuleStatus> = {
      me: "live", estimate: "live", job: "live", time: "live", labor: "live", expense: "live", approvals: "live", report: "live", crm: "live",
      chat: "live", apps: "live", storage: "live", crok: "live", feedback: "live",
      material: "beta", account: "beta", mail: "beta", recruit: "beta", "local-ai": "beta", diagnostics: "beta", infrastructure: "beta", windows: "beta",
      manufacture: "planned", receiving: "planned", shipping: "planned", engineering: "planned", software: "live",
      surveys: "live", banners: "live", "company-map": "beta",
    };
    assert.deepEqual(Object.fromEntries(MODULE_REGISTRY.map((m) => [m.id, m.status])), want);
    for (const m of MODULE_REGISTRY) assert.equal(m.ready, m.status === "live" || m.status === "beta", m.id);
    for (const m of MODULE_REGISTRY) assert.ok(m.summary, `${m.id} needs a summary`);
  });
  it("Material is now Purchasing and opens the fulfillment list; Mail opens the inbox", () => {
    assert.equal(by("material").label, "Purchasing");
    assert.equal(by("material").to, "/purchasing");
    assert.equal(by("material").search, undefined);
    assert.equal(by("mail").to, "/me/inbox");
  });
  it("only tab modules make the module bar; features inside tabs do not", () => {
    for (const id of ["approvals", "feedback", "local-ai", "infrastructure", "windows", "software"]) assert.ok(!APP_MODULES.some((m) => m.id === id), id);
    assert.ok(APP_MODULES.some((m) => m.id === "engineering"));
    assert.ok(APP_MODULES.some((m) => m.id === "diagnostics"));
    assert.ok(APP_MODULES.some((m) => m.id === "material"));
  });
});

describe("status overrides", () => {
  it("an override wins, except on Me, CROKPIT and Sandbox", () => {
    assert.equal(effectiveStatus(by("report"), { report: "hidden" }), "hidden");
    assert.equal(effectiveStatus(by("recruit"), { recruit: "hidden" }), "hidden");
    assert.equal(effectiveStatus(by("storage"), { storage: "hidden" }), "live");
    assert.equal(effectiveStatus(by("crok"), { crok: "hidden" }), "live");
    assert.equal(effectiveStatus(by("report"), { report: "nonsense" as ModuleStatus }), "live");
  });
  it("canSeeModule honors the override: hidden tabs go away, planned can open", () => {
    assert.equal(canSeeModule(by("report"), viewer({ report: "view" })), true);
    assert.equal(canSeeModule(by("report"), viewer({ report: "view" }, { report: "hidden" })), false);
    assert.equal(canSeeModule(by("report"), { ...viewer({}, { report: "planned" }), isDeveloper: true }), true);
    assert.equal(canSeeModule(by("recruit"), viewer({ recruit: "edit" })), true);
    assert.equal(canSeeModule(by("recruit"), viewer({ recruit: "none" })), false);
    assert.equal(canSeeModule(by("recruit"), viewer({ recruit: "edit" }, { recruit: "hidden" })), false);
  });
  it("Diagnostics is owner, IT admin, and developer, not another role", () => {
    assert.equal(canSeeModule(by("diagnostics"), viewer({ diagnostics: "admin" })), false);
    assert.equal(canSeeModule(by("diagnostics"), { ...viewer({}), isOwner: true, role: "owner" }), true);
    assert.equal(canSeeModule(by("diagnostics"), { ...viewer({}), isDeveloper: true, role: "developer" }), true);
    assert.equal(canSeeModule(by("diagnostics"), { ...viewer({}), role: "it_admin" }), true);
    assert.equal(canSeeModule(by("diagnostics"), { ...viewer({}), role: "admin", installOps: true }), false);
    assert.equal(canSeeModule(by("diagnostics"), { ...viewer({}), role: "it" }), false);
  });
  it("withStatus rewrites status and ready", () => {
    const mods = withStatus(APP_MODULES, { report: "hidden", recruit: "hidden" });
    assert.equal(mods.find((m) => m.id === "report")!.ready, false);
    assert.equal(mods.find((m) => m.id === "recruit")!.ready, false);
    assert.equal(withStatus(APP_MODULES, {}), APP_MODULES);
  });
  it("a closed Chat override does not grey the tab or the home tile", () => {
    for (const closed of ["hidden", "planned", "in_progress"] as const) {
      assert.equal(effectiveStatus(by("chat"), { chat: closed }), "live", closed);
      const chat = withStatus(APP_MODULES, { chat: closed }).find((m) => m.id === "chat")!;
      assert.equal(chat.status, "live", closed);
      assert.equal(chat.ready, true, closed);
      assert.equal(chat.to, "/chat", closed);
      assert.equal(canSeeModule(by("chat"), viewer({ chat: "edit" }, { chat: closed })), true, closed);
    }
    const beta = withStatus(APP_MODULES, { chat: "beta" }).find((m) => m.id === "chat")!;
    assert.equal(beta.status, "beta");
    assert.equal(beta.ready, true);
    assert.deepEqual(statusChoices("chat", "live"), ["beta"]);
    const greyed = { ...by("chat"), ready: false, status: "hidden" as const };
    assert.equal(headerTabOpen(greyed), true);
    assert.equal(headerTabOpen({ ...by("apps"), ready: false }), false);
    assert.equal(headerTabOpen(by("mail")), true);
    assert.equal(headerTabOpen(by("storage")), true);
  });
  it("Apps can still close; ME cannot", () => {
    const apps = withStatus(APP_MODULES, { apps: "hidden" }).find((m) => m.id === "apps")!;
    assert.equal(apps.ready, false);
    assert.equal(apps.status, "hidden");
    assert.equal(effectiveStatus(by("me"), { me: "hidden" }), "live");
    assert.equal(withStatus(APP_MODULES, { me: "hidden" }).find((m) => m.id === "me")!.ready, true);
  });
  it("Chat stays open when the screen grant is off and when group video is down", () => {
    const chat = screenByNo(500)!;
    const grants = emptyGrants();
    grants.screens[500] = false;
    grants.screens[510] = false;
    assert.equal(
      canOpenScreen({ isOwner: false, isDeveloper: false, access: { chat: "edit" }, grants }, chat),
      true,
    );
    assert.equal(
      canOpenScreen({ isOwner: false, isDeveloper: false, access: { chat: "none" }, grants }, chat),
      false,
    );
    assert.equal(
      canOpenScreen({ isOwner: true, isDeveloper: false, access: { chat: "none" }, grants }, chat),
      true,
    );
    const shell = readFileSync(join(import.meta.dirname, "..", "components", "app-shell.tsx"), "utf8");
    const rail = readFileSync(join(import.meta.dirname, "nav-rail.ts"), "utf8");
    const railUi = readFileSync(join(import.meta.dirname, "..", "components", "nav-rail.tsx"), "utf8");
    const home = readFileSync(join(import.meta.dirname, "..", "routes", "index.tsx"), "utf8");
    const shop = readFileSync(join(import.meta.dirname, "..", "components", "shop-chat.tsx"), "utf8");
    assert.doesNotMatch(shell, /groupCallsAvailable|LIVEKIT|livekit/);
    assert.match(shell, /headerModules\(/);
    assert.match(rail, /headerTabOpen\(mod\)/);
    assert.match(railUi, /data-nav-closed/);
    assert.doesNotMatch(home, /groupCallsAvailable|LIVEKIT|livekit/);
    assert.match(home, /statusCode:\s*302/);
    assert.doesNotMatch(home, /mod\.ready/);
    assert.match(shop, /const groupOn = gateQ\.data\?\.available === true/);
    assert.match(shop, /const canGroup = Boolean\(thread && thread\.kind === "group" && groupOn\)/);
    assert.match(shop, /const canCall = Boolean\(thread && thread\.kind === "direct"/);
    const save = readFileSync(join(import.meta.dirname, "company.ts"), "utf8");
    assert.match(save, /Chat stays on\. Only group calls hide when group video is off\./);
  });
  it("role tabs (accessCategories) follow the override", async () => {
    const src = readFileSync(join(import.meta.dirname, "access.ts"), "utf8");
    assert.match(src, /export function accessCategories\(moduleStatus\?: ModuleStatusOverrides \| null\)/);
    assert.match(src, /withStatus\(APP_MODULES, moduleStatus\)/);
  });
});

describe("company_module.status (migration 0047)", () => {
  it("reads nothing before the migration, then the saved overrides", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const sql = { query: async <T,>(text: string, params?: unknown[]) => (await db.query(text, params)).rows as T[] };
    assert.equal(await statusColumnReady(sql), false);
    assert.deepEqual(await readModuleOverrides(sql), {});
    // The old shape ensureCompanyTables makes, with a Windows row and a legacy "boss" row.
    await db.exec(`create table company_module (module_id text primary key, installed boolean not null default false,
      size text not null default 'shop', volume text not null default '', ready boolean not null default false);
      insert into company_module (module_id, installed, ready) values ('windows', true, true);`);
    assert.equal(await statusColumnReady(sql), false);
    const mig = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0047_module_status.sql"), "utf8");
    await db.exec(mig);
    await db.exec(mig); // idempotent
    assert.equal(await statusColumnReady(sql), true);
    assert.deepEqual(await readModuleOverrides(sql), {});
    await db.query(`insert into company_module (module_id, status) values ('report', 'hidden'), ('boss', 'beta')`);
    await db.query(`update company_module set status = 'beta' where module_id = 'windows'`);
    assert.deepEqual(await readModuleOverrides(sql), { report: "hidden", crok: "beta", windows: "beta" });
    await db.query(`insert into company_module (module_id, status) values ('chat', 'hidden')`);
    assert.deepEqual(await readModuleOverrides(sql), { report: "hidden", crok: "beta", windows: "beta" });
    const cleared = (await db.query<{ status: string | null }>(`select status from company_module where module_id = 'chat'`)).rows[0];
    assert.equal(cleared.status, null);
    await db.query(`update company_module set status = 'planned' where module_id = 'chat'`);
    await readModuleOverrides(sql);
    await db.query(`update company_module set status = 'in_progress' where module_id = 'chat'`);
    await readModuleOverrides(sql);
    const still = (await db.query<{ status: string | null }>(`select status from company_module where module_id = 'chat'`)).rows[0];
    assert.equal(still.status, null);
    await db.query(`update company_module set status = 'beta' where module_id = 'chat'`);
    assert.equal((await readModuleOverrides(sql)).chat, "beta");
    const kept = (await db.query<{ status: string | null }>(`select status from company_module where module_id = 'chat'`)).rows[0];
    assert.equal(kept.status, "beta");
    await assert.rejects(db.query(`update company_module set status = 'gone' where module_id = 'report'`));
    const w = (await db.query<{ installed: boolean }>(`select installed from company_module where module_id = 'windows'`)).rows[0];
    assert.equal(w.installed, true, "the Windows on/off row is untouched");
  });

  it("a status save does not turn Windows off, and a flipped row comes back unless the owner switched it off", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const sql = { query: async <T,>(text: string, params?: unknown[]) => (await db.query(text, params)).rows as T[] };
    const mig = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0047_module_status.sql"), "utf8");
    await db.exec(mig);
    const flags = async (id: string) =>
      (await db.query<{ installed: boolean; ready: boolean; status: string | null }>(
        `select installed, ready, status from company_module where module_id = $1`,
        [id],
      )).rows[0];

    // The old insert omitted installed/ready, so Postgres filled false and Windows (no row = on) went off.
    await db.query(`insert into company_module (module_id, status) values ('windows', 'hidden')`);
    assert.equal((await flags("windows")).installed, false);
    assert.equal(shouldRestoreWindowsInstall({ installed: false, ready: false }, false), true);
    assert.equal(shouldRestoreWindowsInstall({ installed: false, ready: false }, true), false);
    assert.equal(shouldRestoreWindowsInstall({ installed: true, ready: true }, false), false);
    assert.equal(await restoreWindowsInstall(sql), true);
    assert.equal((await flags("windows")).installed, true);
    assert.equal((await flags("windows")).status, "hidden");

    await db.exec(`create table shop_changes (id serial primary key, sentence text not null)`);
    await db.query(`update company_module set installed = false, ready = false where module_id = 'windows'`);
    await db.query(`insert into shop_changes (sentence) values ('doug turned Windows off.')`);
    assert.equal(await restoreWindowsInstall(sql), false);
    assert.equal((await flags("windows")).installed, false);

    await db.query(`delete from company_module where module_id = 'windows'`);
    await db.query(`delete from shop_changes`);
    const turnedOn = moduleStatusWrite("windows", "hidden");
    await sql.query(turnedOn.text, turnedOn.params);
    assert.equal((await flags("windows")).installed, true, "a new Windows status row stays on");
    await db.query(`update company_module set installed = false, ready = false where module_id = 'windows'`);
    const again = moduleStatusWrite("windows", "planned");
    await sql.query(again.text, again.params);
    const keptOff = await flags("windows");
    assert.equal(keptOff.installed, false, "a later status change does not undo a Windows off");
    assert.equal(keptOff.ready, false);
    assert.equal(keptOff.status, "planned");

    const report = moduleStatusWrite("report", "hidden");
    await sql.query(report.text, report.params);
    assert.equal((await flags("report")).installed, false);
    await db.query(`update company_module set installed = true, ready = true where module_id = 'report'`);
    const reportAgain = moduleStatusWrite("report", "planned");
    await sql.query(reportAgain.text, reportAgain.params);
    assert.equal((await flags("report")).installed, true, "status conflict does not rewrite installed");
    assert.equal((await flags("report")).status, "planned");

    const back = moduleStatusWrite("report", null);
    await sql.query(back.text, back.params);
    assert.equal((await flags("report")).status, null);
    assert.equal((await flags("report")).installed, true);
  });

  it("a Live badge is the status column; the Apps card goes off only when installed is false", async () => {
    assert.equal(by("windows").status, "beta", "built-in Windows is Beta, so a Live badge is a saved status");
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const sql = { query: async <T,>(text: string, params?: unknown[]) => (await db.query(text, params)).rows as T[] };
    await db.exec(readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0047_module_status.sql"), "utf8"));
    await db.query(`insert into company_module (module_id, status) values ('windows', 'live')`);
    const before = (await db.query<{ installed: boolean; status: string }>(
      `select installed, status from company_module where module_id = 'windows'`,
    )).rows[0];
    assert.equal(before.status, "live");
    assert.equal(before.installed, false);
    const cfg = windowsConfig({ GUAC_URL: "https://windows.example.test/guacamole/", GUAC_JSON_SECRET: "ab".repeat(16) });
    const owner = { isOwner: true, isDeveloper: false, role: "estimator" };
    assert.ok(cfg, "GUAC_URL https is enough; the secret is not required for the card");
    assert.equal(canUseWindows(owner), true);
    assert.equal(windowsMode(before.installed, cfg) !== "off" && canUseWindows(owner), false);
    assert.equal(await restoreWindowsInstall(sql), true);
    const after = (await db.query<{ installed: boolean; status: string }>(
      `select installed, status from company_module where module_id = 'windows'`,
    )).rows[0];
    assert.equal(after.status, "live");
    assert.equal(windowsMode(after.installed, cfg) !== "off" && canUseWindows(owner), true);
    const screen = readFileSync(join(import.meta.dirname, "company.ts"), "utf8");
    const statuses = screen.slice(screen.indexOf("export const getModuleStatuses"), screen.indexOf("export const setModuleStatus"));
    assert.match(statuses, /status: o \?\? m\.status/);
    assert.doesNotMatch(statuses, /installed/);
  });
});

describe("Company Modules pane layout (status list only)", () => {
  const pane = readFileSync(join(import.meta.dirname, "..", "components", "cockpit-modules.tsx"), "utf8");
  const shell = readFileSync(join(import.meta.dirname, "..", "components", "company-modules-pane.tsx"), "utf8");
  const volumes = readFileSync(join(import.meta.dirname, "..", "components", "module-storage.tsx"), "utf8");
  it("status rows have no volume badge or picker; volumes live on the Volumes tab", () => {
    for (const gone of ["NoVolumeBadge", "ModuleVolumes", "AddVolumeForm", "needsVolumeWarning", "listVolumes"]) assert.ok(!pane.includes(gone), gone);
    const desk = readFileSync(join(import.meta.dirname, "..", "routes", "desk.tsx"), "utf8");
    assert.match(desk, /<CompanyModulesPane \/>/);
    assert.match(shell, /CockpitModules/);
    assert.match(shell, /ModuleVolumeMap/);
    assert.ok(!desk.includes('"pockets",'), "Storage units pane is gone");
  });
  it("status changes save the one module the owner changed, not the whole list", () => {
    assert.match(pane, /mutationFn: \(v: \{ id: string; status: ModuleStatus \| null \}\) => setModuleStatus/);
    assert.match(pane, /onChange=\{\(e\) =>\s*save\.mutate\(\{ id: m\.id, status:/);
    assert.equal(pane.match(/save\.mutate/g)?.length, 1);
    const company = readFileSync(join(import.meta.dirname, "company.ts"), "utf8");
    assert.match(company, /const write = moduleStatusWrite\(id, status\)/);
    assert.doesNotMatch(company, /insert into company_module \(module_id, status\) values/);
    const windows = readFileSync(join(import.meta.dirname, "windows.ts"), "utf8");
    assert.match(windows, /await restoreWindowsInstall\(sql\)/);
    assert.match(windows, /canUseWindows\(me\)/);
    assert.match(windows, /windowsConfig\(process\.env\)/);
  });
  it("each row has a compact status select with a Default option, locked for Me/CROKPIT/Sandbox", () => {
    assert.match(pane, /data-testid="module-status-select"/);
    assert.match(pane, /disabled=\{row\?\.locked/);
    assert.match(pane, /md:grid-cols-\[minmax\(0,11rem\)_minmax\(0,1fr\)_9rem\]/);
    assert.equal(statusDefaultLabel("live", false), "Default (Live)");
    assert.equal(statusDefaultLabel("live", true), "Always on (Live)");
  });
  it("groups are roll-ups that persist in localStorage", () => {
    assert.match(pane, /data-testid="module-group"/);
    assert.match(pane, /data-testid="module-group-toggle"/);
    assert.match(pane, /crok\.company-modules\.collapsed/);
    assert.match(pane, /modulesByGroup/);
  });
  it("Modules | Volumes tabs persist in localStorage; roll-ups stay", () => {
    assert.match(shell, /crok\.company-modules\.tab/);
    assert.match(shell, /data-testid="company-modules-tabs"/);
    assert.match(shell, /company-modules-tab-\$\{t\.id\}/);
    assert.match(shell, /id: "modules"/);
    assert.match(shell, /id: "volumes"/);
    assert.match(volumes, /crok\.company-modules\.volumes-collapsed/);
    assert.match(volumes, /data-testid="module-volume-group"/);
    assert.match(volumes, /free\.length > 0/);
    assert.match(volumes, /data-testid="volume-tabs"/);
    assert.match(volumes, /id: "list"/);
    assert.match(volumes, /id: "adopt"/);
    assert.match(volumes, /id: "assign"/);
    assert.match(volumes, /id: "snapshots"/);
    assert.match(volumes, /id: "replicate"/);
    assert.match(volumes, /overflow-y-auto/);
    assert.match(volumes, /volTab === "replicate" \? "flex flex-col overflow-hidden"/);
    assert.doesNotMatch(volumes, /JobFileMovePanel|ModuleFileBackfillPanel|Move files onto module volumes/);
    assert.match(volumes, /data-testid="volume-tab-help"/);
    const replicate = readFileSync(join(import.meta.dirname, "..", "components", "volume-replication.tsx"), "utf8");
    assert.match(replicate, /data-testid="replicate-parts"/);
    assert.match(replicate, /for Admin to remove/);
    assert.doesNotMatch(replicate, /Mr B/);
    assert.match(replicate, /overflow-hidden/);
  });
});

describe("Company Modules groups", () => {
  it("every registry module appears in exactly one group", () => {
    const seen = new Map<string, string>();
    for (const g of MODULE_GROUPS) {
      for (const id of g.ids) {
        assert.ok(!seen.has(id), `${id} is in both ${seen.get(id)} and ${g.id}`);
        seen.set(id, g.id);
      }
    }
    for (const m of MODULE_REGISTRY) {
      assert.ok(seen.has(m.id), `${m.id} missing from MODULE_GROUPS`);
    }
    assert.equal(seen.size, MODULE_REGISTRY.length);
  });
  it("modulesByGroup returns every module once in group order", () => {
    const flat = modulesByGroup().flatMap((g) => g.mods.map((m) => m.id));
    assert.deepEqual(new Set(flat).size, flat.length);
    assert.equal(flat.length, MODULE_REGISTRY.length);
  });
});

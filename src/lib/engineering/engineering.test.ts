import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { COMPANY_TABLES } from "../company-archive-registry.ts";
import { APP_MODULES, MODULE_REGISTRY, STATUS_LOCKED, canSeeModule, headerTabOpen, moduleForPath } from "../modules.ts";
import { FILE_MODULES } from "../module-files.ts";
import { MODULE_DEPENDENCIES } from "../dependencies/registry.ts";
import { seedSystemRoles, type RoleSql } from "../role-defaults-seed.ts";
import { DRAWING_CHECKOUT_WHERE } from "./checkout.ts";
import { acceptDwgHeader, acceptDxfHeader, dwgVersionSupported, looksLikeDxf } from "./dwg-header.ts";
import { canOpenScreen, emptyGrants, screenByNo } from "../screens.ts";
import { assertEngineeringOpen, asHistory, ENGINEERING_NOT_FOUND, isEngineeringNotFound } from "./gate.ts";
import { isCadManagerRole, isItManagerRole } from "./roles.ts";
import {
  CHECKOUT_DEFAULT_SECONDS,
  CHECKOUT_MAX_SECONDS,
  CHECKOUT_MIN_SECONDS,
  DRAFT_PRUNE_DAYS_DEFAULT,
  KEEP_LAST_N_DEFAULT,
  RETENTION_DEFAULT,
  YEARS_AFTER_CLOSE_DEFAULT,
  checkoutExpiryAllowed,
} from "./settings.ts";

const migration = readFileSync(new URL("../../../migrations/0239_drawing_vault.sql", import.meta.url), "utf8");
const accessSrc = readFileSync(new URL("../access.ts", import.meta.url), "utf8");
const modulesSrc = readFileSync(new URL("../modules.ts", import.meta.url), "utf8");

const SCHEMA = `
  create table shop_roles (
    id serial primary key,
    shop_id text not null,
    slug text not null,
    label text not null,
    is_system boolean not null default false,
    defaults text not null default '{}',
    unique (shop_id, slug)
  );
  create table role_grants (
    shop_id text not null,
    role_slug text not null,
    screen_no int not null,
    object_id text not null,
    mode text not null default 'show',
    primary key (shop_id, role_slug, screen_no, object_id)
  );
  create table employees (
    id serial primary key,
    shop_id text not null,
    role text not null default 'estimator',
    active boolean not null default true
  );
  create table employee_access (
    employee_id int not null,
    module_id text not null,
    access text not null default 'none',
    primary key (employee_id, module_id)
  );
`;

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(SCHEMA);
  const sql: RoleSql = {
    query: async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows,
  };
  return sql;
}

function overrides(status: string | null) {
  return {
    async query<T>(text: string): Promise<T[]> {
      if (text.includes("information_schema")) return [{ ok: true }] as T[];
      if (text.includes("from company_module")) {
        if (!status) return [] as T[];
        return [{ module_id: "engineering", status }] as T[];
      }
      return [] as T[];
    },
  };
}

describe("engineering module gate", () => {
  it("answers not-found while planned or hidden, and opens for live or beta", async () => {
    assert.equal(assertEngineeringOpen.length, 1);
    const gateSrc = readFileSync(new URL("./gate.ts", import.meta.url), "utf8");
    const body = gateSrc.slice(gateSrc.indexOf("export async function assertEngineeringOpen"));
    assert.doesNotMatch(body, /isDeveloper|isOwner|userId/);
    for (const status of [null, "planned", "hidden", "in_progress"]) {
      assert.deepEqual(await assertEngineeringOpen(overrides(status)), ENGINEERING_NOT_FOUND, String(status));
    }
    for (const status of ["live", "beta"]) {
      assert.deepEqual(await assertEngineeringOpen(overrides(status)), { open: true }, status);
    }
    assert.deepEqual(ENGINEERING_NOT_FOUND, { status: 404, error: "not_found" });
  });

  it("stays planned until the company opens it, then it is a top-level tab", () => {
    const mod = MODULE_REGISTRY.find((row) => row.id === "engineering");
    assert.ok(mod);
    assert.equal(mod.status, "planned");
    assert.equal(mod.tab, undefined);
    assert.equal(mod.to, "/engineering");
    assert.equal(mod.ready, false);
    assert.equal(APP_MODULES.some((row) => row.id === "engineering"), true);
    assert.equal(STATUS_LOCKED.has("engineering"), false);
    assert.equal(moduleForPath("/engineering"), "engineering");
    assert.equal(headerTabOpen(mod), false);
    const viewer = { isOwner: false, isDeveloper: false, access: { engineering: "view" } };
    assert.equal(canSeeModule(mod, viewer), false);
    assert.equal(canSeeModule(mod, { ...viewer, isDeveloper: true, isOwner: true }), false);
    assert.equal(canSeeModule(mod, { isOwner: true, isDeveloper: false, access: {}, moduleStatus: { engineering: "live" } }), true);
    assert.equal(
      canSeeModule(mod, { isOwner: false, isDeveloper: false, access: { engineering: "view" }, moduleStatus: { engineering: "live" } }),
      true,
    );
    assert.equal(
      canSeeModule(mod, { isOwner: false, isDeveloper: false, access: {}, moduleStatus: { engineering: "live" } }),
      false,
    );
    assert.equal(
      canSeeModule(mod, { isOwner: false, isDeveloper: false, access: {}, role: "admin", moduleStatus: { engineering: "live" } }),
      false,
    );
    assert.equal(
      canSeeModule(mod, {
        isOwner: false,
        isDeveloper: false,
        access: { engineering: "admin" },
        role: "admin",
        moduleStatus: { engineering: "live" },
      }),
      true,
    );
    assert.equal(
      canSeeModule(mod, { isOwner: false, isDeveloper: false, access: {}, role: "CAD Manager", moduleStatus: { engineering: "planned" } }),
      false,
    );
    assert.equal(
      canSeeModule(mod, { isOwner: false, isDeveloper: false, access: {}, role: "IT Admin", moduleStatus: { engineering: "beta" } }),
      true,
    );
    const opened = { ...mod, status: "live" as const, ready: true };
    assert.equal(headerTabOpen(opened), true);
    assert.match(modulesSrc, /id: "engineering"/);
    assert.match(modulesSrc, /to: "\/engineering"/);
    assert.match(modulesSrc, /status: "planned"/);
    assert.doesNotMatch(modulesSrc, /id: "engineering", label: "Engineering", tab: false/);
  });
});

describe("CAD Manager and IT Manager", () => {
  it("recognizes the CAD Manager slug and label, and IT Manager as IT Admin plus that label", () => {
    for (const name of ["CAD Manager", "cad-manager", "cad_manager", "  CAD Manager  "]) {
      assert.equal(isCadManagerRole(name), true, name);
    }
    for (const name of ["CAD Managers", "estimator", "it_admin", ""]) assert.equal(isCadManagerRole(name), false, name);
    for (const name of ["it_admin", "IT Admin", "it-admin", "IT Manager", "it-manager", "it_manager"]) {
      assert.equal(isItManagerRole(name), true, name);
    }
    for (const name of ["it", "IT", "estimator", "CAD Manager"]) assert.equal(isItManagerRole(name), false, name);
    assert.match(accessSrc, /export \{ isCadManagerRole, isItManagerRole \}/);
    assert.match(accessSrc, /isCadManagerRole\(slug\) \|\| isCadManagerRole\(data\.label\)/);
    assert.match(readFileSync(new URL("./roles.ts", import.meta.url), "utf8"), /Vault settings treat this as IT Admin and above/);
  });

  it("seeds cad_manager when the shop has none, and does not collide with a custom label", async () => {
    const fresh = await openDb();
    await seedSystemRoles(fresh, "fresh", []);
    const seeded = await fresh.query<{ slug: string; label: string; is_system: boolean; defaults: string }>(
      `select slug, label, is_system, defaults from shop_roles where shop_id = 'fresh' order by slug`,
    );
    assert.equal(seeded.length, 1);
    assert.equal(seeded[0]!.slug, "cad_manager");
    assert.equal(seeded[0]!.label, "CAD Manager");
    assert.equal(seeded[0]!.is_system, true);
    assert.equal(JSON.parse(seeded[0]!.defaults).engineering, "edit");

    const custom = await openDb();
    await custom.query(
      `insert into shop_roles (shop_id, slug, label, is_system, defaults) values ('shop', 'design-lead', 'CAD Manager', false, $1)`,
      [JSON.stringify({ job: "view", engineering: "none" })],
    );
    await seedSystemRoles(custom, "shop", []);
    const rows = await custom.query<{ slug: string; label: string; is_system: boolean; defaults: string }>(
      `select slug, label, is_system, defaults from shop_roles where shop_id = 'shop' order by slug`,
    );
    assert.deepEqual(rows.map((row) => row.slug), ["design-lead"]);
    assert.equal(rows[0]!.is_system, false);
    assert.equal(rows[0]!.label, "CAD Manager");
    const saved = JSON.parse(rows[0]!.defaults) as Record<string, string>;
    assert.equal(saved.engineering, "none");
    assert.equal(saved.job, "view");
    const missing = await openDb();
    await missing.query(
      `insert into shop_roles (shop_id, slug, label, is_system, defaults) values ('shop', 'bare-lead', 'CAD Manager', false, $1)`,
      [JSON.stringify({ job: "view" })],
    );
    await seedSystemRoles(missing, "shop", []);
    const filled = await missing.query<{ defaults: string }>(
      `select defaults from shop_roles where shop_id = 'shop' and slug = 'bare-lead'`,
    );
    assert.equal(JSON.parse(filled[0]!.defaults).engineering, "edit");

    await custom.query(`update shop_roles set defaults = $1 where shop_id = 'shop' and slug = 'design-lead'`, [
      JSON.stringify({ job: "edit", engineering: "view" }),
    ]);
    await seedSystemRoles(custom, "shop", []);
    const kept = await custom.query<{ defaults: string; is_system: boolean }>(
      `select defaults, is_system from shop_roles where shop_id = 'shop' and slug = 'design-lead'`,
    );
    assert.equal(JSON.parse(kept[0]!.defaults).engineering, "view");
    assert.equal(JSON.parse(kept[0]!.defaults).job, "edit");
    assert.equal(kept[0]!.is_system, false);
  });
});

describe("DWG header", () => {
  it("accepts the AC10 magic and rejects PDF and EXE", () => {
    assert.equal(acceptDwgHeader(new Uint8Array(Buffer.from("AC1032\0"))), true);
    assert.equal(acceptDwgHeader(new Uint8Array(Buffer.from("AC1015"))), true);
    assert.equal(acceptDwgHeader(new Uint8Array(Buffer.from("AC10"))), true);
    assert.equal(acceptDwgHeader(new Uint8Array(Buffer.from("%PDF-1.7"))), false);
    assert.equal(acceptDwgHeader(new Uint8Array(Buffer.from("MZ\x90\x00"))), false);
    assert.equal(acceptDwgHeader(new Uint8Array(Buffer.from("AC09"))), false);
    assert.equal(acceptDwgHeader(new Uint8Array()), false);
    assert.equal(dwgVersionSupported(new Uint8Array(Buffer.from("AC1032plan"))), true);
    assert.equal(dwgVersionSupported(new Uint8Array(Buffer.from("AC1006r10"))), true);
    assert.equal(dwgVersionSupported(new Uint8Array(Buffer.from("AC1035new"))), false);
    assert.equal(dwgVersionSupported(new Uint8Array(Buffer.from("AC10"))), false);
    assert.equal(looksLikeDxf(new Uint8Array(Buffer.from("0\nSECTION\n2\nHEADER\n"))), true);
    assert.equal(looksLikeDxf(new Uint8Array(Buffer.from("999\nLibreDWG 0.13.4\n  0\nSECTION\n"))), true);
    assert.equal(looksLikeDxf(new Uint8Array(Buffer.from("not a drawing"))), false);
    const commented = new Uint8Array(Buffer.from("999\nA note\n0\nSECTION\n2\nHEADER\n"));
    assert.equal(acceptDxfHeader(commented), true);
    assert.equal(acceptDxfHeader(new Uint8Array(Buffer.from("0\nSECTION\n2\nHEADER\n"))), true);
    assert.equal(acceptDxfHeader(new Uint8Array(Buffer.from("not a drawing"))), false);
  });

  it("opens CROK Vault for Engineering access and leaves other new screens to the owner", () => {
    const vault = screenByNo(776)!;
    const manufacture = screenByNo(777)!;
    assert.equal(vault.stage, "new");
    const open = (role: string, access: Record<string, string>, extra: { isOwner?: boolean } = {}) =>
      canOpenScreen(
        { isOwner: extra.isOwner === true, isDeveloper: false, role, access, grants: emptyGrants() },
        vault,
      );
    assert.equal(open("chief", { engineering: "view" }), true);
    assert.equal(open("pm", { engineering: "edit" }), true);
    assert.equal(open("employee", { engineering: "admin" }), true);
    assert.equal(open("employee", {}), false);
    assert.equal(open("employee", { engineering: "none" }), false);
    assert.equal(open("cad_manager", {}), true);
    assert.equal(open("it_admin", {}), true);
    assert.equal(open("estimator", { engineering: "none" }), false);
    assert.equal(open("owner", {}, { isOwner: true }), true);
    assert.equal(
      canOpenScreen({ isOwner: false, isDeveloper: false, role: "chief", access: { engineering: "edit" }, grants: emptyGrants() }, manufacture),
      false,
    );
    assert.equal(
      canOpenScreen({ isOwner: true, isDeveloper: false, role: "owner", access: {}, grants: emptyGrants() }, manufacture),
      true,
    );
  });
});

describe("drawing vault schema", () => {
  it("keeps file bytes off the row, leaves the free-text fields non-unique, and registers the volume keys", () => {
    assert.doesNotMatch(migration, /bytea/i);
    assert.match(migration, /checkout_expiry_seconds integer default 604800/);
    assert.match(migration, /between 3600 and 7776000/);
    assert.match(migration, /retention_mode text not null default 'keep_all'/);
    assert.match(migration, /draft_prune_days integer not null default 90/);
    assert.match(migration, /keep_last_n integer not null default 3/);
    assert.match(migration, /years_after_close integer not null default 7/);
    assert.doesNotMatch(migration, /unique[^;]*drawing_number/i);
    assert.doesNotMatch(migration, /unique[^;]*\btitle\b/i);
    assert.doesNotMatch(migration, /unique[^;]*discipline/i);
    assert.doesNotMatch(migration, /unique[^;]*revision_label/i);
    assert.match(DRAWING_CHECKOUT_WHERE, /checked_out_by IS NULL OR checkout_expires_at < now\(\)/);
    assert.equal(CHECKOUT_DEFAULT_SECONDS, 604800);
    assert.equal(CHECKOUT_MIN_SECONDS, 3600);
    assert.equal(CHECKOUT_MAX_SECONDS, 7776000);
    assert.equal(checkoutExpiryAllowed(null), true);
    assert.equal(checkoutExpiryAllowed(CHECKOUT_DEFAULT_SECONDS), true);
    assert.equal(checkoutExpiryAllowed(CHECKOUT_MIN_SECONDS - 1), false);
    assert.equal(checkoutExpiryAllowed(CHECKOUT_MAX_SECONDS + 1), false);
    assert.equal(RETENTION_DEFAULT, "keep_all");
    assert.equal(DRAFT_PRUNE_DAYS_DEFAULT, 90);
    assert.equal(KEEP_LAST_N_DEFAULT, 3);
    assert.equal(YEARS_AFTER_CLOSE_DEFAULT, 7);

    const names = ["drawings", "drawing_revisions", "drawing_events", "drawing_vault_settings", "drawing_holds"];
    for (const name of names) {
      const row = COMPANY_TABLES.find((item) => item.table === name);
      assert.ok(row, name);
      assert.equal(row.owner, "engineering", name);
    }
    const revisions = COMPANY_TABLES.find((item) => item.table === "drawing_revisions");
    assert.ok(revisions);
    assert.ok(revisions.blobs.some((blob) => blob.store === "volume" && blob.column === "volume_key"));
    assert.ok(revisions.blobs.some((blob) => blob.store === "volume" && blob.column === "plot_volume_key"));
    assert.ok(revisions.blobs.some((blob) => blob.store === "volume" && blob.column === "preview_volume_key"));
    const engineering = FILE_MODULES.find((item) => item.moduleId === "engineering");
    assert.equal(engineering?.datasetName, "engineering-files");
    assert.deepEqual(engineering?.writers, [{ file: "src/lib/engineering/store.ts", symbol: "acceptDrawingBytes" }]);
    assert.deepEqual(
      MODULE_DEPENDENCIES.engineering?.map((item) => `${item.need}:${item.id}`),
      ["required:database", "required:file_volumes", "optional:file_scan", "optional:libredwg"],
    );
  });

  it("applies on a fresh database and applies again", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table field_jobs (id serial primary key);
      create table job_cost_codes (id serial primary key);
    `);
    await db.exec(migration);
    await db.exec(migration);
    const tables = await db.query<{ name: string }>(
      `select c.relname as name
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relkind = 'r'
          and c.relrowsecurity
          and c.relforcerowsecurity
          and c.relname in ('drawings', 'drawing_revisions', 'drawing_events', 'drawing_vault_settings', 'drawing_holds')
        order by 1`,
    );
    assert.deepEqual(
      tables.rows.map((row) => row.name),
      ["drawing_events", "drawing_holds", "drawing_revisions", "drawing_vault_settings", "drawings"],
    );
    const job = await db.query<{ id: number }>(`insert into field_jobs default values returning id`);
    const drawing = await db.query<{ id: string }>(
      `insert into drawings (shop_id, field_job_id, drawing_number, title) values ('shop-a', $1, 'A-1', 'Plan') returning id`,
      [job.rows[0]!.id],
    );
    await db.query(
      `insert into drawings (shop_id, field_job_id, drawing_number, title) values ('shop-a', $1, 'A-1', 'Plan')`,
      [job.rows[0]!.id],
    );
    await db.query(
      `insert into drawing_revisions (shop_id, drawing_id, volume_key, sha256, size_bytes, original_filename, plot_volume_key)
       values ('shop-a', $1, 'obj-1', '${"a".repeat(64)}', 12, 'plan.dwg', 'plot-1')`,
      [drawing.rows[0]!.id],
    );
    const cols = await db.query<{ name: string }>(
      `select column_name as name from information_schema.columns
        where table_schema = 'public' and table_name = 'drawings' and column_name in ('checked_out_by', 'checked_out_at', 'checkout_expires_at', 'deleted_at', 'deleted_by', 'legal_hold')
        order by 1`,
    );
    assert.deepEqual(
      cols.rows.map((row) => row.name),
      ["checked_out_at", "checked_out_by", "checkout_expires_at", "deleted_at", "deleted_by", "legal_hold"],
    );
    const settings = await db.query<{
      checkout_expiry_seconds: number;
      retention_mode: string;
      draft_prune_days: number;
      keep_last_n: number;
      years_after_close: number;
    }>(`insert into drawing_vault_settings (shop_id) values ('shop-a') returning checkout_expiry_seconds, retention_mode, draft_prune_days, keep_last_n, years_after_close`);
    assert.equal(settings.rows[0]!.checkout_expiry_seconds, 604800);
    assert.equal(settings.rows[0]!.retention_mode, "keep_all");
    assert.equal(settings.rows[0]!.draft_prune_days, 90);
    assert.equal(settings.rows[0]!.keep_last_n, 3);
    assert.equal(settings.rows[0]!.years_after_close, 7);
    await assert.rejects(
      db.query(`insert into drawing_vault_settings (shop_id, checkout_expiry_seconds) values ('shop-b', 60)`),
      /drawing_vault_settings_checkout_check/,
    );
    await db.query(`insert into drawing_holds (shop_id, field_job_id) values ('shop-a', $1)`, [job.rows[0]!.id]);
    await assert.rejects(
      db.query(`insert into drawing_holds (shop_id, drawing_id, field_job_id) values ('shop-a', $1, $2)`, [
        drawing.rows[0]!.id,
        job.rows[0]!.id,
      ]),
      /drawing_holds_target_check/,
    );
  });
});

describe("engineering not-found guard", () => {
  const issued = {
    drawingId: "1",
    drawingNumber: "E-101",
    title: "Panel",
    status: "ISSUED",
    fieldJobId: null,
    jobNumber: "000001-2026",
    checkedOutBy: null,
    checkoutExpiresAt: null,
    revisions: [{ id: "r1", revisionStatus: "issued" }],
    events: [],
  };

  it("is true only for the not-found shape", () => {
    assert.equal(isEngineeringNotFound(ENGINEERING_NOT_FOUND), true);
    assert.equal(isEngineeringNotFound({ status: 404, error: "not_found" }), true);
    assert.equal(isEngineeringNotFound(null), false);
    assert.equal(isEngineeringNotFound(undefined), false);
    assert.equal(isEngineeringNotFound("not_found"), false);
    assert.equal(isEngineeringNotFound({ status: 404 }), false);
    assert.equal(isEngineeringNotFound({ error: "not_found" }), false);
    assert.equal(isEngineeringNotFound({ status: 400, error: "not_found" }), false);
    assert.equal(isEngineeringNotFound({ status: "404", error: "not_found" }), false);
    assert.equal(isEngineeringNotFound(issued), false);
    assert.equal(isEngineeringNotFound({ revisionId: "9", status: "review" }), false);
  });

  it("keeps a drawing with status ISSUED, and asHistory returns that history", () => {
    assert.equal(isEngineeringNotFound(issued), false);
    const history = asHistory(issued);
    assert.ok(history);
    assert.equal(history.status, "ISSUED");
    assert.equal(history.drawingNumber, "E-101");
    assert.equal(history.revisions.length, 1);
    assert.equal(asHistory(ENGINEERING_NOT_FOUND), null);
    assert.equal(asHistory({ status: "ISSUED" }), null);
  });
});

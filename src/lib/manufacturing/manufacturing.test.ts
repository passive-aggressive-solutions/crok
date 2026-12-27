import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { chunkText, stripIndexedText } from "../ai-extract.ts";
import { moduleIdForHold } from "../dependencies/gate.ts";
import { HELP_CHUNKS_PER_DOC, HELP_DOCS, helpDocChunks } from "../help/product-docs.ts";
import { canSeeModule, headerTabOpen, moduleForPath, MODULE_REGISTRY } from "../modules.ts";
import { MODULE_NOT_FOUND, isModuleNotFound } from "../module-gate.ts";
import { ENGINEERING_NOT_FOUND, isEngineeringNotFound } from "../engineering/gate.ts";
import { seedSystemRoles, type RoleSql } from "../role-defaults-seed.ts";
import { readManufacturingDesk, runManufacturingMenu } from "./desk.ts";
import { manufacturingMenuItems } from "./menu.ts";
import {
  isManufacturingManagerRole,
  manufacturingAreaLevel,
  withManufacturingManagerDefaults,
  type ManufacturingActor,
} from "./roles.ts";

const root = new URL("../../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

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

function overrides(rows: { module_id: string; status: string }[]) {
  return {
    async query<T>(text: string): Promise<T[]> {
      if (text.includes("information_schema")) return [{ ok: true }] as T[];
      if (text.includes("from company_module")) return rows as T[];
      return [] as T[];
    },
  };
}

function actor(patch: Partial<ManufacturingActor> = {}): ManufacturingActor {
  return { userId: "ada", role: "estimator", isOwner: false, access: {}, ...patch };
}

describe("manufacturing module gate", () => {
  it("returns not-found while closed and opens only for live or beta", async () => {
    assert.equal(isModuleNotFound(MODULE_NOT_FOUND), true);
    assert.equal(isEngineeringNotFound(MODULE_NOT_FOUND), true);
    assert.deepEqual(ENGINEERING_NOT_FOUND, MODULE_NOT_FOUND);
    for (const id of ["manufacture", "receiving", "shipping"] as const) {
      for (const status of [null, "planned", "hidden", "in_progress"] as const) {
        const rows = status ? [{ module_id: id, status }] : [];
        assert.deepEqual(await readManufacturingDesk(overrides(rows), actor({ isOwner: true }), id), MODULE_NOT_FOUND, `${id} ${status}`);
      }
      const open = await readManufacturingDesk(overrides([{ module_id: id, status: "beta" }]), actor({ isOwner: true }), id);
      assert.equal(isModuleNotFound(open), false);
      assert.equal(moduleIdForHold(`/${id}`), id);
      assert.equal(moduleForPath(`/${id}`), id);
      const mod = MODULE_REGISTRY.find((row) => row.id === id);
      assert.equal(mod?.status, "planned");
      assert.equal(mod?.to, `/${id}`);
      assert.equal(headerTabOpen(mod!), false);
    }
  });

  it("hides the desk from a person at none and hides menu items by level", async () => {
    const sql = overrides([{ module_id: "manufacture", status: "live" }]);
    assert.deepEqual(await readManufacturingDesk(sql, actor({ access: { manufacture: "none" } }), "manufacture"), MODULE_NOT_FOUND);
    const view = await readManufacturingDesk(sql, actor({ access: { manufacture: "view" } }), "manufacture");
    assert.equal(isModuleNotFound(view), false);
    if (isModuleNotFound(view)) return;
    assert.deepEqual(view.folders.map((folder) => folder.name), ["UL", "General", "NCR"]);
    assert.deepEqual(manufacturingMenuItems("manufacture", "view").map((item) => item.id), ["open"]);
    assert.deepEqual(manufacturingMenuItems("manufacture", "edit").map((item) => item.id), ["open", "new"]);
    assert.deepEqual(manufacturingMenuItems("manufacture", "admin").map((item) => item.id), ["open", "new", "release"]);
    assert.equal(manufacturingMenuItems("receiving", "edit").some((item) => item.id === "inspect"), false);
    assert.equal(manufacturingMenuItems("receiving", "admin").some((item) => item.id === "put-away"), true);
    assert.equal(manufacturingMenuItems("shipping", "edit").some((item) => item.id === "void"), false);
    assert.equal(manufacturingMenuItems("shipping", "admin").some((item) => item.id === "ship"), true);
    assert.deepEqual(await runManufacturingMenu(sql, actor({ access: { manufacture: "view" } }), "manufacture", "release"), MODULE_NOT_FOUND);
    const allowed = await runManufacturingMenu(sql, actor({ access: { manufacture: "admin" } }), "manufacture", "release");
    assert.deepEqual(allowed, { ok: true, action: "release" });
    assert.deepEqual(
      await runManufacturingMenu(overrides([]), actor({ isOwner: true }), "shipping", "open"),
      MODULE_NOT_FOUND,
    );
  });
});

describe("Manufacturing Manager", () => {
  it("matches the name and does not insert a role", async () => {
    for (const name of ["Manufacturing Manager", "manufacturing-manager", "manufacturing_manager", "  Manufacturing Manager  "]) {
      assert.equal(isManufacturingManagerRole(name), true, name);
    }
    for (const name of ["Manufacturing Managers", "CAD Manager", "estimator", ""]) {
      assert.equal(isManufacturingManagerRole(name), false, name);
    }
    const fresh = await openDb();
    await seedSystemRoles(fresh, "fresh", []);
    const seeded = await fresh.query<{ slug: string }>(`select slug from shop_roles where shop_id = 'fresh' order by slug`);
    assert.deepEqual(seeded.map((row) => row.slug), ["cad_manager"]);
  });

  it("fills missing levels, keeps a saved level, and does not overwrite a person's row", async () => {
    const missing = withManufacturingManagerDefaults({ job: "view" });
    assert.equal(missing.changed, true);
    assert.equal(missing.defaults.manufacture, "admin");
    assert.equal(missing.defaults.receiving, "admin");
    assert.equal(missing.defaults.shipping, "admin");
    assert.equal(missing.defaults.material, "edit");
    assert.equal(missing.defaults.job, "view");
    const kept = withManufacturingManagerDefaults({ manufacture: "none", material: "admin" });
    assert.equal(kept.defaults.manufacture, "none");
    assert.equal(kept.defaults.material, "admin");
    assert.equal(kept.defaults.receiving, "admin");
    const sql = await openDb();
    await sql.query(
      `insert into shop_roles (shop_id, slug, label, is_system, defaults) values ('shop', 'floor-lead', 'Manufacturing Manager', false, $1)`,
      [JSON.stringify({ job: "view", manufacture: "none" })],
    );
    await sql.query(`insert into employees (shop_id, role) values ('shop', 'floor-lead')`);
    const employee = await sql.query<{ id: number }>(`select id from employees where shop_id = 'shop'`);
    await sql.query(`insert into employee_access (employee_id, module_id, access) values ($1, 'manufacture', 'none')`, [
      employee[0]!.id,
    ]);
    await seedSystemRoles(sql, "shop", []);
    const row = await sql.query<{ defaults: string; is_system: boolean }>(
      `select defaults, is_system from shop_roles where shop_id = 'shop' and slug = 'floor-lead'`,
    );
    const saved = JSON.parse(row[0]!.defaults) as Record<string, string>;
    assert.equal(row[0]!.is_system, false);
    assert.equal(saved.manufacture, "none");
    assert.equal(saved.receiving, "admin");
    assert.equal(saved.shipping, "admin");
    assert.equal(saved.material, "edit");
    assert.equal(saved.job, "view");
    const access = await sql.query<{ module_id: string; access: string }>(
      `select module_id, access from employee_access where employee_id = $1 order by module_id`,
      [employee[0]!.id],
    );
    assert.deepEqual(access, [
      { module_id: "manufacture", access: "none" },
      { module_id: "material", access: "edit" },
      { module_id: "receiving", access: "admin" },
      { module_id: "shipping", access: "admin" },
    ]);
    const manager = actor({ role: "Manufacturing Manager" });
    assert.equal(manufacturingAreaLevel(manager, "manufacture"), "admin");
    assert.equal(manufacturingAreaLevel(manager, "material"), "edit");
    assert.equal(manufacturingAreaLevel({ ...manager, access: { manufacture: "none" } }, "manufacture"), "none");
    const mod = MODULE_REGISTRY.find((item) => item.id === "receiving")!;
    assert.equal(canSeeModule(mod, { isOwner: false, isDeveloper: false, access: {}, role: "Manufacturing Manager" }), false);
    assert.equal(
      canSeeModule(mod, {
        isOwner: false,
        isDeveloper: false,
        access: {},
        role: "Manufacturing Manager",
        moduleStatus: { receiving: "beta" },
      }),
      true,
    );
    assert.equal(
      canSeeModule(mod, {
        isOwner: false,
        isDeveloper: false,
        access: { receiving: "none" },
        role: "Manufacturing Manager",
        moduleStatus: { receiving: "live" },
      }),
      false,
    );
  });
});

describe("manufacturing helper index", () => {
  it("keeps every chunk of the helper doc", () => {
    const doc = HELP_DOCS.find((row) => row.file === "manufacturing-helper.md");
    assert.ok(doc);
    const raw = read("docs/manufacturing-helper.md");
    const all = chunkText(stripIndexedText(raw)).filter((part) => part.text.trim());
    assert.ok(all.length > 3);
    assert.ok(all.length <= HELP_CHUNKS_PER_DOC);
    const chunks = helpDocChunks(doc.file, raw);
    assert.equal(chunks.length, all.length);
    assert.equal(chunks.some((chunk) => chunk.body.includes("End of the manufacturing helper notes.")), true);
    assert.match(read("src/lib/helper-brain.ts"), /HELP_CHUNKS_PER_DOC/);
    assert.doesNotMatch(read("src/lib/helper-brain.ts"), /slice\(0,\s*3\)/);
    assert.match(read("src/lib/help/product-doc-text.ts"), /manufacturing-helper\.md/);
    assert.match(read("packaging/build-deb.sh"), /docs\/manufacturing-helper\.md/);
    assert.match(read("docs/manufacturing.md"), /shop_est_on/);
    assert.match(read("docs/manufacturing.md"), /UL 508A/);
    assert.doesNotMatch(read("docs/manufacturing.md"), /Doug|BOSS/i);
  });
});

describe("manufacturing desk controls", () => {
  it("uses the shared tree, menu, and popover", () => {
    const desk = `${read("src/components/manufacturing-desk.tsx")}\n${read("src/components/work-order-desk.tsx")}\n${read("src/components/receiving-desk.tsx")}\n${read("src/components/shipping-desk.tsx")}`;
    assert.match(desk, /from "@\/components\/ui\/tree"/);
    assert.match(desk, /from "@\/components\/ui\/context-menu"/);
    assert.match(desk, /from "@\/components\/ui\/dialog"/);
    assert.match(desk, /<Tree/);
    assert.match(desk, /<Popover/);
    assert.match(desk, /<Dialog/);
    assert.match(desk, /role="tablist"/);
    assert.match(desk, /"manufacture-tree"/);
    assert.match(desk, /"receiving-tree"/);
    assert.match(desk, /"shipping-tree"/);
    assert.match(desk, /data-help="manufacture-tabs"/);
    assert.doesNotMatch(read("src/components/manufacturing-desk.tsx"), /disabled/);
    assert.match(read("src/components/work-order-desk.tsx"), /disabled=\{!dirty\}/);
    assert.doesNotMatch(desk, /overflow-y-auto/);
    assert.doesNotMatch(desk, /max-w-\[4/);
    const gate = read("src/lib/engineering/gate.ts");
    assert.match(gate, /assertModuleOpen/);
    assert.match(gate, /ENGINEERING_NOT_FOUND = MODULE_NOT_FOUND/);
  });
});

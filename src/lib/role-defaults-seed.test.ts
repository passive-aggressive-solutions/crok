import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { APP_MODULES } from "./modules.ts";
import { CAD_MANAGER_DEFAULTS, withEngineeringAdmin } from "./engineering/roles.ts";
import { roleModuleGrantable } from "./modules.ts";
import {
  applyRoleDefaultEdits,
  loadRoles,
  parseRoleDefaults,
  seedSystemRoles,
  type RoleAccessLevel,
  type RoleSql,
  type SystemRoleSeed,
} from "./role-defaults-seed.ts";

const CHIEF_BUILT_IN = {
  estimate: "admin",
  job: "edit",
  time: "edit",
  labor: "view",
  recruit: "none",
  account: "none",
  report: "view",
  expense: "none",
  material: "admin",
  manufacture: "edit",
  storage: "view",
  chat: "edit",
  mail: "none",
  surveys: "edit",
  banners: "edit",
  crok: "none",
};

const accessSrc = readFileSync(new URL("./access.ts", import.meta.url), "utf8");
const seedSrc = readFileSync(new URL("./role-defaults-seed.ts", import.meta.url), "utf8");

function roleBlock(src: string, slug: string): string {
  const match = new RegExp(`\\n\\s+${slug}:\\s*\\{`).exec(src);
  assert.ok(match, slug);
  const open = src.indexOf("{", match.index);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  throw new Error(`unclosed ${slug}`);
}

function levelsFromBlock(block: string): Record<string, RoleAccessLevel> {
  const out: Record<string, RoleAccessLevel> = {};
  for (const match of block.matchAll(/(\w+):\s*"(none|view|edit|admin)"/g)) {
    out[match[1]!] = match[2] as RoleAccessLevel;
  }
  return out;
}

const fullAdmin: Record<string, RoleAccessLevel> = Object.fromEntries(
  APP_MODULES.map((mod) => [mod.id, "admin"]),
);

function catalog(): SystemRoleSeed[] {
  const named = ["admin", "it_admin", "it", "chief_estimator", "estimator", "viewer"] as const;
  const bySlug = new Map(named.map((slug) => [slug, levelsFromBlock(roleBlock(accessSrc, slug))]));
  return [
    { slug: "owner", label: "Owner", defaults: { ...fullAdmin } },
    { slug: "admin", label: "Admin", defaults: bySlug.get("admin")! },
    { slug: "it_admin", label: "IT Admin", defaults: bySlug.get("it_admin")! },
    { slug: "it", label: "IT", defaults: bySlug.get("it")! },
    { slug: "chief_estimator", label: "Chief Estimator", defaults: bySlug.get("chief_estimator")! },
    { slug: "estimator", label: "Estimator", defaults: bySlug.get("estimator")! },
    { slug: "viewer", label: "Viewer", defaults: bySlug.get("viewer")! },
    { slug: "developer", label: "Developer", defaults: { ...fullAdmin } },
  ];
}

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
    user_id text,
    name text not null default '',
    email text not null default '',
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

async function putRole(sql: RoleSql, shopId: string, slug: string, label: string, defaults: Record<string, string>) {
  await sql.query(
    `insert into shop_roles (shop_id, slug, label, is_system, defaults) values ($1, $2, $3, $4, $5)`,
    [shopId, slug, label, slug !== "warehouse", JSON.stringify(defaults)],
  );
}

async function stored(sql: RoleSql, shopId: string, slug: string) {
  const rows = await sql.query<{ defaults: string }>(
    `select defaults from shop_roles where shop_id = $1 and slug = $2`,
    [shopId, slug],
  );
  assert.equal(rows.length, 1, slug);
  return rows[0]!.defaults;
}

describe("chief estimator role defaults", () => {
  it("reads the built-in chief estimator levels and does not write them back over a saved row", () => {
    assert.deepEqual(levelsFromBlock(roleBlock(accessSrc, "chief_estimator")), CHIEF_BUILT_IN);
    assert.match(accessSrc, /defaults: ROLE_DEFAULTS\[slug\]/);
    assert.match(accessSrc, /owner:\s*\{\s*\.\.\.fullAdmin\s*\}/);
    assert.doesNotMatch(seedSrc, /chief_estimator' then excluded/);
    assert.doesNotMatch(accessSrc, /chief_estimator' then excluded/);
    const update = seedSrc.slice(seedSrc.indexOf("on conflict (shop_id, slug) do update set"), seedSrc.indexOf("const est"));
    const setClause = update.slice(0, update.indexOf("`"));
    assert.match(setClause, /label = excluded\.label/);
    assert.match(setClause, /is_system = true/);
    assert.doesNotMatch(setClause, /defaults/);
  });

  it("keeps saved chief estimator defaults across loadRoles and seedSystemRoles", async () => {
    const sql = await openDb();
    const roles = catalog();
    const customChief = {
      estimate: "view",
      job: "none",
      time: "none",
      labor: "edit",
      recruit: "view",
      account: "view",
      report: "none",
      expense: "edit",
      material: "edit",
      manufacture: "none",
      storage: "admin",
      chat: "none",
      mail: "view",
      surveys: "none",
      banners: "view",
      crok: "none",
    };
    const customAdmin = { estimate: "admin", job: "none", time: "none", crok: "view" };
    const customItAdmin = { estimate: "edit", storage: "none", time: "admin" };
    const customIt = { estimate: "edit", chat: "admin", time: "view" };
    const customEstimator = { estimate: "admin", job: "edit", time: "view", manufacture: "view", material: "admin" };
    const customViewer = { estimate: "none", job: "none", time: "edit", report: "none" };
    const customWarehouse = { estimate: "edit", job: "admin" };
    await putRole(sql, "saved", "owner", "Owner", fullAdmin);
    await putRole(sql, "saved", "developer", "Developer", fullAdmin);
    await putRole(sql, "saved", "admin", "Admin", customAdmin);
    await putRole(sql, "saved", "it_admin", "IT Admin", customItAdmin);
    await putRole(sql, "saved", "it", "IT", customIt);
    await putRole(sql, "saved", "chief_estimator", "Chief Estimator", customChief);
    await putRole(sql, "saved", "estimator", "Estimator", customEstimator);
    await putRole(sql, "saved", "viewer", "Viewer", customViewer);
    await putRole(sql, "saved", "warehouse", "Warehouse", customWarehouse);

    await seedSystemRoles(sql, "saved", roles);
    assert.equal(await stored(sql, "saved", "chief_estimator"), JSON.stringify(customChief));
    assert.equal(await stored(sql, "saved", "admin"), JSON.stringify(customAdmin));
    assert.equal(await stored(sql, "saved", "it_admin"), JSON.stringify(customItAdmin));
    assert.equal(await stored(sql, "saved", "it"), JSON.stringify(customIt));
    assert.equal(await stored(sql, "saved", "estimator"), JSON.stringify(customEstimator));
    assert.equal(await stored(sql, "saved", "viewer"), JSON.stringify(customViewer));
    assert.equal(await stored(sql, "saved", "warehouse"), JSON.stringify(customWarehouse));
    assert.equal(await stored(sql, "saved", "owner"), JSON.stringify(fullAdmin));
    assert.equal(await stored(sql, "saved", "developer"), JSON.stringify(fullAdmin));

    const loaded = await loadRoles(sql, "saved", roles);
    const chief = loaded.find((role) => role.slug === "chief_estimator");
    assert.ok(chief);
    assert.equal(chief.defaults.estimate, "view");
    assert.equal(chief.defaults.job, "none");
    assert.equal(chief.defaults.time, "none");
    assert.equal(chief.defaults.material, "edit");
    assert.equal(chief.defaults.manufacture, "none");
    assert.equal(await stored(sql, "saved", "chief_estimator"), JSON.stringify(customChief));

    await seedSystemRoles(sql, "saved", roles);
    assert.equal(await stored(sql, "saved", "chief_estimator"), JSON.stringify(customChief));
    assert.equal(await stored(sql, "saved", "admin"), JSON.stringify(customAdmin));
    assert.equal(await stored(sql, "saved", "estimator"), JSON.stringify(customEstimator));
    assert.equal(await stored(sql, "saved", "it"), JSON.stringify(customIt));
  });

  it("seeds ROLE_DEFAULTS when the shop has no chief estimator row", async () => {
    const sql = await openDb();
    const roles = catalog();
    await seedSystemRoles(sql, "fresh", roles);
    const chief = roles.find((role) => role.slug === "chief_estimator")!;
    assert.deepEqual(chief.defaults, CHIEF_BUILT_IN);
    assert.equal(await stored(sql, "fresh", "chief_estimator"), JSON.stringify(chief.defaults));
    for (const slug of ["admin", "it_admin", "it", "estimator", "viewer", "owner", "developer"] as const) {
      const role = roles.find((item) => item.slug === slug)!;
      assert.equal(await stored(sql, "fresh", slug), JSON.stringify(role.defaults), slug);
    }
    const loaded = await loadRoles(sql, "fresh", roles);
    assert.equal(loaded.find((role) => role.slug === "chief_estimator")?.defaults.estimate, "admin");
    assert.equal(loaded.find((role) => role.slug === "chief_estimator")?.defaults.time, "edit");
    assert.equal(await stored(sql, "fresh", "chief_estimator"), JSON.stringify(CHIEF_BUILT_IN));
    assert.equal(await stored(sql, "fresh", "estimator"), JSON.stringify(roles.find((role) => role.slug === "estimator")!.defaults));
  });

  it("still lifts estimator and viewer time, and estimator manufacture, without touching other saved levels", async () => {
    const sql = await openDb();
    const roles = catalog();
    await putRole(sql, "repairs", "owner", "Owner", fullAdmin);
    await putRole(sql, "repairs", "developer", "Developer", fullAdmin);
    await putRole(sql, "repairs", "estimator", "Estimator", {
      estimate: "admin",
      job: "view",
      time: "none",
      manufacture: "none",
    });
    await putRole(sql, "repairs", "viewer", "Viewer", { estimate: "none", time: "none", job: "edit" });
    await putRole(sql, "repairs", "admin", "Admin", { estimate: "view", time: "none" });
    await seedSystemRoles(sql, "repairs", roles);
    const estimator = JSON.parse(await stored(sql, "repairs", "estimator")) as Record<string, string>;
    assert.equal(estimator.manufacture, "edit");
    assert.equal(estimator.time, "edit");
    assert.equal(estimator.estimate, "admin");
    assert.equal(estimator.job, "view");
    const viewer = JSON.parse(await stored(sql, "repairs", "viewer")) as Record<string, string>;
    assert.equal(viewer.time, "edit");
    assert.equal(viewer.estimate, "none");
    assert.equal(viewer.job, "edit");
    assert.equal(await stored(sql, "repairs", "admin"), JSON.stringify({ estimate: "view", time: "none" }));
  });

  it("saves none, view, edit, and admin for Engineering and reads each level back", async () => {
    assert.equal(CAD_MANAGER_DEFAULTS.engineering, "edit");
    const missing = withEngineeringAdmin({ job: "view" });
    assert.equal(missing.defaults.engineering, "edit");
    assert.equal(missing.changed, true);
    assert.equal(withEngineeringAdmin({ job: "view", engineering: "none" }).defaults.engineering, "none");
    assert.equal(withEngineeringAdmin({ job: "view", engineering: "admin" }).defaults.engineering, "admin");
    assert.equal(withEngineeringAdmin({ job: "view", engineering: "admin" }).changed, false);
    assert.equal(roleModuleGrantable({ id: "engineering", ready: false }), true);
    assert.equal(roleModuleGrantable({ id: "engineering", ready: true }), true);
    assert.equal(roleModuleGrantable({ id: "manufacture", ready: false }), true);
    assert.equal(roleModuleGrantable({ id: "receiving", ready: false }), true);
    assert.equal(roleModuleGrantable({ id: "shipping", ready: false }), true);
    assert.equal(roleModuleGrantable({ id: "me", ready: true }), false);
    const sql = await openDb();
    const grantable = ["estimate", "engineering"];
    for (const level of ["none", "view", "edit", "admin"] as const) {
      const slug = level === "edit" ? "cad_manager" : `shop-${level}`;
      const current = parseRoleDefaults({ estimate: "view" });
      const incoming = { ...current, engineering: level };
      const saved = applyRoleDefaultEdits(current, incoming, grantable);
      await putRole(sql, "shop", slug, slug === "cad_manager" ? "CAD Manager" : "Shop", saved);
      const back = parseRoleDefaults(await stored(sql, "shop", slug));
      assert.equal(back.engineering, level, slug);
      assert.equal(back.estimate, "view", slug);
    }
    assert.match(accessSrc, /applyRoleDefaultEdits\(/);
    assert.match(accessSrc, /roleModuleGrantable/);
  });
});

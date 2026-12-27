import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DEFAULT_ROLE_RANK } from "./contract-review-core.ts";
import {
  LABOR_LIST_TAB,
  LIST_TAB_CONFIRM,
  LIST_TAB_LABOR_STAYS,
  LIST_TAB_MATERIAL,
  LIST_TAB_RANK_DENIED,
  LIST_TAB_REMOVE_ITEMS,
  LIST_TAB_TAKEN,
  addListTabPlan,
  canManageListTabs,
  deleteListTabPlan,
  estimateChargeTabs,
  hideListTab,
  lineOnChargeTab,
  listTabActionState,
  listTabRank,
  readListTabs,
  renameListTabPlan,
  saveListTabLabel,
  visibleListTabs,
  type ListTab,
  type ListTabActor,
} from "./list-tabs-core.ts";

const root = join(import.meta.dirname, "..", "..");

function actor(partial: Partial<ListTabActor> & Pick<ListTabActor, "slug">): ListTabActor {
  return { label: partial.slug, rank: null, stored: false, ...partial };
}

function tab(partial: Partial<ListTab> & Pick<ListTab, "key">): ListTab {
  return {
    label: partial.key,
    custom: false,
    hidden: false,
    itemCount: 0,
    ...partial,
  };
}

describe("list tab rank", () => {
  it("uses a saved shop_roles.rank, and the default only when that cell is blank", () => {
    assert.equal(DEFAULT_ROLE_RANK.chief_estimator, 40);
    assert.equal(listTabRank(actor({ slug: "chief_estimator" })), 40);
    assert.equal(listTabRank(actor({ slug: "estimator" })), 20);
    assert.equal(listTabRank(actor({ slug: "owner" })), 100);
    assert.equal(listTabRank(actor({ slug: "developer" })), null);
    assert.equal(listTabRank(actor({ slug: "it_admin", label: "IT Admin" })), null);
    assert.equal(
      listTabRank(actor({ slug: "lead", label: "Engineering Supervisor", rank: null, stored: true })),
      40,
    );
    assert.equal(listTabRank(actor({ slug: "chief_estimator", rank: 10, stored: true })), 10);
    assert.equal(listTabRank(actor({ slug: "estimator", rank: 40, stored: true })), 40);
  });

  it("allows Chief Estimator or a higher rank, and nobody unranked", () => {
    assert.equal(canManageListTabs(actor({ slug: "chief_estimator" })), true);
    assert.equal(canManageListTabs(actor({ slug: "admin" })), true);
    assert.equal(canManageListTabs(actor({ slug: "owner" })), true);
    assert.equal(canManageListTabs(actor({ slug: "engineering_supervisor" })), true);
    assert.equal(canManageListTabs(actor({ slug: "branch_manager" })), true);
    assert.equal(canManageListTabs(actor({ slug: "president" })), true);
    assert.equal(canManageListTabs(actor({ slug: "business_manager" })), true);
    assert.equal(canManageListTabs(actor({ slug: "estimator" })), false);
    assert.equal(canManageListTabs(actor({ slug: "viewer" })), false);
    assert.equal(canManageListTabs(actor({ slug: "developer" })), false);
    assert.equal(canManageListTabs(actor({ slug: "it", label: "IT" })), false);
    assert.equal(canManageListTabs(actor({ slug: "lead", label: "Lead", rank: 40, stored: true })), true);
    assert.equal(canManageListTabs(actor({ slug: "lead", label: "Lead", rank: 39, stored: true })), false);
    assert.equal(canManageListTabs(actor({ slug: "chief_estimator", rank: 10, stored: true })), false);
  });
});

describe("list tab plans", () => {
  const tabs: ListTab[] = [
    tab({ key: "Labor", itemCount: 2 }),
    tab({ key: "Equipment", itemCount: 1 }),
    tab({ key: "Subcontract" }),
    tab({ key: "Tools", label: "Tools", custom: true }),
  ];

  it("hides the actions below Chief Estimator and explains Labor and a tab that still has items", () => {
    assert.deepEqual(listTabActionState({ canManage: false, key: "Equipment", itemCount: 0 }), {
      show: false,
      renameDisabled: true,
      deleteDisabled: true,
      note: "",
    });
    assert.equal(listTabActionState({ canManage: true, key: "Labor", itemCount: 0 }).note, LIST_TAB_LABOR_STAYS);
    assert.equal(listTabActionState({ canManage: true, key: "Labor", itemCount: 0 }).renameDisabled, true);
    assert.equal(listTabActionState({ canManage: true, key: "Equipment", itemCount: 3 }).note, LIST_TAB_REMOVE_ITEMS);
    assert.equal(listTabActionState({ canManage: true, key: "Equipment", itemCount: 3 }).deleteDisabled, true);
    assert.equal(listTabActionState({ canManage: true, key: "Equipment", itemCount: 3 }).renameDisabled, false);
    assert.equal(listTabActionState({ canManage: true, key: "Subcontract", itemCount: 0 }).deleteDisabled, false);
  });

  it("requires YES, keeps Labor, and refuses a tab that still has items", () => {
    assert.equal(renameListTabPlan({ tabs, key: "Equipment", label: "Gear", confirm: "yes" }).ok, false);
    assert.equal(
      (renameListTabPlan({ tabs, key: "Equipment", label: "Gear", confirm: "" }) as { error: string }).error,
      LIST_TAB_CONFIRM,
    );
    const renamed = renameListTabPlan({ tabs, key: "Equipment", label: "Gear", confirm: "YES" });
    assert.deepEqual(renamed, { ok: true, label: "Gear" });
    assert.equal(
      (renameListTabPlan({ tabs, key: "Labor", label: "Crew", confirm: "YES" }) as { error: string }).error,
      LIST_TAB_LABOR_STAYS,
    );
    assert.equal(
      (deleteListTabPlan({ tabs, key: "Equipment", confirm: "YES" }) as { error: string }).error,
      LIST_TAB_REMOVE_ITEMS,
    );
    assert.deepEqual(deleteListTabPlan({ tabs, key: "Subcontract", confirm: "YES" }), { ok: true, custom: false });
    assert.equal(
      (deleteListTabPlan({ tabs, key: "Labor", confirm: "YES" }) as { error: string }).error,
      LIST_TAB_LABOR_STAYS,
    );
  });

  it("refuses Material, Labor, and a name already on the list", () => {
    assert.equal((addListTabPlan({ tabs, label: "Material" }) as { error: string }).error, LIST_TAB_MATERIAL);
    assert.equal((addListTabPlan({ tabs, label: " labor " }) as { error: string }).error, LIST_TAB_LABOR_STAYS);
    assert.equal((addListTabPlan({ tabs, label: "gear" }) as { ok: boolean }).ok, true);
    assert.equal((addListTabPlan({ tabs, label: "Equipment" }) as { error: string }).error, LIST_TAB_TAKEN);
    const restored = addListTabPlan({
      tabs: [...tabs, tab({ key: "Freight", hidden: true })],
      label: "freight",
    });
    assert.deepEqual(restored, { ok: true, key: "Freight", label: "Freight", restore: true });
  });

  it("shows built-in tabs in order, drops a hidden one, and keeps a renamed label", () => {
    const rows = [
      tab({ key: "Labor" }),
      tab({ key: "Equipment", label: "Gear" }),
      tab({ key: "Subcontract", hidden: true }),
      tab({ key: "Tools", label: "Small tools", custom: true }),
    ];
    assert.deepEqual(
      visibleListTabs(rows).map((row) => row.label),
      ["Labor", "Gear", "Freight", "Permits & Fees", "Rental", "Demo", "Mobilization", "Travel", "Supervision", "Consumables", "Cleanup", "Bond", "Misc", "Small tools"],
    );
  });

  it("keeps Material, hides an empty deleted tab, and still shows it when the job has lines", () => {
    const shop = [
      tab({ key: "Labor" }),
      tab({ key: "Equipment", label: "Gear", hidden: true }),
      tab({ key: "Tools", label: "Small tools", custom: true }),
    ];
    const open = estimateChargeTabs({ shop, lineSections: [] }).map((row) => row.label);
    assert.equal(open[0], "Labor");
    assert.equal(open[1], "Material");
    assert.equal(open.includes("Gear"), false);
    assert.equal(open.includes("Equipment"), false);
    assert.equal(open.at(-1), "Small tools");
    const held = estimateChargeTabs({ shop, lineSections: ["Equipment"] }).map((row) => [row.key, row.label]);
    assert.ok(held.some((row) => row[0] === "Equipment" && row[1] === "Gear"));
    assert.equal(estimateChargeTabs({ shop: null, lineSections: [] }).some((row) => row.key === "Material"), true);
  });

  it("keeps a custom tab's lines off Misc", () => {
    const keys = ["Labor", "Material", "Equipment", "Misc", "Tools"];
    assert.equal(lineOnChargeTab("Tools", "Tools", keys), true);
    assert.equal(lineOnChargeTab("Tools", "Misc", keys), false);
    assert.equal(lineOnChargeTab("Loose", "Misc", keys), true);
    assert.equal(lineOnChargeTab("Equipment night", "Equipment", keys), true);
    assert.equal(lineOnChargeTab("Labor", "Labor", keys), true);
  });
});

describe("list tab screen", () => {
  it("asks for YES, explains an occupied tab, and checks rank on the server", () => {
    const lists = readFileSync(join(root, "src/routes/lists.tsx"), "utf8");
    const server = readFileSync(join(root, "src/lib/list-tabs.ts"), "utf8");
    const lines = readFileSync(join(root, "src/components/line-items.tsx"), "utf8");
    assert.match(lists, /data-testid="list-tab-rename"/);
    assert.match(lists, /data-testid="list-tab-delete"/);
    assert.match(lists, /data-testid="list-tab-confirm"/);
    assert.match(lists, /Type YES to/);
    assert.match(lists, /listTabActionState/);
    assert.match(lists, /canManage/);
    assert.match(lists, /tab === "Labor"/);
    assert.match(server, /renameShopTab[\s\S]*authMiddleware/);
    assert.match(server, /deleteShopTab[\s\S]*authMiddleware/);
    assert.match(server, /addShopTab[\s\S]*authMiddleware/);
    assert.match(server, /canManageListTabs/);
    assert.match(server, /throw new Error\(LIST_TAB_RANK_DENIED\)/);
    assert.match(LIST_TAB_RANK_DENIED, /Chief Estimator or higher/);
    assert.match(lines, /estimateChargeTabs/);
    assert.match(lines, /lineOnChargeTab/);
    assert.doesNotMatch(`${lists}\n${server}`, /BOSS/);
  });
});

describe("list tab rows", () => {
  it("renames the label, refuses Labor, and hides an empty tab", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table tab_items (
        id serial primary key,
        user_id text not null,
        section text not null,
        code text not null default '',
        name text not null,
        description text not null default '',
        uom text not null default 'ea',
        unit_cost double precision not null default 0,
        sort_order int not null default 0,
        active boolean not null default true
      );
    `);
    await db.exec(readFileSync(join(root, "migrations/0207_list_tabs.sql"), "utf8"));
    const q = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
    await db.query(`insert into tab_items (user_id, section, name) values ('shop', 'Equipment', 'Lift')`);
    const before = await readListTabs(q, "shop");
    assert.equal(before.find((row) => row.key === "Equipment")?.itemCount, 1);
    assert.equal(before.find((row) => row.key === "Labor")?.label, "Labor");
    const plan = renameListTabPlan({ tabs: before, key: "Equipment", label: "Gear", confirm: "YES" });
    assert.equal(plan.ok, true);
    if (!plan.ok) return;
    await saveListTabLabel(q, "shop", "Equipment", plan.label, false);
    const renamed = await readListTabs(q, "shop");
    assert.equal(renamed.find((row) => row.key === "Equipment")?.label, "Gear");
    assert.equal(renamed.find((row) => row.key === "Equipment")?.itemCount, 1);
    const blocked = deleteListTabPlan({ tabs: renamed, key: "Equipment", confirm: "YES" });
    assert.equal(blocked.ok, false);
    await db.query(`delete from tab_items where user_id = 'shop' and section = 'Equipment'`);
    const empty = await readListTabs(q, "shop");
    const drop = deleteListTabPlan({ tabs: empty, key: "Equipment", confirm: "YES" });
    assert.deepEqual(drop, { ok: true, custom: false });
    if (!drop.ok) return;
    await hideListTab(q, "shop", "Equipment", drop.custom);
    const left = visibleListTabs(await readListTabs(q, "shop"));
    assert.equal(left.some((row) => row.key === "Equipment"), false);
    assert.equal(left.some((row) => row.key === "Labor"), true);
    await assert.rejects(
      hideListTab(q, "shop", "Labor", false),
      /list_tabs_labor_chk|check constraint/i,
    );
  });
});

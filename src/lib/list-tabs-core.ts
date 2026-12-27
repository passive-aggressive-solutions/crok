/**
 * Shop list tabs on /lists. Built-in charge tabs keep their key (Labor,
 * Equipment, …) so hour rates, totals, and business tabs do not move when
 * the label changes. Labor cannot be renamed or deleted.
 *
 * Rank comes from shop_roles.rank (migration 0204). A stored number wins.
 * A blank rank, or no row yet, uses defaultRankFor. Chief Estimator is 40.
 * roleMeetsSlot is the "at or above" check. Developer, IT, and Viewer stay
 * unranked unless the shop saved a rank at or above that floor.
 */
import type { Query } from "./accounting-core.ts";
import {
  DEFAULT_ROLE_RANK,
  defaultRankFor,
  roleListKey,
  roleMeetsSlot,
} from "./contract-review-core.ts";
import { SECTION_GROUPS, groupOf } from "./sections.ts";

export const LIST_TAB_LABEL_MAX = 40;
export const LABOR_LIST_TAB = "Labor";
export const MATERIAL_LIST_TAB = "Material";
export const LIST_TAB_YES = "YES";
export const LIST_TAB_REMOVE_ITEMS = "Remove all items first.";
export const LIST_TAB_LABOR_STAYS = "Labor stays. Hour rates use this tab.";
export const LIST_TAB_RANK_DENIED = "Only a Chief Estimator or higher can rename or delete a list tab.";
export const LIST_TAB_CONFIRM = "Type YES to continue.";
export const LIST_TAB_MATERIAL = "Material stays in the Material editor.";
export const LIST_TAB_TAKEN = "That name is already a list tab.";
export const LIST_TAB_BLANK = "Type a tab name.";
export const LIST_TAB_SAME = "That is already the name.";

export type ListTab = {
  key: string;
  label: string;
  custom: boolean;
  hidden: boolean;
  itemCount: number;
};

export type ListTabActor = {
  slug: string;
  label: string;
  /** shop_roles.rank when the row exists. Null when the column is blank. */
  rank: number | null;
  /** True when a shop_roles row was read for this slug. */
  stored: boolean;
};

const BUILT_IN = SECTION_GROUPS.filter((name) => name !== MATERIAL_LIST_TAB);

export function builtInListTabs(): string[] {
  return [...BUILT_IN];
}

export function cleanListTabLabel(raw: unknown): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, LIST_TAB_LABEL_MAX);
}

export function listTabConfirmed(typed: string): boolean {
  return typed.trim() === LIST_TAB_YES;
}

/** Rank used for the gate. A saved number wins, including a number below Chief Estimator. */
export function listTabRank(actor: ListTabActor): number | null {
  if (actor.stored && actor.rank != null && Number.isFinite(actor.rank)) return actor.rank;
  return defaultRankFor(actor.slug, actor.label);
}

/** Chief Estimator (rank 40) or a higher saved rank. */
export function canManageListTabs(actor: ListTabActor): boolean {
  return roleMeetsSlot({
    roleKey: roleListKey(actor.slug, actor.label),
    rank: listTabRank(actor),
    listed: [],
    floor: DEFAULT_ROLE_RANK.chief_estimator,
  });
}

export function isLaborListTab(key: string): boolean {
  return key === LABOR_LIST_TAB;
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function reserved(label: string): string | null {
  if (sameName(label, MATERIAL_LIST_TAB)) return LIST_TAB_MATERIAL;
  if (sameName(label, LABOR_LIST_TAB)) return LIST_TAB_LABOR_STAYS;
  return null;
}

function visibleConflict(tabs: readonly ListTab[], label: string, exceptKey: string): boolean {
  return tabs.some((tab) => !tab.hidden && tab.key !== exceptKey && (sameName(tab.label, label) || sameName(tab.key, label)));
}

export function listTabActionState(input: {
  canManage: boolean;
  key: string;
  itemCount: number;
}): { show: boolean; renameDisabled: boolean; deleteDisabled: boolean; note: string } {
  if (!input.canManage) return { show: false, renameDisabled: true, deleteDisabled: true, note: "" };
  if (isLaborListTab(input.key)) {
    return { show: true, renameDisabled: true, deleteDisabled: true, note: LIST_TAB_LABOR_STAYS };
  }
  if (input.itemCount > 0) {
    return { show: true, renameDisabled: false, deleteDisabled: true, note: LIST_TAB_REMOVE_ITEMS };
  }
  return { show: true, renameDisabled: false, deleteDisabled: false, note: "" };
}

export function renameListTabPlan(input: {
  tabs: readonly ListTab[];
  key: string;
  label: string;
  confirm: string;
}): { ok: true; label: string } | { ok: false; error: string } {
  if (!listTabConfirmed(input.confirm)) return { ok: false, error: LIST_TAB_CONFIRM };
  const current = input.tabs.find((tab) => tab.key === input.key);
  if (!current || current.hidden) return { ok: false, error: "That tab is not on the list." };
  if (isLaborListTab(current.key)) return { ok: false, error: LIST_TAB_LABOR_STAYS };
  const label = cleanListTabLabel(input.label);
  if (!label) return { ok: false, error: LIST_TAB_BLANK };
  const blocked = reserved(label);
  if (blocked && !sameName(label, current.key)) return { ok: false, error: blocked };
  if (label === current.label) return { ok: false, error: LIST_TAB_SAME };
  if (visibleConflict(input.tabs, label, current.key)) return { ok: false, error: LIST_TAB_TAKEN };
  return { ok: true, label };
}

export function deleteListTabPlan(input: {
  tabs: readonly ListTab[];
  key: string;
  confirm: string;
}): { ok: true; custom: boolean } | { ok: false; error: string } {
  if (!listTabConfirmed(input.confirm)) return { ok: false, error: LIST_TAB_CONFIRM };
  const current = input.tabs.find((tab) => tab.key === input.key);
  if (!current || current.hidden) return { ok: false, error: "That tab is not on the list." };
  if (isLaborListTab(current.key)) return { ok: false, error: LIST_TAB_LABOR_STAYS };
  if (current.itemCount > 0) return { ok: false, error: LIST_TAB_REMOVE_ITEMS };
  return { ok: true, custom: current.custom };
}

export function addListTabPlan(input: {
  tabs: readonly ListTab[];
  label: string;
}): { ok: true; key: string; label: string; restore: boolean } | { ok: false; error: string } {
  const label = cleanListTabLabel(input.label);
  if (!label) return { ok: false, error: LIST_TAB_BLANK };
  const blocked = reserved(label);
  if (blocked) return { ok: false, error: blocked };
  if (visibleConflict(input.tabs, label, "")) return { ok: false, error: LIST_TAB_TAKEN };
  const hiddenBuiltIn = input.tabs.find((tab) => !tab.custom && tab.hidden && sameName(tab.key, label));
  if (hiddenBuiltIn) return { ok: true, key: hiddenBuiltIn.key, label: hiddenBuiltIn.key, restore: true };
  const hiddenCustom = input.tabs.find((tab) => tab.custom && tab.hidden && sameName(tab.key, label));
  if (hiddenCustom) return { ok: true, key: hiddenCustom.key, label, restore: true };
  return { ok: true, key: label, label, restore: false };
}

/** Tabs the Lists page shows. Built-ins stay in their order. Custom tabs follow. */
export function visibleListTabs(tabs: readonly ListTab[]): ListTab[] {
  const byKey = new Map(tabs.map((tab) => [tab.key, tab]));
  const out: ListTab[] = [];
  for (const key of BUILT_IN) {
    const row = byKey.get(key);
    if (row?.hidden) continue;
    out.push(row ?? { key, label: key, custom: false, hidden: false, itemCount: 0 });
  }
  for (const tab of tabs) {
    if (!tab.custom || tab.hidden || BUILT_IN.includes(tab.key as (typeof BUILT_IN)[number])) continue;
    out.push(tab);
  }
  return out;
}

/**
 * Estimate charge tabs. Material always stays. A hidden list tab stays on a
 * job that already has lines in that category. A null shop list is the
 * built-in set, used while the names are still loading.
 */
export function estimateChargeTabs(input: {
  shop: readonly ListTab[] | null;
  lineSections: readonly string[];
}): { key: string; label: string }[] {
  if (!input.shop) return SECTION_GROUPS.map((key) => ({ key, label: key }));
  const byKey = new Map(input.shop.map((tab) => [tab.key, tab]));
  const usedExact = new Set(input.lineSections);
  const usedGroup = new Set(input.lineSections.map((section) => groupOf(section)));
  const out: { key: string; label: string }[] = [];
  for (const key of SECTION_GROUPS) {
    if (key === MATERIAL_LIST_TAB) {
      out.push({ key, label: key });
      continue;
    }
    const row = byKey.get(key);
    if (row?.hidden && !usedGroup.has(key)) continue;
    out.push({ key, label: row?.label || key });
  }
  for (const tab of input.shop) {
    if (!tab.custom || BUILT_IN.includes(tab.key as (typeof BUILT_IN)[number])) continue;
    if (tab.hidden && !usedExact.has(tab.key)) continue;
    out.push({ key: tab.key, label: tab.label || tab.key });
  }
  return out;
}

/**
 * Which lines belong on a charge tab. A custom tab keeps its own lines.
 * They do not also fall into Misc.
 */
export function lineOnChargeTab(section: string, tab: string, keys: readonly string[]): boolean {
  if (section === tab) return true;
  const group = groupOf(section);
  if (group !== tab) return false;
  if (keys.includes(section) && section !== group) return false;
  return true;
}

function flag(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

type StoredTab = {
  tab_key: string;
  label: string;
  hidden: boolean | string | number;
  custom: boolean | string | number;
};

export async function listTabsReady(q: Query): Promise<boolean> {
  const reg = await q<{ t: string | null }>(`select to_regclass('public.list_tabs')::text as t`);
  return Boolean(reg[0]?.t);
}

export async function hiddenListTabKeys(q: Query, shopId: string): Promise<Set<string>> {
  if (!(await listTabsReady(q))) return new Set();
  const rows = await q<{ tab_key: string }>(
    `select tab_key from list_tabs where shop_id = $1 and hidden = true`,
    [shopId],
  );
  return new Set(rows.map((row) => row.tab_key));
}

export async function readListTabs(q: Query, shopId: string): Promise<ListTab[]> {
  const counts = new Map<string, number>();
  const items = await q<{ t: string | null }>(`select to_regclass('public.tab_items')::text as t`);
  if (items[0]?.t) {
    const rows = await q<{ section: string; n: number }>(
      `select section, count(*)::int as n from tab_items where user_id = $1 group by section`,
      [shopId],
    );
    for (const row of rows) counts.set(row.section, Number(row.n) || 0);
  }
  const stored: StoredTab[] = (await listTabsReady(q))
    ? await q<StoredTab>(
        `select tab_key, label, hidden, custom
           from list_tabs
          where shop_id = $1
          order by created_at, tab_key`,
        [shopId],
      )
    : [];
  const seen = new Set<string>();
  const out: ListTab[] = [];
  for (const row of stored) {
    if (!row.tab_key || seen.has(row.tab_key)) continue;
    seen.add(row.tab_key);
    out.push({
      key: row.tab_key,
      label: cleanListTabLabel(row.label) || row.tab_key,
      custom: flag(row.custom),
      hidden: flag(row.hidden),
      itemCount: counts.get(row.tab_key) ?? 0,
    });
  }
  for (const [section, itemCount] of counts) {
    if (seen.has(section) || section === MATERIAL_LIST_TAB) continue;
    if (BUILT_IN.includes(section as (typeof BUILT_IN)[number])) continue;
    out.push({ key: section, label: section, custom: true, hidden: false, itemCount });
  }
  for (const key of BUILT_IN) {
    const row = out.find((tab) => tab.key === key);
    if (row) {
      row.itemCount = counts.get(key) ?? 0;
      row.custom = false;
      continue;
    }
    out.push({ key, label: key, custom: false, hidden: false, itemCount: counts.get(key) ?? 0 });
  }
  return out;
}

export async function saveListTabLabel(q: Query, shopId: string, key: string, label: string, custom: boolean): Promise<void> {
  await q(
    `insert into list_tabs (shop_id, tab_key, label, hidden, custom)
     values ($1, $2, $3, false, $4)
     on conflict (shop_id, tab_key) do update
       set label = excluded.label,
           hidden = false`,
    [shopId, key, label, custom],
  );
}

export async function hideListTab(q: Query, shopId: string, key: string, custom: boolean): Promise<void> {
  await q(
    `insert into list_tabs (shop_id, tab_key, label, hidden, custom)
     values ($1, $2, $2, true, $3)
     on conflict (shop_id, tab_key) do update
       set hidden = true`,
    [shopId, key, custom],
  );
}

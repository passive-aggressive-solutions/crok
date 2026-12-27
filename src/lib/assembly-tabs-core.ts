/**
 * Tabs on the Assemblies list. A tab is a source catalog, plus All and Other.
 * Labels are per company. Chief Estimator, Owner, Developer, and an estimate admin can rename them.
 */
import type { Query } from "./accounting-core.ts";

export const ALL_ASSEMBLY_TAB = "all";
export const OTHER_ASSEMBLY_TAB = "other";
export const GVOSS_TAB = "GVOSS All Templates";

const LABEL_MAX = 80;

export type AssemblyTab = {
  key: string;
  label: string;
  count: number;
};

export function canRenameAssemblyTabs(me: {
  role: string;
  isOwner?: boolean;
  isDeveloper?: boolean;
  access?: Record<string, string | undefined> | null;
}): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  const role = me.role.trim().toLowerCase().replace(/\s+/g, "_");
  if (role === "owner" || role === "chief_estimator" || role === "developer") return true;
  return (me.access?.estimate ?? "none") === "admin";
}

export function defaultAssemblyTabLabel(key: string): string {
  if (key === ALL_ASSEMBLY_TAB) return "All";
  if (key === OTHER_ASSEMBLY_TAB) return "Other";
  return key;
}

export function cleanAssemblyTabLabel(raw: unknown): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, LABEL_MAX);
}

/** Catalog tab: assemblies tagged with that catalog. Other: no tag. All: every assembly. */
export function assemblyInTab(catalogs: readonly string[], tab: string): boolean {
  if (!tab || tab === ALL_ASSEMBLY_TAB) return true;
  const names = catalogs.map((name) => name.trim()).filter(Boolean);
  if (tab === OTHER_ASSEMBLY_TAB) return names.length === 0;
  return names.includes(tab);
}

/**
 * All, then each source catalog that has an assembly (GVOSS first), then Other.
 * GVOSS All Templates is always a tab, even before the first kit.
 */
export function buildAssemblyTabs(input: {
  catalogs: readonly (readonly string[])[];
  labels: Readonly<Record<string, string>>;
}): AssemblyTab[] {
  const tagged = new Map<string, number>();
  let other = 0;
  for (const catalogs of input.catalogs) {
    const names = [...new Set(catalogs.map((name) => name.trim()).filter(Boolean))];
    if (!names.length) {
      other += 1;
      continue;
    }
    for (const name of names) tagged.set(name, (tagged.get(name) ?? 0) + 1);
  }
  const keys = new Set<string>(tagged.keys());
  keys.add(GVOSS_TAB);
  const catalogs = [...keys].sort((a, b) => {
    if (a === GVOSS_TAB) return -1;
    if (b === GVOSS_TAB) return 1;
    return a.localeCompare(b);
  });
  const ordered = [ALL_ASSEMBLY_TAB, ...catalogs, OTHER_ASSEMBLY_TAB];
  return ordered.map((key) => ({
    key,
    label: cleanAssemblyTabLabel(input.labels[key]) || defaultAssemblyTabLabel(key),
    count: key === ALL_ASSEMBLY_TAB ? input.catalogs.length : key === OTHER_ASSEMBLY_TAB ? other : (tagged.get(key) ?? 0),
  }));
}

export async function readAssemblyTabLabels(q: Query, shopId: string): Promise<Record<string, string>> {
  const reg = await q<{ t: string | null }>(`select to_regclass('assembly_tab_labels')::text as t`);
  if (!reg[0]?.t) return {};
  const rows = await q<{ tab_key: string; label: string }>(
    `select tab_key, label from assembly_tab_labels where shop_id = $1`,
    [shopId],
  );
  const out: Record<string, string> = {};
  for (const row of rows) {
    const label = cleanAssemblyTabLabel(row.label);
    if (row.tab_key && label) out[row.tab_key] = label;
  }
  return out;
}

export async function saveAssemblyTabLabel(q: Query, shopId: string, key: string, label: string): Promise<void> {
  const tab = key.trim().slice(0, 120);
  const text = cleanAssemblyTabLabel(label);
  if (!tab || !text) throw new Error("Type a tab name.");
  await q(
    `insert into assembly_tab_labels (shop_id, tab_key, label)
     values ($1, $2, $3)
     on conflict (shop_id, tab_key) do update set label = excluded.label`,
    [shopId, tab, text],
  );
}

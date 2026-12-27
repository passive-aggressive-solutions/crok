import type { Query } from "./approvals-settings.ts";
import type { Approver } from "./approvals-core.ts";

/** Shop role label for routing. A missing table or slug leaves it blank. */
export async function roleLabelFor(q: Query, shopId: string, role: string): Promise<string> {
  try {
    const rows = await q<{ label: string }>(
      `select label from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, role],
    );
    return rows[0]?.label ?? "";
  } catch {
    return "";
  }
}

function flagOn(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

/** The People flag. Missing column (before migration 0170) is off, not an error. */
export async function employeeIsManager(q: Query, shopId: string, userId: string): Promise<boolean> {
  const col = await q<{ c: string | null }>(
    `select column_name as c from information_schema.columns
      where table_schema = 'public' and table_name = 'employees' and column_name = 'is_manager'
      limit 1`,
  ).catch(() => [] as { c: string | null }[]);
  if (!col[0]?.c) return false;
  const rows = await q<{ is_manager: boolean }>(
    `select is_manager from employees where shop_id = $1 and user_id = $2 limit 1`,
    [shopId, userId],
  );
  return flagOn(rows[0]?.is_manager);
}

export async function approverWithLabel(
  q: Query,
  userId: string,
  shopId: string,
  me: { role: string; isOwner: boolean; isDeveloper: boolean },
): Promise<Approver> {
  return {
    userId,
    shopId,
    role: me.role,
    roleLabel: await roleLabelFor(q, shopId, me.role),
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
    isManager: await employeeIsManager(q, shopId, userId),
  };
}

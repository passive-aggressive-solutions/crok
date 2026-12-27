/**
 * Server-side shop + role guard for Jobs-screen data. Every caller resolves its own shop on
 * the server; a job id from another shop answers "not on this shop".
 */
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { getSql } from "@/lib/db";
import { shopUserIds } from "@/lib/approvals-settings";
import type { Query } from "@/lib/accounting-core";
import { bypassesShopFilter, type ShopScope } from "@/lib/job-guard-core";
import { guardJobFileAccess, type JobFileNotFound, type JobFileTarget } from "@/lib/job-file-guard";
import { guardFieldJobAccess, type ShopActor } from "@/lib/job-shop-actions";

export async function shopUsersFor(userId: string): Promise<{ shopId: string; users: string[] }> {
  const [shopId, sql] = await Promise.all([shopIdFor(userId), getSql()]);
  const q: Query = (text, params) => sql.query(text, params);
  return { shopId, users: await shopUserIds(q, { shopId, userId }) };
}

/** Shop user list. bypass is set only for the platform developer account. */
export async function shopScopeFor(userId: string): Promise<ShopScope & { users: string[] }> {
  const [me, base] = await Promise.all([shopAccessFor(userId), shopUsersFor(userId)]);
  return { shopId: base.shopId, users: base.users, bypass: bypassesShopFilter(me) };
}

/**
 * Refuse a job that is not on the caller's shop. Mode "edit" also refuses view-only callers;
 * "view" needs Job view; "shop" is only the shop check (pickers used by Time and Expense).
 */
export async function guardFieldJob(userId: string, fieldJobId: number, mode: "shop" | "view" | "edit"): Promise<void> {
  const me = await shopAccessFor(userId);
  const { shopId, users } = await shopUsersFor(userId);
  const scope = { shopId, users, bypass: bypassesShopFilter(me) };
  const sql = await getSql();
  const q: Query = (text, params) => sql.query(text, params);
  const actor: ShopActor = {
    role: me.role,
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
    platformDeveloper: me.platformDeveloper,
    access: me.access,
  };
  await guardFieldJobAccess(q, actor, scope, fieldJobId, mode);
}

/**
 * Job file actions: the job is on the caller's shop, and any file or folder
 * belongs to that job. Another shop's id answers the same not-found a missing
 * id would. Call this before reading bytes or changing rows. Role checks stay
 * with the caller and still run first.
 */
export async function guardCallerJobFiles(
  userId: string,
  sql: { query(text: string, params?: unknown[]): Promise<unknown[]> },
  target: JobFileTarget,
  notFound?: JobFileNotFound,
): Promise<ShopScope & { users: string[] }> {
  const scope = await shopScopeFor(userId);
  const q = ((text: string, params?: unknown[]) => sql.query(text, params)) as Query;
  await guardJobFileAccess(q, scope, target, notFound);
  return scope;
}

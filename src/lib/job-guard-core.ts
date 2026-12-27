/**
 * Shop and role rules for the Jobs screen's job data (cost codes, job material, purchase
 * requests, job details). Pure, no I/O, so node --test can import it.
 *
 * - A field job belongs to a shop when its user_id is one of the shop's user ids, or its
 *   shop_id is that shop (jobs opened under an id that is not on the employee list).
 * - Owner and Admin are per-shop roles. They see every job on their own shop, whatever
 *   the user_id, and another shop answers "not on this shop".
 * - Only the platform developer account may skip the shop filter. Projects have no
 *   shop_id, so that bypass is how a platform developer's proposals stay visible.
 * - Reading needs Job access of at least "view"; changing needs "edit" or "admin".
 *   Owners and developers can always change a job on their own shop.
 *   The admin role uses its Job access level. View-only is refused.
 */
import { asLevel, type JobLevel } from "./job-scope-core.ts";

export type JobCaller = { role: string; isOwner: boolean; isDeveloper: boolean; access?: Record<string, string | undefined> };

const RANK: Record<JobLevel, number> = { none: 0, view: 1, edit: 2, admin: 3 };

export const JOB_VIEW_ONLY_MESSAGE = "You can view this job but not change it. Ask the owner for Job edit access.";
export const JOB_NOT_IN_SHOP_MESSAGE = "That job is not on this shop.";

export function jobAccessLevel(c: JobCaller): JobLevel {
  if (c.isOwner || c.isDeveloper) return "admin";
  const r = c.role.trim().toLowerCase();
  if (r === "owner" || r === "developer") return "admin";
  return asLevel(c.access?.job);
}

export function canViewJobs(c: JobCaller): boolean {
  return RANK[jobAccessLevel(c)] >= RANK.view;
}

export function canEditJobs(c: JobCaller): boolean {
  return RANK[jobAccessLevel(c)] >= RANK.edit;
}

/** Is this field job (by its user_id) on the caller's shop? */
export function jobOwnerInShop(jobUserId: string | null | undefined, shopUsers: readonly string[]): boolean {
  return Boolean(jobUserId) && shopUsers.includes(String(jobUserId));
}

export type ShopScope = { users: readonly string[]; shopId: string; bypass?: boolean };

/**
 * Cross-shop skip. Owner and Admin are per-shop and never skip the filter; a shop role
 * named developer does not either. Only the platform developer account
 * (`platformDeveloper` from shopAccessFor: the developer email or the dev-user session)
 * may see jobs on other shops.
 */
export function bypassesShopFilter(me: {
  isOwner?: boolean;
  isDeveloper?: boolean;
  role?: string | null;
  platformDeveloper?: boolean;
}): boolean {
  return me.platformDeveloper === true;
}

/**
 * Field job is on this shop when the caller bypasses, the job's shop_id is the shop,
 * or its user_id is one of the shop's user ids. Same predicate as
 * `($bypass::boolean or user_id = any($users) or shop_id = $shopId)`.
 */
export function fieldJobOnShop(
  job: { userId?: string | null; shopId?: string | null },
  scope: ShopScope,
): boolean {
  if (scope.bypass) return true;
  if (job.shopId != null && job.shopId !== "" && job.shopId === scope.shopId) return true;
  return jobOwnerInShop(job.userId, scope.users);
}

/**
 * Projects have no shop_id. The platform developer bypasses; everyone else, including
 * a shop owner or admin, must own the row via a shop user id.
 */
export function projectOnShop(projectUserId: string | null | undefined, scope: ShopScope): boolean {
  if (scope.bypass) return true;
  return jobOwnerInShop(projectUserId, scope.users);
}

/** Labor (and labour) estimate lines are hours, not things to buy. */
export function isLaborSection(section: string | null | undefined): boolean {
  return /^\s*labou?r\s*$/i.test(String(section ?? ""));
}

/** Receipt picker: only lines still waiting on a receipt (not requested-and-pending, not already received). */
export function receiptPickable(status: string): boolean {
  return status !== "received" && status !== "requested";
}

/**
 * The number on Expense and approvals. A field job and its estimate can carry different numbers;
 * people asked for the field job number. The estimate number is the fallback when there is no field job.
 */
export function displayJobNumber(fieldNumber: string | null | undefined, estimateNumber: string | null | undefined): string {
  const field = String(fieldNumber ?? "").trim();
  const estimate = String(estimateNumber ?? "").trim();
  return field || estimate;
}

/** Next shop-wide job number: YYYY-000001 after the highest one already used that year. */
export function nextJobNumber(year: number, highestSeq: number): string {
  return `${year}-${String(Math.max(0, Math.floor(highestSeq)) + 1).padStart(6, "0")}`;
}

/** Postgres unique_violation (two callers took the same next number at once). */
export function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === "23505" || /duplicate key value/i.test(String((err as Error)?.message ?? err));
}

/**
 * Take the next number race-safely: `attempt` reads the highest number and inserts; it returns
 * null (or throws a unique violation) when another caller won that number, and we try again.
 */
export async function takeNextNumber<T>(attempt: (tryNo: number) => Promise<T | null>, tries = 8): Promise<T> {
  for (let i = 0; i < tries; i++) {
    try {
      const got = await attempt(i);
      if (got !== null) return got;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
    }
  }
  throw new Error("Could not take the next job number. Try again.");
}

export const RECEIPT_TBD_MESSAGE = "Pick a real cost code (not TBD) for this receipt before you submit it.";

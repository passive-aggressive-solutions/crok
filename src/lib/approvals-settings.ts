/**
 * Core approvals switch and settings. No Accounting import: Approvals and Time read this,
 * and Accounting only adds its own approval effects (ledger posting) on top.
 *
 * Resolution order: the shop's approval_settings row, else the company-wide '*' row, else the
 * old switch (the 0045 approval columns exist). Approvals can only be on when those columns
 * exist, whatever the setting says.
 *
 * Effective rule
 * --------------
 * A type is in the approval flow only when the master switch is on AND that type's switch is on:
 *   timesheets wait  <=> timesheetApprovalsOn  (enabled && timesheets)
 *   receipts wait    <=> receiptApprovalsOn    (enabled && receipts)
 *
 * The queue, week submit, labor posting, receipt ingest, and receipt posting all use that
 * type rule for one shop. They do not use the master switch by itself.
 *
 * When a type is off, new items of that type are not left waiting:
 *   - a timesheet week is stored approved (not submitted), so labor does not wait
 *   - a receipt is stored approved and may post at upload
 *   - neither type is listed in the approvals queue
 * A receipt therefore cannot post at upload and still sit pending. When a type is on, items
 * stay pending until a supervisor approves them, and receipts do not post at upload.
 *
 * Saves write the caller's shop row only. The platform developer is the exception and writes
 * the company '*' row (the default a shop inherits until it saves its own). An owner or admin
 * of another shop cannot write this shop's row.
 */
export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export type ApprovalSettings = { enabled: boolean; timesheets: boolean; receipts: boolean; source: "shop" | "default" | "legacy" };

export class ApprovalSettingsError extends Error {}

export const SETTINGS_FORBIDDEN = "Only an owner or admin can change approval settings.";
export const CROSS_SHOP_SETTINGS = "You can only change approval settings for your own shop.";

/** Who is saving. platformDeveloper is the developer email or the dev-user session, not a shop role. */
export type SettingsActor = {
  userId: string;
  shopId: string;
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
  platformDeveloper: boolean;
};

let columnsSeen = false;

/** The old Accounting switch: migration 0045's approval columns are all present. */
export async function approvalColumnsReady(q: Query): Promise<boolean> {
  if (columnsSeen) return true;
  const r = await q<{ n: number }>(
    `select count(*)::int as n from information_schema.columns
     where (table_name, column_name) in (('expense_items', 'approval_status'), ('account_items', 'approval_status'),
                                         ('time_weeks', 'status'), ('employees', 'supervisor_employee_id'))`,
  );
  if (Number(r[0]?.n ?? 0) >= 4) columnsSeen = true;
  return columnsSeen;
}

/** Pure: combine the stored rows with the column check. */
export function resolveApprovalSettings(
  rows: { shop_id: string; enabled: boolean; timesheets: boolean; receipts: boolean }[],
  shopId: string | undefined,
  columnsReady: boolean,
): ApprovalSettings {
  const row = (shopId ? rows.find((r) => r.shop_id === shopId) : undefined) ?? rows.find((r) => r.shop_id === "*");
  if (!row) return { enabled: columnsReady, timesheets: true, receipts: true, source: "legacy" };
  return {
    enabled: Boolean(row.enabled) && columnsReady,
    timesheets: Boolean(row.timesheets),
    receipts: Boolean(row.receipts),
    source: row.shop_id === "*" ? "default" : "shop",
  };
}

export async function approvalSettings(q: Query, shopId?: string): Promise<ApprovalSettings> {
  const ready = await approvalColumnsReady(q);
  let rows: { shop_id: string; enabled: boolean; timesheets: boolean; receipts: boolean }[] = [];
  try {
    rows = await q(`select shop_id, enabled, timesheets, receipts from approval_settings where shop_id = any($1::text[])`, [["*", ...(shopId ? [shopId] : [])]]);
  } catch {
    rows = []; // 0066 not applied yet: old switch
  }
  return resolveApprovalSettings(rows, shopId, ready);
}

/** Master switch for one shop (shop row, else '*', else the legacy column check). */
export async function approvalsOn(q: Query, shopId?: string): Promise<boolean> {
  return (await approvalSettings(q, shopId)).enabled;
}

/**
 * Roles that may post to the books and see every pending receipt (was accounting-core).
 * Exact slugs only: a custom role such as "purchasing-admin" or "it_admin" is not a posting role.
 */
export const POSTING_ROLES = ["owner", "admin", "accounting"] as const;
export function isPostingRole(role: string): boolean {
  const r = role.trim().toLowerCase();
  return (POSTING_ROLES as readonly string[]).includes(r);
}

/** Every user id in the shop, plus the shop and the caller (was accounting-core). */
export async function shopUserIds(q: Query, v: { shopId: string; userId: string; canEdit?: boolean }): Promise<string[]> {
  const rows = await q<{ user_id: string }>(
    `select distinct user_id from employees where shop_id = $1 and user_id is not null and user_id <> ''`,
    [v.shopId],
  ).catch(() => [] as { user_id: string }[]);
  return [...new Set([v.shopId, v.userId, ...rows.map((r) => r.user_id)])];
}

/** Timesheets wait for a supervisor: master on and the timesheet switch on, for this shop. */
export async function timesheetApprovalsOn(q: Query, shopId?: string): Promise<boolean> {
  const s = await approvalSettings(q, shopId);
  return s.enabled && s.timesheets;
}

/** Receipts wait for a supervisor: master on and the receipt switch on, for this shop. */
export async function receiptApprovalsOn(q: Query, shopId?: string): Promise<boolean> {
  const s = await approvalSettings(q, shopId);
  return s.enabled && s.receipts;
}

/** Status stored on a new timesheet week. Submitted only while timesheet approval is on. */
export function timesheetWeekStatus(typeOn: boolean): "submitted" | "approved" {
  return typeOn ? "submitted" : "approved";
}

/**
 * Status stored on a new receipt. Pending only while receipt approval is on.
 * When it is off the row is approved in the same step that posts it, so it does not sit pending.
 */
export function receiptApprovalStatus(typeOn: boolean): "pending" | "approved" {
  return typeOn ? "pending" : "approved";
}

export function canEditApprovalSettings(a: Pick<SettingsActor, "role" | "isOwner" | "isDeveloper">): boolean {
  const r = a.role.trim().toLowerCase();
  return a.isOwner || a.isDeveloper || r === "owner" || r === "admin";
}

/**
 * Shop id a save may write. Owner and admin write only their own shop; a different requested
 * id is refused. The platform developer writes the company '*' row unless they name a shop.
 */
export function settingsWriteShop(actor: SettingsActor, requestedShopId?: string): string {
  if (!canEditApprovalSettings(actor)) throw new ApprovalSettingsError(SETTINGS_FORBIDDEN);
  const requested = String(requestedShopId ?? "").trim();
  if (actor.platformDeveloper) {
    if (!requested || requested === "*") return "*";
    return requested;
  }
  if (requested && requested !== actor.shopId) throw new ApprovalSettingsError(CROSS_SHOP_SETTINGS);
  if (!actor.shopId || actor.shopId === "*") throw new ApprovalSettingsError(CROSS_SHOP_SETTINGS);
  return actor.shopId;
}

const DEFAULT_BANDS_JSON =
  '[{"from":25000,"roles":["project_manager","chief_estimator"],"people":[]},{"from":100000,"roles":["owner","admin"],"people":[]}]';

/** Owner/admin (or the platform developer) change of the master and per-type switches. */
export async function saveApprovalSettings(
  q: Query,
  actor: SettingsActor,
  s: { enabled: boolean; timesheets: boolean; receipts: boolean },
  requestedShopId?: string,
): Promise<void> {
  const shopId = settingsWriteShop(actor, requestedShopId);
  const updated = await q<{ shop_id: string }>(
    `update approval_settings set enabled = $2, timesheets = $3, receipts = $4, updated_by = $5, updated_at = now()
     where shop_id = $1 returning shop_id`,
    [shopId, s.enabled, s.timesheets, s.receipts, actor.userId],
  );
  if (updated.length) return;
  // A new shop row must keep the company estimate bands, or the row would hide the '*' bands.
  try {
    await q(
      `insert into approval_settings (shop_id, enabled, timesheets, receipts, estimates, estimate_bands, updated_by, updated_at)
       select $1, $2, $3, $4,
              coalesce(d.estimates, true),
              coalesce(d.estimate_bands, $6::jsonb),
              $5, now()
       from (select 1) as x
       left join approval_settings d on d.shop_id = '*'`,
      [shopId, s.enabled, s.timesheets, s.receipts, actor.userId, DEFAULT_BANDS_JSON],
    );
  } catch {
    await q(
      `insert into approval_settings (shop_id, enabled, timesheets, receipts, updated_by, updated_at)
       values ($1, $2, $3, $4, $5, now())`,
      [shopId, s.enabled, s.timesheets, s.receipts, actor.userId],
    );
  }
}

/**
 * Estimate sign-off on/off and bands, on the same per-shop row. Copies the company switches
 * when the shop has no row yet, and does not overwrite switches the shop already saved.
 */
export async function saveEstimateBandSettings(
  q: Query,
  actor: SettingsActor,
  s: { enabled: boolean; bands: unknown },
  requestedShopId?: string,
): Promise<void> {
  const shopId = settingsWriteShop(actor, requestedShopId);
  const bands = JSON.stringify(s.bands ?? []);
  const updated = await q<{ shop_id: string }>(
    `update approval_settings set estimates = $2, estimate_bands = $3::jsonb, updated_by = $4, updated_at = now()
     where shop_id = $1 returning shop_id`,
    [shopId, s.enabled, bands, actor.userId],
  );
  if (updated.length) return;
  await q(
    `insert into approval_settings (shop_id, enabled, timesheets, receipts, estimates, estimate_bands, updated_by, updated_at)
     select $1, coalesce(d.enabled, true), coalesce(d.timesheets, true), coalesce(d.receipts, true), $2, $3::jsonb, $4, now()
     from (select 1) as x
     left join approval_settings d on d.shop_id = '*'`,
    [shopId, s.enabled, bands, actor.userId],
  );
}

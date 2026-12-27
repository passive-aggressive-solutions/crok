import { roleKey } from "./estimate-signoff-core.ts";
import { canApproveWithManagerFlag, MANAGER_REQUIRED } from "./manager-flag.ts";
import {
  ApprovalSettingsError,
  settingsWriteShop,
  type Query,
  type SettingsActor,
} from "./approvals-settings.ts";

/**
 * Who may approve, by amount (or hours) and role. No named people.
 * The defaults match the rules already in use: a supervisor (or the job's Project
 * Manager) plus owner and admin. A shop can change the levels. Purchasing is not
 * an approver for purchases.
 */

export type ApprovalLevel = {
  from: number;
  roles: string[];
  supervisor: boolean;
  pm: boolean;
};

export type LevelKind = "timesheet" | "receipt" | "purchase";

export type LevelActor = {
  userId: string;
  role: string;
  roleLabel?: string;
  isOwner: boolean;
  isDeveloper: boolean;
  /** Required for anyone who is not an owner or admin. */
  isManager?: boolean;
};

export type LevelSubject = {
  userId: string;
  supervisorUserId?: string | null;
  pmUserId?: string | null;
  payeeUserIds?: readonly string[];
};

export const DEFAULT_TIMESHEET_LEVELS: ApprovalLevel[] = [
  { from: 0, roles: ["admin", "owner"], supervisor: true, pm: false },
];
export const DEFAULT_RECEIPT_LEVELS: ApprovalLevel[] = [
  { from: 0, roles: ["admin", "owner"], supervisor: true, pm: false },
];
export const DEFAULT_PURCHASE_LEVELS: ApprovalLevel[] = [
  { from: 0, roles: ["admin", "owner"], supervisor: false, pm: true },
];

const OWN = "You cannot approve your own time, receipts, or purchases.";
const OWN_PURCHASE = "You cannot approve your own purchase request.";
const OWN_PAYEE = "You cannot approve a reimbursement paid to you.";

export function isPurchasingRole(role: string): boolean {
  return /purchas/i.test(role || "");
}

function cents(n: unknown): number {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return -1;
  return Math.round(v * 100) / 100;
}

function parseRaw(raw: unknown): unknown[] {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      return [];
    }
  }
  return Array.isArray(v) ? v : [];
}

/** Normalize stored or submitted levels. Purchasing roles are dropped from purchase levels. */
export function cleanLevels(raw: unknown, kind: LevelKind): ApprovalLevel[] {
  const seen = new Set<number>();
  const out: ApprovalLevel[] = [];
  for (const b of parseRaw(raw)) {
    if (!b || typeof b !== "object") continue;
    const row = b as { from?: unknown; roles?: unknown; supervisor?: unknown; pm?: unknown };
    const from = cents(row.from);
    if (from < 0 || seen.has(from)) continue;
    const roles = [...new Set((Array.isArray(row.roles) ? row.roles : []).map((x) => roleKey(String(x ?? ""))).filter(Boolean))]
      .filter((r) => kind !== "purchase" || !isPurchasingRole(r))
      .sort()
      .slice(0, 50);
    const supervisor = kind !== "purchase" && Boolean(row.supervisor);
    const pm = kind === "purchase" && Boolean(row.pm);
    if (!roles.length && !supervisor && !pm) continue;
    seen.add(from);
    out.push({ from, roles, supervisor, pm });
  }
  return out.sort((a, b) => a.from - b.from).slice(0, 10);
}

export function levelsProblem(raw: unknown, kind: LevelKind): string | null {
  if (kind === "purchase") {
    for (const b of parseRaw(raw)) {
      if (!b || typeof b !== "object") continue;
      const roles = Array.isArray((b as { roles?: unknown }).roles) ? (b as { roles: unknown[] }).roles : [];
      if (roles.some((r) => isPurchasingRole(String(r ?? "")))) {
        return "Purchasing does not approve purchases. Choose the Project Manager or another role.";
      }
    }
  }
  if (!cleanLevels(raw, kind).length) return "Add at least one approval level.";
  return null;
}

function same(a: ApprovalLevel, b: ApprovalLevel): boolean {
  return a.from === b.from && a.supervisor === b.supervisor && a.pm === b.pm && a.roles.join("\0") === b.roles.join("\0");
}

/** True when the shop has not changed the supervisor / owner / admin rule. */
export function isLegacySupervisor(levels: ApprovalLevel[]): boolean {
  return levels.length === 1 && same(levels[0], DEFAULT_TIMESHEET_LEVELS[0]);
}

/** True when the shop has not changed the Project Manager / owner / admin rule. */
export function isLegacyPurchase(levels: ApprovalLevel[]): boolean {
  return levels.length === 1 && same(levels[0], DEFAULT_PURCHASE_LEVELS[0]);
}

/** The band the amount falls in, and every higher band. Under the first band, that band applies. */
export function bandsCovering(levels: readonly ApprovalLevel[], amount: number): ApprovalLevel[] {
  const sorted = [...levels].sort((a, b) => a.from - b.from);
  if (!sorted.length) return [];
  const n = cents(amount);
  let idx = -1;
  sorted.forEach((b, i) => {
    if (n + 1e-9 >= b.from) idx = i;
  });
  if (idx < 0) return [sorted[0]];
  return sorted.slice(idx);
}

function selfBlock(actor: LevelActor, subject: LevelSubject, kind: LevelKind): { ok: false; reason: string } | null {
  const payees = (subject.payeeUserIds ?? []).filter((id) => id && id !== subject.userId);
  if (kind === "purchase" && subject.userId === actor.userId) return { ok: false, reason: OWN_PURCHASE };
  if (subject.userId !== actor.userId && payees.includes(actor.userId)) return { ok: false, reason: OWN_PAYEE };
  if (subject.userId === actor.userId || payees.includes(actor.userId)) return { ok: false, reason: OWN };
  return null;
}

function matches(level: ApprovalLevel, actor: LevelActor, subject: LevelSubject, kind: LevelKind): boolean {
  if (kind !== "purchase" && level.supervisor && subject.supervisorUserId && subject.supervisorUserId === actor.userId) return true;
  if (kind === "purchase" && level.pm && subject.pmUserId && subject.pmUserId === actor.userId && subject.pmUserId !== subject.userId) return true;
  const mine = new Set([roleKey(actor.role), roleKey(actor.roleLabel ?? "")].filter(Boolean));
  if (actor.isOwner) mine.add("owner");
  if (actor.isDeveloper) mine.add("admin");
  if (kind === "purchase" && isPurchasingRole(actor.role) && !actor.isOwner && !actor.isDeveloper) {
    mine.delete(roleKey(actor.role));
  }
  return level.roles.some((r) => mine.has(roleKey(r)));
}

/**
 * Custom levels. Callers keep the legacy rule when the shop is still on the defaults,
 * so the existing supervisor and Project Manager messages stay the same.
 */
export function customLevelRule(
  levels: readonly ApprovalLevel[],
  amount: number,
  actor: LevelActor,
  subject: LevelSubject,
  kind: LevelKind,
): { ok: boolean; reason: string } {
  const blocked = selfBlock(actor, subject, kind);
  if (blocked) return blocked;
  const bands = bandsCovering(levels, amount);
  if (bands.some((b) => matches(b, actor, subject, kind))) {
    if (!canApproveWithManagerFlag(actor)) return { ok: false, reason: MANAGER_REQUIRED };
    return { ok: true, reason: "" };
  }
  if (kind === "purchase") {
    if (!subject.pmUserId) return { ok: false, reason: "No Project Manager is set, so an owner or admin approves this." };
    return { ok: false, reason: "Only the job's Project Manager or an owner or admin can approve this." };
  }
  if (!subject.supervisorUserId) return { ok: false, reason: "No supervisor is set, so an owner or admin approves this." };
  return { ok: false, reason: "Only their supervisor or an owner or admin can approve this." };
}

export type ApprovalLevels = {
  timesheets: ApprovalLevel[];
  receipts: ApprovalLevel[];
  purchases: ApprovalLevel[];
};

const EMPTY_LEVELS: ApprovalLevels = {
  timesheets: DEFAULT_TIMESHEET_LEVELS,
  receipts: DEFAULT_RECEIPT_LEVELS,
  purchases: DEFAULT_PURCHASE_LEVELS,
};

export async function loadApprovalLevels(q: Query, shopId: string): Promise<ApprovalLevels> {
  try {
    const rows = await q<{ shop_id: string; timesheet_levels: unknown; receipt_levels: unknown; purchase_levels: unknown }>(
      `select shop_id, timesheet_levels, receipt_levels, purchase_levels from approval_settings where shop_id = any($1::text[])`,
      [["*", shopId]],
    );
    const row = rows.find((r) => r.shop_id === shopId) ?? rows.find((r) => r.shop_id === "*");
    if (!row) return EMPTY_LEVELS;
    const timesheets = cleanLevels(row.timesheet_levels, "timesheet");
    const receipts = cleanLevels(row.receipt_levels, "receipt");
    const purchases = cleanLevels(row.purchase_levels, "purchase");
    return {
      timesheets: timesheets.length ? timesheets : DEFAULT_TIMESHEET_LEVELS,
      receipts: receipts.length ? receipts : DEFAULT_RECEIPT_LEVELS,
      purchases: purchases.length ? purchases : DEFAULT_PURCHASE_LEVELS,
    };
  } catch {
    return EMPTY_LEVELS;
  }
}

const COLUMN: Record<LevelKind, "timesheet_levels" | "receipt_levels" | "purchase_levels"> = {
  timesheet: "timesheet_levels",
  receipt: "receipt_levels",
  purchase: "purchase_levels",
};

/**
 * Owner or admin (or the platform developer) save one kind of level for their shop.
 * Optional switches ride along: the master switch and the timesheet or receipt switch.
 */
export async function saveApprovalLevels(
  q: Query,
  actor: SettingsActor,
  kind: LevelKind,
  raw: unknown,
  switches?: { enabled?: boolean; typeOn?: boolean },
  requestedShopId?: string,
): Promise<ApprovalLevel[]> {
  const problem = levelsProblem(raw, kind);
  if (problem) throw new ApprovalSettingsError(problem);
  const levels = cleanLevels(raw, kind);
  const shopId = settingsWriteShop(actor, requestedShopId);
  const column = COLUMN[kind];
  const json = JSON.stringify(levels);
  const enabled = switches?.enabled;
  const typeOn = switches?.typeOn;
  const extra =
    kind === "timesheet" && enabled != null && typeOn != null
      ? ", enabled = $4, timesheets = $5"
      : kind === "receipt" && typeOn != null
        ? ", receipts = $4"
        : "";
  const params: unknown[] = [shopId, json, actor.userId];
  if (kind === "timesheet" && enabled != null && typeOn != null) params.push(enabled, typeOn);
  else if (kind === "receipt" && typeOn != null) params.push(typeOn);
  const updated = await q<{ shop_id: string }>(
    `update approval_settings set ${column} = $2::jsonb, updated_by = $3, updated_at = now()${extra}
     where shop_id = $1 returning shop_id`,
    params,
  );
  if (updated.length) return levels;
  await q(
    `insert into approval_settings (shop_id, enabled, timesheets, receipts, estimates, estimate_bands, timesheet_levels, receipt_levels, purchase_levels, updated_by, updated_at)
     select $1,
            coalesce($2, d.enabled, true),
            coalesce($3, d.timesheets, true),
            coalesce($4, d.receipts, true),
            coalesce(d.estimates, true),
            coalesce(d.estimate_bands, '[{"from":25000,"roles":["project_manager","chief_estimator"],"people":[]},{"from":100000,"roles":["owner","admin"],"people":[]}]'::jsonb),
            coalesce($5::jsonb, d.timesheet_levels, $8::jsonb),
            coalesce($6::jsonb, d.receipt_levels, $9::jsonb),
            coalesce($7::jsonb, d.purchase_levels, $10::jsonb),
            $11, now()
     from (select 1) as x
     left join approval_settings d on d.shop_id = '*'`,
    [
      shopId,
      kind === "timesheet" ? (enabled ?? null) : null,
      kind === "timesheet" ? (typeOn ?? null) : null,
      kind === "receipt" ? (typeOn ?? null) : null,
      kind === "timesheet" ? json : null,
      kind === "receipt" ? json : null,
      kind === "purchase" ? json : null,
      JSON.stringify(DEFAULT_TIMESHEET_LEVELS),
      JSON.stringify(DEFAULT_RECEIPT_LEVELS),
      JSON.stringify(DEFAULT_PURCHASE_LEVELS),
      actor.userId,
    ],
  );
  return levels;
}

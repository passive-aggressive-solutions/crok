/**
 * Time rules for one shop: week start, day length, hours before overtime,
 * Weekend OT, and the clock (AM/PM or 24-hour). Owner and Admin save them.
 * Everyone else may only read them. Pay math reads the same row.
 */
import type { Query } from "./approvals-settings.ts";
import { assertWeekendOtChange, canEditWeekendOt } from "./time-weekend.ts";

export const SHOP_TIME_FORBIDDEN = "Only an owner or admin can change the shop's time rules.";

export type WeekStartDay = "Monday" | "Sunday";
export type ClockStyle = "ampm" | "military";

export type ShopTime = {
  weekStart: WeekStartDay;
  dayHours: string;
  weekHours: string;
  weekendOt: boolean;
  clockStyle: ClockStyle;
};

export const DEFAULT_SHOP_TIME: ShopTime = {
  weekStart: "Monday",
  dayHours: "8",
  weekHours: "40",
  weekendOt: false,
  clockStyle: "ampm",
};

export function canEditShopTime(me: { isOwner?: boolean; role?: string }): boolean {
  return canEditWeekendOt(me);
}

/** Monday, or Sunday when the shop says so. Idempotent when `iso` is already that start. */
export function weekStartOf(iso: string, start: WeekStartDay = "Monday"): string {
  const day = String(iso ?? "").slice(0, 10);
  const [y, m, d] = day.split("-").map(Number);
  if (!y || !m || !d) return day;
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay();
  const target = start === "Sunday" ? 0 : 1;
  dt.setUTCDate(dt.getUTCDate() - ((dow - target + 7) % 7));
  return dt.toISOString().slice(0, 10);
}

function hoursText(n: number): string {
  return String(Math.round(n * 100) / 100);
}

/** Read path. A missing or odd value falls back to the shop default. */
export function normalizeShopTime(input: Partial<Record<keyof ShopTime, unknown>>): ShopTime {
  const weekStart = String(input.weekStart ?? "").trim().toLowerCase() === "sunday" ? "Sunday" : "Monday";
  const dayHours = softHours(input.dayHours, "8", 24);
  const weekHours = softHours(input.weekHours, "40", 168);
  const weekendOt = input.weekendOt === true;
  const clockStyle = input.clockStyle === "military" ? "military" : "ampm";
  return { weekStart, dayHours, weekHours, weekendOt, clockStyle };
}

function softHours(value: unknown, fallback: string, max: number): string {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(n) || n < 0.25 || n > max) return fallback;
  return hoursText(n);
}

/** Save path. A bad number is an error, not a silent default. */
export function parseShopTime(input: Partial<Record<keyof ShopTime, unknown>>): ShopTime {
  const weekStartRaw = String(input.weekStart ?? "").trim();
  if (weekStartRaw !== "Monday" && weekStartRaw !== "Sunday") {
    throw new Error("Week starts on Monday or Sunday.");
  }
  if (input.clockStyle !== "ampm" && input.clockStyle !== "military") {
    throw new Error("Clock is AM/PM or military.");
  }
  return {
    weekStart: weekStartRaw,
    dayHours: requireHours(input.dayHours, "Day hours", 24),
    weekHours: requireHours(input.weekHours, "Hours before OT", 168),
    weekendOt: input.weekendOt === true,
    clockStyle: input.clockStyle,
  };
}

function requireHours(value: unknown, label: string, max: number): string {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(n) || n < 0.25 || n > max) {
    throw new Error(`${label} must be between 0.25 and ${max}.`);
  }
  return hoursText(n);
}

type ShopRow = {
  week_start: string | null;
  day_hours: string | null;
  week_hours: string | null;
  weekend_ot: boolean | null;
  clock_style: string | null;
};

export async function readShopTime(q: Query, shopId: string): Promise<ShopTime> {
  const rows = await q<ShopRow>(
    `select week_start, day_hours, week_hours, weekend_ot, clock_style
       from time_shop_settings where shop_id = $1`,
    [shopId],
  );
  const row = rows[0];
  if (!row) return { ...DEFAULT_SHOP_TIME };
  return normalizeShopTime({
    weekStart: row.week_start,
    dayHours: row.day_hours,
    weekHours: row.week_hours,
    weekendOt: row.weekend_ot === true,
    clockStyle: row.clock_style,
  });
}

/**
 * Owner or Admin only. Checked before any write, including Weekend OT.
 * An unchanged Weekend OT still cannot be saved by anyone else, because the
 * whole form is the shop's.
 */
export async function writeShopTime(
  q: Query,
  me: { isOwner?: boolean; isDeveloper?: boolean; role?: string },
  shopId: string,
  next: Partial<Record<keyof ShopTime, unknown>>,
): Promise<ShopTime> {
  if (!canEditShopTime(me)) throw new Error(SHOP_TIME_FORBIDDEN);
  const clean = parseShopTime(next);
  await assertWeekendOtChange(q, me, shopId, clean.weekendOt);
  await q(
    `insert into time_shop_settings (shop_id, week_start, day_hours, week_hours, clock_style)
     values ($1, $2, $3, $4, $5)
     on conflict (shop_id) do update set
       week_start = excluded.week_start,
       day_hours = excluded.day_hours,
       week_hours = excluded.week_hours,
       clock_style = excluded.clock_style`,
    [shopId, clean.weekStart, clean.dayHours, clean.weekHours, clean.clockStyle],
  );
  return readShopTime(q, shopId);
}

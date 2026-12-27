/**
 * Straight time and overtime for one submitted week.
 *
 * The phone, the week submit, the supervisor queue and the hours export all use
 * this. Saturday and Sunday are never dropped.
 *
 * Rules (shop week, hours-before-OT default 40):
 *   - A row marked OT stays OT and does not fill the weekly cap.
 *   - Saturday and Sunday are straight time until the week reaches that cap, then OT.
 *   - Weekend OT (shop setting, off unless an owner or admin turns it on):
 *     Saturday and Sunday are OT even under the cap.
 *   - Weekday straight time past the cap is OT too.
 *   - The shop's day length travels with these options. A day longer than that
 *     stays straight until the week passes the cap, same as the hours export.
 */

export const WEEK_STRAIGHT_CAP = 40;

export type PayLine = {
  workDate: string;
  hours: number;
  /** "ot" is overtime. Anything else (including "straight" and "regular") is straight. */
  pay: string;
};

export type WeekPayOptions = {
  /** The shop week that contains these lines. The date is used for the weekday. */
  weekStart: string;
  /** Shop "Hours before OT". Straight hours past this are overtime. Default 40. */
  weekHours?: number;
  /** Shop "Day hours". The stated length of a day. The weekly cap is the OT trigger. */
  dayHours?: number;
  /**
   * Shop setting "Weekend OT". Off (the default): Saturday and Sunday are straight
   * time until the week passes weekHours, then overtime, same as weekdays.
   * On: they are overtime even under weekHours. Only an explicit true turns it on.
   */
  weekendOt?: boolean;
};

/** The shop's day length when the caller passed one. Null when it did not. */
export function statedDayHours(opts: WeekPayOptions): number | null {
  const n = Number(opts.dayHours);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

export type WeekPay = { straight: number; ot: number };

export function roundHours(n: number): number {
  return Math.round(n * 100) / 100;
}

/** First 10 chars when they are YYYY-MM-DD; dates from Postgres arrive that way. */
export function isoDay(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const s = String(value ?? "");
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : "";
}

/** 0 Sunday … 6 Saturday, from the calendar date (not the local timezone). */
export function utcWeekday(value: unknown): number {
  const day = isoDay(value);
  if (!day) return -1;
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

export function isWeekend(value: unknown): boolean {
  const d = utcWeekday(value);
  return d === 0 || d === 6;
}

export function weekPayTotals(lines: PayLine[], opts: WeekPayOptions): WeekPay {
  const cap = opts.weekHours ?? WEEK_STRAIGHT_CAP;
  // The shop's day length is on the same options. The split is the weekly cap.
  void statedDayHours(opts);
  const weekendAsOt = opts.weekendOt === true;
  let straight = 0;
  let ot = 0;
  for (const line of lines) {
    const hours = Number(line.hours);
    if (!Number.isFinite(hours) || hours <= 0) continue;
    const markedOt = line.pay === "ot";
    const weekend = isWeekend(line.workDate);
    if (markedOt || (weekend && weekendAsOt)) ot += hours;
    else straight += hours;
  }
  if (straight > cap) {
    ot += straight - cap;
    straight = cap;
  }
  return { straight: roundHours(straight), ot: roundHours(ot) };
}

/** Lines saved on time_weeks.lines (snake_case from the insert, or camelCase). */
export function parseWeekLines(raw: unknown): PayLine[] | null {
  let value = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return null;
    try {
      value = JSON.parse(text);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(value) || value.length === 0) return null;
  const lines: PayLine[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const workDate = isoDay(r.workDate ?? r.work_date);
    const hours = Number(r.hours);
    if (!workDate || !Number.isFinite(hours)) continue;
    lines.push({ workDate, hours, pay: String(r.pay ?? "straight") });
  }
  return lines.length ? lines : null;
}

/**
 * What the supervisor should see. Weeks submitted before the weekend fix stored
 * a straight/OT pair that was short of the lines. Those are recomputed. A week
 * whose stored total already matches the lines is left as saved.
 */
export function displayedWeekPay(
  stored: { straight: number; ot: number },
  linesJson: unknown,
  weekStart: string,
  weekendOt = false,
  weekHours?: number,
  dayHours?: number,
): WeekPay {
  const straight = Number(stored.straight) || 0;
  const ot = Number(stored.ot) || 0;
  const lines = parseWeekLines(linesJson);
  if (!lines) return { straight: roundHours(straight), ot: roundHours(ot) };
  const entered = roundHours(lines.reduce((n, line) => n + (Number(line.hours) > 0 ? Number(line.hours) : 0), 0));
  const saved = roundHours(straight + ot);
  if (entered - saved <= 0.01) return { straight: roundHours(straight), ot: roundHours(ot) };
  return weekPayTotals(lines, { weekStart, weekendOt, weekHours, dayHours });
}

export function weekHoursTotal(pay: WeekPay): number {
  return roundHours(pay.straight + pay.ot);
}

function civilAdd(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, (d ?? 1) + n));
  return dt.toISOString().slice(0, 10);
}

/** The last calendar day of a shop week that starts on weekStart. */
export function weekLastDay(weekStart: string): string {
  return civilAdd(weekStart, 6);
}

/**
 * A week can be submitted only after its last day, compared with the device's
 * calendar day (local year, month, and day — not a named zone).
 */
export function weekHasEnded(weekStart: string, deviceDay: string): boolean {
  return deviceDay > weekLastDay(weekStart);
}

/** A device date more than one day ahead of the server's local calendar is refused. */
export function deviceDayAllowed(deviceDay: string, serverDay: string): boolean {
  return deviceDay <= civilAdd(serverDay, 1);
}

export const WEEK_STILL_OPEN = "This week has not ended. Submit it after the last day, on this device's clock.";
export const DEVICE_CLOCK_AHEAD = "This device's date is ahead of the clock CROK can see. Check the date on this device, then submit.";

/** True when straight time is not the shop week (40 unless Hours before OT was changed). */
export function straightWeekAtypical(straightHours: number, weekHours = WEEK_STRAIGHT_CAP): boolean {
  return Math.abs(straightHours - weekHours) > 0.01;
}

export type ReviewDayPay = { date: string; st: number; ot: number };

/**
 * One row per day for the review table. Marked OT stays OT. Weekend OT, when
 * the shop turned it on, stays OT. Other hours fill straight time up to the
 * week cap, and the overflow is overtime on the later days. The columns add
 * up to weekPayTotals.
 */
export function reviewWeekDays(lines: PayLine[], opts: WeekPayOptions, dates: readonly string[]): ReviewDayPay[] {
  const cap = opts.weekHours ?? WEEK_STRAIGHT_CAP;
  const weekendAsOt = opts.weekendOt === true;
  const buckets = new Map<string, { st: number; ot: number }>();
  for (const date of dates) buckets.set(date, { st: 0, ot: 0 });
  for (const line of lines) {
    const hours = Number(line.hours);
    if (!Number.isFinite(hours) || hours <= 0) continue;
    const date = isoDay(line.workDate);
    if (!buckets.has(date)) continue;
    const bucket = buckets.get(date)!;
    if (line.pay === "ot" || (weekendAsOt && isWeekend(line.workDate))) bucket.ot += hours;
    else bucket.st += hours;
  }
  let straight = 0;
  for (const date of dates) straight += buckets.get(date)?.st ?? 0;
  let overflow = straight > cap ? straight - cap : 0;
  for (let i = dates.length - 1; i >= 0 && overflow > 0.0001; i -= 1) {
    const bucket = buckets.get(dates[i])!;
    const move = Math.min(bucket.st, overflow);
    bucket.st -= move;
    bucket.ot += move;
    overflow -= move;
  }
  return dates.map((date) => {
    const bucket = buckets.get(date) ?? { st: 0, ot: 0 };
    return { date, st: roundHours(bucket.st), ot: roundHours(bucket.ot) };
  });
}

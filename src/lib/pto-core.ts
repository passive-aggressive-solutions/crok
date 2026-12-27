/**
 * Paid time off. A vacation day is a shop weekday (Monday through Friday).
 * Hours are the shop's day length times those days. Weekend pay is a time-clock
 * rule and is not used here.
 */

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function ptoAddDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

/** 0 Sunday … 6 Saturday, from the calendar date. */
export function ptoWeekday(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

export function isPtoWeekday(iso: string): boolean {
  const day = ptoWeekday(iso);
  return day >= 1 && day <= 5;
}

export type VacationSpan = { days: number; hours: number };

/** Weekday count and hours. A weekend-only range is zero days. */
export function vacationSpan(start: string, end: string, dayHours: number): VacationSpan {
  if (!ISO.test(start) || !ISO.test(end) || end < start) return { days: 0, hours: 0 };
  const length = Number(dayHours);
  if (!Number.isFinite(length) || length <= 0) return { days: 0, hours: 0 };
  let days = 0;
  let guard = 0;
  for (let d = start; d <= end && guard < 400; d = ptoAddDays(d, 1), guard += 1) {
    if (isPtoWeekday(d)) days += 1;
  }
  return { days, hours: Math.round(days * length * 100) / 100 };
}

/** Balance minus hours already waiting on a manager. Approved hours are already off the balance. */
export function ptoAvailable(balance: number, pendingHours: number): number {
  const left = (Number(balance) || 0) - (Number(pendingHours) || 0);
  return Math.max(0, Math.round(left * 100) / 100);
}

export function formatPtoHours(n: number): string {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return String(v);
}

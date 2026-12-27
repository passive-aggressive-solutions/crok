/**
 * Day / Night shift hours for the Time drop. A shift is a set of clock hours (0–23); the
 * usual shape is one contiguous run that may wrap past midnight (Night 6 PM–6 AM).
 * Stored data stays the old shape: arrays of hours. Pure, shared by UI, server and tests.
 */
export type ClockStyle = "ampm" | "military";

export function hourLabel(hour: number, style: ClockStyle): string {
  const h = ((hour % 24) + 24) % 24;
  if (style === "military") return String(h).padStart(2, "0") + ":00";
  return (h % 12 || 12) + (h < 12 ? " AM" : " PM");
}

/** Hours start, start+1, … for len hours, wrapping at midnight. */
export function rangeHours(start: number, len: number): number[] {
  return Array.from({ length: Math.max(0, Math.min(24, len)) }, (_, i) => (start + i) % 24);
}

/** Runs of consecutive hours, wrap-aware (23 then 0 joins). Each run is {start, len}. */
export function hourRuns(hours: number[]): { start: number; len: number }[] {
  const on = new Set(hours.filter((h) => Number.isInteger(h) && h >= 0 && h < 24));
  if (on.size === 0) return [];
  if (on.size === 24) return [{ start: 0, len: 24 }];
  const runs: { start: number; len: number }[] = [];
  for (let h = 0; h < 24; h++) {
    if (!on.has(h) || on.has((h + 23) % 24)) continue; // h starts a run
    let len = 0;
    while (on.has((h + len) % 24) && len < 24) len++;
    runs.push({ start: h, len });
  }
  return runs.sort((a, b) => a.start - b.start);
}

/** The single run, or null when the hours are not one contiguous block. */
export function contiguousRun(hours: number[]): { start: number; len: number } | null {
  const runs = hourRuns(hours);
  return runs.length === 1 ? runs[0] : null;
}

/** Hours in shift order: from the run's first hour, so Night lists 6 PM … 5 AM, not 0 … 23. */
export function shiftOrder(hours: number[]): number[] {
  const runs = hourRuns(hours);
  if (runs.length !== 1) return [...new Set(hours)].sort((a, b) => a - b);
  return rangeHours(runs[0].start, runs[0].len);
}

/** Every hour not in the set, in shift order. */
export function complementHours(hours: number[]): number[] {
  const on = new Set(hours);
  return shiftOrder(Array.from({ length: 24 }, (_, h) => h).filter((h) => !on.has(h)));
}

/**
 * Label for a shift. Hours are hour *slots*, so the end is the hour after the last slot:
 * 6..17 is "6 AM–6 PM". Non-contiguous sets list each block.
 */
export function shiftLabel(hours: number[], style: ClockStyle): string {
  const runs = hourRuns(hours);
  if (!runs.length) return "none";
  if (runs.length === 1 && runs[0].len === 24) return "All hours";
  return runs.map((r) => `${hourLabel(r.start, style)}–${hourLabel(r.start + r.len, style)}`).join(", ");
}

/**
 * Bring stored sets to the bar's model. Day and Night are independent saved ranges; each
 * may wrap past midnight. A missing Night (old saves stored only Day) becomes Day's
 * complement, which is what the old UI showed, so nothing changes for existing users.
 * `contiguous` is false when either set is not one block (old checkbox data).
 */
export function normalizeShifts(day: number[], night?: number[] | null): { day: number[]; night: number[]; contiguous: boolean } {
  const d = shiftOrder(day);
  const n = night && night.length ? shiftOrder(night) : complementHours(d);
  const ok = (h: number[]) => {
    const run = contiguousRun(h);
    return !!run && run.len < 24;
  };
  return { day: d, night: n, contiguous: ok(d) && ok(n) };
}

/** Replace only the edited shift; the other one is left exactly as saved. */
export function editShift(
  shifts: { day: number[]; night: number[] },
  which: "day" | "night",
  hours: number[],
): { day: number[]; night: number[] } {
  return which === "day" ? { day: shiftOrder(hours), night: shifts.night } : { day: shifts.day, night: shiftOrder(hours) };
}

/** Hours the drop shows for a mode. */
export function dropHoursFor(mode: "day" | "night" | "all", day: number[], night: number[]): number[] {
  if (mode === "all") return Array.from({ length: 24 }, (_, h) => h);
  return mode === "night" ? night : day;
}

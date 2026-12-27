import { formatDeviceDateTime } from "./clock-time.ts";

/** Device wall time for a stored instant. No zone name on the stamp. */
export function deviceStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return formatDeviceDateTime(d);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** datetime-local value from the device clock. */
export function localInputValue(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Date input value from the device clock. */
export function localDateValue(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Monday of the device's current week, as a date input value. */
export function localWeekStart(d: Date): string {
  const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const day = copy.getDay();
  copy.setDate(copy.getDate() - (day === 0 ? 6 : day - 1));
  return localDateValue(copy);
}

/** Parse a datetime-local value as device local time. Returns an ISO instant. */
export function localInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export const BANNER_DISMISS_KEY = "crok-banner-dismiss";

export function readDismissed(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

export function rememberDismiss(raw: string | null, id: number): string {
  const ids = readDismissed(raw);
  if (!ids.includes(id)) ids.push(id);
  return JSON.stringify(ids);
}

/**
 * Office time zones. An IANA name such as America/New_York.
 *
 * The homepage clock and time entry keep the device clock. They do not read
 * this module. An office zone is for showing that office's local time, and a
 * remote office's time is labeled with its zone.
 */
import { isTimeZone } from "./home-layout.ts";

export const DEFAULT_OFFICE_TIME_ZONE = "America/New_York";

/** Common US zones, in the order the office picker shows them. */
export const COMMON_US_TIME_ZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
] as const;

function clean(value: string): string {
  return value.replace(/[\u202f\u00a0]/g, " ");
}

/** Zones from Intl, with the common US zones first and the rest A–Z. */
export function listTimeZones(supported: readonly string[]): string[] {
  const unique = [...new Set(supported.map((z) => z.trim()).filter(Boolean))];
  if (!unique.length) return [...COMMON_US_TIME_ZONES];
  const known = new Set(unique);
  const first = COMMON_US_TIME_ZONES.filter((z) => known.has(z));
  const rest = unique
    .filter((z) => !first.includes(z as (typeof COMMON_US_TIME_ZONES)[number]))
    .sort((a, b) => a.localeCompare(b, "en"));
  return [...first, ...rest];
}

/** Keep list order, so a search still shows a matching US zone before the others. */
export function filterTimeZones(zones: readonly string[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...zones];
  const needle = q.replace(/\s+/g, "_");
  return zones.filter((zone) => {
    const raw = zone.toLowerCase();
    return raw.includes(needle) || raw.replace(/_/g, " ").includes(q);
  });
}

export function readSupportedTimeZones(): string[] {
  const fn = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
    .supportedValuesOf;
  try {
    const list = fn ? fn("timeZone") : [];
    return listTimeZones(list);
  } catch {
    return listTimeZones([]);
  }
}

/** Blank becomes the default. Anything else must be a real IANA zone. */
export function normalizeTimeZone(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) return DEFAULT_OFFICE_TIME_ZONE;
  if (!isTimeZone(text)) throw new Error("Pick a time zone from the list.");
  return text;
}

/** Office-local clock with a short zone name, for example "12:24 PM EDT". */
export function formatOfficeClock(now: Date, timeZone: string): string {
  if (!isTimeZone(timeZone) || !Number.isFinite(now.getTime())) return "—";
  return clean(
    new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
      timeZoneName: "short",
    }).format(now),
  );
}

/** Short label for a report or a schedule, for example "New York · EDT". */
export function formatOfficeZoneLabel(timeZone: string, now = new Date()): string {
  const text = String(timeZone ?? "").trim();
  if (!isTimeZone(text)) return text;
  const short = new Intl.DateTimeFormat("en-US", {
    timeZone: text,
    hour: "numeric",
    timeZoneName: "short",
  })
    .formatToParts(now)
    .find((part) => part.type === "timeZoneName")?.value;
  const city = (text.split("/").pop() || text).replace(/_/g, " ");
  return short ? `${city} · ${clean(short)}` : text;
}

/** True when the office is not in the viewer's device zone. */
export function isRemoteOfficeZone(officeZone: string, deviceZone: string): boolean {
  return Boolean(officeZone) && officeZone !== deviceZone;
}

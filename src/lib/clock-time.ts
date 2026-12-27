import { isTimeZone } from "./home-layout.ts";

/**
 * Signed-in homepage clock.
 *
 * The primary time, date, and greeting use the device clock: local getters and
 * Intl with no timeZone option. They must be called only after the page is
 * mounted in the browser. Passing timeZone, or formatting during server
 * render, is what painted UTC on the homepage.
 *
 * The optional second zone is a zone the person picked, so that one names its
 * zone on purpose.
 */
export type ClockDateStyle = {
  weekday?: "long" | "short" | "narrow";
  month?: "long" | "short" | "narrow" | "numeric" | "2-digit";
  day?: "numeric" | "2-digit";
  year?: "numeric" | "2-digit";
};

export type ClockSettings = { tz2?: string | null; label2?: string | null; hour24?: boolean };

export type ClockFace = {
  time: string;
  date: string;
  zoneLabel: string;
  second: { label: string; time: string; weekday: string } | null;
};

function clean(s: string): string {
  return s.replace(/[\u202f\u00a0]/g, " ");
}

/**
 * Instant on the device clock: date and time, no zone name.
 * No timeZone option, so a UTC device does not print "UTC".
 */
export function formatDeviceDateTime(d: Date): string {
  return `${formatLocalDate(d, { month: "short", day: "numeric", year: "numeric" })}, ${formatLocalTime(d)}`;
}

/** Drop expiry on the device clock. No timeZone option and no zone name. */
export function formatDropExpiry(d: Date): string {
  if (Number.isNaN(d.getTime())) return "";
  return `${formatLocalDate(d, { month: "short", day: "numeric" })}, ${formatLocalTime(d)}`;
}

/** Device wall time. No timeZone option, so the runtime cannot substitute UTC. */
export function formatLocalTime(d: Date, hour24 = false): string {
  return clean(
    d.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
      hour12: !hour24,
    }),
  );
}

/** Device calendar date. No timeZone option. */
export function formatLocalDate(
  d: Date,
  style: ClockDateStyle = { weekday: "long", month: "long", day: "numeric", year: "numeric" },
): string {
  return clean(d.toLocaleDateString(undefined, style));
}

/** Short name of the device zone (for example EDT), from the same local clock. */
export function localZoneLabel(d: Date): string {
  const part = new Intl.DateTimeFormat(undefined, { hour: "numeric", timeZoneName: "short" })
    .formatToParts(d)
    .find((p) => p.type === "timeZoneName");
  return clean(part?.value ?? "");
}

export function localCalendarDay(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Greeting from the device hour, not from a named zone. */
export function greetingLocal(d: Date): string {
  const h = d.getHours();
  if (h < 5) return "Working late";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

export function zoneCity(tz: string): string {
  return (tz.split("/").pop() || tz).replace(/_/g, " ");
}

export function formatZonedTime(d: Date, timeZone: string, hour24 = false): string {
  return clean(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      minute: "2-digit",
      hour12: !hour24,
    }).format(d),
  );
}

export function formatZonedDate(d: Date, timeZone: string, style: ClockDateStyle): string {
  return clean(new Intl.DateTimeFormat("en-US", { ...style, timeZone }).format(d));
}

export function calendarDay(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/**
 * Weekday of a civil YYYY-MM-DD. The date is not an instant, so the device
 * zone cannot move it to the previous or next day.
 */
export function formatIsoWeekday(isoDate: string, style: "short" | "long" = "short"): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return isoDate;
  const instant = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0));
  return clean(new Intl.DateTimeFormat("en-US", { weekday: style, timeZone: "UTC" }).format(instant));
}

/** Strings for the homepage clock. Call only with a Date created on the device. */
export function clockFace(now: Date, settings: ClockSettings): ClockFace {
  const hour24 = settings.hour24 === true;
  const tz2 = isTimeZone(settings.tz2) ? settings.tz2 : "";
  const otherDay = Boolean(tz2) && calendarDay(now, tz2) !== localCalendarDay(now);
  return {
    time: formatLocalTime(now, hour24),
    date: formatLocalDate(now),
    zoneLabel: localZoneLabel(now),
    second: tz2
      ? {
          label: (settings.label2 || "").trim() || zoneCity(tz2),
          time: formatZonedTime(now, tz2, hour24),
          weekday: otherDay ? formatZonedDate(now, tz2, { weekday: "short" }) : "",
        }
      : null,
  };
}

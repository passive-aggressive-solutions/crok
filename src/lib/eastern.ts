const TZ = "America/New_York";

function partsOf(d: Date) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const bag = Object.fromEntries(fmt.formatToParts(d).map((p) => [p.type, p.value]));
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour: Number(bag.hour),
  };
}

/** Next 00:00 America/New_York after `from` (shop local midnight). */
export function nextMidnightEastern(from = new Date()): Date {
  const now = partsOf(from);
  const next = new Date(Date.UTC(now.year, now.month - 1, now.day + 1));
  const y = next.getUTCFullYear();
  const m = next.getUTCMonth() + 1;
  const d = next.getUTCDate();
  for (let utcHour = 3; utcHour <= 6; utcHour++) {
    const t = new Date(Date.UTC(y, m - 1, d, utcHour, 0, 0));
    const p = partsOf(t);
    if (p.year === y && p.month === m && p.day === d && p.hour === 0) return t;
  }
  return new Date(Date.UTC(y, m - 1, d, 4, 0, 0));
}

export function formatEastern(d: Date | string) {
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

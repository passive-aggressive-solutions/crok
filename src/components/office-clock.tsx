import { useEffect, useState } from "react";
import { formatOfficeClock, isRemoteOfficeZone } from "@/lib/time-zones";

/**
 * Office-local time, painted after mount so the server clock cannot leak in.
 * `remoteOnly` hides the clock when the office uses this device's zone.
 * A time that is shown carries the office's short zone name ("12:24 PM EDT").
 */
export function OfficeClock({
  timeZone,
  remoteOnly = false,
}: {
  timeZone: string;
  remoteOnly?: boolean;
}) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    const tick = () => setNow(new Date());
    tick();
    const id = window.setInterval(tick, 30_000);
    return () => window.clearInterval(id);
  }, []);
  if (!now) return remoteOnly ? null : <span className="text-muted">—</span>;
  if (
    remoteOnly &&
    !isRemoteOfficeZone(timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone)
  ) {
    return null;
  }
  const label = formatOfficeClock(now, timeZone);
  if (label === "—") return null;
  return <time dateTime={now.toISOString()}>{label}</time>;
}

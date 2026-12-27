import { useEffect, useState } from "react";
import { formatDeviceDateTime } from "@/lib/clock-time";

/**
 * A stored instant, painted after mount in this device's local time.
 * The server render stays blank so a clock cannot leak into the page.
 * The label never names a zone, including UTC.
 */
export function DeviceStamp({ iso }: { iso: string | null | undefined }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(true);
  }, []);
  if (!ready || !iso) return <span>—</span>;
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return <span>—</span>;
  return <span>{formatDeviceDateTime(at)}</span>;
}

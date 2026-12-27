import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getIndustryDemoStatus } from "@/lib/industry-demo";
import { demoDaysLabel } from "@/lib/industry-demo/core";
import { formatDeviceDateTime } from "@/lib/clock-time";

/** One line under the header for a prospect's private demo. */
export function DemoDays() {
  const q = useQuery({ queryKey: ["industry-demo-days"], queryFn: () => getIndustryDemoStatus() });
  const row = q.data;
  const [when, setWhen] = useState("");
  useEffect(() => {
    if (!row?.expiresAt) return;
    setWhen(formatDeviceDateTime(new Date(row.expiresAt)));
  }, [row?.expiresAt]);
  if (!row) return null;
  const left = demoDaysLabel(row.days);
  return (
    <p data-testid="demo-days" className="border-b border-border bg-surface px-3 py-1.5 text-sm text-fg">
      {left}
      {row.days > 0 ? ` on this ${row.label} demo.` : ""}
      {when ? ` Removed ${when}.` : ""}
    </p>
  );
}

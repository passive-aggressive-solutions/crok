import { cn } from "@/lib/cn";
import type { JobStatus } from "@/lib/sections";
import { STATUS_LABEL } from "@/lib/sections";

const statusClass: Record<JobStatus, string> = {
  estimate: "text-muted border-border",
  won: "text-ok border-ok/40",
  active: "text-primary border-primary/30",
  closed: "text-subtle border-border",
};

export function StatusBadge({ status }: { status: JobStatus }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center rounded-full border px-2.5 text-[11px] font-medium uppercase tracking-wider",
        statusClass[status],
      )}
    >
      {STATUS_LABEL[status]}
    </span>
  );
}

import { cn } from "@/lib/cn";

/** React Query key for the nav badge count (src/components/app-shell.tsx). */
export const APPROVALS_COUNT_KEY = ["approval-count"] as const;

const LOOK: Record<string, string> = {
  pending: "text-primary border-primary/30",
  submitted: "text-primary border-primary/30",
  approved: "text-ok border-ok/40",
  rejected: "text-danger border-danger/40",
};
const LABEL: Record<string, string> = {
  pending: "Awaiting approval",
  submitted: "Awaiting approval",
  approved: "Approved",
  rejected: "Rejected",
};

/** Approval status pill for Time weeks and Expense receipts. */
export function ApprovalChip({ status, reason, className }: { status: string; reason?: string; className?: string }) {
  if (!LABEL[status]) return null;
  return (
    <span
      data-testid="approval-chip"
      title={status === "rejected" && reason ? `Rejected: ${reason}` : undefined}
      className={cn(
        "inline-flex h-auto min-h-6 max-w-full shrink items-center whitespace-normal rounded-full border px-2.5 py-0.5 text-center text-[11px] font-medium uppercase leading-4 tracking-wider",
        LOOK[status],
        className,
      )}
    >
      {LABEL[status]}
    </span>
  );
}

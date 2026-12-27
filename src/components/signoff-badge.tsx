import { cn } from "@/lib/cn";
import type { RevisionSignoff } from "@/lib/estimate-signoff";

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** Sign-off status pill on an estimate revision (Revisions panel, Approvals > Estimates). */
export function SignoffBadge({ signoff, className }: { signoff?: RevisionSignoff | null; className?: string }) {
  if (!signoff) return null;
  const look =
    signoff.state === "approved" ? "text-ok border-ok/40" : signoff.state === "rejected" ? "text-danger border-danger/40" : signoff.state === "pending" ? "text-primary border-primary/30" : "text-muted border-border";
  const label =
    signoff.state === "approved"
      ? `Signed off${signoff.decidedBy ? ` by ${signoff.decidedBy}` : ""}`
      : signoff.state === "rejected"
        ? "Sign-off rejected"
        : signoff.state === "pending"
          ? `Needs sign-off${signoff.bandFrom != null ? ` (${money(signoff.bandFrom)}+ band)` : ""}`
          : "No sign-off needed";
  const title = signoff.state === "rejected" && signoff.reason ? `Rejected: ${signoff.reason}` : signoff.state === "pending" && signoff.needs ? `Needs ${signoff.needs}` : undefined;
  return (
    <span
      data-testid="signoff-badge"
      data-state={signoff.state}
      title={title}
      className={cn("inline-flex h-6 shrink-0 items-center rounded-full border px-2.5 text-[11px] font-medium uppercase tracking-wider", look, className)}
    >
      {label}
    </span>
  );
}

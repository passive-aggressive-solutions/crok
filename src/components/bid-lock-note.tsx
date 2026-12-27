import { Lock } from "lucide-react";
import { lockLabel, lockNote } from "@/lib/accepted-estimate-lock";

/** Icon for a submitted or accepted estimate. The visible sentence does not say locked. */
export function BidLockNote({
  bidState,
  className = "text-sm text-muted",
}: {
  bidState?: string | null;
  className?: string;
}) {
  return (
    <p className={className}>
      <Lock
        className="mr-1 inline size-3.5 align-text-bottom"
        aria-label={lockLabel(bidState)}
        data-testid="bid-lock-icon"
      />
      <span>{lockNote(bidState)}</span>
    </p>
  );
}

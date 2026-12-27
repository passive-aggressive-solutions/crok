import { Check } from "lucide-react";
import { phaseFromFlags, saveStatusText, type SavePhase } from "@/lib/save-standard";
import { cn } from "@/lib/cn";

/** Small inline Saving… / Saved / Couldn't save – Retry. */
export function SaveStatus({
  status,
  onRetry,
  className,
  testId,
  detail,
}: {
  status: SavePhase;
  onRetry?: () => void;
  className?: string;
  testId?: string;
  /** Shown instead of the generic save error. A locked proposal uses this. */
  detail?: string | null;
}) {
  const label = saveStatusText(status);
  if (!label) return null;
  if (status === "error") {
    if (detail) {
      return (
        <span className={cn("text-xs text-danger", className)} role="status">
          {detail}
        </span>
      );
    }
    return (
      <span className={cn("text-xs text-danger", className)} role="status">
        Couldn't save
        {onRetry ? (
          <>
            {" – "}
            <button type="button" className="underline underline-offset-2" onClick={onRetry}>
              Retry
            </button>
          </>
        ) : null}
      </span>
    );
  }
  return (
    <span
      className={cn("inline-flex items-center gap-1 text-xs", status === "saving" ? "text-muted" : "text-ok", className)}
      role="status"
      data-testid={status === "saved" ? testId : undefined}
    >
      {status === "saved" ? <Check className="save-check size-3.5" aria-hidden /> : null}
      {label}
    </span>
  );
}

/** Same words, fed from a mutation that already saves on change. */
export function MutationStatus({
  pending,
  error,
  success,
  onRetry,
  className,
  testId,
}: {
  pending?: boolean;
  error?: boolean;
  success?: boolean;
  onRetry?: () => void;
  className?: string;
  testId?: string;
}) {
  return (
    <SaveStatus
      status={phaseFromFlags({ pending, error, success })}
      onRetry={onRetry}
      className={className}
      testId={testId}
    />
  );
}

import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { PUBLISHED_REVISION_LOCK } from "@/lib/accepted-estimate-lock";
import { createRevision } from "@/lib/revisions";
import { allowAcceptNavigation } from "@/lib/save-standard";
import type { Job } from "@/lib/types";

/**
 * A server error from an estimate write. When the bid was submitted, Create
 * revision sits on the same row and runs createRevision.
 */
export function SubmittedRevisionError({
  message,
  jobNumber,
  onRevised,
  onCreate,
  pending = false,
  createError = null,
  className = "mt-2 flex flex-wrap items-center gap-2 text-sm text-danger",
}: {
  message: string | null;
  jobNumber?: string;
  onRevised?: (job: Job) => void;
  /** Use the screen's create-revision mutation instead of starting another. */
  onCreate?: () => void;
  pending?: boolean;
  createError?: string | null;
  className?: string;
}) {
  const navigate = useNavigate();
  const revise = useMutation({
    mutationFn: () => {
      if (!jobNumber) throw new Error("Open the estimate to create a revision.");
      return createRevision({ data: { ref: jobNumber } });
    },
    onSuccess: (next) => {
      onRevised?.(next);
      allowAcceptNavigation();
      void navigate({ to: "/jobs/$ref", params: { ref: next.number } });
    },
  });
  if (!message) return null;
  const submitted = message === PUBLISHED_REVISION_LOCK;
  const busy = pending || revise.isPending;
  const failed =
    createError ||
    (revise.isError
      ? revise.error instanceof Error
        ? revise.error.message
        : "Could not create a revision"
      : null);
  return (
    <p className={className} role="alert">
      <span>{message}</span>
      {submitted ? (
        <Button
          type="button"
          size="sm"
          data-testid="create-revision-from-error"
          disabled={busy || (!onCreate && !jobNumber)}
          onClick={() => {
            if (onCreate) onCreate();
            else revise.mutate();
          }}
        >
          {busy ? "Creating…" : "Create revision"}
        </Button>
      ) : null}
      {submitted && failed ? <span>{failed}</span> : null}
    </p>
  );
}

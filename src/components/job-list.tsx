import { Link } from "@tanstack/react-router";
import { ListSkeleton } from "@/components/skeleton";
import { EstimateCloneButton } from "@/components/estimate-clone-button";
import { Lock } from "lucide-react";
import { lockLabel } from "@/lib/accepted-estimate-lock";
import { proposalListStatus } from "@/lib/estimate-list-core";
import { RevealText } from "@/components/reveal";
import { StatusBadge } from "@/components/ui/badge";
import { cn } from "@/lib/cn";
import type { JobSummary } from "@/lib/types";
import { JOB_STATUSES, type JobStatus } from "@/lib/sections";
import { LAST_ESTIMATE_KEY } from "@/lib/legacy-keys";
import { PHONE_TAPS } from "@/lib/tap";
import { TestBadge } from "@/components/test-badge";

function remember(number: string) {
  try {
    sessionStorage.setItem(LAST_ESTIMATE_KEY, number);
  } catch {
    /* private mode */
  }
}

function badgeStatus(job: JobSummary): JobStatus {
  const shown = proposalListStatus(job);
  return (JOB_STATUSES as readonly string[]).includes(shown) ? (shown as JobStatus) : "estimate";
}

function CloneColumn({ job }: { job: JobSummary }) {
  return (
    <div className="flex w-16 shrink-0 justify-end" data-testid="estimate-clone-col">
      <EstimateCloneButton job={job} />
    </div>
  );
}

export function JobList({
  jobs,
  empty,
  active,
  density = "full",
  pending = false,
  cloneEstimates = false,
}: {
  jobs: JobSummary[];
  empty: string;
  active?: string;
  density?: "full" | "condensed";
  pending?: boolean;
  /** Estimates list only. A fixed column just left of the status pill. */
  cloneEstimates?: boolean;
}) {
  if (pending && !jobs.length) return <ListSkeleton label="Loading" />;
  if (!jobs.length) {
    return (
      <div className="rounded-xl border border-border bg-surface px-5 py-10 text-center text-sm text-muted">
        {empty}
      </div>
    );
  }
  return (
    <ul className={cn("divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface", cloneEstimates && PHONE_TAPS)}>
      {jobs.map((job) => (
        <li key={job.number} data-gamepad-row="">
          {density === "condensed" ? (
            <div
              className={cn(
                "flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5 transition-colors hover:bg-raised max-sm:px-3",
                active === job.number && "bg-raised",
              )}
            >
              <Link
                to="/jobs/$ref"
                params={{ ref: job.number }}
                onClick={() => remember(job.number)}
                className="flex min-w-0 flex-1 items-baseline gap-2"
              >
                <span className="shrink-0 text-xs font-medium tabular-nums text-muted">{job.number}</span>
                <span className="min-w-0 truncate text-sm font-medium">{job.name}</span>
                <TestBadge on={job.isTest} className="self-center" />
              </Link>
              {cloneEstimates ? <CloneColumn job={job} /> : null}
            </div>
          ) : (
            <div
              className={cn(
                "flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3.5 transition-colors hover:bg-raised max-sm:px-3",
                active === job.number && "bg-raised",
              )}
            >
              <Link
                to="/jobs/$ref"
                params={{ ref: job.number }}
                onClick={() => remember(job.number)}
                className="w-24 shrink-0 text-sm font-medium tabular-nums text-muted"
              >
                {job.number}
              </Link>
              <span className="min-w-0 flex-1">
                <Link
                  to="/jobs/$ref"
                  params={{ ref: job.number }}
                  onClick={() => remember(job.number)}
                  className="flex min-w-0 items-center gap-1.5"
                >
                  <span className="truncate text-sm font-medium">{job.name}</span>
                  <TestBadge on={job.isTest} />
                </Link>
                <span className="block truncate text-xs text-muted">
                  <RevealText screen={100} object="CLIENT" value={job.client} empty="No client" />
                  {job.estimateNumber && job.estimateNumber !== job.number ? (
                    <>
                      {" · "}
                      <Link
                        to="/jobs/$ref"
                        params={{ ref: job.estimateNumber }}
                        data-testid="from-estimate"
                        className="underline-offset-2 hover:underline"
                        onClick={() => remember(job.estimateNumber || job.number)}
                      >
                        from estimate {job.estimateNumber}
                      </Link>
                    </>
                  ) : null}
                  {" · "}
                  {job.status !== "estimate" ? (
                    "Job"
                  ) : job.bidState === "published" || job.bidState === "accepted" ? (
                    <span className="inline-flex items-center gap-1">
                      <Lock className="size-3" aria-label={lockLabel(job.bidState)} data-testid="bid-lock-icon" />
                      <span>{job.bidState === "published" ? "Submitted" : "Won"}</span>
                    </span>
                  ) : (
                    "Draft"
                  )}
                  {job.pmOwner ? ` · ${job.pmOwner}` : ""}
                </span>
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-2 sm:ml-0">
                {cloneEstimates ? <CloneColumn job={job} /> : null}
                <StatusBadge status={badgeStatus(job)} />
              </span>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

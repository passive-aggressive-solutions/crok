import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { dialogHost } from "@/lib/ui/pane-frame";
import { createPortal } from "react-dom";
import { WonIndustryForm } from "@/components/won-industry-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatMoney } from "@/lib/money";
import { BidLockNote } from "@/components/bid-lock-note";
import { bidIsHeld } from "@/lib/accepted-estimate-lock";
import { ProposalShowControl } from "@/components/proposal-show";
import { celebrate } from "@/lib/motion";
import { acceptEstimate, createRevision, listRevisions, publishRevision } from "@/lib/revisions";
import { NO_PRICED_LINES, pricedSnapshotCount, revisionHistoryRef, revisionPrintTarget } from "@/lib/revision-proposal-core";
import { allowAcceptNavigation } from "@/lib/save-standard";
import type { Job } from "@/lib/types";

function jobWithBid(qc: ReturnType<typeof useQueryClient>, number: string, bidState: "published" | "accepted") {
  const open = qc.getQueryData<Job>(["job", number]);
  if (open) qc.setQueryData(["job", number], { ...open, bidState });
}

/** Header control. Stays on the estimate and on the job, including after the bid is held. */
export function RevisionsHeaderButton({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="h-7 shrink-0 px-2.5"
      data-testid="revisions-header"
      aria-label="Revisions"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls="revisions-drawer"
      onClick={onOpen}
    >
      Revisions
    </Button>
  );
}

export function RevisionsDialog({
  job,
  open,
  onClose,
  onSaved,
}: {
  job: Job;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    dialogRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        id="revisions-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Revisions"
        tabIndex={-1}
        data-testid="revisions-drawer"
        className="max-h-[calc(100dvh-2rem)] w-full max-w-3xl overflow-y-auto outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <RevisionsPanel job={job} onSaved={onSaved} />
      </div>
    </div>,
    dialogHost() ?? document.body,
  );
}

export function RevisionsPanel({
  job,
  onSaved,
}: {
  job: Job;
  onSaved: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [notes, setNotes] = useState("");
  const [ask, setAsk] = useState<number | null>(null);
  const historyRef = revisionHistoryRef(job);
  const listQ = useQuery({
    queryKey: ["revisions", historyRef],
    queryFn: () => listRevisions({ data: { ref: historyRef } }),
  });
  const revs = listQ.data ?? [];
  const noPricedLines = pricedSnapshotCount(job.items) === 0;
  const publish = useMutation({
    mutationFn: () => publishRevision({ data: { ref: job.number, notes } }),
    onSuccess: (next) => {
      setNotes("");
      qc.setQueryData(["revisions", historyRef], next);
      jobWithBid(qc, job.number, "published");
      void qc.invalidateQueries({ queryKey: ["job", job.number] });
      onSaved();
    },
  });
  const revise = useMutation({
    mutationFn: () => createRevision({ data: { ref: job.number } }),
    onSuccess: (next) => {
      qc.setQueryData(["job", next.number], next);
      void qc.invalidateQueries({ queryKey: ["job", job.number] });
      onSaved();
      allowAcceptNavigation();
      void navigate({ to: "/jobs/$ref", params: { ref: next.number } });
    },
  });
  const accept = useMutation({
    mutationFn: (p: { id: number; industry: string }) =>
      acceptEstimate({ data: { ref: job.number, revisionId: p.id, industry: p.industry } }),
    onSuccess: (next) => {
      setAsk(null);
      celebrate("estimate");
      if (next.number !== job.number) jobWithBid(qc, job.number, "accepted");
      qc.setQueryData(["job", next.number], next);
      void qc.invalidateQueries({ queryKey: ["revisions", historyRef] });
      void qc.invalidateQueries({ queryKey: ["job", job.number] });
      onSaved();
      allowAcceptNavigation();
      void navigate({ to: "/jobs/$ref", params: { ref: next.number }, replace: true });
    },
  });

  return (
    <section className="rounded-xl border border-border bg-surface p-4" data-help="desk-revisions">
      <h2 className="font-display text-sm font-semibold uppercase tracking-wider text-muted">
        Revisions
      </h2>
      <p className="mt-1 text-sm text-muted">
        Publish submits this bid. Accept copies it into a job and leaves this estimate as it was
        accepted. The job then moves on its own. The original estimate number stays on the estimate.
      </p>
      <ProposalShowControl job={job} onSaved={onSaved} />
      {job.status !== "estimate" ? (
        <div className="mt-3">
          <p className="text-sm text-muted">
            This job is its own copy.
            {job.estimateNumber ? ` The estimate is ${job.estimateNumber}.` : ""}
          </p>
          {job.status === "won" ? (
            <span data-testid="copy-won-estimate">
              <Button
                type="button"
                className="mt-3"
                disabled={revise.isPending}
                onClick={() => revise.mutate()}
              >
                {revise.isPending ? "Copying…" : "Copy to new estimate"}
              </Button>
            </span>
          ) : null}
          {revise.isError && job.status === "won" ? (
            <p className="mt-2 text-sm text-danger" role="alert">
              {revise.error instanceof Error ? revise.error.message : "Could not copy the estimate"}
            </p>
          ) : null}
        </div>
      ) : bidIsHeld(job.status, job.bidState) ? (
        <div className="mt-3" data-testid="accepted-estimate-lock">
          <BidLockNote bidState={job.bidState} />
          <span data-testid="create-revision-history">
            <Button
              type="button"
              className="mt-3"
              data-testid="create-revision"
              disabled={revise.isPending}
              onClick={() => revise.mutate()}
            >
              {revise.isPending ? "Creating…" : "Create revision"}
            </Button>
          </span>
          {revise.isError ? (
            <p className="mt-2 text-sm text-danger" role="alert">
              {revise.error instanceof Error ? revise.error.message : "Could not create a revision"}
            </p>
          ) : null}
        </div>
      ) : (
        <form
          className="mt-4 flex min-w-0 flex-col gap-2 min-[600px]:flex-row min-[600px]:flex-wrap min-[600px]:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            publish.mutate();
          }}
        >
          <Input
            className="w-full min-w-0 min-[600px]:flex-1"
            placeholder="Optional note (bid day, add-alt, …)"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
          <Button type="submit" className="w-full min-[600px]:w-auto" disabled={publish.isPending || noPricedLines} data-testid="publish-revision">
            {publish.isPending ? "Publishing…" : "Publish revision"}
          </Button>
        </form>
      )}
      {noPricedLines && job.status === "estimate" ? (
        <p className="mt-2 text-sm text-danger" role="alert" data-testid="no-priced-lines">
          {NO_PRICED_LINES}
        </p>
      ) : null}
      {publish.isError ? (
        <p className="mt-2 text-sm text-danger" role="alert">
          {publish.error instanceof Error ? publish.error.message : "Could not publish"}
        </p>
      ) : null}
      {ask != null ? (
        <WonIndustryForm
          key={ask}
          action="accept"
          savedIndustry={job.industry}
          pending={accept.isPending}
          error={accept.isError ? (accept.error instanceof Error ? accept.error.message : "Could not open the job") : null}
          onConfirm={(industry) => {
            if (ask == null) return;
            accept.mutate({ id: ask, industry });
          }}
          onCancel={() => setAsk(null)}
        />
      ) : null}
      <ul className="mt-4 min-w-0 divide-y divide-border overflow-hidden rounded-sm border border-border">
        {listQ.isError ? (
          <li className="px-3 py-4 text-sm text-danger" role="alert">
            {listQ.error instanceof Error ? listQ.error.message : "Could not load revisions"}
          </li>
        ) : revs.length === 0 ? (
          <li className="px-3 py-4 text-sm text-muted">
            No published revisions yet. Working copy is not a revision until you publish.
          </li>
        ) : (
          revs.map((r) => (
            <li
              key={r.id}
              data-testid="revision-row"
              className="grid min-w-0 grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 px-3 py-3 min-[600px]:flex min-[600px]:flex-row min-[600px]:flex-wrap min-[600px]:items-center min-[600px]:gap-3"
            >
              <span className="min-w-0 text-sm tabular-nums min-[600px]:order-1 min-[600px]:w-16">Rev {r.rev}</span>
              <span className="min-w-0 justify-self-end text-right text-xs uppercase tracking-wide text-muted min-[600px]:order-4 min-[600px]:justify-self-auto min-[600px]:text-left">
                {r.status}
              </span>
              <span className="col-span-2 min-w-0 break-words text-sm min-[600px]:order-2 min-[600px]:flex-1">
                {r.notes || "Published bid"}
                <span className="ml-2 hidden text-xs text-muted min-[600px]:inline">
                  {new Date(r.publishedAt).toLocaleString()}
                </span>
              </span>
              <span className="col-span-2 min-w-0 text-sm tabular-nums min-[600px]:order-3">{formatMoney(r.baseline)}</span>
              <span className="col-span-2 min-w-0 text-xs text-muted min-[600px]:hidden">
                {new Date(r.publishedAt).toLocaleString()}
              </span>
              <div className="col-span-2 flex min-w-0 flex-wrap gap-2 min-[600px]:contents">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="min-[600px]:order-9"
                  data-testid="view-revision"
                  aria-label={`View / Print revision ${r.rev}`}
                  onClick={() => {
                    const target = revisionPrintTarget(historyRef, r.rev);
                    void navigate({ to: target.to, params: target.params, search: target.search });
                  }}
                >
                  View / Print
                </Button>
              </div>
              {job.status === "estimate" && job.bidState === "published" && r.status !== "purchased" ? (
                <div className="col-span-2 flex min-w-0 flex-wrap gap-2 min-[600px]:contents">
                  <Button
                    type="button"
                    size="sm"
                    className="min-[600px]:order-7"
                    data-testid="accept-estimate"
                    disabled={accept.isPending || !!r.review?.acceptBlocked || noPricedLines}
                    title={noPricedLines ? NO_PRICED_LINES : r.review?.acceptBlocked || undefined}
                    onClick={() => setAsk(r.id)}
                  >
                    Accept
                  </Button>
                </div>
              ) : null}
              {job.status === "estimate" && job.bidState === "published" && r.status !== "purchased" && r.review?.acceptBlocked ? (
                <p className="col-span-2 min-w-0 basis-full text-xs text-muted min-[600px]:order-8" data-testid="accept-blocked">
                  {r.review.acceptBlocked}
                </p>
              ) : null}
              {r.review?.signatureNote ? (
                <p className="col-span-2 min-w-0 basis-full text-xs text-muted min-[600px]:order-8">{r.review.signatureNote}</p>
              ) : null}
            </li>
          ))
        )}
      </ul>
    </section>
  );
}

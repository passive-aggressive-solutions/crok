import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ReviewDate, ReviewHours, ReviewNote, SignerSelect } from "@/components/contract-review-bits";
import { DeviceStamp } from "@/components/device-stamp";
import { MajorStepUp } from "@/components/major-step-up";
import { StickySaveBar } from "@/components/save/sticky-save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  CHOICE_LABEL,
  REVIEW_CHOICES,
  REVIEW_ROWS,
  cleanAnswers,
  reviewHours,
  reviewNoteOpen,
  type ReviewAnswers,
  type ReviewChoice,
  type ReviewKey,
  type ReviewSlot,
} from "@/lib/contract-review-core";
import {
  getContractReview,
  requestContractSignature,
  saveContractReviewForm,
  signContractReview,
  type ContractReviewForm,
} from "@/lib/contract-review";
import type { Job } from "@/lib/types";

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

const SLOT_LABEL: Record<ReviewSlot, string> = {
  sig1: "Signature 1",
  sig2: "Signature 2",
  external: "Parent company approval",
};

function SignatureSlot({
  slot,
  review,
  jobNumber,
  requesting,
  onRequest,
  onSigned,
}: {
  slot: ReviewSlot;
  review: ContractReviewForm;
  jobNumber: string;
  requesting: boolean;
  onRequest: (slot: "sig1" | "sig2", userId: string) => void;
  onSigned: () => void;
}) {
  const [grant, setGrant] = useState<string | null>(null);
  const [error, setError] = useState("");
  const captured = review.signatures.find((row) => row.slot === slot);
  const requested = slot === "sig1" || slot === "sig2" ? review.requested[slot] : null;
  const sign = useMutation({
    mutationFn: () => signContractReview({ data: { ref: jobNumber, slot, grantId: grant ?? "" } }),
    onSuccess: () => {
      setError("");
      onSigned();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not sign"),
  });
  const showStepUp = !captured && review.canSign[slot] && (slot === "external" || Boolean(requested));
  return (
    <div className="contract-review-sign flex h-full min-w-0 flex-col gap-1.5 rounded-md border border-border bg-bg px-3 py-2.5" data-testid={`signature-${slot}`}>
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{SLOT_LABEL[slot]}</p>
      {captured ? (
        <p className="min-w-0 text-sm">
          {captured.roleLabel || "Signed"} · <DeviceStamp iso={captured.signedAt} />
        </p>
      ) : slot === "sig1" || slot === "sig2" ? (
        <SignerSelect
          label={SLOT_LABEL[slot]}
          value={requested ?? ""}
          options={review.signers[slot]}
          disabled={review.status !== "open" || requesting}
          onChange={(userId) => {
            if (!userId || userId === requested) return;
            onRequest(slot, userId);
          }}
        />
      ) : (
        <p className="text-sm text-muted">Still required.</p>
      )}
      {showStepUp ? (
        <div className="mt-1 grid gap-1">
          <MajorStepUp action="contract.sign" scope={`${review.id}:${slot}`} onGrant={setGrant} idPrefix={`contract-sign-${slot}`} />
          <Button type="button" size="sm" disabled={grant == null || sign.isPending} onClick={() => sign.mutate()}>
            {sign.isPending ? "Signing…" : slot === "external" ? "Record approval" : "Sign"}
          </Button>
        </div>
      ) : null}
      {!captured && (slot === "sig1" || slot === "sig2") && !requested && !review.signers[slot].length && review.status === "open" ? (
        <p className="text-sm text-muted">No one else at this shop can sign this line.</p>
      ) : null}
      {error ? <p className="text-sm text-danger">{error}</p> : null}
    </div>
  );
}

type Draft = {
  answers: ReviewAnswers;
  bidDue: string;
  engineeringOn: string;
  installOn: string;
  shopEstOn: string;
  creditOn: string;
};

function draftFrom(review: ContractReviewForm): Draft {
  return {
    answers: cleanAnswers(review.answers),
    bidDue: review.bidDue ?? "",
    engineeringOn: review.engineeringOn ?? "",
    installOn: review.installOn ?? "",
    shopEstOn: review.shopEstOn ?? "",
    creditOn: review.creditOn ?? "",
  };
}

function choiceOf(answers: ReviewAnswers, key: ReviewKey): ReviewChoice | null {
  return answers[key]?.choice ?? null;
}

/**
 * The contract review for one estimate. Considerations save together.
 * Signature 1 and Signature 2 are chosen from people whose role meets the tier.
 * Each signature is its own step-up. The same person cannot fill both lines.
 * When the required signatures are in and the considerations are answered, the review locks.
 */
function liveKey(job: Job): string {
  const hours = reviewHours(job.items);
  return [
    job.bidState ?? "draft",
    job.name,
    job.client,
    job.description,
    job.bidDue ?? "",
    String(job.totals.baseline),
    String(hours.engInhouse),
    String(hours.engOnsite),
    String(hours.shop),
  ].join("\u0001");
}

export function ContractReviewForm({ job }: { job: Job }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["contract-review", job.number, liveKey(job)],
    queryFn: () => getContractReview({ data: { ref: job.number } }),
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [opened, setOpened] = useState<Partial<Record<ReviewKey, boolean>>>({});
  const [error, setError] = useState("");
  const [requestError, setRequestError] = useState("");
  const review = q.data?.review ?? null;
  const loaded = review ? draftFrom(review) : null;
  const cur = draft ?? loaded;
  const dirty = Boolean(loaded && cur && JSON.stringify(cur) !== JSON.stringify(loaded));
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["contract-review", job.number] });
    void qc.invalidateQueries({ queryKey: ["job", job.number] });
    void qc.invalidateQueries({ queryKey: ["revisions"] });
    void qc.invalidateQueries({ queryKey: ["estimate-signoff-count"] });
    void qc.invalidateQueries({ queryKey: ["contract-review-queue"] });
  };
  const save = useMutation({
    mutationFn: (next: Draft) =>
      saveContractReviewForm({
        data: {
          ref: job.number,
          answers: next.answers,
          bidDue: next.bidDue || null,
          engineeringOn: next.engineeringOn || null,
          installOn: next.installOn || null,
          shopEstOn: next.shopEstOn || null,
          creditOn: next.creditOn || null,
        },
      }),
    onSuccess: () => {
      setError("");
      setDraft(null);
      refresh();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save"),
  });
  const request = useMutation({
    mutationFn: (input: { slot: "sig1" | "sig2"; userId: string }) =>
      requestContractSignature({ data: { ref: job.number, slot: input.slot, userId: input.userId } }),
    onSuccess: () => {
      setRequestError("");
      refresh();
    },
    onError: (err) => setRequestError(err instanceof Error ? err.message : "Could not send the sign request"),
  });
  useEffect(() => {
    setDraft(null);
    setOpened({});
  }, [review?.id]);
  if (q.isPending) return <p className="text-sm text-muted">Loading the contract review…</p>;
  if (q.isError) return <p className="text-sm text-danger">Could not open the contract review.</p>;
  const header = q.data?.header;
  const canEdit = q.data?.canEdit === true && cur != null && review?.status === "open";
  return (
    <section className="contract-review grid min-h-0 min-w-0 max-w-full gap-3 rounded-xl border border-border bg-surface p-3 sm:p-4" data-testid="contract-review-form">
      {canEdit && cur ? (
        <StickySaveBar
          edge="top"
          dirty={dirty}
          pending={save.isPending}
          error={error}
          saveLabel="Save contract review"
          onSave={() => save.mutate(cur)}
          onDiscard={() => {
            setDraft(null);
            setError("");
          }}
        />
      ) : null}
      <header className="contract-review-head border-b border-border pb-3">
        <div className="contract-review-banner flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-medium uppercase tracking-wide text-muted">{header?.manualLabel || "Forms"}</p>
            <p className="font-display text-lg font-semibold leading-tight tracking-tight">{header?.documentLabel || "Contract Form"}</p>
            {header?.approvedBy ? <p className="mt-0.5 text-sm text-muted">Approved by {header.approvedBy}</p> : null}
          </div>
          <div className="min-w-0 text-right">
            {header?.logoId ? (
              <img
                src={`/api/letterhead-logo?id=${header.logoId}`}
                alt=""
                className="ml-auto h-8 max-w-32 object-contain"
              />
            ) : null}
            <p className="text-sm font-medium">{header?.companyName || "Company name is not set."}</p>
            {header?.revisionOn ? <p className="text-xs tabular-nums text-muted">Revision date {header.revisionOn}</p> : null}
          </div>
        </div>
        {review && cur ? (
          <dl className="contract-review-facts mt-3 grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
            <div className="contract-review-fact min-w-0">
              <dt>Project name</dt>
              <dd className="truncate">{review.projectName || "—"}</dd>
            </div>
            <div className="contract-review-fact min-w-0">
              <dt>Contract $</dt>
              <dd className="font-mono tabular-nums">{money(review.amount)}</dd>
            </div>
            <div className="contract-review-fact min-w-0">
              <dt>Date</dt>
              <dd className="tabular-nums"><DeviceStamp iso={review.createdAt} /></dd>
            </div>
            <div className="contract-review-fact min-w-0">
              <dt>Proposal #</dt>
              <dd className="font-mono tabular-nums">{review.proposalNumber}</dd>
            </div>
            <div className="contract-review-fact min-w-0">
              <dt>Customer</dt>
              <dd className="truncate">{review.customerName || "—"}</dd>
            </div>
            <div className="contract-review-fact min-w-0">
              <ReviewDate label="Bid due date" value={cur.bidDue} disabled onChange={() => undefined} />
              <a className="mt-1 inline-block text-xs text-muted underline underline-offset-2" href={`/jobs/${encodeURIComponent(job.number)}`}>
                Edit on the estimate
              </a>
            </div>
            <div className="contract-review-fact min-w-0 sm:col-span-2 xl:col-span-3">
              <dt>Scope of work</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-words">{review.scopeText.trim() || "New job"}</dd>
            </div>
          </dl>
        ) : null}
      </header>
      {!review || !cur ? (
        <p className="text-sm text-muted">Publish a revision to open the contract review.</p>
      ) : (
        <>
          {review.frozen ? (
            <p className="rounded-md border border-border bg-bg px-3 py-2 text-sm leading-5 text-muted" role="status">
              {review.status === "locked" ? "This contract review is locked." : "This revision is published. The contract form is frozen."}
            </p>
          ) : null}
          <div className="contract-review-groups grid min-w-0 grid-cols-1 items-stretch gap-2 xl:grid-cols-2">
            {REVIEW_ROWS.map((row) => {
              const picked = choiceOf(cur.answers, row.key);
              const comment = cur.answers[row.key]?.comment ?? "";
              const hours = row.key === "eng_inhouse" ? review.engInhouseHours : row.key === "eng_onsite" ? review.engOnsiteHours : row.key === "shop" ? review.shopHours : null;
              const noteOpen = reviewNoteOpen(comment, picked, Boolean(opened[row.key]));
              const note = (
                <ReviewNote
                  label={row.label}
                  value={comment}
                  disabled={!canEdit}
                  open={noteOpen}
                  onOpen={() => setOpened((prev) => ({ ...prev, [row.key]: true }))}
                  onChange={(next) =>
                    setDraft({
                      ...cur,
                      answers: { ...cur.answers, [row.key]: { choice: picked, comment: next } },
                    })
                  }
                />
              );
              const dates =
                row.key === "dates" ? (
                  <>
                    <ReviewDate label="Engineering date" value={cur.engineeringOn} disabled={!canEdit} onChange={(engineeringOn) => setDraft({ ...cur, engineeringOn })} />
                    <ReviewDate label="Install date" value={cur.installOn} disabled={!canEdit} onChange={(installOn) => setDraft({ ...cur, installOn })} />
                  </>
                ) : row.key === "shop_schedule" ? (
                  <ReviewDate label="Manufacturing estimated date" value={cur.shopEstOn} disabled={!canEdit} onChange={(shopEstOn) => setDraft({ ...cur, shopEstOn })} />
                ) : row.key === "credit" ? (
                  <ReviewDate label="Credit approved date" value={cur.creditOn} disabled={!canEdit} onChange={(creditOn) => setDraft({ ...cur, creditOn })} />
                ) : null;
              return (
                <fieldset key={row.key} className="contract-review-group flex h-full min-w-0 flex-col gap-2 rounded-md border border-border bg-raised px-3 py-2.5" disabled={!canEdit}>
                  <legend className="sr-only">{row.label}</legend>
                  <div className="contract-review-legend">
                    <span className="min-w-0 font-medium leading-5" aria-hidden="true">{row.label}</span>
                    <span className="contract-review-legend-side">
                      {hours != null ? <ReviewHours hours={hours} /> : null}
                      {noteOpen ? null : note}
                    </span>
                  </div>
                  <div className="contract-review-fields grid min-w-0 gap-2">
                    <div className="contract-review-choices">
                      {REVIEW_CHOICES.map((choice) => (
                        <label key={choice} className="contract-review-choice">
                          <input
                            type="radio"
                            name={row.key}
                            checked={picked === choice}
                            onChange={() =>
                              setDraft({
                                ...cur,
                                answers: { ...cur.answers, [row.key]: { choice, comment } },
                              })
                            }
                          />
                          {CHOICE_LABEL[choice]}
                        </label>
                      ))}
                    </div>
                    {dates ? <div className="contract-review-dates">{dates}</div> : null}
                  </div>
                  {noteOpen ? note : null}
                </fieldset>
              );
            })}
          </div>
          <footer className="contract-review-foot grid gap-2 border-t border-border pt-3">
            {review.gate.reason ? (
              <p className="contract-review-notice rounded-md border border-danger/30 bg-danger/15 px-3 py-2 text-sm text-danger" role="status">
                {review.gate.reason}
              </p>
            ) : null}
            {requestError ? (
              <p className="contract-review-notice rounded-md border border-danger/30 bg-danger/15 px-3 py-2 text-sm text-danger" role="alert">
                {requestError}
              </p>
            ) : null}
            {review.frozen && review.gate.slots.length ? (
              <div className="contract-review-signs grid min-w-0 grid-cols-1 items-stretch gap-2 xl:grid-cols-2">
                {review.gate.slots.map((slot) => (
                  <SignatureSlot
                    key={slot}
                    slot={slot}
                    review={review}
                    jobNumber={job.number}
                    requesting={request.isPending}
                    onRequest={(nextSlot, userId) => request.mutate({ slot: nextSlot, userId })}
                    onSigned={refresh}
                  />
                ))}
              </div>
            ) : !review.frozen && review.gate.slots.length ? (
              <p className="text-sm text-muted">Signatures open when this revision is published.</p>
            ) : review.gate.ok ? (
              <p className="text-sm text-muted">No signatures are required at this amount.</p>
            ) : null}
          </footer>
        </>
      )}
    </section>
  );
}

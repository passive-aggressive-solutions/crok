/**
 * Mail for a contract review. Publish tells the tier that can sign.
 * Choosing Signature 1 or Signature 2 tells that person. The letter is the
 * same approval mail as an estimate sign-off. Mail trouble never fails the save.
 */
import { fanoutToPeople } from "./approval-notify.ts";
import type { Query } from "./approvals-settings.ts";
import type { ReviewSlot } from "./contract-review-core.ts";
import { publishedReviewRecipients } from "./contract-review-store.ts";
import { getSql } from "./db.ts";

function reviewHref(ref: string): string {
  return `/jobs/${encodeURIComponent(ref)}?tab=review`;
}

function reviewCopyHref(ref: string): string {
  return `${reviewHref(ref)}&copy=1`;
}

/** On publish, tell the contract-review tier. Not the old estimate-band approvers. */
export async function notifyContractReviewPublished(input: {
  shopId: string;
  amount: number;
  authors: readonly (string | null | undefined)[];
  revisionId?: number;
  ref: string;
  rev: number;
  name: string;
}): Promise<void> {
  try {
    const sql = await getSql();
    const q: Query = (text, params) => sql.query(text, params);
    const written = input.revisionId
      ? await q<{ created_by: string | null; published_by: string | null }>(
          `select p.created_by, r.published_by
             from estimate_revisions r
             join projects p on p.id = r.project_id
            where r.id = $1`,
          [input.revisionId],
        ).catch(() => [] as { created_by: string | null; published_by: string | null }[])
      : [];
    const ids = await publishedReviewRecipients(q, input.shopId, input.amount, [
      ...input.authors,
      written[0]?.created_by,
      written[0]?.published_by,
    ]);
    if (!ids.length) return;
    await fanoutToPeople({
      shopId: input.shopId,
      recipientIds: ids,
      phase: "request",
      title: `${input.ref} · Rev ${input.rev}`,
      detail: input.name || "Contract review",
      href: reviewHref(input.ref),
      copyHref: reviewCopyHref(input.ref),
    });
  } catch (err) {
    console.error("[contract-review-notify]", err instanceof Error ? err.message : err);
  }
}

/** Choosing a signer sends that person the sign request. */
export async function notifyContractSignatureRequest(input: {
  shopId: string;
  userId: string;
  ref: string;
  slot: Extract<ReviewSlot, "sig1" | "sig2">;
  name: string;
}): Promise<void> {
  try {
    const label = input.slot === "sig1" ? "Signature 1" : "Signature 2";
    await fanoutToPeople({
      shopId: input.shopId,
      recipientIds: [input.userId],
      phase: "request",
      title: `${label} · ${input.ref}`,
      detail: input.name || "Contract review",
      href: reviewHref(input.ref),
      copyHref: reviewCopyHref(input.ref),
    });
  } catch (err) {
    console.error("[contract-review-notify]", err instanceof Error ? err.message : err);
  }
}

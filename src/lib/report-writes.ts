/**
 * Report saves repeat the caller's owner/shop predicate on the write.
 * A user report matches only that caller's owner_user_id. A shop report matches
 * only that caller's shop_id. Another shop's id, a coworker's private report,
 * and a missing id all update zero rows and answer "Report not found."
 */
import type { Query } from "./accounting-core.ts";

export const REPORT_NOT_FOUND = "Report not found.";

export type ReportViewerKey = { userId: string; shopId: string };

const OWNED = `id = $1::uuid and (
  (scope = 'user' and owner_user_id = $2) or (scope = 'shop' and shop_id = $3)
)`;

async function wrote(q: Query, text: string, params: unknown[]): Promise<void> {
  const rows = await q<{ id: string }>(text, params);
  if (!rows[0]) throw new Error(REPORT_NOT_FOUND);
}

export async function updateReportOwned(
  q: Query,
  id: string,
  viewer: ReportViewerKey,
  patch: { name: string; dataset: string; spec: string; updatedBy: string },
): Promise<void> {
  await wrote(
    q,
    `update report_defs
        set name = $4, dataset = $5, spec = $6::jsonb, updated_by = $7, updated_at = now()
      where ${OWNED}
      returning id::text as id`,
    [id, viewer.userId, viewer.shopId, patch.name, patch.dataset, patch.spec, patch.updatedBy],
  );
}

export async function deleteReportOwned(q: Query, id: string, viewer: ReportViewerKey): Promise<void> {
  await wrote(q, `delete from report_defs where ${OWNED} returning id::text as id`, [
    id,
    viewer.userId,
    viewer.shopId,
  ]);
}

export async function moveReportOwned(
  q: Query,
  id: string,
  viewer: ReportViewerKey,
  to: "user" | "shop",
): Promise<void> {
  if (to === "shop") {
    await wrote(
      q,
      `update report_defs
          set scope = 'shop', shop_id = $4, updated_by = $5, updated_at = now()
        where ${OWNED}
        returning id::text as id`,
      [id, viewer.userId, viewer.shopId, viewer.shopId, viewer.userId],
    );
    return;
  }
  await wrote(
    q,
    `update report_defs
        set scope = 'user', owner_user_id = $4, updated_by = $4, updated_at = now()
      where ${OWNED}
      returning id::text as id`,
    [id, viewer.userId, viewer.shopId, viewer.userId],
  );
}

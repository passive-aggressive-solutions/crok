import { createServerFn } from "@tanstack/react-start";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { shopScopedQuery } from "@/lib/shop-scope";
import type { Query } from "@/lib/approvals-settings";
import type { Actor } from "@/lib/job-materials-core";
import { approverWithLabel } from "@/lib/approval-actor";
import { myPending, pendingCounts, type MyPending, type PendingKind } from "@/lib/my-approvals-core";

/** Me: approvals waiting on the signed-in person, in their shop only. */

export const getMyPendingApprovals = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ pending: MyPending; counts: Record<PendingKind, number> }> => {
    const [me, shopId] = await Promise.all([shopAccessFor(context.userId), shopIdFor(context.userId)]);
    // The pending queue reads stock adjustments and shortage links (forced to the shop).
    const q: Query = shopScopedQuery(shopId, context.userId);
    const a: Actor = await approverWithLabel(q, context.userId, shopId, me);
    const pending = await myPending(q, a);
    return { pending, counts: pendingCounts(pending) };
  });

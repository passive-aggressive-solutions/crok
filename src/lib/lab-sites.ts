import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { isLabSitesOwner, labEggTargetFor } from "@/lib/lab-sites-core";

/** Page gate: is the signed-in user the software owner? Anyone else gets a 404 page. */
export const labSitesAccess = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ allowed: boolean }> => {
    const { labEmailForUser } = await import("@/lib/lab-sites.server");
    return { allowed: isLabSitesOwner(await labEmailForUser(context.userId)) };
  });

/**
 * Easter egg target. Asked only after five clicks on the hidden hotspot. The route is returned to the owner alone,
 * so the address is not in the client bundle for anyone else. Everyone else gets null and nothing happens.
 */
export const labEggTarget = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ path: string | null }> => {
    const { labEmailForUser } = await import("@/lib/lab-sites.server");
    return { path: labEggTargetFor(await labEmailForUser(context.userId)) };
  });

/**
 * Share links for the Northline v2 site (owner only). The core returns 403 for anyone but the software owner, and the
 * server functions turn that into an error. The token is shown once, at creation; only its hash is stored.
 */
async function shareContext(userId: string) {
  const { labEmailForUser } = await import("@/lib/lab-sites.server");
  const { dbShareStore } = await import("@/lib/lab-share.server");
  return { email: await labEmailForUser(userId), store: dbShareStore(), now: new Date() };
}

function unwrapShare<T>(result: { ok: true; data: T } | { ok: false; status: number; error: string }): T {
  if (!result.ok) throw new Error(result.status === 403 ? "Forbidden (403)" : result.error);
  return result.data;
}

export const labShareList = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { listShares } = await import("@/lib/lab-share-core");
    const c = await shareContext(context.userId);
    return unwrapShare(await listShares(c.store, c.email, c.now));
  });

export const labShareCreate = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) =>
    z.object({ label: z.string().max(200).optional(), hours: z.number().optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const { createShare } = await import("@/lib/lab-share-core");
    const c = await shareContext(context.userId);
    return unwrapShare(await createShare(c.store, c.email, data, c.now));
  });

export const labShareRevoke = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) => z.object({ id: z.string().max(20) }).parse(input))
  .handler(async ({ context, data }) => {
    const { revokeShare } = await import("@/lib/lab-share-core");
    const c = await shareContext(context.userId);
    return unwrapShare(await revokeShare(c.store, c.email, data.id, c.now));
  });

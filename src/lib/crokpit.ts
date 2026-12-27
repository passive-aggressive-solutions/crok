import { createMiddleware } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { assertCrokpitEmail } from "@/lib/crokpit-core";

/**
 * Server gate for every CROKPIT-only server function. Runs after auth, looks up the
 * signed-in email and rejects anyone who is not a shop owner, so CROKPIT data cannot
 * be reached by URL or by calling the API directly.
 */
export const crokpitMiddleware = createMiddleware({ type: "function" })
  .middleware([authMiddleware])
  .server(async ({ next, context }) => {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const rows = await sql.query<{ email: string }>(
      `select coalesce(email, '') as email from "user" where id = $1`,
      [context.userId],
    );
    const { refreshOwners } = await import("@/lib/owner-store");
    await refreshOwners();
    const { isShowcaseRead } = await import("@/lib/showcase.server");
    if (!(await isShowcaseRead(context.userId))) {
      assertCrokpitEmail(rows[0]?.email ?? "");
    }
    return next();
  });

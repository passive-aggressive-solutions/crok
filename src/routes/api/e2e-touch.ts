import { createFileRoute } from "@tanstack/react-router";

/**
 * Touch-target fixture for `npm run e2e` only.
 * Inserts one other person's submitted week so Reject and send back is a real button.
 * Refused unless the e2e runner started this process (CROK_E2E=1) outside production.
 */
export const Route = createFileRoute("/api/e2e-touch")({
  server: {
    handlers: {
      POST: async () => {
        if (process.env.CROK_E2E !== "1" || process.env.NODE_ENV === "production") {
          return new Response(null, { status: 404 });
        }
        const { requireUserId } = await import("@/lib/auth/verify.server");
        let userId = "";
        try {
          userId = await requireUserId();
        } catch {
          return new Response(null, { status: 401 });
        }
        // The shared dev user is the only caller. A real signed-in account never gets this fixture.
        if (userId !== "dev-user") return new Response(null, { status: 404 });
        const { getSql } = await import("@/lib/db");
        const { shopIdFor } = await import("@/lib/access");
        const sql = await getSql();
        const shopId = await shopIdFor("dev-user");
        await sql.query(
          `insert into employees (shop_id, user_id, name, email, role, active)
           select $1, 'e2e-crew', 'E2E Crew', 'e2e-crew@example.com', 'estimator', true
           where not exists (
             select 1 from employees where shop_id = $1 and user_id = 'e2e-crew'
           )`,
          [shopId],
        );
        await sql.query(
          `insert into time_weeks (user_id, week_start, straight, ot, lines, status, submit_seq, reject_reason)
           values ('e2e-crew', '2026-10-12', 8, 0, '[]', 'submitted', 1, '')
           on conflict (user_id, week_start) do update
             set status = 'submitted',
                 straight = 8,
                 ot = 0,
                 reject_reason = '',
                 rejected_by = null,
                 rejected_at = null,
                 approved_by = null,
                 approved_at = null`,
        );
        return Response.json({ ok: true, shopId });
      },
    },
  },
});

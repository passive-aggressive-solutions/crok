import { createFileRoute } from "@tanstack/react-router";

/**
 * Entra ID redirects here after "Sign in with Microsoft". Requires a signed-in
 * CROK session (cookie): the state must have been issued to this same user and
 * company, is single-use and expires after 10 minutes. Always answers with a
 * redirect back to ME > Inbox; never renders tokens or codes.
 */
function back(origin: string, q: Record<string, string>) {
  const u = new URL("/me/inbox", origin);
  for (const [k, v] of Object.entries(q)) u.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { location: u.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

export const Route = createFileRoute("/api/mail-oauth/microsoft/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const origin = url.origin;
        const { requireUserId, UnauthorizedError } = await import("@/lib/auth/verify.server");
        let userId: string;
        try {
          userId = await requireUserId();
        } catch (e) {
          if (e instanceof UnauthorizedError) return new Response("Sign in to CROK first, then connect Microsoft 365 again from ME > Inbox.", { status: 401 });
          return new Response("Not available.", { status: 403 });
        }
        try {
          const { finishMicrosoftFor } = await import("@/lib/mail/service.server");
          await finishMicrosoftFor(userId, origin, {
            code: url.searchParams.get("code"),
            state: url.searchParams.get("state"),
            error: url.searchParams.get("error"),
            errorDescription: url.searchParams.get("error_description"),
          });
          return back(origin, { mail: "connected" });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Microsoft sign-in failed.";
          return back(origin, { mail_error: msg.slice(0, 300) });
        }
      },
    },
  },
});

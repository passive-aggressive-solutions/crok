import { createFileRoute } from "@tanstack/react-router";
import { auth, crokAuthMode } from "@/lib/auth/server";
import { reviewedChangePassword } from "@/lib/auth/change-password-gate";
import { legacyOAuthCallbackRequest } from "@/lib/auth/oauth-callback-path";
import { emailIsApproved } from "@/lib/approved-emails";
import { ensureDbReady } from "@/lib/db";

const GATED = ["/sign-up/email", "/sign-in/email", "/passkey-first/options", "/passkey-first/verify"];

async function bodyEmail(request: Request): Promise<string | null> {
  try {
    const body = (await request.clone().json()) as { email?: string };
    return String(body.email ?? "");
  } catch {
    return null;
  }
}

/**
 * Sign-in for an email that isn't approved answers exactly like a wrong password, so the
 * sign-in form can't be used to find out who works here. Sign-up keeps the helpful wording
 * (it has to say why no account was made) but sits behind the same per-IP limit.
 */
async function gateShopEmail(email: string | null, kind: "sign-in" | "sign-up"): Promise<Response | null> {
  if (email === null) return Response.json({ message: "Email is required." }, { status: 400 });
  if (!(await emailIsApproved(email))) {
    if (kind === "sign-in") {
      return Response.json(
        { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }
    return Response.json(
      { message: "This email isn't set up on this CROK yet. Ask your CROK owner or admin to add you." },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }
  return null;
}

/**
 * Confirm the new password before Better Auth changes it. A mismatch or a policy
 * failure never reaches the handler. A matching password still goes through the
 * handler, so the /change-password rate limit and the current-password check stay.
 */
async function changePassword(request: Request): Promise<Response> {
  let email = "";
  try {
    const session = await auth.api.getSession({ headers: request.headers });
    email = session?.user?.email ?? "";
  } catch {
    email = "";
  }
  let body: unknown = null;
  try {
    body = await request.clone().json();
  } catch {
    body = null;
  }
  const reviewed = reviewedChangePassword(body, email);
  if (!reviewed.ok) {
    return Response.json({ message: reviewed.error }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  headers.set("content-type", "application/json");
  return auth.handler(new Request(request.url, { method: "POST", headers, body: JSON.stringify(reviewed.forward) }));
}

/**
 * Better Auth's own handler: this IS the sign-in endpoint, so it answers before sign-in.
 * Sign-up and sign-in are limited to approved shop emails. Every attempt, on crok.us.com and on
 * installs, goes through the per-IP rate limit, per-email lockout, owner sign-up refusal and the
 * auth log (Better Auth's own limiter is in-memory per serverless instance, so it isn't enough).
 */
export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        await ensureDbReady();
        return auth.handler(legacyOAuthCallbackRequest(request));
      },
      POST: async ({ request }) => {
        await ensureDbReady();
        const inbound = legacyOAuthCallbackRequest(request);
        const path = new URL(request.url).pathname;
        if (path.endsWith("/change-password")) return changePassword(request);
        if (!GATED.some((suffix) => path.endsWith(suffix))) return auth.handler(inbound);
        if (path.endsWith("/sign-up/email")) {
          // C1: no self sign-up with a password, for anyone. New people set a password only
          // from an invite link an Owner/Admin sends (/set-password). Google/X sign-in is unchanged.
          const { logAuthEvent } = await import("@/lib/auth/reset.server");
          const { getSql } = await import("@/lib/db");
          const { clientIp } = await import("@/lib/demo/demo-core");
          const { currentSocketAddress } = await import("@/lib/client-peer");
          await logAuthEvent(await getSql(), { event: "signup_refused", email: (await bodyEmail(request)) ?? "", ip: clientIp(request.headers, currentSocketAddress()), detail: "invite_only" });
          return Response.json(
            { code: "INVITE_ONLY", message: "Accounts are invite-only. Ask your CROK owner or admin to send you an invite link." },
            { status: 403, headers: { "cache-control": "no-store" } },
          );
        }
        const email = await bodyEmail(request);
        const kind = path.endsWith("/sign-up/email") ? "sign-up" : path.includes("/passkey-first/") ? "passkey" : "sign-in";
        const { beforeLocalSignIn, afterLocalSignIn } = await import("@/lib/auth/local-signin.server");
        // Rate limit and lockout first, so the approved-email check can't be probed at speed.
        const stop = await beforeLocalSignIn(request, kind, email ?? "", crokAuthMode);
        if (stop) return stop;
        // Passkey sign-in supports discoverable (empty email) and anti-enumeration email-scoped
        // flows; passkey-first.server.ts enforces approved-email, employment lock, lockout, and
        // passkey_signin_ok / passkey_signin_failed audit logging on the resolved account.
        if (kind === "passkey") {
          return auth.handler(inbound);
        }
        if (kind !== "sign-up" && email) {
          const { demoSignInRefusal } = await import("@/lib/industry-demo/signup.ts");
          const { getSql } = await import("@/lib/db");
          const sql = await getSql();
          const why = await demoSignInRefusal((text, params) => sql.query(text, params), email, new Date());
          if (why) {
            return Response.json({ message: why }, { status: 403, headers: { "cache-control": "no-store" } });
          }
        }
        const blocked = await gateShopEmail(email, kind === "sign-up" ? "sign-up" : "sign-in");
        if (blocked) {
          await afterLocalSignIn(request, kind, email ?? "", blocked).catch((e) => console.error("[crok-auth] log failed:", (e as Error).message));
          return blocked;
        }
        const res = await auth.handler(inbound);
        await afterLocalSignIn(request, kind, email ?? "", res).catch((e) => console.error("[crok-auth] log failed:", (e as Error).message));
        return res;
      },
    },
  },
});

/**
 * Server-side MFA enforcement for local sign-in (CROK_AUTH_MODE=local). Every server function
 * behind authMiddleware requires a live shop_mfa_ok pass (crok_mfa cookie) for THIS sign-in
 * session. Another device's pass does not count. Broker mode keeps today's behaviour
 * (MFA checked by the app shell). The MFA screens themselves use the MFA-exempt middleware.
 */
import { getCookie } from "@tanstack/react-start/server";
import { mfaRequiredForRequests } from "./auth-mode";
import { firstLivePass } from "./mfa-pass-core";
import { MFA_REQUIRED_MESSAGE } from "./mfa-lapse-core";

export class MfaRequiredError extends Error {
  status = 401;
  constructor() {
    super(MFA_REQUIRED_MESSAGE);
    this.name = "MfaRequiredError";
  }
}

/**
 * `headerToken` is the tab's remembered pass (sessionStorage), sent along by authMiddleware. The shop
 * lock screen already accepts it when the cookie is missing, so this check must too. Otherwise the
 * lock screen says "verified" and every page behind it answers "MFA required".
 */
export async function assertMfaPassed(userId: string, sessionId: string, headerToken = ""): Promise<void> {
  if (!mfaRequiredForRequests(process.env)) return;
  let cookies: string[] = [];
  try {
    // boss_mfa is the previous cookie name. Remove it after the next release.
    cookies = [String(getCookie("crok_mfa") || ""), String(getCookie("boss_mfa") || "")];
  } catch {
    cookies = [];
  }
  const candidates = [...cookies, headerToken];
  if (!sessionId || !candidates.some((t) => t.trim())) throw new MfaRequiredError();
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const live = await firstLivePass((text, params) => sql.query(text, params ?? []), userId, sessionId, candidates);
  if (!live) throw new MfaRequiredError();
  const { passkeyEnrollBlocksDesk } = await import("./passkey-policy.server.ts");
  if (await passkeyEnrollBlocksDesk(sql, userId)) throw new MfaRequiredError();
}

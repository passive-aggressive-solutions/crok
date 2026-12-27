import { MFA_LAPSE_KEY, isMfaRequiredError, mfaLapseTarget } from "./mfa-lapse-core.ts";

/**
 * Query and mutation error hook (see RootDocument). When any server call answers "MFA required",
 * start the step-up: go to /mfa and come back to this page afterwards. Browser only.
 */
export function onMfaLapse(err: unknown): void {
  if (typeof window === "undefined" || !isMfaRequiredError(err)) return;
  let lastAt: number | null = null;
  try {
    const raw = sessionStorage.getItem(MFA_LAPSE_KEY);
    lastAt = raw ? Number(raw) : null;
  } catch {
    lastAt = null;
  }
  const now = Date.now();
  const target = mfaLapseTarget({
    pathname: window.location.pathname,
    search: window.location.search,
    now,
    lastAt,
  });
  if (!target) return;
  try {
    sessionStorage.setItem(MFA_LAPSE_KEY, String(now));
  } catch {
    /* private mode: the 30 second guard is lost, the redirect still happens once per error */
  }
  window.location.assign(target);
}

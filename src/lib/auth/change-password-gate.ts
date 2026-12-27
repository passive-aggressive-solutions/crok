/**
 * Review a change-password body before Better Auth sees it.
 * The confirmation is required and is not forwarded. Length, repetition, and
 * email-name rules stay in passwordProblem. The rate limit stays on the auth route.
 */
import { passwordProblem } from "./reset-core.ts";
import { PASSWORD_MISMATCH, passwordMismatch } from "./password-match.ts";

export type ChangePasswordForward = {
  currentPassword: string;
  newPassword: string;
  revokeOtherSessions?: boolean;
};

export function reviewedChangePassword(
  body: unknown,
  email = "",
): { ok: false; error: string } | { ok: true; forward: ChangePasswordForward } {
  if (!body || typeof body !== "object") return { ok: false, error: PASSWORD_MISMATCH };
  const rec = body as Record<string, unknown>;
  const currentPassword = typeof rec.currentPassword === "string" ? rec.currentPassword : "";
  const newPassword = typeof rec.newPassword === "string" ? rec.newPassword : "";
  const confirmPassword = typeof rec.confirmPassword === "string" ? rec.confirmPassword : "";
  const mismatch = passwordMismatch(newPassword, confirmPassword);
  if (mismatch) return { ok: false, error: mismatch };
  const problem = passwordProblem(newPassword, email);
  if (problem) return { ok: false, error: problem };
  const forward: ChangePasswordForward = { currentPassword, newPassword };
  if (rec.revokeOtherSessions === true) forward.revokeOtherSessions = true;
  return { ok: true, forward };
}

/**
 * Password plus authenticator for a destructive shop action.
 * Catalog purge still asks for the account password here (`confirmAccountPassword`),
 * then the default-method gate in `mfa-methods-core.ts` (`requireMajorStepUp`).
 * That gate is the check for a major delete, import, or restore. This file is not that gate.
 * Same lockout as company reset: eight bad codes, then fifteen minutes.
 * The password is the account password. It is not written to the change log.
 */
import { totpOk } from "../totp.ts";

export const STEP_UP_PASSWORD = "That password did not match. Nothing was purged.";
export const STEP_UP_NO_PASSWORD = "This account has no password. Nothing was purged.";
export const STEP_UP_MFA_BAD = "That authenticator code is wrong. Nothing was purged.";
export const STEP_UP_MFA_LOCK = "Too many bad codes. Wait 15 minutes. Nothing was purged.";
export const STEP_UP_MFA_MISSING = "This account has no authenticator yet. Nothing was purged.";
export const STEP_UP_SURE = "Confirm the purge before the password and authenticator.";

const LOCK_AFTER = 8;
const LOCK_MS = 15 * 60 * 1000;

type RowQuery = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

async function defaultVerify(hash: string, password: string): Promise<boolean> {
  const { verifyPassword } = await import("better-auth/crypto");
  return verifyPassword({ hash, password });
}

export async function confirmAccountPassword(
  q: RowQuery,
  userId: string,
  password: string,
  verify: (hash: string, password: string) => Promise<boolean> = defaultVerify,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const secret = password;
  if (!secret || secret.length > 256) return { ok: false, message: STEP_UP_PASSWORD };
  const accounts = await q<{ password: string | null }>(
    `select password from account where "userId" = $1 and "providerId" = 'credential' and password is not null limit 1`,
    [userId],
  );
  const hash = accounts[0]?.password ?? "";
  if (!hash) return { ok: false, message: STEP_UP_NO_PASSWORD };
  if (!(await verify(hash, secret))) return { ok: false, message: STEP_UP_PASSWORD };
  return { ok: true };
}

export async function confirmAccountStepUp(
  q: RowQuery,
  userId: string,
  password: string,
  code: string,
  verify: (hash: string, password: string) => Promise<boolean> = defaultVerify,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const passwordOk = await confirmAccountPassword(q, userId, password, verify);
  if (!passwordOk.ok) return passwordOk;

  const rows = await q<{ secret: string; enabled: boolean; fails: number; locked_until: string | null }>(
    `select secret, enabled, fails, locked_until from shop_mfa where user_id = $1`,
    [userId],
  );
  const row = rows[0];
  if (!row?.enabled || !row.secret) return { ok: false, message: STEP_UP_MFA_MISSING };
  if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
    return { ok: false, message: STEP_UP_MFA_LOCK };
  }
  if (!(await totpOk(row.secret, code))) {
    const fails = Number(row.fails || 0) + 1;
    const lock = fails >= LOCK_AFTER ? new Date(Date.now() + LOCK_MS).toISOString() : null;
    await q(`update shop_mfa set fails = $2, locked_until = $3 where user_id = $1`, [userId, fails, lock]);
    return { ok: false, message: lock ? STEP_UP_MFA_LOCK : STEP_UP_MFA_BAD };
  }
  await q(`update shop_mfa set fails = 0, locked_until = null where user_id = $1`, [userId]);
  return { ok: true };
}

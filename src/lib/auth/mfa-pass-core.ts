/**
 * Authenticator passes, one per sign-in session. No framework imports, so
 * node --test can run this against PGLite.
 *
 * A new session has no pass until that device enters the code. Minting a pass
 * for the phone does not remove the computer's pass. The pass is valid only
 * while its session is still signed in and the 12-hour cap has not passed.
 * Signing out of this device drops only this session's pass. Password reset,
 * authenticator reset, removing a person, and "Sign out everywhere" call
 * revokeAllMfaPasses, which drops every device's pass.
 */
export type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export const MFA_PASS_HOURS = 12;

const SIGN_IN_AGAIN = "Sign in again, then use the authenticator.";

export function newMfaToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Issue a pass for this session only. Other sessions for the same person stay verified. */
export async function mintMfaPass(q: Q, userId: string, sessionId: string): Promise<string> {
  if (!userId || !sessionId) throw new Error(SIGN_IN_AGAIN);
  const token = newMfaToken();
  await q(`delete from shop_mfa_ok where expires_at < now()`);
  const rows = await q<{ token: string }>(
    `insert into shop_mfa_ok (token, user_id, session_id, expires_at)
     select $1, $2, s.id, now() + interval '12 hours'
       from "session" s
      where s.id = $3 and s."userId" = $2 and s."expiresAt" > now()
     on conflict (session_id) do update set
       token = excluded.token,
       user_id = excluded.user_id,
       expires_at = excluded.expires_at,
       created_at = now()
     returning token`,
    [token, userId, sessionId],
  );
  if (!rows[0]?.token) throw new Error(SIGN_IN_AGAIN);
  return String(rows[0].token);
}

/** True only when this token is the live pass for this user and this session. */
export async function mfaPassLive(q: Q, userId: string, token: string, sessionId: string): Promise<boolean> {
  if (!userId || !token || !sessionId) return false;
  const rows = await q<{ n: number }>(
    `select count(*)::int as n
       from shop_mfa_ok m
       join "session" s on s.id = m.session_id
      where m.token = $1
        and m.user_id = $2
        and m.session_id = $3
        and s."userId" = $2
        and m.expires_at > now()
        and s."expiresAt" > now()`,
    [token, userId, sessionId],
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

/**
 * The first token in `candidates` that is a live pass for this person and this sign-in, or null.
 * Blank and repeated tokens are skipped. The shop lock screen (mfaStatus) and the server-side
 * check on every server function both use this, so they can never disagree about who is verified.
 */
export async function firstLivePass(
  q: Q,
  userId: string,
  sessionId: string,
  candidates: readonly (string | null | undefined)[],
): Promise<string | null> {
  const seen = new Set<string>();
  for (const raw of candidates) {
    const token = String(raw ?? "").trim();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    if (await mfaPassLive(q, userId, token, sessionId)) return token;
  }
  return null;
}

/** Drop every device's pass for this person. Sessions are left for the caller to end. */
export async function revokeAllMfaPasses(q: Q, userId: string): Promise<void> {
  if (!userId) return;
  await q(`delete from shop_mfa_ok where user_id = $1`, [userId]);
}

/** Drop the pass for this sign-in only. Other devices stay verified. */
export async function revokeSessionMfaPass(q: Q, userId: string, sessionId: string): Promise<void> {
  if (!userId || !sessionId) return;
  await q(`delete from shop_mfa_ok where user_id = $1 and session_id = $2`, [userId, sessionId]);
}

/** End one device: its pass and its sign-in. Other devices stay. */
export async function revokeDevice(q: Q, userId: string, sessionId: string): Promise<boolean> {
  if (!userId || !sessionId) return false;
  await revokeSessionMfaPass(q, userId, sessionId);
  const rows = await q<{ id: string }>(`delete from "session" where id = $1 and "userId" = $2 returning id`, [
    sessionId,
    userId,
  ]);
  return rows.length > 0;
}

/** Every pass and every sign-in for this person. */
export async function endAllSessions(q: Q, userId: string): Promise<void> {
  if (!userId) return;
  await revokeAllMfaPasses(q, userId);
  await q(`delete from "session" where "userId" = $1`, [userId]);
}

export type DevicePass = {
  sessionId: string;
  device: string;
  lastUsed: string;
  created: string;
  current: boolean;
};

/** Short label from a browser user-agent. Empty becomes "Unknown device". */
export function deviceLabel(userAgent: string): string {
  const s = String(userAgent || "");
  if (!s.trim()) return "Unknown device";
  let browser = "Browser";
  if (/Edg\//.test(s)) browser = "Edge";
  else if (/OPR\//.test(s) || /Opera/.test(s)) browser = "Opera";
  else if (/Chrome\//.test(s) || /CriOS\//.test(s)) browser = "Chrome";
  else if (/Firefox\//.test(s) || /FxiOS\//.test(s)) browser = "Firefox";
  else if (/Safari\//.test(s)) browser = "Safari";
  let device = "computer";
  if (/iPhone/.test(s)) device = "iPhone";
  else if (/iPad/.test(s)) device = "iPad";
  else if (/Android/.test(s)) device = "Android";
  else if (/Macintosh/.test(s)) device = "Mac";
  else if (/Windows/.test(s)) device = "Windows";
  else if (/Linux/.test(s)) device = "Linux";
  return `${browser} on ${device}`;
}

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const d = new Date(String(value ?? ""));
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** Live authenticator passes for this person, newest activity first. Never returns the token. */
export async function listDevicePasses(q: Q, userId: string, currentSessionId: string): Promise<DevicePass[]> {
  if (!userId) return [];
  const rows = await q<{
    session_id: string;
    created_at: unknown;
    last_used: unknown;
    user_agent: string | null;
  }>(
    `select m.session_id,
            m.created_at,
            s."updatedAt" as last_used,
            coalesce(s."userAgent", '') as user_agent
       from shop_mfa_ok m
       join "session" s on s.id = m.session_id
      where m.user_id = $1
        and s."userId" = $1
        and m.expires_at > now()
        and s."expiresAt" > now()
      order by s."updatedAt" desc, m.created_at desc`,
    [userId],
  );
  return rows.map((r) => ({
    sessionId: String(r.session_id),
    device: deviceLabel(String(r.user_agent || "")),
    lastUsed: iso(r.last_used),
    created: iso(r.created_at),
    current: Boolean(currentSessionId) && String(r.session_id) === currentSessionId,
  }));
}

/** The caller may always see their own devices. Another person's list is owner-only. */
export function deviceTarget(actorId: string, requested: string | undefined, owner: boolean): string {
  const target = String(requested || "").trim() || actorId;
  if (!target) throw new Error("Sign in again.");
  if (target === actorId) return actorId;
  if (!owner) throw new Error("Only the owner can manage another person's devices.");
  return target;
}

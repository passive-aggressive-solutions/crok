/**
 * Server-side database store, session verification, and guest session minting
 * for per-company showcase links (/showcase/<token>).
 */
import { randomUUID } from "node:crypto";
import { serializeSignedCookie } from "better-call";
import { getSql } from "@/lib/db";
import { withInstallScope } from "@/lib/shop-scope";
import {
  SHOWCASE_ROLE,
  evaluateShowcaseSession,
  isShowcaseReadSession,
  type ShowcaseSessionRecord,
  type ShowcaseSessionState,
  type ShowcaseStore,
} from "@/lib/showcase-core";

function when(value: unknown): Date | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isFinite(d.getTime()) ? d : null;
}

function isMissingShowcaseTable(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: string } | null)?.code;
  return code === "42P01" || /showcase_(?:links|sessions|visits).*does not exist/i.test(msg);
}

export function dbShowcaseStore(): ShowcaseStore {
  return {
    async findByHash(tokenHash) {
      const rows = await withInstallScope((sql) =>
        sql.query<{
          id: string | number;
          shop_id: string;
          label: string;
          expires_at: unknown;
          revoked_at: unknown;
        }>(
          `select id, shop_id, label, expires_at, revoked_at from showcase_links where token_hash = $1`,
          [tokenHash],
        ),
      );
      const row = rows[0];
      return row
        ? {
            id: String(row.id),
            shopId: row.shop_id,
            label: row.label,
            expiresAt: when(row.expires_at),
            revokedAt: when(row.revoked_at),
          }
        : null;
    },
    async recordVisit(v) {
      await withInstallScope((sql) =>
        sql.query(
          `insert into showcase_visits (link_id, at, outcome, ip_hash, user_agent) values ($1, $2, $3, $4, $5)`,
          [v.linkId, v.at.toISOString(), v.outcome, v.ipHash, v.userAgent],
        ),
      );
    },
    async createLink(row) {
      const rows = await withInstallScope((sql) =>
        sql.query<{ id: string | number; created_at: unknown }>(
          `insert into showcase_links (token_hash, shop_id, label, created_by, expires_at)
           values ($1, $2, $3, $4, $5)
           returning id, created_at`,
          [row.tokenHash, row.shopId, row.label, row.createdBy, row.expiresAt.toISOString()],
        ),
      );
      return { id: String(rows[0]!.id), createdAt: when(rows[0]!.created_at) ?? new Date() };
    },
    async listLinks() {
      const rows = await withInstallScope((sql) =>
        sql.query<{
          id: string | number;
          shop_id: string;
          shop_name: string | null;
          label: string;
          created_at: unknown;
          expires_at: unknown;
          revoked_at: unknown;
          last_visit: unknown;
          visits: string | number;
        }>(
          `select l.id, l.shop_id,
                  coalesce((select c.name from company c where c.shop_id = l.shop_id limit 1), l.shop_id) as shop_name,
                  l.label, l.created_at, l.expires_at, l.revoked_at,
                  (select max(v.at) from showcase_visits v where v.link_id = l.id and v.outcome = 'ok') as last_visit,
                  (select count(*) from showcase_visits v where v.link_id = l.id and v.outcome = 'ok') as visits
             from showcase_links l
            order by l.created_at desc
            limit 200`,
        ),
      );
      return rows.map((r) => ({
        id: String(r.id),
        shopId: r.shop_id,
        shopName: r.shop_name ?? r.shop_id,
        label: r.label,
        createdAt: when(r.created_at) ?? new Date(0),
        expiresAt: when(r.expires_at) ?? new Date(0),
        revokedAt: when(r.revoked_at),
        lastVisitAt: when(r.last_visit),
        visits: Number(r.visits) || 0,
      }));
    },
    async revokeLink(id, at) {
      const rows = await withInstallScope((sql) =>
        sql.query<{ id: string | number }>(
          `update showcase_links set revoked_at = coalesce(revoked_at, $2) where id = $1 returning id`,
          [id, at.toISOString()],
        ),
      );
      return rows.length > 0;
    },
    async companyExists(shopId) {
      const sql = await getSql();
      const rows = await sql.query<{ shop_id: string }>(
        `select shop_id from company where shop_id = $1 limit 1`,
        [shopId],
      );
      return rows.length > 0;
    },
  };
}

/**
 * Look up whether a user_id belongs to a showcase session, and whether its
 * underlying showcase_link is still active (not expired, not revoked).
 */
export async function showcaseSessionForUser(userId: string, now: Date = new Date()): Promise<ShowcaseSessionState> {
  const id = userId.trim();
  if (!id) return { kind: "none" };
  try {
    const rows = await withInstallScope((sql) =>
      sql.query<{
        id: string | number;
        link_id: string | number;
        user_id: string;
        shop_id: string;
        expires_at: unknown;
        label: string | null;
        link_expires_at: unknown;
        link_revoked_at: unknown;
      }>(
        `select s.id, s.link_id, s.user_id, s.shop_id, s.expires_at,
                l.label, l.expires_at as link_expires_at, l.revoked_at as link_revoked_at
           from showcase_sessions s
           left join showcase_links l on l.id = s.link_id
          where s.user_id = $1
          limit 1`,
        [id],
      ),
    );
    const r = rows[0];
    if (!r) return { kind: "none" };
    const record: ShowcaseSessionRecord = {
      id: String(r.id),
      linkId: String(r.link_id),
      userId: r.user_id,
      shopId: r.shop_id,
      label: r.label ?? "",
      expiresAt: when(r.expires_at) ?? new Date(0),
      linkExpiresAt: when(r.link_expires_at),
      linkRevokedAt: when(r.link_revoked_at),
    };
    return evaluateShowcaseSession(record, now);
  } catch (err) {
    if (isMissingShowcaseTable(err)) return { kind: "none" };
    throw err;
  }
}

/** Central server helper: true iff userId is an active read-only showcase session. */
export async function isShowcaseRead(userId: string): Promise<boolean> {
  return isShowcaseReadSession(await showcaseSessionForUser(userId));
}

/**
 * Creates a throwaway guest user account, exactly one employee seat tied
 * strictly by user_id (empty email so it can never match by email) in
 * link.shopId with role "showcase", records showcase_sessions, and mints a
 * signed Better Auth session cookie.
 */
export async function createShowcaseGuestSession(input: {
  linkId: string;
  shopId: string;
  linkExpiresAt: Date;
  requestHeaders: Headers;
  secure: boolean;
}): Promise<{ userId: string; setCookie: string }> {
  const { auth, SESSION_TOKEN_COOKIE } = await import("@/lib/auth/server");
  const sql = await getSql();
  const ctx = await auth.$context;

  // Reuse an existing active showcase session for the SAME link if present on this browser.
  const existing = await auth.api.getSession({ headers: input.requestHeaders }).catch(() => null);
  if (existing?.user?.id) {
    const state = await showcaseSessionForUser(existing.user.id);
    if (state.kind === "active" && state.linkId === input.linkId && state.shopId === input.shopId) {
      return { userId: existing.user.id, setCookie: "" };
    }
  }

  const suffix = randomUUID();
  const userId = `showcase_${suffix}`;
  const now = new Date();
  const guestEmail = `showcase+${suffix.slice(0, 12)}@showcase.invalid`;

  // 1. Insert throwaway Better Auth user row.
  await sql.query(
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     values ($1, $2, $3, true, $4, $4)`,
    [userId, "Showcase Guest", guestEmail, now.toISOString()],
  );

  // 2. Insert exactly one employee seat tied strictly by user_id (blank email so email matching never fires).
  await sql.query(
    `insert into employees (shop_id, user_id, name, email, role, active)
     values ($1, $2, $3, '', $4, true)`,
    [input.shopId, userId, "Showcase Guest", SHOWCASE_ROLE],
  );

  // 3. Record showcase_sessions row bounded by the link's expiry.
  const maxSessionMs = now.getTime() + 24 * 60 * 60 * 1000;
  const sessionExpiresAt = new Date(Math.min(input.linkExpiresAt.getTime(), maxSessionMs));
  await withInstallScope((tx) =>
    tx.query(
      `insert into showcase_sessions (link_id, user_id, shop_id, expires_at)
       values ($1, $2, $3, $4)`,
      [input.linkId, userId, input.shopId, sessionExpiresAt.toISOString()],
    ),
  );

  // 4. Create Better Auth session row and sign the session token cookie.
  const session = await ctx.internalAdapter.createSession(userId);
  if (!session?.token) {
    throw new Error("Could not create showcase session.");
  }

  const maxAge = Math.max(60, Math.floor((sessionExpiresAt.getTime() - now.getTime()) / 1000));
  const cookieName = ctx.authCookies?.sessionToken?.name || SESSION_TOKEN_COOKIE;
  const signed = await serializeSignedCookie(cookieName, session.token, ctx.secret, {
    httpOnly: true,
    path: "/",
    sameSite: "lax",
    secure: input.secure,
    maxAge,
  });

  return { userId, setCookie: signed };
}

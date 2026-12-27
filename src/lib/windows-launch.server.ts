import { randomBytes } from "node:crypto";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { assertMfaPassed, MfaRequiredError } from "@/lib/auth/mfa-enforce.server";
import { getVerifiedSession, requireUserId, sessionsConfigured, UnauthorizedError } from "@/lib/auth/verify.server";
import { withShopScope } from "@/lib/shop-scope";
import { planWindowsPass } from "@/lib/windows-tunnel-core";
import {
  canUseWindows,
  ensureWindowsDriveDir,
  validTicketId,
  windowsConfig,
  windowsDrivePath,
  windowsLaunchUrl,
  windowsLoginName,
  windowsMode,
  windowsRdpReady,
  WINDOWS_TICKET_TTL_MS,
  WINDOWS_TICKET_USES,
  type WindowsConfig,
  type WindowsLaunchScope,
} from "@/lib/windows-core";

const demo = () => process.env.CROK_DEMO_MODE === "1";

async function caller(): Promise<{ userId: string; sessionId: string } | null> {
  try {
    if (!sessionsConfigured()) {
      const userId = await requireUserId();
      await assertMfaPassed(userId, "");
      return { userId, sessionId: "" };
    }
    const session = await getVerifiedSession();
    if (!session) return null;
    await assertMfaPassed(session.userId, session.sessionId);
    return { userId: session.userId, sessionId: session.sessionId };
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof MfaRequiredError) return null;
    throw err;
  }
}

async function seatLogin(shopId: string, userId: string, email: string): Promise<string | undefined> {
  const rows = await withShopScope(shopId, userId, (tx) =>
    tx.query<{ windows_login: string }>(
      `select windows_login from windows_seat where shop_id = $1 and email = $2 limit 1`,
      [shopId, email],
    ),
  );
  const login = windowsLoginName(email, rows[0]?.windows_login || "");
  return rows[0]?.windows_login ? login : undefined;
}

export async function windowsScopeFor(userId: string, email: string): Promise<WindowsLaunchScope> {
  const shopId = await shopIdFor(userId);
  const login = email ? await seatLogin(shopId, userId, email.trim().toLowerCase()) : undefined;
  return { shopId, userId, login };
}

/** Make the drive folder when this process can see the windows-drive root. */
export async function prepareWindowsDrive(cfg: WindowsConfig, scope: WindowsLaunchScope): Promise<void> {
  const path = windowsDrivePath(cfg.driveRoot, scope.shopId, scope.userId);
  if (!path) return;
  const { mkdir, stat } = await import("node:fs/promises");
  await ensureWindowsDriveDir(cfg.driveRoot, path, { stat, mkdir });
}

/** Signed-in CROK session, or null. The Windows tunnel uses this before it talks to Guacamole. */
export async function windowsActor(): Promise<{ userId: string; sessionId: string } | null> {
  return caller();
}

/**
 * Whether this person may have a Windows pass. Does not mint one.
 * Manual mode (no signing key) is refused so the browser is not sent to a separate login.
 */
export async function windowsDeskGate(userId: string): Promise<
  | { ok: true; cfg: WindowsConfig; email: string | null }
  | { ok: false; reason: "denied" | "off" | "signin" | "manual" }
> {
  if (demo()) return { ok: false, reason: "off" };
  const cfg = windowsConfig(process.env);
  const { getSql } = await import("@/lib/db");
  const { ensureCompanyTables } = await import("@/lib/company");
  const { restoreWindowsInstall } = await import("@/lib/module-status");
  const sql = await getSql();
  await ensureCompanyTables(sql);
  await restoreWindowsInstall(sql);
  const enabledRows = await sql.query<{ installed: boolean }>(
    `select installed from company_module where module_id = $1`,
    ["windows"],
  );
  const enabled = enabledRows[0] ? Boolean(enabledRows[0].installed) : true;
  const mode = windowsMode(enabled, cfg);
  const me = await shopAccessFor(userId);
  const plan = planWindowsPass({
    allowed: canUseWindows(me),
    mode,
    rdpReady: Boolean(cfg && windowsRdpReady(cfg)),
  });
  if (!plan.ok || !cfg || !cfg.key) return { ok: false, reason: plan.ok ? "manual" : plan.reason };
  const emails = await sql.query<{ email: string | null }>(`select email from "user" where id = $1 limit 1`, [userId]);
  return { ok: true, cfg, email: emails[0]?.email ?? null };
}

/** Count one use of a live handoff. The pass itself is not stored. */
export async function spendWindowsTicket(ticket: string, userId: string, sessionId: string): Promise<boolean> {
  if (!validTicketId(ticket) || demo()) return false;
  const shopId = await shopIdFor(userId);
  const claimed = await withShopScope(shopId, userId, (tx) =>
    tx.query<{ uses: number }>(
      `update windows_launch
          set uses = uses + 1
        where id = $1
          and shop_id = $2
          and user_id = $3
          and session_id = $4
          and expires_at > now()
          and uses < $5
        returning uses`,
      [ticket, shopId, userId, sessionId, WINDOWS_TICKET_USES],
    ),
  );
  return Boolean(claimed[0]);
}

/** Store an opaque handoff for this CROK session. The password is not stored. */
export async function issueWindowsTicket(userId: string, sessionId: string): Promise<string> {
  const shopId = await shopIdFor(userId);
  const id = randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + WINDOWS_TICKET_TTL_MS).toISOString();
  await withShopScope(shopId, userId, async (tx) => {
    await tx.query(`delete from windows_launch where shop_id = $1 and expires_at < now()`, [shopId]);
    await tx.query(
      `insert into windows_launch (id, shop_id, user_id, session_id, expires_at, uses)
       values ($1, $2, $3, $4, $5, 0)`,
      [id, shopId, userId, sessionId, expires],
    );
  });
  return id;
}

/**
 * Turn a live handoff into the Guacamole address. The encrypted blob is built
 * here, at redirect time, and is not written down.
 */
export async function redeemWindowsLaunch(ticket: string): Promise<string | null> {
  if (!validTicketId(ticket) || demo()) return null;
  const who = await caller();
  if (!who) return null;
  const cfg = windowsConfig(process.env);
  const { getSql } = await import("@/lib/db");
  const { ensureCompanyTables } = await import("@/lib/company");
  const { restoreWindowsInstall } = await import("@/lib/module-status");
  const sql = await getSql();
  await ensureCompanyTables(sql);
  await restoreWindowsInstall(sql);
  const enabledRows = await sql.query<{ installed: boolean }>(
    `select installed from company_module where module_id = $1`,
    ["windows"],
  );
  const enabled = enabledRows[0] ? Boolean(enabledRows[0].installed) : true;
  const mode = windowsMode(enabled, cfg);
  if (mode === "off" || !cfg) return null;
  if (mode === "sso" && !windowsRdpReady(cfg)) return null;
  const me = await shopAccessFor(who.userId);
  if (!canUseWindows(me)) return null;
  const shopId = await shopIdFor(who.userId);
  const claimed = await withShopScope(shopId, who.userId, (tx) =>
    tx.query<{ uses: number }>(
      `update windows_launch
          set uses = uses + 1
        where id = $1
          and shop_id = $2
          and user_id = $3
          and session_id = $4
          and expires_at > now()
          and uses < $5
        returning uses`,
      [ticket, shopId, who.userId, who.sessionId, WINDOWS_TICKET_USES],
    ),
  );
  if (!claimed[0]) return null;
  const emails = await sql.query<{ email: string | null }>(`select email from "user" where id = $1 limit 1`, [who.userId]);
  const email = (emails[0]?.email || "").trim().toLowerCase();
  const scope = await windowsScopeFor(who.userId, email);
  return windowsLaunchUrl(cfg, mode, { id: who.userId, email: email || null }, Date.now(), scope);
}

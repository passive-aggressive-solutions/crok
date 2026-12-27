import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { shopAccessFor } from "@/lib/access";
import { canOpenScreen, screenByNo } from "@/lib/screens";
import { ensureCompanyTables } from "@/lib/company";
import { noteChange } from "@/lib/changelog";
import { restoreWindowsInstall } from "@/lib/module-status";
import {
  canImportDirectory,
  canSeeWindowsCredNames,
  canUseWindows,
  classifyRdpProbe,
  windowsConfig,
  windowsLaunchUrl,
  windowsMode,
  windowsRdpReady,
  windowsSigninMessage,
  windowsTicketPath,
  type WindowsHost,
  type WindowsMode,
} from "@/lib/windows-core";

const demo = () => process.env.CROK_DEMO_MODE === "1";
/**
 * Stored in company_module as module_id 'windows' (no new table). No row = on.
 * The CROKPIT modules screen shows company_module.status (Live / Beta). This flag
 * is the installed column on that same row. A status save must not be read as off.
 */
const ROW = "windows";

async function companyWindowsEnabled(sql: Sql): Promise<boolean> {
  await ensureCompanyTables(sql);
  await restoreWindowsInstall(sql);
  const rows = await sql.query<{ installed: boolean }>(`select installed from company_module where module_id = $1`, [ROW]);
  return rows[0] ? Boolean(rows[0].installed) : true;
}

export type WindowsStatus = {
  mode: WindowsMode;
  allowed: boolean;
  enabled: boolean;
  configured: boolean;
  canManage: boolean;
  /** Owner or Admin may import a CSV or LDIF of people. */
  canImport: boolean;
  /** Set when automatic sign-in cannot open because the RDP username or password is missing. */
  signinError: string | null;
};

/** Cheap status for the tab bar. No Guacamole call ever happens here. */
export const getWindowsStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<WindowsStatus> => {
    const me = await shopAccessFor(context.userId);
    const canManage = me.isOwner || me.isDeveloper;
    if (demo()) return { mode: "off", allowed: false, enabled: false, configured: false, canManage: false, canImport: false, signinError: null };
    const cfg = windowsConfig(process.env);
    const enabled = await companyWindowsEnabled(await getSql());
    const mode = windowsMode(enabled, cfg);
    const signinError =
      mode === "sso" && cfg && !windowsRdpReady(cfg) ? windowsSigninMessage(canSeeWindowsCredNames(me), process.env) : null;
    return {
      mode,
      allowed: mode !== "off" && canUseWindows(me),
      enabled,
      configured: cfg !== null,
      canManage,
      canImport: canImportDirectory(me),
      signinError,
    };
  });

/** Opens Windows for this CROK session. The browser receives an opaque handoff, not the Windows password. */
export const openWindows = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ url: string; ticket: string; connectionId: string; mode: Exclude<WindowsMode, "off"> }> => {
    if (demo()) throw new Error("Windows is disabled in the demo.");
    const cfg = windowsConfig(process.env);
    const sql = await getSql();
    const mode = windowsMode(await companyWindowsEnabled(sql), cfg);
    if (mode === "off" || !cfg) throw new Error("Windows is not turned on for this company.");
    const me = await shopAccessFor(context.userId);
    if (!canUseWindows(me)) throw new Error("You do not have Windows access. Ask the owner.");
    const windowsScreen = screenByNo(770);
    if (
      !windowsScreen ||
      !canOpenScreen(
        {
          isOwner: me.isOwner,
          isDeveloper: me.isDeveloper,
          role: me.role,
          access: me.access,
          grants: me.grants,
          installOps: me.installOps,
        },
        windowsScreen,
      )
    ) {
      throw new Error("This screen is off for your role.");
    }
    if (mode === "sso" && !windowsRdpReady(cfg)) throw new Error(windowsSigninMessage(canSeeWindowsCredNames(me), process.env));
    const rows = await sql.query<{ email: string | null }>(`select email from "user" where id = $1 limit 1`, [context.userId]);
    const user = { id: context.userId, email: rows[0]?.email ?? null };
    const launch = await import("./windows-launch.server");
    const scope = await launch.windowsScopeFor(context.userId, (user.email || "").trim().toLowerCase());
    await launch.prepareWindowsDrive(cfg, scope);
    const readyUrl = windowsLaunchUrl(cfg, mode, user, Date.now(), scope);
    if (!readyUrl.startsWith("https://")) throw new Error("Windows could not be opened.");
    const ticket = await launch.issueWindowsTicket(context.userId, context.sessionId);
    return { url: windowsTicketPath(ticket), ticket, connectionId: cfg.connectionId, mode };
  });

/** A recovery sentence for Diagnostics. The pass is not included. */
export const noteWindowsStep = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      step: z.enum(["gave-up", "handoff", "paused"]),
      panes: z.number().int().min(0).max(8).optional(),
      width: z.number().int().min(0).max(8192).optional(),
      height: z.number().int().min(0).max(8192).optional(),
      dpi: z.number().int().min(0).max(400).optional(),
    }),
  )
  .handler(async ({ context, data }): Promise<{ ok: true }> => {
    if (demo()) throw new Error("Windows is disabled in the demo.");
    const me = await shopAccessFor(context.userId);
    if (!canUseWindows(me)) throw new Error("You do not have Windows access. Ask the owner.");
    const { noteWindowsRecovery } = await import("@/lib/windows-recover-log");
    noteWindowsRecovery(data.step);
    const sentence =
      data.step === "gave-up"
        ? "{who} stopped retrying Windows because the machine is not answering."
        : data.step === "paused"
          ? `{who} paused Windows because the browser stalled (${data.panes ?? 0} panes, ${data.width ?? 0}x${data.height ?? 0}, ${data.dpi ?? 0} dpi).`
          : "{who} closed a Windows view because it is open in another window.";
    await noteChange(context.userId, "windows", sentence);
    return { ok: true };
  });

/** Whether the Windows host is answering on its RDP port. Unknown is not treated as down. */
export const windowsDeskPulse = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ host: WindowsHost }> => {
    if (demo()) return { host: "unknown" };
    const me = await shopAccessFor(context.userId);
    if (!canUseWindows(me)) return { host: "unknown" };
    const cfg = windowsConfig(process.env);
    if (!cfg) return { host: "unknown" };
    const port = Number(cfg.rdp.port);
    const host = cfg.rdp.hostname.trim();
    if (!/^[A-Za-z0-9._-]+$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535) return { host: "unknown" };
    const { probeRdp } = await import("./windows-probe.server");
    const result = await probeRdp(host, port);
    return { host: classifyRdpProbe(result) };
  });

/** Owner/developer turns the Windows module on or off for the company. */
export const setWindowsEnabled = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ enabled: z.boolean() }))
  .handler(async ({ context, data }): Promise<{ enabled: boolean }> => {
    const me = await shopAccessFor(context.userId);
    if (!(me.isOwner || me.isDeveloper)) throw new Error("Only the owner can turn Windows on or off.");
    const sql = await getSql();
    await ensureCompanyTables(sql);
    await sql.query(
      `insert into company_module (module_id, installed, ready) values ($1, $2, $2)
       on conflict (module_id) do update set installed = excluded.installed, ready = excluded.ready`,
      [ROW, data.enabled],
    );
    await noteChange(context.userId, "company", `{who} turned Windows ${data.enabled ? "on" : "off"}.`);
    return { enabled: data.enabled };
  });

import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { dbSource, getSql } from "@/lib/db";
import { readModuleOverrides } from "@/lib/module-status";
import { INFRASTRUCTURE_MODULE_ID, addonVisible, backupState, diskState, type CoreHealth } from "@/lib/diagnostics-core";
import { legacyDeveloperGrantCount } from "@/lib/user-flags-core";
import { probeScanner } from "../../scripts/scan-gateway.mjs";
import { clamavPreflight, evaluateConfig, groupLabel } from "../../scripts/config-registry.mjs";
import { probeOfficeHealth } from "../../scripts/office-health.mjs";
import { officeOpensForSeat, recentOfficeOpens } from "@/lib/office-open-timing";
import { windowsSigninCheck } from "../../scripts/windows-signin.mjs";
import { windowsRecoveryDetail } from "@/lib/windows-recover-log";

async function assertOps(userId: string) {
  const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
  await assertDiagnosticsRead(userId);
}

/** Page gate. Owner, IT admin, and developer. Everyone else is 403. */
export const loadDiagnosticsGate = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ mode: "read" | "write" }> => {
    const { assertDiagnosticsRead, diagnosticsSeatFor } = await import("@/lib/install-ops.server");
    const { diagnosticsAccess } = await import("@/lib/install-ops");
    await assertDiagnosticsRead(context.userId);
    const mode = diagnosticsAccess(await diagnosticsSeatFor(context.userId));
    return { mode: mode === "write" ? "write" : "read" };
  });

export type ConfigCheckRow = {
  name: string;
  group: string;
  groupLabel: string;
  file: string;
  required: boolean;
  set: boolean;
  degraded: string;
  /** Set only for an old name that is still present. */
  legacy?: boolean;
};

export type ConfigCheck = { rows: ConfigCheckRow[] };

/** Owner/admin configuration report. Names and set/missing only — never values. */
export const getConfigCheck = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ConfigCheck> => {
    await assertOps(context.userId);
    const out: ConfigCheck = {
      rows: evaluateConfig(process.env).map((row) => ({ ...row, groupLabel: groupLabel(row.group) })),
    };
    const { isShowcaseRead } = await import("@/lib/showcase.server");
    if (await isShowcaseRead(context.userId)) {
      const { maskConfigCheckForShowcase } = await import("@/lib/showcase-core");
      return maskConfigCheckForShowcase(out);
    }
    return out;
  });

/**
 * CORE Diagnostics: database reachability, disk, backups, services and the system mail test.
 * The 8-second poll is select 1 only. Catalog counts are not part of this screen.
 * Never imports the Infrastructure add-on (Proxmox, UPS, GPU, rack, storage host); see
 * infrastructure.ts and diagnostics-addons.test.ts.
 */

export type Diagnostics = {
  at: string;
  engine: "pglite" | "postgres";
  pingMs: number;
  select1: boolean;
};

export const getDiagnostics = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Diagnostics> => {
    await assertOps(context.userId);
    const sql = await getSql();
    const t0 = Date.now();
    let select1 = false;
    try {
      await sql.query("select 1 as ok");
      select1 = true;
    } catch {
      select1 = false;
    }
    return {
      at: new Date().toISOString(),
      engine: dbSource,
      pingMs: Date.now() - t0,
      select1,
    };
  });

/** Which Diagnostics add-ons are visible (CROKPIT > Company Modules). */
export const getDiagnosticsAddons = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ infrastructure: boolean }> => {
    await assertOps(context.userId);
    const sql = await getSql();
    return { infrastructure: addonVisible(INFRASTRUCTURE_MODULE_ID, await readModuleOverrides(sql)) };
  });

/** Core health: database, disk, backups, services. Read-only. */
export const getCoreHealth = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<CoreHealth> => {
    const { assertDiagnosticsRead } = await import("@/lib/install-ops.server");
    const seat = await assertDiagnosticsRead(context.userId);
    const { statfs, readdir, stat } = await import("node:fs/promises");
    const env = process.env;
    const officeP = probeOfficeHealth(env);
    const sql = await getSql();
    const t0 = Date.now();
    let dbOk = false;
    try {
      await sql.query("select 1 as ok");
      dbOk = true;
    } catch {
      dbOk = false;
    }
    const dbMs = Date.now() - t0;

    const dataDir = env.CROK_DATA_DIR?.trim() || "/var/lib/crok";
    let disk: CoreHealth["disk"] = diskState(null, dataDir);
    try {
      const f = await statfs(dataDir);
      disk = diskState({ totalBytes: f.blocks * f.bsize, freeBytes: f.bavail * f.bsize }, dataDir);
    } catch {
      /* not on an install: reported as not available */
    }

    const backupDir = env.CROK_BACKUP_DIR?.trim() || "";
    let newest: number | null = null;
    if (backupDir) {
      try {
        for (const name of await readdir(backupDir)) {
          const m = (await stat(`${backupDir}/${name}`)).mtimeMs;
          if (newest == null || m > newest) newest = m;
        }
      } catch {
        newest = null;
      }
    }
    const backups = backupState(backupDir, newest, Date.now());

    const { resolveChannel } = await import("@/lib/system-mail.server");
    const mail = await resolveChannel("system").catch(() => ({ mode: "off" as const }));
    const cron = Boolean(env.CRON_SECRET?.trim());
    const scanRefusal = clamavPreflight(env);
    const scanProbe = await probeScanner(env, 2000);
    const scan = !scanRefusal && scanProbe.ok;
    const { readGroupCallGate } = await import("@/lib/rtc.server");
    const video = await readGroupCallGate().catch(() => ({
      available: false,
      reachable: false,
      detail: "not reachable",
    }));
    const office = await officeP.catch(() => ({
      ok: false,
      detail:
        "Office signer on the office container is unreachable (healthcheck connection failed). Unlock and mount tank/crok-cubby on node2, then restart the office container.",
    }));
    const signin = windowsSigninCheck(env);
    const recovery = windowsRecoveryDetail();
    const windowsDetail = signin.sso
      ? recovery
        ? `${signin.detail} Last Windows step: ${recovery}`
        : signin.detail
      : "Automatic sign-in is off.";
    const services: CoreHealth["services"] = [
      { id: "database", label: "Database", ok: dbOk, detail: dbOk ? `${dbSource} · ${dbMs} ms` : "not answering" },
      { id: "mail", label: "System mail", ok: mail.mode === "smtp", detail: mail.mode === "smtp" ? "set up" : mail.mode === "console" ? "log only" : "not set up" },
      { id: "scheduler", label: "Scheduler", ok: cron, detail: cron ? "jobs can run" : "CRON_SECRET not set" },
      { id: "scan", label: "File scan", ok: scan, detail: scanRefusal || scanProbe.detail },
      { id: "livekit", label: "Group video", ok: video.available, detail: video.detail },
      { id: "office", label: "Office signer", ok: office.ok, detail: office.detail },
      {
        id: "windows",
        label: "Windows sign-in",
        ok: signin.ok,
        detail: windowsDetail,
      },
    ];
    const { readIngressView } = await import("@/lib/ingress-core");
    const { currentSocketAddress } = await import("@/lib/client-peer");
    const { getRequest } = await import("@tanstack/react-start/server");
    const { remoteGateCountVisible } = await import("@/lib/remote-gate-copy");
    const { recentWouldRefuse, wouldRefuseCount } = await import("@/lib/remote-gate");
    let requestHeaders = new Headers();
    try {
      requestHeaders = getRequest()?.headers ?? requestHeaders;
    } catch {
      requestHeaders = new Headers();
    }
    const ingress = readIngressView(requestHeaders, currentSocketAddress(), env);
    let wouldRefuse24h: number | null = null;
    let recent: CoreHealth["remoteGate"]["recent"] = [];
    const query = (text: string, params?: unknown[]) => sql.query(text, params ?? []);
    if (remoteGateCountVisible(seat)) {
      wouldRefuse24h = await wouldRefuseCount(query);
      recent = await recentWouldRefuse(query);
    }
    const remoteGate: CoreHealth["remoteGate"] = {
      place: ingress.place,
      ingress: ingress.ingress,
      mode: ingress.mode,
      wouldRefuse24h,
      recent,
    };
    let legacyDeveloperGrants: CoreHealth["legacyDeveloperGrants"] = { total: 0, recent: 0 };
    try {
      legacyDeveloperGrants = await legacyDeveloperGrantCount((text, params) => sql.query(text, params ?? []));
    } catch {
      legacyDeveloperGrants = { total: 0, recent: 0 };
    }
    const { aiSnapshot } = await import("@/lib/ai-limit");
    const snap = aiSnapshot();
    const ai: CoreHealth["ai"] = {
      inFlight: snap.inFlight,
      queued: snap.queued,
      maxConcurrent: snap.maxConcurrent,
      maxQueue: snap.maxQueue,
    };
    let jobs: CoreHealth["jobs"] = { installed: false, pending: 0, running: 0, failed: 0, recentErrors: [] };
    try {
      const counts = await sql.query<{ pending: number; running: number; failed: number }>(
        `select
           count(*) filter (where locked_at is null and attempts < max_attempts)::int as pending,
           count(*) filter (where locked_at is not null)::int as running,
           count(*) filter (where attempts >= max_attempts)::int as failed
         from graphile_worker.jobs`,
      );
      const recent = await sql.query<{ task: string; error: string; at: string }>(
        `select t.identifier as task, left(j.last_error, 240) as error, j.updated_at::text as at
           from graphile_worker.jobs j
           join graphile_worker.tasks t on t.id = j.task_id
          where j.last_error is not null
          order by j.updated_at desc
          limit 5`,
      );
      const row = counts[0];
      jobs = {
        installed: true,
        pending: Number(row?.pending ?? 0),
        running: Number(row?.running ?? 0),
        failed: Number(row?.failed ?? 0),
        recentErrors: recent.map((r) => ({ task: r.task, error: r.error, at: r.at })),
      };
    } catch {
      jobs = { installed: false, pending: 0, running: 0, failed: 0, recentErrors: [] };
    }
    const officeOpens = officeOpensForSeat(seat.softwareOwner === true, recentOfficeOpens());
    const health: CoreHealth = {
      at: new Date().toISOString(),
      disk,
      backups,
      services,
      ai,
      jobs,
      legacyDeveloperGrants,
      remoteGate,
      ...(officeOpens ? { officeOpens } : {}),
    };
    const { isShowcaseRead } = await import("@/lib/showcase.server");
    if (await isShowcaseRead(context.userId)) {
      const { maskDiagnosticsHealthForShowcase } = await import("@/lib/showcase-core");
      return maskDiagnosticsHealthForShowcase(health);
    }
    return health;
  });

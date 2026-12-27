/**
 * One checker per dependency. Each call stops at 3 seconds.
 * Results stay in memory for about 45 seconds. A background poll refreshes
 * them and sends the outage notice when the state changes.
 */
import { gatewayToken, ollamaBaseUrl } from "@/lib/ollama";
import { readMailConfig } from "@/lib/mail/config";
import { probeLiveKit } from "@/lib/rtc-core";
import { DEPENDENCY_LABEL, type DependencyId } from "./registry.ts";
import {
  CHECK_TIMEOUT_MS,
  POLL_MS,
  confirmProbes,
  snapshotForRequest,
  unknownProbes,
  type DownStreak,
  type Probe,
  type VolumeRow,
} from "./effect.ts";
import { probeOfficeLines } from "./office.ts";

export type DepQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export type CheckContext = {
  env: Record<string, string | undefined>;
  fetchImpl: typeof fetch;
  sql: DepQuery;
  timeoutMs?: number;
};

export type HealthSnapshot = {
  at: string;
  probes: Probe[];
  volumes: VolumeRow[];
  /** False when the volume query failed or has not run. An empty list is then not "no volume". */
  volumesKnown: boolean;
};

function ollamaHeaders(env: Record<string, string | undefined>): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  const token = gatewayToken(env);
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

function probe(id: DependencyId, state: Probe["state"], detail: string, latencyMs: number | null = null): Probe {
  return { id, label: DEPENDENCY_LABEL[id], state, latencyMs, detail };
}

async function timedFetch(url: string, fetchImpl: typeof fetch, timeoutMs: number, headers?: Record<string, string>) {
  const started = Date.now();
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      redirect: "manual",
      credentials: "omit",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    try {
      await res.body?.cancel();
    } catch {
      /* status is enough */
    }
    return { status: res.status, latencyMs: Date.now() - started };
  } catch {
    return { status: null as number | null, latencyMs: Date.now() - started };
  }
}

function answered(status: number | null): boolean {
  return status != null && status < 500;
}

async function raceTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function checkDatabase(ctx: CheckContext): Promise<Probe> {
  const timeoutMs = ctx.timeoutMs ?? CHECK_TIMEOUT_MS;
  const started = Date.now();
  try {
    const rows = await raceTimeout(ctx.sql<{ ok: number }>("select 1 as ok"), timeoutMs);
    const latencyMs = Date.now() - started;
    if (!rows.length) return probe("database", "down", "Database did not answer.");
    return probe("database", "up", `Database answered in ${latencyMs} ms.`, latencyMs);
  } catch {
    return probe("database", "down", "Database did not answer.");
  }
}

export async function checkShelves(ctx: CheckContext): Promise<Probe> {
  const timeoutMs = ctx.timeoutMs ?? CHECK_TIMEOUT_MS;
  try {
    const rows = await raceTimeout(
      ctx.sql<{ t: string | null }>("select to_regclass('public.shop_files')::text as t"),
      timeoutMs,
    );
    if (!rows[0]?.t) return probe("file_shelves", "off", "File shelves are not installed.");
    return probe("file_shelves", "up", "File shelves are answering.");
  } catch {
    return probe("file_shelves", "down", "File shelves did not answer.");
  }
}

export async function checkVolumes(ctx: CheckContext): Promise<{ probe: Probe; volumes: VolumeRow[] }> {
  const timeoutMs = ctx.timeoutMs ?? CHECK_TIMEOUT_MS;
  try {
    const ready = await raceTimeout(
      ctx.sql<{ t: string | null }>("select to_regclass('public.storage_volume')::text as t"),
      timeoutMs,
    );
    if (!ready[0]?.t) return { probe: probe("file_volumes", "off", "File volumes are not installed."), volumes: [] };
    const rows = await raceTimeout(
      ctx.sql<{ module_id: string; status: string }>(
        `select m.module_id, v.status
           from company_module_volume m
           join storage_volume v on v.id = m.volume_id
          where v.status <> 'retired'`,
      ),
      timeoutMs,
    );
    return {
      probe: probe("file_volumes", "up", rows.length ? `${rows.length} volume mappings.` : "No module volume is assigned."),
      volumes: rows.map((row) => ({ moduleId: row.module_id, status: row.status })),
    };
  } catch {
    return { probe: probe("file_volumes", "down", "File volumes did not answer."), volumes: [] };
  }
}

export async function checkSystemMail(ctx: CheckContext): Promise<Probe> {
  const timeoutMs = ctx.timeoutMs ?? CHECK_TIMEOUT_MS;
  try {
    const { resolveChannel } = await import("@/lib/system-mail.server");
    const mail = await raceTimeout(resolveChannel("system"), timeoutMs);
    if (mail.mode === "smtp") return probe("system_mail", "up", "System mail is set up.");
    if (mail.mode === "console") return probe("system_mail", "degraded", "System mail is log only.");
    return probe("system_mail", "off", "System mail is not set up.");
  } catch {
    return probe("system_mail", "down", "System mail could not be read.");
  }
}

export async function checkShopMail(ctx: CheckContext): Promise<Probe> {
  const cfg = readMailConfig(ctx.env);
  if (!cfg.enabled || !cfg.jmapUrl) return probe("shop_mail", "off", "Shop mail is not set up.");
  const hit = await timedFetch(cfg.jmapUrl, ctx.fetchImpl, ctx.timeoutMs ?? CHECK_TIMEOUT_MS);
  if (!answered(hit.status)) return probe("shop_mail", "down", "Shop mail did not answer.");
  return probe("shop_mail", "up", `Shop mail answered ${hit.status}.`, hit.latencyMs);
}

export async function checkOllama(ctx: CheckContext): Promise<Probe> {
  const base = ollamaBaseUrl(ctx.env);
  if (!base) return probe("ollama", "off", "Local AI is not configured.");
  const started = Date.now();
  try {
    const res = await ctx.fetchImpl(`${base}/api/version`, {
      method: "GET",
      headers: ollamaHeaders(ctx.env),
      signal: AbortSignal.timeout(ctx.timeoutMs ?? CHECK_TIMEOUT_MS),
    });
    try {
      await res.body?.cancel();
    } catch {
      /* status is enough */
    }
    const latencyMs = Date.now() - started;
    if (res.status === 401 || res.status === 403) return probe("ollama", "degraded", "Local AI refused the check.", latencyMs);
    if (res.status >= 200 && res.status < 300) return probe("ollama", "up", `Local AI answered ${res.status}.`, latencyMs);
    return probe("ollama", "down", `Local AI returned ${res.status}.`, latencyMs);
  } catch {
    return probe("ollama", "down", "Local AI did not answer.");
  }
}

export async function checkLiveKit(ctx: CheckContext): Promise<Probe> {
  const env = {
    LIVEKIT_URL: ctx.env.LIVEKIT_URL,
    LIVEKIT_API_KEY: ctx.env.LIVEKIT_API_KEY,
    LIVEKIT_API_SECRET: ctx.env.LIVEKIT_API_SECRET,
  };
  const hit = await probeLiveKit(env, ctx.fetchImpl, ctx.timeoutMs ?? CHECK_TIMEOUT_MS);
  if (hit.detail === "not set up") return probe("livekit", "off", "Group video is not set up.");
  if (!hit.reachable) return probe("livekit", "down", "Group video did not answer.");
  return probe("livekit", "up", hit.detail);
}

export async function checkWindows(ctx: CheckContext): Promise<Probe> {
  const { windowsJsonConfigured, windowsSigninCheck } = await import("../../../scripts/windows-signin.mjs");
  const signin = windowsSigninCheck(ctx.env);
  if (!signin.sso) return probe("windows", "off", "Windows automatic sign-in is off.");
  if (!signin.ok) return probe("windows", "down", "Windows sign-in is missing a credential name.");
  if (!windowsJsonConfigured(ctx.env)) return probe("windows", "off", "Windows automatic sign-in is off.");
  const raw = String(ctx.env.GUAC_URL ?? "").trim();
  let origin = "";
  try {
    origin = new URL(raw).origin;
  } catch {
    return probe("windows", "down", "Windows host address is not a URL.");
  }
  const hit = await timedFetch(origin, ctx.fetchImpl, ctx.timeoutMs ?? CHECK_TIMEOUT_MS);
  if (!answered(hit.status)) return probe("windows", "down", "Windows host did not answer.");
  return probe("windows", "up", `Windows host answered ${hit.status}.`, hit.latencyMs);
}

export async function checkScheduler(ctx: CheckContext): Promise<Probe> {
  const set = Boolean(ctx.env.CRON_SECRET?.trim());
  return set ? probe("scheduler", "up", "Scheduler jobs can run.") : probe("scheduler", "off", "Scheduler is not set up.");
}

export async function checkScan(ctx: CheckContext): Promise<Probe> {
  const { clamavPreflight } = await import("../../../scripts/config-registry.mjs");
  const { probeScanner } = await import("../../../scripts/scan-gateway.mjs");
  const refusal = clamavPreflight(ctx.env);
  if (refusal) return probe("file_scan", "down", "File scan is not using a safe address.");
  const hit = await probeScanner(ctx.env, ctx.timeoutMs ?? CHECK_TIMEOUT_MS);
  if (hit.detail.startsWith("Virus scanner is not set up")) return probe("file_scan", "off", "File scan is not set up.");
  if (hit.ok) return probe("file_scan", "up", "File scan is answering.");
  return probe("file_scan", "down", "File scan did not answer.");
}

export async function checkLibreDwg(ctx: CheckContext): Promise<Probe> {
  const { probeDwg2dxf } = await import("../engineering/dwg-convert.ts");
  const hit = await probeDwg2dxf(ctx.timeoutMs ?? CHECK_TIMEOUT_MS);
  if (hit === "off") return probe("libredwg", "off", "dwg2dxf is not installed. DWG preview and title-block reading need libredwg-tools on this host.");
  if (hit === "down") return probe("libredwg", "down", "dwg2dxf did not answer. Title-block reading is unavailable.");
  return probe("libredwg", "up", "dwg2dxf is installed. It runs as its own process for preview and title-block reading.");
}

export async function collectDependencyHealth(ctx: CheckContext): Promise<HealthSnapshot> {
  const officeP = probeOfficeLines(ctx.env, ctx.fetchImpl as never, ctx.timeoutMs ?? CHECK_TIMEOUT_MS);
  const volumesP = checkVolumes(ctx);
  const [database, shelves, systemMail, shopMail, ollama, livekit, windows, scheduler, scan, libredwg, office, volumes] = await Promise.all([
    checkDatabase(ctx),
    checkShelves(ctx),
    checkSystemMail(ctx),
    checkShopMail(ctx),
    checkOllama(ctx),
    checkLiveKit(ctx),
    checkWindows(ctx),
    checkScheduler(ctx),
    checkScan(ctx),
    checkLibreDwg(ctx),
    officeP,
    volumesP,
  ]);
  const probes = [
    database,
    ...office.map((line) => probe(line.id, line.state, line.detail, line.latencyMs)),
    systemMail,
    shopMail,
    volumes.probe,
    shelves,
    scan,
    libredwg,
    ollama,
    livekit,
    windows,
    scheduler,
  ];
  return { at: new Date().toISOString(), probes, volumes: volumes.volumes, volumesKnown: volumes.probe.state !== "down" };
}

let cache: { at: number; snap: HealthSnapshot } | null = null;
let pending: Promise<HealthSnapshot> | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let starter: ReturnType<typeof setTimeout> | null = null;
let streaks = new Map<string, DownStreak>();

export function unknownHealth(at = new Date().toISOString()): HealthSnapshot {
  return { at, probes: unknownProbes(), volumes: [], volumesKnown: false };
}

export function dependencyPollAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_TEST_CONTEXT) return false;
  if (env.CROK_DEPENDENCY_POLL === "0") return false;
  return true;
}

export function clearDependencyCache(): void {
  cache = null;
  pending = null;
  streaks = new Map();
}

async function liveContext(): Promise<CheckContext> {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  return {
    env: process.env,
    fetchImpl: globalThis.fetch,
    sql: (text, params) => sql.query(text, params),
  };
}

async function refreshDependencyHealth(): Promise<HealthSnapshot> {
  if (!pending) {
    pending = (async () => {
      const raw = await collectDependencyHealth(await liveContext());
      const confirmed = confirmProbes(raw.probes, streaks, Date.now());
      streaks = confirmed.streaks;
      const volumesKnown = raw.volumesKnown && raw.probes.find((row) => row.id === "file_volumes")?.state !== "down";
      const snap: HealthSnapshot = {
        at: new Date().toISOString(),
        probes: confirmed.probes,
        volumes: volumesKnown ? raw.volumes : [],
        volumesKnown,
      };
      cache = { at: Date.now(), snap };
      try {
        const { fanoutDependencyChanges } = await import("./notify.ts");
        const { getSql } = await import("@/lib/db");
        const sql = await getSql();
        await fanoutDependencyChanges((text, params) => sql.query(text, params), snap.probes);
      } catch (err) {
        console.error("[dependency]", err instanceof Error ? err.message : err);
      }
      return snap;
    })().finally(() => {
      pending = null;
    });
  }
  return pending;
}

/** Last confirmed poll, or unknown. Does not probe or notify. */
export function currentDependencyHealth(): HealthSnapshot {
  ensureDependencyPoll();
  if (!cache) return unknownHealth();
  const served = snapshotForRequest(cache.snap);
  return { at: cache.snap.at, probes: served.probes, volumes: served.volumes, volumesKnown: cache.snap.volumesKnown };
}

/** Stop the dependency poll so a tick cannot open a pool during shutdown. */
export function stopDependencyPoll(): void {
  if (starter) clearTimeout(starter);
  starter = null;
  if (timer) clearInterval(timer);
  timer = null;
}

export function ensureDependencyPoll(): void {
  if (!dependencyPollAllowed() || timer) return;
  const tick = () => {
    void refreshDependencyHealth().catch((err) => {
      console.error("[dependency]", err instanceof Error ? err.message : err);
    });
  };
  starter = setTimeout(tick, 0);
  starter.unref?.();
  timer = setInterval(tick, POLL_MS);
  timer.unref?.();
}

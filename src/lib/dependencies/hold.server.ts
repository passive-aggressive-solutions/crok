/**
 * Server hold for one module. A positive hold is a 503 JSON body.
 * A checker that throws does not take the whole desk down.
 */
import { getSql } from "@/lib/db";
import { moduleTitle, MODULE_REGISTRY } from "@/lib/modules";
import { healthBadge, holdBody, moduleImpact, unknownProbes, type ModuleImpact } from "./effect.ts";
import { moduleForApiPath } from "./gate.ts";
import { currentDependencyHealth, type DepQuery, type HealthSnapshot } from "./health.ts";
import { MAINTENANCE_LOCKED } from "./registry.ts";
import { moduleForServerFnId } from "./server-fn-map.ts";
import { readOffline, shopIdForUser, type OfflineRow } from "./store.ts";

export class ModuleUnavailableError extends Error {
  readonly status = 503;
  constructor(message: string) {
    super(message);
    this.name = "ModuleUnavailableError";
  }
}

function queryOf(sql: { query: DepQuery }): DepQuery {
  return (text, params) => sql.query(text, params);
}

export function moduleForRequest(pathname: string): string | null {
  const path = (pathname || "/").split("?")[0] || "/";
  const api = moduleForApiPath(path);
  if (api) return api;
  const match = /^\/_serverFn\/([^/]+)/.exec(path);
  if (!match?.[1]) return null;
  return moduleForServerFnId(decodeURIComponent(match[1]));
}

async function offlineFor(userId: string, moduleId: string): Promise<OfflineRow | null> {
  if (MAINTENANCE_LOCKED.has(moduleId)) return null;
  try {
    const sql = await getSql();
    const q = queryOf(sql);
    const shopId = await shopIdForUser(q, userId);
    const rows = await readOffline(q, shopId);
    return rows.find((row) => row.moduleId === moduleId && row.offline) ?? null;
  } catch {
    return null;
  }
}

function snapshot(): HealthSnapshot {
  try {
    return currentDependencyHealth();
  } catch (err) {
    console.error("[dependency]", err instanceof Error ? err.message : err);
    return { at: new Date().toISOString(), probes: unknownProbes(), volumes: [], volumesKnown: false };
  }
}

export async function impactForUser(userId: string, moduleId: string): Promise<ModuleImpact | null> {
  if (!MODULE_REGISTRY.some((mod) => mod.id === moduleId)) return null;
  const snap = await snapshot();
  const offline = await offlineFor(userId, moduleId);
  return moduleImpact(moduleId, snap.probes, snap.volumes, offline ? { offline: true, note: offline.note } : null, snap.volumesKnown);
}

export async function reportForUser(userId: string): Promise<{
  at: string;
  tone: "green" | "amber" | "red";
  lead: string | null;
  probes: HealthSnapshot["probes"];
  modules: ModuleImpact[];
}> {
  const snap = await snapshot();
  let rows: OfflineRow[] = [];
  try {
    const sql = await getSql();
    const q = queryOf(sql);
    rows = await readOffline(q, await shopIdForUser(q, userId));
  } catch {
    rows = [];
  }
  const byId = new Map(rows.map((row) => [row.moduleId, row]));
  const modules = MODULE_REGISTRY.map((mod) =>
    moduleImpact(
      mod.id,
      snap.probes,
      snap.volumes,
      MAINTENANCE_LOCKED.has(mod.id) ? null : byId.get(mod.id) ?? null,
      snap.volumesKnown,
    ),
  );
  const badge = healthBadge(modules, snap.probes);
  return { at: snap.at, tone: badge.tone, lead: badge.lead, probes: snap.probes, modules };
}

export async function holdResponse(moduleId: string, userId: string): Promise<Response | null> {
  const impact = await impactForUser(userId, moduleId);
  if (!impact?.blocked) return null;
  return new Response(JSON.stringify(holdBody(impact)), {
    status: 503,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export async function refuseServerFn(userId: string): Promise<void> {
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    const request = getRequest();
    if (!request) return;
    const moduleId = moduleForRequest(new URL(request.url).pathname);
    if (!moduleId) return;
    const impact = await impactForUser(userId, moduleId);
    if (!impact?.blocked) return;
    throw new ModuleUnavailableError(impact.message || `${moduleTitle(MODULE_REGISTRY.find((mod) => mod.id === moduleId) ?? { label: moduleId })} is paused.`);
  } catch (err) {
    if (err instanceof ModuleUnavailableError) throw err;
  }
}

/**
 * Server side of LAN-only mode (lan-only-core.ts). The saved switch lives in
 * crok_lan_only (0284), one install-wide row behind the install row policy.
 *
 * The middleware reads it through a short in-memory copy so a request does not
 * wait on the database. A read that fails keeps the last value it saw; before
 * the first good read the mode counts as off, so a database outage never turns
 * the whole install into a lockout.
 */
import { classifyIngress, INGRESS_HEADER } from "./ingress-core.ts";
import {
  CLOUDFLARE_HEADERS,
  DEFAULT_LAN_CIDRS,
  decideLanOnly,
  lanClientOf,
  parseLanCidrList,
  type LanClient,
  type LanOnlyDecision,
} from "./lan-only-core.ts";

type Env = Record<string, string | undefined>;

export type LanOnlySetting = { enabled: boolean; cidrs: string[]; updatedAt: string | null; updatedBy: string | null };

const OFF: LanOnlySetting = { enabled: false, cidrs: [...DEFAULT_LAN_CIDRS], updatedAt: null, updatedBy: null };
const CACHE_MS = 10_000;

let cache: { at: number; value: LanOnlySetting } | null = null;
let pending: Promise<LanOnlySetting> | null = null;

/** The saved row, straight from the database. Missing table or row: off with the defaults. */
export async function loadLanOnlySetting(): Promise<LanOnlySetting> {
  const { withInstallScope } = await import("./shop-scope.ts");
  return withInstallScope(async (tx) => {
    const rows = await tx.query<{ enabled: boolean; cidrs: string[] | null; updated_at: string | Date | null; updated_by: string | null }>(
      "select enabled, cidrs, updated_at, updated_by from crok_lan_only where id = 1",
      [],
    );
    const row = rows[0];
    if (!row) return { ...OFF, cidrs: [...OFF.cidrs] };
    const cidrs = Array.isArray(row.cidrs) && row.cidrs.length ? row.cidrs.map(String) : [...DEFAULT_LAN_CIDRS];
    return {
      enabled: Boolean(row.enabled),
      cidrs,
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      updatedBy: row.updated_by ?? null,
    };
  });
}

/** Cached for the middleware. */
export async function lanOnlySetting(now = Date.now()): Promise<LanOnlySetting> {
  if (cache && now - cache.at < CACHE_MS) return cache.value;
  if (!pending) {
    pending = loadLanOnlySetting()
      .then((value) => {
        cache = { at: Date.now(), value };
        return value;
      })
      .catch((err) => {
        console.error("lan-only: setting read failed", err instanceof Error ? err.name : "unknown");
        const value = cache?.value ?? OFF;
        cache = { at: Date.now(), value };
        return value;
      })
      .finally(() => {
        pending = null;
      });
  }
  return pending;
}

export function clearLanOnlyCache(): void {
  cache = null;
}

export function lanClientFor(headers: Headers, socketAddress: string, env: Env = process.env): LanClient {
  const lanIngress =
    classifyIngress({
      presentedSecret: headers.get(INGRESS_HEADER) ?? "",
      expectedSecret: env.CROK_INGRESS_SECRET ?? "",
      cfRay: headers.get("cf-ray") ?? "",
      cfConnectingIp: headers.get("cf-connecting-ip") ?? "",
    }) === "lan";
  return lanClientOf({
    cloudflare: CLOUDFLARE_HEADERS.map((name) => headers.get(name)),
    socketAddress,
    lanIngress,
    forwardedFor: headers.get("x-forwarded-for"),
    realIp: headers.get("x-real-ip"),
  });
}

export async function lanOnlyDecisionFor(headers: Headers, socketAddress: string, env: Env = process.env): Promise<LanOnlyDecision> {
  const setting = await lanOnlySetting();
  if (!setting.enabled) return { allowed: true, reason: "off", ip: "" };
  return decideLanOnly({
    enabled: true,
    cidrs: parseLanCidrList(setting.cidrs).cidrs,
    client: lanClientFor(headers, socketAddress, env),
    env,
  });
}

/**
 * Live tracked devices: server-side read of the tracking server (Traccar).
 * TRACCAR_URL and TRACCAR_TOKEN are read here only and never sent to the browser.
 */
import {
  TRACKED_CACHE_MS,
  mergeTrackedDevices,
  type TrackedDevice,
  type TrackedDevicesResult,
} from "./company-map-traccar.ts";

export const TRACKED_TIMEOUT_MS = 5_000;
const MAX_BODY = 4 * 1024 * 1024;

type Env = Record<string, string | undefined>;
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type TrackedConfig = { ok: true; base: string; token: string } | { ok: false };

/** Both settings must be present, and the address must be http(s) with no embedded credentials. */
export function trackedConfig(env: Env): TrackedConfig {
  const rawUrl = String(env.TRACCAR_URL ?? "").trim();
  const token = String(env.TRACCAR_TOKEN ?? "").trim();
  if (!rawUrl || !token) return { ok: false };
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false };
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.search || u.hash) return { ok: false };
  const base = `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  return { ok: true, base, token };
}

async function getJson(fetchImpl: FetchLike, url: string, token: string): Promise<unknown> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TRACKED_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      signal: ctl.signal,
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
      redirect: "error",
    });
    if (!res.ok) throw new Error(`status ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_BODY) throw new Error("too large");
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

/** One read of devices and latest positions, normalized. Never throws. */
export async function fetchTrackedDevices(env: Env, fetchImpl: FetchLike = fetch): Promise<TrackedDevicesResult> {
  const cfg = trackedConfig(env);
  if (!cfg.ok) return { enabled: true, configured: false, devices: [] };
  try {
    const [devices, positions] = await Promise.all([
      getJson(fetchImpl, `${cfg.base}/api/devices`, cfg.token),
      getJson(fetchImpl, `${cfg.base}/api/positions`, cfg.token),
    ]);
    if (!Array.isArray(devices) || !Array.isArray(positions)) throw new Error("unexpected answer");
    return { enabled: true, configured: true, devices: mergeTrackedDevices(devices, positions) };
  } catch {
    // No URL, token, or upstream text in the message.
    return { enabled: true, configured: true, error: "The tracking server could not be reached.", devices: [] };
  }
}

let cache: { at: number; key: string; value: TrackedDevicesResult } | null = null;
let inflight: { key: string; promise: Promise<TrackedDevicesResult> } | null = null;

export function clearTrackedCache(): void {
  cache = null;
  inflight = null;
}

/** Cached for 15 seconds so repeated polls do not hammer the tracking server. Failures are cached too. */
export async function loadTrackedDevices(
  env: Env = process.env,
  fetchImpl: FetchLike = fetch,
  now: () => number = Date.now,
): Promise<TrackedDevicesResult> {
  const cfg = trackedConfig(env);
  const key = cfg.ok ? `${cfg.base}` : "";
  const t = now();
  if (cache && cache.key === key && t - cache.at < TRACKED_CACHE_MS) return cache.value;
  if (inflight && inflight.key === key) return inflight.promise;
  const promise = fetchTrackedDevices(env, fetchImpl).then((value) => {
    cache = { at: now(), key, value };
    return value;
  });
  inflight = { key, promise };
  try {
    return await promise;
  } finally {
    if (inflight?.promise === promise) inflight = null;
  }
}

export type { TrackedDevice };

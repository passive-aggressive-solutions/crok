/** Browser side: fetches /api/ice and caches it until 5 minutes before the TURN credential expires. */
export type ClientIce = { iceServers: RTCIceServer[]; expiresAt: number; turn: boolean };

const REFRESH_MARGIN_MS = 5 * 60_000;
const FORCE_RELAY_KEY = "crok.ice.forceRelay";
let cached: ClientIce | null = null;
let inflight: Promise<ClientIce> | null = null;

export function fallbackIce(): ClientIce {
  const urls = (import.meta.env.VITE_STUN_URLS as string | undefined)?.split(",").map((u) => u.trim()).filter(Boolean);
  return {
    iceServers: [{ urls: urls?.length ? urls : ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }],
    expiresAt: Date.now() + 60_000,
    turn: false,
  };
}

function fresh(c: ClientIce | null): c is ClientIce {
  return !!c && c.expiresAt - REFRESH_MARGIN_MS > Date.now();
}

export function cachedIce(): ClientIce | null {
  return fresh(cached) ? cached : null;
}

export async function loadIce(): Promise<ClientIce> {
  if (fresh(cached)) return cached;
  inflight ??= (async () => {
    try {
      const r = await fetch("/api/ice", { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) throw new Error(String(r.status));
      cached = (await r.json()) as ClientIce;
    } catch {
      cached = fallbackIce();
    } finally {
      inflight = null;
    }
    return cached;
  })();
  return inflight;
}

/** Testing aid: force calls through the TURN relay (Chat Settings toggle, stored per browser). */
export function forceRelay(): boolean {
  try {
    return localStorage.getItem(FORCE_RELAY_KEY) === "1";
  } catch {
    return false;
  }
}
export function setForceRelay(on: boolean) {
  try {
    if (on) localStorage.setItem(FORCE_RELAY_KEY, "1");
    else localStorage.removeItem(FORCE_RELAY_KEY);
  } catch {
    /* ignore */
  }
}

export async function rtcConfig(): Promise<RTCConfiguration> {
  const ice = await loadIce();
  return { iceServers: ice.iceServers, iceTransportPolicy: forceRelay() && ice.turn ? "relay" : "all" };
}

/**
 * Server-side Windows tunnel rules.
 * The browser never receives the Guacamole pass. This module does not read the environment.
 */
import { GUAC_STATUS } from "./windows-recover-core.ts";

export const WINDOWS_CLIENT_HEADER = "x-crok-windows-client";
export const WINDOWS_TAKEOVER_HEADER = "x-crok-windows-takeover";

export type TunnelOp =
  | { kind: "connect" }
  | { kind: "read"; query: string }
  | { kind: "write"; query: string }
  | { kind: "release" }
  | { kind: "ignore" };

export function parseTunnelQuery(search: string): TunnelOp {
  const q = (search.startsWith("?") ? search.slice(1) : search).trim();
  if (q === "connect") return { kind: "connect" };
  if (q.startsWith("read:")) return { kind: "read", query: q };
  if (q.startsWith("write:")) return { kind: "write", query: q };
  if (q === "release=1" || q.startsWith("release=1&") || q.startsWith("release=1")) return { kind: "release" };
  return { kind: "ignore" };
}

/** https base plus a path on that host. Refuses a second absolute URL. */
export function guacHttpUrl(base: string, path: string): string | null {
  const trimmed = base.trim().replace(/\/+$/, "");
  if (!/^https:\/\//.test(trimmed)) return null;
  if (!path.startsWith("/") || path.includes("://") || path.includes("\\") || path.includes("..")) return null;
  return `${trimmed}${path}`;
}

export function windowsTunnelPath(ticket: string): string | null {
  if (!/^[0-9a-f]{64}$/.test(ticket)) return null;
  return `/api/windows/tunnel/${ticket}`;
}

/**
 * Connect body the browser sent, with CROK's pass and connection forced in.
 * A pass or password the browser added is dropped.
 */
export function tunnelConnectBody(
  clientBody: string,
  auth: { token: string; connectionId: string; dataSource: string },
): string {
  const params = new URLSearchParams(clientBody);
  params.delete("token");
  params.delete("data");
  params.delete("password");
  params.set("token", auth.token);
  params.set("GUAC_ID", auth.connectionId);
  params.set("GUAC_TYPE", "c");
  params.set("GUAC_DATA_SOURCE", auth.dataSource);
  return params.toString();
}

/** Display size and device zone. The pass is not in this string. */
export function windowsConnectQuery(input: { width: number; height: number; dpi?: number; timezone?: string }): string {
  const params = new URLSearchParams();
  const width = Math.max(1, Math.min(8192, Math.floor(input.width) || 1));
  const height = Math.max(1, Math.min(8192, Math.floor(input.height) || 1));
  const dpi = Math.max(48, Math.min(192, Math.floor(input.dpi ?? 96) || 96));
  params.set("GUAC_WIDTH", String(width));
  params.set("GUAC_HEIGHT", String(height));
  params.set("GUAC_DPI", String(dpi));
  const zone = (input.timezone || "").trim();
  if (zone && /^[A-Za-z0-9_+\/-]+$/.test(zone) && zone.length <= 64) params.set("GUAC_TIMEZONE", zone);
  params.append("GUAC_AUDIO", "audio/L16");
  params.append("GUAC_IMAGE", "image/webp");
  params.append("GUAC_IMAGE", "image/png");
  params.append("GUAC_IMAGE", "image/jpeg");
  return params.toString();
}

export type PassPlan = { ok: true } | { ok: false; reason: "denied" | "off" | "signin" | "manual" };

/** No Windows access, or no automatic sign-in, means no pass is minted. */
export function planWindowsPass(input: { allowed: boolean; mode: "off" | "manual" | "sso"; rdpReady: boolean }): PassPlan {
  if (!input.allowed) return { ok: false, reason: "denied" };
  if (input.mode === "off") return { ok: false, reason: "off" };
  if (input.mode !== "sso") return { ok: false, reason: "manual" };
  if (!input.rdpReady) return { ok: false, reason: "signin" };
  return { ok: true };
}

export type WindowsSeat = {
  userId: string;
  clientId: string;
  ticket: string;
  generation: number;
  authToken: string;
};

export function claimSeat(
  current: WindowsSeat | null,
  next: { userId: string; clientId: string; ticket: string; authToken: string; takeover: boolean },
): { ok: true; seat: WindowsSeat; revokedToken: string | null } | { ok: false; reason: "handoff" } {
  if (!next.userId || !next.clientId || !next.ticket || !next.authToken) return { ok: false, reason: "handoff" };
  if (current && current.userId === next.userId && current.clientId !== next.clientId && !next.takeover) {
    return { ok: false, reason: "handoff" };
  }
  const revokedToken = current && current.authToken !== next.authToken ? current.authToken : null;
  return {
    ok: true,
    revokedToken,
    seat: {
      userId: next.userId,
      clientId: next.clientId,
      ticket: next.ticket,
      authToken: next.authToken,
      generation: (current?.userId === next.userId ? current.generation : 0) + 1,
    },
  };
}

/** Drop this window's seat. Another window's seat stays. */
export function releaseSeat(seat: WindowsSeat | null, clientId: string): { drop: boolean; revokedToken: string | null } {
  if (!seat || seat.clientId !== clientId) return { drop: false, revokedToken: null };
  return { drop: true, revokedToken: seat.authToken };
}

/**
 * Same pass when this window already holds one and is not taking over.
 * A different window without takeover does not get a pass.
 */
export function decideTokenUse(input: { hasToken: boolean; takeover: boolean; clientMatches: boolean }): "reuse" | "mint" | "handoff" {
  if (input.hasToken && !input.clientMatches && !input.takeover) return "handoff";
  if (input.hasToken && input.clientMatches && !input.takeover) return "reuse";
  return "mint";
}

export function mergeCookieHeader(existing: string, setCookies: readonly string[]): string {
  const jar = new Map<string, string>();
  for (const part of existing.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    jar.set(trimmed.slice(0, eq).trim(), trimmed.slice(eq + 1).trim());
  }
  for (const raw of setCookies) {
    const pair = raw.split(";")[0]?.trim() ?? "";
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

const FORWARD_RESPONSE = ["guacamole-tunnel-token", "guacamole-status-code", "guacamole-error-message", "content-type"];

/** Headers the browser client needs. Upstream cookies stay on the server. */
export function tunnelResponseHeaders(upstream: { get(name: string): string | null }): Headers {
  const out = new Headers();
  out.set("cache-control", "no-store");
  out.set("referrer-policy", "no-referrer");
  for (const name of FORWARD_RESPONSE) {
    const value = upstream.get(name);
    if (value) out.set(name, value.slice(0, 500));
  }
  return out;
}

export function guacDenyHeaders(code: number, message: string): Headers {
  const headers = new Headers();
  headers.set("cache-control", "no-store");
  headers.set("referrer-policy", "no-referrer");
  headers.set("guacamole-status-code", String(code));
  headers.set("guacamole-error-message", message.slice(0, 180));
  headers.set("content-type", "text/plain; charset=utf-8");
  return headers;
}

export function handoffHeaders(): Headers {
  return guacDenyHeaders(GUAC_STATUS.SESSION_CONFLICT, "crok-handoff");
}

export function unavailableHeaders(): Headers {
  return guacDenyHeaders(GUAC_STATUS.UPSTREAM_UNAVAILABLE, "upstream");
}

export type GuacExchange = { authToken: string; dataSource: string; cookie: string };

/** Trade the encrypted pass for a Guacamole session. The pass is not returned. */
export async function exchangeGuacToken(base: string, blob: string, fetchImpl: typeof fetch): Promise<GuacExchange | null> {
  const url = guacHttpUrl(base, "/api/tokens");
  if (!url || !blob) return null;
  const body = new URLSearchParams();
  body.set("data", blob);
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body,
      redirect: "manual",
    });
  } catch {
    return null;
  }
  if (res.status < 200 || res.status >= 300) {
    try {
      await res.body?.cancel();
    } catch {
      /* status is enough */
    }
    return null;
  }
  let json: { authToken?: unknown; dataSource?: unknown };
  try {
    json = (await res.json()) as { authToken?: unknown; dataSource?: unknown };
  } catch {
    return null;
  }
  const authToken = typeof json.authToken === "string" ? json.authToken : "";
  if (!authToken || authToken.length > 4096) return null;
  const dataSource = typeof json.dataSource === "string" && json.dataSource ? json.dataSource : "json";
  const listed = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const single = res.headers.get("set-cookie");
  const setCookies = listed.length ? listed : single ? [single] : [];
  return { authToken, dataSource, cookie: mergeCookieHeader("", setCookies) };
}

/** End the upstream session. Failures are ignored so a new pass can still be minted. */
export async function revokeGuacSession(base: string, token: string, dataSource: string, fetchImpl: typeof fetch): Promise<void> {
  if (!token) return;
  const source = encodeURIComponent(dataSource || "json");
  const tokenQuery = encodeURIComponent(token);
  const listUrl = guacHttpUrl(base, `/api/session/data/${source}/activeConnections?token=${tokenQuery}`);
  try {
    if (listUrl) {
      const list = await fetchImpl(listUrl, { headers: { accept: "application/json" }, redirect: "manual" });
      if (list.ok) {
        const body = (await list.json()) as Record<string, unknown>;
        for (const id of Object.keys(body)) {
          if (!id || id.length > 128) continue;
          const drop = guacHttpUrl(base, `/api/session/data/${source}/activeConnections/${encodeURIComponent(id)}?token=${tokenQuery}`);
          if (!drop) continue;
          await fetchImpl(drop, { method: "DELETE", redirect: "manual" }).catch(() => undefined);
        }
      } else {
        await list.body?.cancel().catch(() => undefined);
      }
    }
  } catch {
    /* a new pass still replaces this one */
  }
  const tokenUrl = guacHttpUrl(base, `/api/tokens/${tokenQuery}`);
  if (!tokenUrl) return;
  try {
    const res = await fetchImpl(tokenUrl, { method: "DELETE", redirect: "manual" });
    await res.body?.cancel().catch(() => undefined);
  } catch {
    /* already gone */
  }
}

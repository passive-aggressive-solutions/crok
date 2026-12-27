import { createHmac } from "node:crypto";

/**
 * ICE (STUN/TURN) config for chat calls and multiplayer rooms.
 * TURN uses coturn's REST-API shared secret (use-auth-secret): username = "<expiry>:<userId>",
 * credential = base64(HMAC-SHA1(secret, username)). The secret itself never leaves the server.
 */
export type IceServer = { urls: string[]; username?: string; credential?: string };
export type IceConfig = { iceServers: IceServer[]; expiresAt: number; turn: boolean };
export type IceEnv = { TURN_SECRET?: string; TURN_URLS?: string; STUN_URLS?: string };

export const ICE_TTL_SECONDS = 3600;
const DEFAULT_STUN = ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"];

function list(v: string | undefined): string[] {
  return (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

export function turnCredential(secret: string, userId: string, nowSec: number, ttl = ICE_TTL_SECONDS) {
  const expiry = Math.floor(nowSec) + ttl;
  const username = `${expiry}:${userId.replace(/:/g, "")}`;
  const credential = createHmac("sha1", secret).update(username).digest("base64");
  return { username, credential, expiry };
}

export function iceConfigFor(env: IceEnv, userId: string, nowMs = Date.now()): IceConfig {
  const nowSec = Math.floor(nowMs / 1000);
  const turnUrls = list(env.TURN_URLS).filter((u) => /^turns?:/i.test(u));
  const stunFromTurn = turnUrls
    .filter((u) => /^turn:/i.test(u))
    .map((u) => u.replace(/^turn:/i, "stun:").replace(/\?.*$/, ""));
  const stun = list(env.STUN_URLS).length ? list(env.STUN_URLS) : [...new Set([...stunFromTurn, ...DEFAULT_STUN])];
  const secret = env.TURN_SECRET?.trim();
  if (!secret || !turnUrls.length) {
    return { iceServers: [{ urls: stun }], expiresAt: (nowSec + ICE_TTL_SECONDS) * 1000, turn: false };
  }
  const { username, credential, expiry } = turnCredential(secret, userId, nowSec);
  return {
    iceServers: [{ urls: stun }, { urls: turnUrls, username, credential }],
    expiresAt: expiry * 1000,
    turn: true,
  };
}

/** Pure handler for GET /api/ice: signed-in users only, never cached. */
export function iceResponse(userId: string | null | undefined, env: IceEnv, nowMs = Date.now()): Response {
  if (!userId) return new Response("Unauthorized", { status: 401, headers: { "cache-control": "no-store" } });
  return new Response(JSON.stringify(iceConfigFor(env, userId, nowMs)), {
    headers: { "content-type": "application/json", "cache-control": "private, no-store" },
  });
}

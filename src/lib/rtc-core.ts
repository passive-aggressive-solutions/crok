/**
 * Group-call token rules. Pure: no database, no LiveKit SDK, so node --test can import it.
 *
 * A token is minted only for a signed-in member of a group thread on their own shop.
 * Owner and admin are per-shop. Another shop's owner or admin is refused, even if a
 * membership row exists. Only the platform developer skips the shop check, and they
 * still have to be a member of the thread. One-to-one calls never come through here.
 */
import { bypassesShopFilter } from "./job-guard-core.ts";

export const RTC_TTL_SECONDS = 600;
export const GROUP_PUBLISHER_CAP = 50;
/** People in one group thread, including the person who opened it. */
export const GROUP_MEMBER_CAP = 50;

/**
 * LiveKit has room.auto_create off, so CROK creates the room before a join token.
 * An empty room closes after 5 minutes. The cap matches the group thread.
 */
export const ROOM_EMPTY_TIMEOUT_SECONDS = 300;
export const ROOM_DEPARTURE_TIMEOUT_SECONDS = 20;
export const ROOM_MAX_PARTICIPANTS = GROUP_MEMBER_CAP;

/** Later recording phase. Egress writes files here. Not a cloud bucket. */
export const RECORDING_ROOT = "/srv/recordings";

export function roomCreateOptions(name: string) {
  return {
    name,
    emptyTimeout: ROOM_EMPTY_TIMEOUT_SECONDS,
    departureTimeout: ROOM_DEPARTURE_TIMEOUT_SECONDS,
    maxParticipants: ROOM_MAX_PARTICIPANTS,
  };
}

export const RTC_OFF = "group_calls_off";
export const RTC_NOT_IN_THREAD = "Not in this thread.";
export const RTC_NOT_IN_SHOP = "That thread is not on this shop.";
export const RTC_NOT_GROUP = "Group calls are for group threads.";
export const RTC_NO_MEETING = "No meeting is open.";
export const RTC_NOT_HOST = "Only the host can do that.";

export type RtcEnv = {
  LIVEKIT_URL?: string;
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;
};

export type CallRole = "host" | "participant";
export type PublishSource = "camera" | "microphone" | "screen_share" | "screen_share_audio";

export type RtcCaller = {
  userId: string;
  shopId: string;
  platformDeveloper: boolean;
  isOwner: boolean;
  role: string;
};

export type RtcThread = {
  id: number;
  shopId: string;
  kind: string;
  createdBy: string;
  memberIds: readonly string[];
};

export type TokenOk = {
  ok: true;
  userId: string;
  role: CallRole;
  publish: boolean;
  room: string;
  shopId: string;
  threadId: number;
  ttlSeconds: number;
};

export type TokenNo = {
  ok: false;
  status: 401 | 403 | 404 | 503;
  error: string;
};

export type CallGrant = {
  roomJoin: true;
  room: string;
  canPublish: boolean;
  canSubscribe: true;
  canPublishData: true;
  canUpdateOwnMetadata: true;
  canPublishSources: PublishSource[];
  roomAdmin: boolean;
};

const SOURCES: PublishSource[] = ["camera", "microphone", "screen_share", "screen_share_audio"];
const NO_STORE = "private, no-store";

export function livekitConfigured(env: RtcEnv): boolean {
  return Boolean(env.LIVEKIT_URL?.trim() && env.LIVEKIT_API_KEY?.trim() && env.LIVEKIT_API_SECRET?.trim());
}

/** Group calls show up only when the server is configured and answering. */
export function groupCallsAvailable(env: RtcEnv, reachable: boolean): boolean {
  return livekitConfigured(env) && reachable;
}

/** Migration 0079 not applied yet: the chat page still loads; group calls stay empty. */
export function missingGroupCallTables(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code: unknown }).code) : "";
  const msg = err instanceof Error ? err.message : String(err);
  return code === "42P01" || (/does not exist/i.test(msg) && /chat_calls/.test(msg));
}

/** HTTP(S) origin. ws(s) becomes http(s). Userinfo is dropped. */
export function livekitHttpBase(url: string | undefined): string | null {
  const raw = (url ?? "").trim();
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol === "ws:") parsed.protocol = "http:";
  else if (parsed.protocol === "wss:") parsed.protocol = "https:";
  else if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  parsed.username = "";
  parsed.password = "";
  parsed.pathname = "";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

export function livekitHostLabel(url: string | undefined): string {
  const base = livekitHttpBase(url);
  if (!base) return "";
  try {
    return new URL(base).host;
  } catch {
    return "";
  }
}

/** Browser signaling URL, unchanged, with no userinfo. */
export function livekitClientUrl(env: RtcEnv): string | null {
  const raw = env.LIVEKIT_URL?.trim() ?? "";
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:" && parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * RoomServiceClient host. `wss://rtc.crok.us.com` becomes `https://rtc.crok.us.com`.
 * That is the same process as LAN `http://192.0.2.78:7880` on the media container.
 */
export function livekitApiBase(env: RtcEnv): string | null {
  return livekitHttpBase(env.LIVEKIT_URL);
}

/** Room name is the shop plus the thread id. Secrets never appear in it. */
export function roomNameFor(shopId: string, threadId: number): string {
  const shop = shopId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "shop";
  return `shop-${shop}-c${Math.floor(threadId)}`;
}

export function httpStatusMeansReachable(status: number): boolean {
  return status > 0 && status < 500;
}

export type LiveKitProbe = {
  reachable: boolean;
  /** Safe to show. Never includes a key or secret. */
  detail: string;
};

/**
 * GET the HTTP form of LIVEKIT_URL. An answer below 500 counts as up (LiveKit's
 * own "/" is 200 OK). Connection failure and 5xx count as down. Unset URL is
 * "not set up", which hides group calls.
 */
export async function probeLiveKit(env: RtcEnv, fetchImpl: typeof fetch, timeoutMs = 2000): Promise<LiveKitProbe> {
  const secret = env.LIVEKIT_API_SECRET?.trim() ?? "";
  const key = env.LIVEKIT_API_KEY?.trim() ?? "";
  const scrub = (detail: string) => {
    let out = detail;
    if (secret) out = out.split(secret).join("");
    if (key) out = out.split(key).join("");
    return out.trim() || "not reachable";
  };
  if (!env.LIVEKIT_URL?.trim()) return { reachable: false, detail: "not set up" };
  const base = livekitHttpBase(env.LIVEKIT_URL);
  const host = livekitHostLabel(env.LIVEKIT_URL);
  if (!base) return { reachable: false, detail: scrub("address is not a URL") };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${base}/`, { signal: ac.signal, cache: "no-store" });
    if (!httpStatusMeansReachable(res.status)) {
      return { reachable: false, detail: scrub(host ? `not reachable · ${host}` : "not reachable") };
    }
    const creds = livekitConfigured(env) ? "reachable" : "reachable, credentials missing";
    return { reachable: true, detail: scrub(host ? `${creds} · ${host}` : creds) };
  } catch {
    return { reachable: false, detail: scrub(host ? `not reachable · ${host}` : "not reachable") };
  } finally {
    clearTimeout(timer);
  }
}

function sameShop(caller: RtcCaller, thread: RtcThread): boolean {
  return caller.shopId !== "" && caller.shopId === thread.shopId;
}

function skipsShop(caller: RtcCaller): boolean {
  return bypassesShopFilter({ platformDeveloper: caller.platformDeveloper, isOwner: caller.isOwner, role: caller.role });
}

/** Host when they started it, when they are opening it, or when they are an owner or admin of this shop. */
export function isCallHost(caller: RtcCaller, thread: RtcThread, openStartedBy: string | null): boolean {
  if (skipsShop(caller)) return true;
  if (!openStartedBy || openStartedBy === caller.userId) return true;
  if (!sameShop(caller, thread)) return false;
  const role = caller.role.trim().toLowerCase();
  return caller.isOwner || role === "owner" || role === "admin";
}

export function authorizeGroupToken(input: {
  userId: string | null | undefined;
  env: RtcEnv;
  reachable: boolean;
  caller: RtcCaller | null;
  thread: RtcThread | null;
  openStartedBy: string | null;
  /** Publishers already in the open meeting, not counting this caller. */
  openPublishers: number;
  /** Token minting requires a configured, reachable server. Leaving a meeting does not. */
  requireLiveKit?: boolean;
}): TokenOk | TokenNo {
  if (!input.userId) return { ok: false, status: 401, error: "unauthorized" };
  if (input.requireLiveKit !== false && !groupCallsAvailable(input.env, input.reachable)) {
    return { ok: false, status: 503, error: RTC_OFF };
  }
  const caller = input.caller;
  const thread = input.thread;
  if (!caller || caller.userId !== input.userId) return { ok: false, status: 401, error: "unauthorized" };
  if (!thread) return { ok: false, status: 404, error: "not_found" };
  if (!sameShop(caller, thread) && !skipsShop(caller)) return { ok: false, status: 403, error: RTC_NOT_IN_SHOP };
  if (!thread.memberIds.includes(caller.userId)) return { ok: false, status: 403, error: RTC_NOT_IN_THREAD };
  if (thread.kind !== "group") return { ok: false, status: 403, error: RTC_NOT_GROUP };
  const role: CallRole = isCallHost(caller, thread, input.openStartedBy) ? "host" : "participant";
  const publish = role === "host" || input.openPublishers < GROUP_PUBLISHER_CAP;
  return {
    ok: true,
    userId: caller.userId,
    role,
    publish,
    room: roomNameFor(thread.shopId, thread.id),
    shopId: thread.shopId,
    threadId: thread.id,
    ttlSeconds: RTC_TTL_SECONDS,
  };
}

export function authorizeHost(input: {
  userId: string | null | undefined;
  env: RtcEnv;
  reachable: boolean;
  caller: RtcCaller | null;
  thread: RtcThread | null;
  openStartedBy: string | null;
  requireLiveKit?: boolean;
}): TokenNo | { ok: true; room: string; shopId: string; threadId: number } {
  if (!input.openStartedBy) {
    if (!input.userId) return { ok: false, status: 401, error: "unauthorized" };
    if (input.requireLiveKit !== false && !groupCallsAvailable(input.env, input.reachable)) {
      return { ok: false, status: 503, error: RTC_OFF };
    }
    return { ok: false, status: 404, error: RTC_NO_MEETING };
  }
  const decision = authorizeGroupToken({ ...input, openPublishers: 0 });
  if (!decision.ok) return decision;
  if (decision.role !== "host") return { ok: false, status: 403, error: RTC_NOT_HOST };
  return { ok: true, room: decision.room, shopId: decision.shopId, threadId: decision.threadId };
}

export function authorizeModerate(input: {
  userId: string | null | undefined;
  env: RtcEnv;
  reachable: boolean;
  caller: RtcCaller | null;
  thread: RtcThread | null;
  openStartedBy: string | null;
  targetUserId: string;
}): TokenNo | { ok: true; room: string; shopId: string; threadId: number } {
  const host = authorizeHost(input);
  if (!host.ok) return host;
  if (!input.targetUserId || input.targetUserId === input.userId) return { ok: false, status: 403, error: RTC_NOT_HOST };
  if (!input.thread?.memberIds.includes(input.targetUserId)) return { ok: false, status: 403, error: RTC_NOT_IN_THREAD };
  return host;
}

export function grantsFor(decision: TokenOk): CallGrant {
  return {
    roomJoin: true,
    room: decision.room,
    canPublish: decision.publish,
    canSubscribe: true,
    canPublishData: true,
    canUpdateOwnMetadata: true,
    canPublishSources: decision.publish ? [...SOURCES] : [],
    roomAdmin: decision.role === "host",
  };
}

export function storedRole(decision: TokenOk): "host" | "participant" | "listener" {
  if (decision.role === "host") return "host";
  return decision.publish ? "participant" : "listener";
}

/** JSON for the token route. Refuses to send a body that contains the API secret. */
export function tokenHttpResponse(
  decision: TokenNo | { ok: true; body: Record<string, unknown> },
  secret: string,
): Response {
  if (!decision.ok) {
    return Response.json(
      { error: decision.error },
      { status: decision.status, headers: { "cache-control": NO_STORE } },
    );
  }
  const json = JSON.stringify(decision.body);
  if (secret && json.includes(secret)) {
    return Response.json({ error: RTC_OFF }, { status: 503, headers: { "cache-control": NO_STORE } });
  }
  return new Response(json, {
    status: 200,
    headers: { "content-type": "application/json", "cache-control": NO_STORE },
  });
}

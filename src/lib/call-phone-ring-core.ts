/**
 * Phone ring for chat calls. Pure rules: who gets a push, when a ring
 * becomes a missed call, and what the phone is allowed to see.
 * The alert is the caller name and voice, video, or group. Nothing else.
 */

export const CALL_RING_TIMEOUT_MS = 45_000;
export const CALL_PUSH_WINDOW_MS = 60_000;
export const CALL_PUSH_MAX = 24;
export const TEST_RING_GAP_MS = 15_000;

export type CallMediaKind = "audio" | "video" | "group";
export type RingState = "ringing" | "answered" | "declined" | "missed" | "cancelled";
export type RingEvent = "answer" | "decline" | "cancel" | "timeout";

export type PushDeviceRow = {
  userId: string;
  endpoint: string;
  p256dh: string;
  authKey: string;
  phoneRing: boolean;
};

export type CallPushPayload = {
  kind: "call" | "close" | "test";
  title: string;
  tag: string;
  conversationId?: number;
  ringId?: number;
  media?: CallMediaKind;
  missed?: boolean;
};

const PUSH_TITLE_MAX = 120;

export function callerLabel(name: string | null | undefined): string {
  const trimmed = String(name ?? "").trim();
  if (!trimmed || trimmed.includes("@") || trimmed.length > 80) return "Someone";
  return trimmed;
}

export function offerTitle(callerName: string, media: CallMediaKind): string {
  const who = callerLabel(callerName);
  if (media === "group") return `${who} started a group call`;
  return `${who} is calling · ${media === "video" ? "video" : "voice"}`;
}

export function missedTitle(callerName: string): string {
  return `Missed call from ${callerLabel(callerName)}`;
}

/** System line stored on the thread. The clock is added when the desk draws it. */
export function missedCallLine(callerName: string, media: "audio" | "video"): string {
  const who = callerLabel(callerName);
  return media === "video" ? `Missed video call from ${who}` : `Missed voice call from ${who}`;
}

export function callTag(ringId: number): string {
  const id = Number.isInteger(ringId) && ringId > 0 ? String(ringId) : "0";
  return `crok-call-${id}`.slice(0, 32);
}

export function callOpenPath(conversationId: number, accept: boolean): string {
  if (!Number.isInteger(conversationId) || conversationId <= 0) return "/chat";
  const q = new URLSearchParams({ call: String(conversationId) });
  if (accept) q.set("accept", "1");
  return `/chat?${q.toString()}`;
}

export function parseCallSearch(raw: Record<string, unknown>): { call?: number; accept?: 1 } {
  const n = typeof raw.call === "number" ? raw.call : typeof raw.call === "string" ? Number(raw.call) : NaN;
  const call = Number.isInteger(n) && n > 0 ? n : undefined;
  if (!call) return {};
  const accept = raw.accept === 1 || raw.accept === "1" || raw.accept === true;
  return accept ? { call, accept: 1 } : { call };
}

export function signalKind(
  payload: string,
):
  | { t: "offer"; media: "audio" | "video" }
  | { t: "answer" }
  | { t: "hangup" }
  | { t: "group-call" }
  | { t: "group-end" }
  | null {
  try {
    const v = JSON.parse(payload) as { t?: unknown; media?: unknown };
    if (!v || typeof v !== "object") return null;
    if (v.t === "offer") return { t: "offer", media: v.media === "video" ? "video" : "audio" };
    if (v.t === "answer" || v.t === "hangup" || v.t === "group-call" || v.t === "group-end") return { t: v.t };
    return null;
  } catch {
    return null;
  }
}

export function validPushEndpoint(endpoint: string): boolean {
  if (!endpoint.startsWith("https://") || endpoint.length > 2000) return false;
  try {
    return new URL(endpoint).protocol === "https:";
  } catch {
    return false;
  }
}

export function validPushKey(value: string): boolean {
  return /^[A-Za-z0-9_-]{8,200}$/.test(value);
}

/** Devices that should ring. Another person's row, a paused phone, and a bad endpoint stay out. */
export function devicesToRing(devices: readonly PushDeviceRow[], calleeId: string): PushDeviceRow[] {
  const id = calleeId.trim();
  if (!id) return [];
  const seen = new Set<string>();
  const out: PushDeviceRow[] = [];
  for (const device of devices) {
    if (device.userId !== id || device.phoneRing !== true) continue;
    if (!validPushEndpoint(device.endpoint) || !validPushKey(device.p256dh) || !validPushKey(device.authKey)) continue;
    if (seen.has(device.endpoint)) continue;
    seen.add(device.endpoint);
    out.push(device);
  }
  return out;
}

export function subscriptionOwnedBy(rowUserId: string, actorId: string): boolean {
  const actor = actorId.trim();
  return actor.length > 0 && rowUserId === actor;
}

export function pushRateAllows(recentCount: number, adding = 1, max = CALL_PUSH_MAX): boolean {
  if (!Number.isFinite(recentCount) || recentCount < 0) return false;
  if (!Number.isInteger(adding) || adding < 1) return false;
  return recentCount + adding <= max;
}

export function ringTimedOut(startedAtMs: number, nowMs: number, timeoutMs = CALL_RING_TIMEOUT_MS): boolean {
  if (!Number.isFinite(startedAtMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - startedAtMs >= timeoutMs;
}

export function nextRingState(state: RingState, event: RingEvent): RingState {
  if (state !== "ringing") return state;
  if (event === "answer") return "answered";
  if (event === "decline") return "declined";
  if (event === "cancel") return "cancelled";
  return "missed";
}

export function testRingAllowed(lastAtMs: number | null, nowMs: number, gapMs = TEST_RING_GAP_MS): boolean {
  if (lastAtMs == null) return true;
  if (!Number.isFinite(lastAtMs) || !Number.isFinite(nowMs)) return false;
  return nowMs - lastAtMs >= gapMs;
}

export function readVapid(env: Record<string, string | undefined>): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = String(env.CROK_VAPID_PUBLIC_KEY ?? "").trim();
  const privateKey = String(env.CROK_VAPID_PRIVATE_KEY ?? "").trim();
  if (!publicKey || !privateKey) return null;
  const subject = String(env.CROK_VAPID_SUBJECT ?? "").trim() || "mailto:crok@localhost";
  if (!subject.startsWith("mailto:") && !subject.startsWith("https://")) return null;
  return { publicKey, privateKey, subject };
}

/** The only fields that may leave the server in a push body. */
export function publicCallPush(payload: CallPushPayload): CallPushPayload {
  const out: CallPushPayload = {
    kind: payload.kind,
    title: payload.title.slice(0, PUSH_TITLE_MAX),
    tag: payload.tag.slice(0, 32),
  };
  if (payload.conversationId && payload.conversationId > 0) out.conversationId = payload.conversationId;
  if (payload.ringId && payload.ringId > 0) out.ringId = payload.ringId;
  if (payload.media) out.media = payload.media;
  if (payload.missed) out.missed = true;
  return out;
}

export function offerPush(input: {
  callerName: string;
  media: CallMediaKind;
  conversationId: number;
  ringId: number;
}): CallPushPayload {
  return publicCallPush({
    kind: "call",
    title: offerTitle(input.callerName, input.media),
    tag: callTag(input.ringId),
    conversationId: input.conversationId,
    ringId: input.ringId,
    media: input.media,
  });
}

export function closePush(input: {
  callerName: string;
  media: CallMediaKind;
  conversationId: number;
  ringId: number;
  missed: boolean;
}): CallPushPayload {
  return publicCallPush({
    kind: "close",
    title: input.missed ? missedTitle(input.callerName) : offerTitle(input.callerName, input.media),
    tag: callTag(input.ringId),
    conversationId: input.conversationId,
    ringId: input.ringId,
    media: input.media,
    missed: input.missed,
  });
}

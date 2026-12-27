/**
 * Group-call token, meeting rows, and host actions.
 * Shop scope matches job-guard: platform developer only may cross shops.
 * The API secret is read from the environment and never returned.
 */
import { RoomServiceClient, TrackSource } from "livekit-server-sdk";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { assertModuleEdit } from "@/lib/module-grant-core";
import { getSql, type Sql } from "@/lib/db";
import {
  authorizeGroupToken,
  authorizeHost,
  authorizeModerate,
  groupCallsAvailable,
  missingGroupCallTables,
  livekitApiBase,
  livekitClientUrl,
  probeLiveKit,
  roomCreateOptions,
  roomNameFor,
  RTC_OFF,
  RTC_TTL_SECONDS,
  storedRole,
  tokenHttpResponse,
  type RtcCaller,
  type RtcEnv,
  type RtcThread,
  type TokenNo,
} from "@/lib/rtc-core";
import { signGroupToken } from "@/lib/rtc-sign";

export type GroupCallGate = {
  available: boolean;
  reachable: boolean;
  detail: string;
};

export type OpenGroupCall = {
  threadId: number;
  startedBy: string;
  count: number;
};

const GATE_MS = 15_000;
let gateCache: { at: number; value: GroupCallGate } | null = null;

export function rtcEnv(env: NodeJS.ProcessEnv = process.env): RtcEnv {
  return {
    LIVEKIT_URL: env.LIVEKIT_URL,
    LIVEKIT_API_KEY: env.LIVEKIT_API_KEY,
    LIVEKIT_API_SECRET: env.LIVEKIT_API_SECRET,
  };
}

export function clearGroupCallGateCache() {
  gateCache = null;
}

export async function readGroupCallGate(env: RtcEnv = rtcEnv(), fetchImpl: typeof fetch = fetch): Promise<GroupCallGate> {
  const now = Date.now();
  if (gateCache && now - gateCache.at < GATE_MS) return gateCache.value;
  const probe = await probeLiveKit(env, fetchImpl);
  const value: GroupCallGate = {
    available: groupCallsAvailable(env, probe.reachable),
    reachable: probe.reachable,
    detail: probe.detail,
  };
  gateCache = { at: now, value };
  return value;
}

type Loaded = {
  caller: RtcCaller;
  thread: RtcThread | null;
  openStartedBy: string | null;
  openCallId: number | null;
  openPublishers: number;
};

async function loadContext(sql: Sql, userId: string, threadId: number): Promise<Loaded> {
  const [shopId, me] = await Promise.all([shopIdFor(userId), shopAccessFor(userId)]);
  const caller: RtcCaller = {
    userId,
    shopId,
    platformDeveloper: me.platformDeveloper === true,
    isOwner: me.isOwner === true,
    role: me.role ?? "",
  };
  const rows = await sql.query<{ id: number; shop_id: string; kind: string; created_by: string }>(
    `select id, shop_id, kind, created_by from chat_conversations where id = $1`,
    [threadId],
  );
  const row = rows[0];
  if (!row) {
    return { caller, thread: null, openStartedBy: null, openCallId: null, openPublishers: 0 };
  }
  const members = await sql.query<{ user_id: string }>(
    `select user_id from chat_members where conversation_id = $1`,
    [threadId],
  );
  const thread: RtcThread = {
    id: Number(row.id),
    shopId: row.shop_id,
    kind: row.kind,
    createdBy: row.created_by,
    memberIds: members.map((m) => m.user_id),
  };
  const open = await sql.query<{ id: number; started_by: string }>(
    `select id, started_by from chat_calls
     where shop_id = $1 and thread_id = $2 and ended_at is null
     order by id desc limit 1`,
    [thread.shopId, thread.id],
  );
  const call = open[0];
  if (!call) return { caller, thread, openStartedBy: null, openCallId: null, openPublishers: 0 };
  const counts = await sql.query<{ n: number }>(
    `select count(*)::int as n from chat_call_participants
     where call_id = $1 and shop_id = $2 and left_at is null and role <> 'listener' and user_id <> $3`,
    [Number(call.id), thread.shopId, userId],
  );
  return {
    caller,
    thread,
    openStartedBy: call.started_by,
    openCallId: Number(call.id),
    openPublishers: Number(counts[0]?.n ?? 0),
  };
}

async function displayName(sql: Sql, userId: string): Promise<string> {
  const rows = await sql.query<{ name: string | null; email: string | null; emp_name: string | null }>(
    `select u.name, u.email, e.name as emp_name
     from "user" u
     left join employees e on lower(e.email) = lower(u.email)
     where u.id = $1
     limit 1`,
    [userId],
  );
  const r = rows[0];
  const named = (r?.emp_name || r?.name || "").trim();
  if (named) return named.slice(0, 80);
  const local = (r?.email || "").split("@")[0];
  return (local || "Teammate").slice(0, 80);
}

function roomApi(env: RtcEnv): RoomServiceClient {
  const host = livekitApiBase(env);
  if (!host) throw new Error(RTC_OFF);
  return new RoomServiceClient(host, env.LIVEKIT_API_KEY?.trim(), env.LIVEKIT_API_SECRET?.trim());
}

/**
 * room.auto_create is off. Create the room, or use it when it is already there,
 * before any join token is signed.
 */
async function ensureRoom(env: RtcEnv, room: string) {
  const api = roomApi(env);
  const opts = roomCreateOptions(room);
  try {
    await api.createRoom(opts);
    return;
  } catch {
    /* already exists, or create raced another join */
  }
  const found = await api.listRooms([room]);
  if (!found.some((r) => r.name === room)) throw new Error(RTC_OFF);
}

async function ensureCall(
  sql: Sql,
  thread: RtcThread,
  userId: string,
  room: string,
): Promise<{ callId: number; created: boolean; startedBy: string }> {
  const inserted = await sql.query<{ id: number; started_by: string }>(
    `insert into chat_calls (shop_id, thread_id, room, kind, started_by)
     values ($1, $2, $3, 'group', $4)
     on conflict (shop_id, thread_id) where ended_at is null
     do nothing
     returning id, started_by`,
    [thread.shopId, thread.id, room, userId],
  );
  if (inserted[0]) return { callId: Number(inserted[0].id), created: true, startedBy: inserted[0].started_by };
  const existing = await sql.query<{ id: number; started_by: string }>(
    `select id, started_by from chat_calls
     where shop_id = $1 and thread_id = $2 and ended_at is null
     order by id desc limit 1`,
    [thread.shopId, thread.id],
  );
  const row = existing[0];
  if (!row) throw new Error(RTC_OFF);
  return { callId: Number(row.id), created: false, startedBy: row.started_by };
}

async function recordParticipant(
  sql: Sql,
  callId: number,
  shopId: string,
  userId: string,
  role: "host" | "participant" | "listener",
) {
  await sql.query(
    `insert into chat_call_participants (call_id, shop_id, user_id, role)
     values ($1, $2, $3, $4)
     on conflict (call_id, user_id) where left_at is null
     do update set role = excluded.role`,
    [callId, shopId, userId, role],
  );
}

async function ring(sql: Sql, threadId: number, fromUser: string, payload: string): Promise<string[]> {
  const rows = await sql.query<{ user_id: string }>(
    `insert into chat_signals (conversation_id, from_user, to_user, payload)
     select $1, $2, user_id, $3
     from chat_members
     where conversation_id = $1 and user_id <> $2
     returning to_user as user_id`,
    [threadId, fromUser, payload],
  );
  return rows.map((row) => row.user_id);
}

function fail(decision: TokenNo, secret: string) {
  return tokenHttpResponse(decision, secret);
}

/** Signed-in caller, thread member, and shop all checked before a token exists. */
export async function issueGroupToken(userId: string, conversationId: number): Promise<Response> {
  assertModuleEdit(await shopAccessFor(userId), "chat", "Chat");
  const env = rtcEnv();
  const secret = env.LIVEKIT_API_SECRET?.trim() ?? "";
  const gate = await readGroupCallGate(env);
  const sql = await getSql();
  const loaded = await loadContext(sql, userId, conversationId);
  const decision = authorizeGroupToken({
    userId,
    env,
    reachable: gate.reachable,
    caller: loaded.caller,
    thread: loaded.thread,
    openStartedBy: loaded.openStartedBy,
    openPublishers: loaded.openPublishers,
  });
  if (!decision.ok) return fail(decision, secret);
  const thread = loaded.thread;
  if (!thread) return fail({ ok: false, status: 404, error: "not_found" }, secret);
  try {
    await ensureRoom(env, decision.room);
  } catch {
    clearGroupCallGateCache();
    return fail({ ok: false, status: 503, error: RTC_OFF }, secret);
  }
  const opened = await ensureCall(sql, thread, userId, decision.room);
  const final =
    opened.created || opened.startedBy === decision.userId
      ? decision
      : authorizeGroupToken({
          userId,
          env,
          reachable: gate.reachable,
          caller: loaded.caller,
          thread,
          openStartedBy: opened.startedBy,
          openPublishers: loaded.openPublishers,
        });
  if (!final.ok) return fail(final, secret);
  await recordParticipant(sql, opened.callId, thread.shopId, userId, storedRole(final));
  if (opened.created) {
    const payload = JSON.stringify({ t: "group-call" });
    const callees = await ring(sql, thread.id, userId, payload);
    void import("@/lib/call-phone-ring")
      .then((mod) => mod.onGroupSignal({ actorId: userId, conversationId: thread.id, payload, callees }))
      .catch(() => undefined);
  }
  const name = await displayName(sql, userId);
  let token = "";
  try {
    token = await signGroupToken(env, name, final);
  } catch {
    return fail({ ok: false, status: 503, error: RTC_OFF }, secret);
  }
  const url = livekitClientUrl(env);
  if (!url || !token) return fail({ ok: false, status: 503, error: RTC_OFF }, secret);
  return tokenHttpResponse(
    {
      ok: true,
      body: {
        token,
        url,
        room: final.room,
        role: final.role,
        publish: final.publish,
        expiresAt: Date.now() + RTC_TTL_SECONDS * 1000,
        callId: opened.callId,
        created: opened.created,
      },
    },
    secret,
  );
}

export async function openCallsFor(userId: string): Promise<OpenGroupCall[]> {
  const sql = await getSql();
  const [shopId, me] = await Promise.all([shopIdFor(userId), shopAccessFor(userId)]);
  const bypass = me.platformDeveloper === true;
  let rows: { threadId: number; startedBy: string; count: number }[];
  try {
    rows = await sql.query<{ threadId: number; startedBy: string; count: number }>(
      `select c.thread_id as "threadId", c.started_by as "startedBy",
              (select count(*)::int from chat_call_participants p
                where p.call_id = c.id and p.shop_id = c.shop_id and p.left_at is null) as "count"
       from chat_calls c
       join chat_members m on m.conversation_id = c.thread_id and m.user_id = $1
       where c.ended_at is null
         and c.kind = 'group'
         and ($2::boolean or c.shop_id = $3)`,
      [userId, bypass, shopId],
    );
  } catch (err) {
    if (missingGroupCallTables(err)) return [];
    throw err;
  }
  return rows.map((r) => ({
    threadId: Number(r.threadId),
    startedBy: r.startedBy,
    count: Number(r.count),
  }));
}

async function requireMeeting(userId: string, conversationId: number) {
  const env = rtcEnv();
  const gate = await readGroupCallGate(env);
  const sql = await getSql();
  const loaded = await loadContext(sql, userId, conversationId);
  return { env, sql, gate, loaded };
}

export async function leaveGroupCallFor(userId: string, conversationId: number): Promise<{ ok: true }> {
  const { loaded, sql } = await requireMeeting(userId, conversationId);
  const decision = authorizeGroupToken({
    userId,
    env: rtcEnv(),
    reachable: true,
    caller: loaded.caller,
    thread: loaded.thread,
    openStartedBy: loaded.openStartedBy,
    openPublishers: 0,
    requireLiveKit: false,
  });
  if (!decision.ok || !loaded.openCallId || !loaded.thread) return { ok: true };
  await sql.query(
    `update chat_call_participants set left_at = now()
     where call_id = $1 and shop_id = $2 and user_id = $3 and left_at is null`,
    [loaded.openCallId, loaded.thread.shopId, userId],
  );
  const left = await sql.query<{ n: number }>(
    `select count(*)::int as n from chat_call_participants
     where call_id = $1 and shop_id = $2 and left_at is null`,
    [loaded.openCallId, loaded.thread.shopId],
  );
  if (!Number(left[0]?.n)) {
    await sql.query(
      `update chat_calls set ended_at = now() where id = $1 and shop_id = $2 and ended_at is null`,
      [loaded.openCallId, loaded.thread.shopId],
    );
  }
  return { ok: true };
}

export async function endGroupCallFor(userId: string, conversationId: number): Promise<{ ok: true }> {
  const { env, sql, gate, loaded } = await requireMeeting(userId, conversationId);
  const decision = authorizeHost({
    userId,
    env,
    reachable: gate.reachable,
    caller: loaded.caller,
    thread: loaded.thread,
    openStartedBy: loaded.openStartedBy,
    requireLiveKit: false,
  });
  if (!decision.ok) throw new Error(decision.error);
  if (!loaded.openCallId || !loaded.thread) throw new Error("No meeting is open.");
  await sql.query(
    `update chat_call_participants set left_at = now()
     where call_id = $1 and shop_id = $2 and left_at is null`,
    [loaded.openCallId, loaded.thread.shopId],
  );
  await sql.query(
    `update chat_calls set ended_at = now() where id = $1 and shop_id = $2 and ended_at is null`,
    [loaded.openCallId, loaded.thread.shopId],
  );
  const endPayload = JSON.stringify({ t: "group-end" });
  const endCallees = await ring(sql, loaded.thread.id, userId, endPayload);
  void import("@/lib/call-phone-ring")
    .then((mod) => mod.onGroupSignal({ actorId: userId, conversationId: loaded.thread!.id, payload: endPayload, callees: endCallees }))
    .catch(() => undefined);
  try {
    await roomApi(env).deleteRoom(decision.room);
  } catch {
    /* the row is already closed */
  }
  return { ok: true };
}

async function hostAction(userId: string, conversationId: number, targetUserId: string) {
  const { env, sql, gate, loaded } = await requireMeeting(userId, conversationId);
  const decision = authorizeModerate({
    userId,
    env,
    reachable: gate.reachable,
    caller: loaded.caller,
    thread: loaded.thread,
    openStartedBy: loaded.openStartedBy,
    targetUserId,
  });
  if (!decision.ok) throw new Error(decision.error);
  return { env, sql, decision, loaded };
}

export async function muteGroupMemberFor(userId: string, conversationId: number, targetUserId: string): Promise<{ ok: true }> {
  const { env, decision } = await hostAction(userId, conversationId, targetUserId);
  const api = roomApi(env);
  const people = await api.listParticipants(decision.room);
  const person = people.find((p) => p.identity === targetUserId);
  if (!person) throw new Error("That person is not in the meeting.");
  const mics = person.tracks.filter((t) => t.source === TrackSource.MICROPHONE);
  for (const track of mics) {
    await api.mutePublishedTrack(decision.room, targetUserId, track.sid, true);
  }
  return { ok: true };
}

export async function removeGroupMemberFor(userId: string, conversationId: number, targetUserId: string): Promise<{ ok: true }> {
  const { env, sql, decision, loaded } = await hostAction(userId, conversationId, targetUserId);
  if (!loaded.openCallId || !loaded.thread) throw new Error("No meeting is open.");
  try {
    await roomApi(env).removeParticipant(decision.room, targetUserId);
  } catch {
    /* already gone */
  }
  await sql.query(
    `update chat_call_participants set left_at = now()
     where call_id = $1 and shop_id = $2 and user_id = $3 and left_at is null`,
    [loaded.openCallId, loaded.thread.shopId, targetUserId],
  );
  return { ok: true };
}

/** Room name helper re-export for callers that should not invent their own. */
export { roomNameFor };

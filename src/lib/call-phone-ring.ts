import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import {
  CALL_RING_TIMEOUT_MS,
  closePush,
  devicesToRing,
  missedCallLine,
  offerPush,
  pushRateAllows,
  readVapid,
  signalKind,
  testRingAllowed,
  validPushEndpoint,
  validPushKey,
  callerLabel,
  type CallMediaKind,
  type CallPushPayload,
  type PushDeviceRow,
  type RingEvent,
} from "@/lib/call-phone-ring-core";
import { dbSource, getSql, withTransaction, type Sql } from "@/lib/db";
import { chatDataMiddleware } from "@/lib/module-access";

type Q = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

const lastTestAt = new Map<string, number>();

export type CallPhoneStatus = {
  configured: boolean;
  publicKey: string;
  phoneRing: boolean;
  deviceCount: number;
};

function vapidFromProcess() {
  return readVapid({
    CROK_VAPID_PUBLIC_KEY: process.env.CROK_VAPID_PUBLIC_KEY,
    CROK_VAPID_PRIVATE_KEY: process.env.CROK_VAPID_PRIVATE_KEY,
    CROK_VAPID_SUBJECT: process.env.CROK_VAPID_SUBJECT,
  });
}

async function withUser<T>(userId: string, fn: (q: Q) => Promise<T>): Promise<T> {
  const user = userId.trim();
  return withTransaction(async (tx: Sql) => {
    const local = dbSource === "postgres";
    await tx.query(`select set_config('crok.user_id', $1, $2)`, [user, local]);
    try {
      return await fn((text, params) => tx.query(text, params));
    } finally {
      if (!local) await tx.query(`select set_config('crok.user_id', '', false)`);
    }
  });
}

async function personName(userId: string): Promise<string> {
  try {
    const sql = await getSql();
    const rows = await sql.query<{ name: string | null }>(`select name from "user" where id = $1`, [userId]);
    return callerLabel(rows[0]?.name);
  } catch {
    return "Someone";
  }
}

function asDevice(row: { user_id: string; endpoint: string; p256dh: string; auth_key: string; phone_ring: boolean }): PushDeviceRow {
  return {
    userId: row.user_id,
    endpoint: row.endpoint,
    p256dh: row.p256dh,
    authKey: row.auth_key,
    phoneRing: row.phone_ring === true,
  };
}

async function devicesFor(userId: string): Promise<PushDeviceRow[]> {
  return withUser(userId, async (q) => {
    const rows = await q<{ user_id: string; endpoint: string; p256dh: string; auth_key: string; phone_ring: boolean }>(
      `select user_id, endpoint, p256dh, auth_key, phone_ring from call_push_devices where user_id = $1`,
      [userId],
    );
    return devicesToRing(rows.map(asDevice), userId);
  });
}

async function pushTo(userId: string, payload: CallPushPayload, urgency: "high" | "normal") {
  const devices = await devicesFor(userId);
  const { deliverPush } = await import("@/lib/call-push-send");
  const { gone } = await deliverPush(process.env, devices, payload, urgency);
  if (!gone.length) return;
  await withUser(userId, (q) => q(`delete from call_push_devices where user_id = $1 and endpoint = any($2::text[])`, [userId, gone]));
}

async function readStatus(userId: string): Promise<CallPhoneStatus> {
  const vapid = vapidFromProcess();
  const empty: CallPhoneStatus = {
    configured: Boolean(vapid),
    publicKey: vapid?.publicKey ?? "",
    phoneRing: false,
    deviceCount: 0,
  };
  try {
    return await withUser(userId, async (q) => {
      const prefs = await q<{ phone_ring: boolean }>(`select phone_ring from chat_prefs where user_id = $1`, [userId]);
      const counts = await q<{ n: number }>(
        `select count(*)::int as n from call_push_devices where user_id = $1 and phone_ring = true`,
        [userId],
      );
      return {
        configured: Boolean(vapid),
        publicKey: vapid?.publicKey ?? "",
        phoneRing: prefs[0]?.phone_ring === true,
        deviceCount: Number(counts[0]?.n ?? 0),
      };
    });
  } catch {
    return empty;
  }
}

async function memberIds(conversationId: number): Promise<string[]> {
  const sql = await getSql();
  const rows = await sql.query<{ user_id: string }>(`select user_id from chat_members where conversation_id = $1`, [conversationId]);
  return rows.map((row) => row.user_id);
}

export async function fanoutCall(input: {
  callerId: string;
  conversationId: number;
  callees: string[];
  media: CallMediaKind;
}): Promise<void> {
  const wanted = [...new Set(input.callees.map((id) => id.trim()).filter((id) => id && id !== input.callerId))];
  if (!wanted.length) return;
  const members = await memberIds(input.conversationId);
  if (!members.includes(input.callerId)) return;
  const allowed = wanted.filter((id) => members.includes(id));
  if (!allowed.length) return;
  const placed = await withUser(input.callerId, async (q) => {
    const recentRows = await q<{ n: number }>(
      `select count(*)::int as n from call_phone_rings
       where caller_id = $1 and started_at > now() - interval '60 seconds'`,
      [input.callerId],
    );
    const recent = Number(recentRows[0]?.n ?? 0);
    if (!pushRateAllows(recent, allowed.length)) return [];
    const out: { id: number; calleeId: string }[] = [];
    for (const calleeId of allowed) {
      const rows = await q<{ id: number }>(
        `insert into call_phone_rings (conversation_id, caller_id, callee_id, media)
         values ($1, $2, $3, $4) returning id`,
        [input.conversationId, input.callerId, calleeId, input.media],
      );
      if (rows[0]) out.push({ id: Number(rows[0].id), calleeId });
    }
    return out;
  });
  if (!placed.length) return;
  const name = await personName(input.callerId);
  for (const ring of placed) {
    await pushTo(
      ring.calleeId,
      offerPush({ callerName: name, media: input.media, conversationId: input.conversationId, ringId: ring.id }),
      "high",
    );
  }
}

async function settleRings(input: { actorId: string; conversationId: number | null; event: RingEvent }): Promise<void> {
  const state = input.event === "answer" ? "answered" : input.event === "decline" ? "declined" : input.event === "cancel" ? "cancelled" : "missed";
  const rows = await withUser(input.actorId, async (q) => {
    const params: unknown[] = [input.actorId, state, Math.round(CALL_RING_TIMEOUT_MS / 1000)];
    let conv = "";
    if (input.conversationId != null) {
      params.push(input.conversationId);
      conv = `and conversation_id = $${params.length}`;
    }
    const who = input.event === "answer" || input.event === "decline" ? "callee_id = $1" : "(caller_id = $1 or callee_id = $1)";
    const age = input.event === "timeout" ? "and started_at <= now() - ($3::int * interval '1 second')" : "";
    return q<{ id: number; conversation_id: number; caller_id: string; callee_id: string; media: string }>(
      `update call_phone_rings
         set state = $2, ended_at = now()
       where state = 'ringing' and ${who} ${age} ${conv}
       returning id, conversation_id, caller_id, callee_id, media`,
      params,
    );
  });
  for (const row of rows) {
    const media: CallMediaKind = row.media === "video" || row.media === "group" ? row.media : "audio";
    const missed = state === "missed";
    const callerName = await personName(row.caller_id);
    if (missed && (media === "audio" || media === "video")) {
      const line = missedCallLine(callerName, media);
      const sql = await getSql();
      await sql.query(
        `insert into chat_messages (conversation_id, user_id, kind, body)
         select $1, $2, 'missed', $3
         where not exists (
           select 1 from chat_messages
           where conversation_id = $1 and kind = 'missed' and body = $3
             and created_at > now() - interval '2 minutes'
         )`,
        [row.conversation_id, row.caller_id, line],
      );
      await sql.query(`update chat_conversations set updated_at = now() where id = $1`, [row.conversation_id]);
    }
    await pushTo(
      row.callee_id,
      closePush({
        callerName,
        media,
        conversationId: Number(row.conversation_id),
        ringId: Number(row.id),
        missed,
      }),
      "normal",
    );
  }
}

export async function onDirectSignal(input: {
  actorId: string;
  conversationId: number;
  toUser: string;
  payload: string;
}): Promise<void> {
  const kind = signalKind(input.payload);
  if (!kind) return;
  if (kind.t === "offer") {
    await fanoutCall({
      callerId: input.actorId,
      conversationId: input.conversationId,
      callees: [input.toUser],
      media: kind.media,
    });
    return;
  }
  if (kind.t === "answer") {
    await settleRings({ actorId: input.actorId, conversationId: input.conversationId, event: "answer" });
    return;
  }
  if (kind.t === "hangup" || kind.t === "group-end") {
    await settleRings({ actorId: input.actorId, conversationId: input.conversationId, event: "cancel" });
  }
}

export async function onGroupSignal(input: {
  actorId: string;
  conversationId: number;
  payload: string;
  callees: string[];
}): Promise<void> {
  const kind = signalKind(input.payload);
  if (!kind) return;
  if (kind.t === "group-call") {
    await fanoutCall({
      callerId: input.actorId,
      conversationId: input.conversationId,
      callees: input.callees,
      media: "group",
    });
    return;
  }
  if (kind.t === "group-end") {
    await settleRings({ actorId: input.actorId, conversationId: input.conversationId, event: "cancel" });
  }
}

export async function expireDueRings(userId: string): Promise<void> {
  await settleRings({ actorId: userId, conversationId: null, event: "timeout" });
}

export async function declineRingFor(userId: string, ringId: number): Promise<boolean> {
  const rows = await withUser(userId, (q) =>
    q<{ id: number; conversation_id: number; caller_id: string }>(
      `update call_phone_rings
         set state = 'declined', ended_at = now()
       where id = $1 and callee_id = $2 and state = 'ringing'
       returning id, conversation_id, caller_id`,
      [ringId, userId],
    ),
  );
  const row = rows[0];
  if (!row) return false;
  const payload = JSON.stringify({ t: "hangup" });
  const sql = await getSql();
  const posted = await sql.query<{ id: number }>(
    `insert into chat_signals (conversation_id, from_user, to_user, payload) values ($1, $2, $3, $4) returning id`,
    [row.conversation_id, userId, row.caller_id, payload],
  );
  try {
    const { actorFor } = await import("@/lib/chat-channels");
    const { emitSignal } = await import("@/lib/chat-live");
    const { actor } = await actorFor(userId);
    emitSignal(actor, actor.shopId, {
      id: Number(posted[0]?.id ?? 0),
      conversationId: Number(row.conversation_id),
      fromUser: userId,
      toUser: row.caller_id,
      payload,
    });
  } catch {
    /* the signal row is enough for the next poll */
  }
  const name = await personName(row.caller_id);
  await pushTo(
    userId,
    closePush({
      callerName: name,
      media: "audio",
      conversationId: Number(row.conversation_id),
      ringId: Number(row.id),
      missed: false,
    }),
    "normal",
  );
  return true;
}

export const getCallPhoneRing = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<CallPhoneStatus> => readStatus(context.userId));

export const setCallPhoneRing = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) => z.object({ on: z.boolean() }).parse(input))
  .handler(async ({ context, data }): Promise<CallPhoneStatus> => {
    await withUser(context.userId, async (q) => {
      await q(
        `insert into chat_prefs (user_id, phone_ring) values ($1, $2)
         on conflict (user_id) do update set phone_ring = excluded.phone_ring`,
        [context.userId, data.on],
      );
      await q(`update call_push_devices set phone_ring = $2, updated_at = now() where user_id = $1`, [context.userId, data.on]);
    });
    return readStatus(context.userId);
  });

export const saveCallPushDevice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    (input: unknown) =>
      z
        .object({
          endpoint: z.string().min(12).max(2000),
          p256dh: z.string().min(8).max(200),
          authKey: z.string().min(8).max(200),
          phoneRing: z.boolean(),
        })
        .parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!validPushEndpoint(data.endpoint) || !validPushKey(data.p256dh) || !validPushKey(data.authKey)) {
      throw new Error("That phone subscription is not valid.");
    }
    await withUser(context.userId, (q) =>
      q(
        `insert into call_push_devices (user_id, endpoint, p256dh, auth_key, phone_ring)
         values ($1, $2, $3, $4, $5)
         on conflict (user_id, endpoint) do update set
           p256dh = excluded.p256dh,
           auth_key = excluded.auth_key,
           phone_ring = excluded.phone_ring,
           updated_at = now()`,
        [context.userId, data.endpoint, data.p256dh, data.authKey, data.phoneRing],
      ),
    );
    return readStatus(context.userId);
  });

export const testCallRing = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ ok: boolean; note: string }> => {
    const now = Date.now();
    if (!testRingAllowed(lastTestAt.get(context.userId) ?? null, now)) {
      return { ok: false, note: "Wait a few seconds, then test again." };
    }
    const status = await readStatus(context.userId);
    if (!status.configured) return { ok: false, note: "Phone ring needs the server keys." };
    if (!status.phoneRing) return { ok: false, note: "Turn phone ring on first." };
    if (status.deviceCount < 1) return { ok: false, note: "This phone has no ring subscription yet." };
    const tag = `crok-test-${context.userId}`.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) || "crok-test";
    await pushTo(context.userId, { kind: "test", title: "CROK test ring", tag }, "high");
    lastTestAt.set(context.userId, now);
    return { ok: true, note: "Test ring sent." };
  });

export const answerCallRing = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator((input: unknown) => z.object({ conversationId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    await settleRings({ actorId: context.userId, conversationId: data.conversationId, event: "answer" });
    return { ok: true };
  });

export const declineCallRing = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator((input: unknown) =>
    z.object({ conversationId: z.number().int().positive(), ringId: z.number().int().positive().optional() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (data.ringId) {
      const ok = await declineRingFor(context.userId, data.ringId);
      return { ok };
    }
    await settleRings({ actorId: context.userId, conversationId: data.conversationId, event: "decline" });
    return { ok: true };
  });

export const reportNoAnswer = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator((input: unknown) => z.object({ conversationId: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    await settleRings({ actorId: context.userId, conversationId: data.conversationId, event: "timeout" });
    return { ok: true };
  });

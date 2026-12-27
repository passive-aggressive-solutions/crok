import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopIdFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { insertChatMessage, openDirectFor, openGroupFor } from "@/lib/chat-write-core";
import { chatDataMiddleware, requireModuleEdit } from "@/lib/module-access";
import { pullHeldSignals } from "@/lib/chat-signals-core";
import { threadUnreadCounts } from "@/lib/chat-stage2-core";
import { getSql } from "@/lib/db";
import { GROUP_MEMBER_CAP } from "@/lib/rtc-core";

export type ChatPerson = {
  userId: string;
  name: string;
  email: string;
  online: boolean;
  inCall: boolean;
};

export type ChatThread = {
  id: number;
  kind: "direct" | "group";
  title: string;
  members: { userId: string; name: string }[];
  lastBody: string;
  lastAt: string;
  lastKind: string;
  unreadCount: number;
};

export type ChatMessage = {
  id: number;
  userId: string;
  name: string;
  kind: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  mentions: { userId: string }[];
  attachments: { id: number; filename: string; sizeBytes: number; contentType: string }[];
};

export type ChatSignal = {
  id: number;
  conversationId: number;
  fromUser: string;
  payload: string;
};

function labelOf(name: string | null | undefined, email: string | null | undefined, id: string) {
  const n = (name || "").trim();
  if (n) return n;
  const local = (email || "").split("@")[0];
  if (local) return local;
  if (id === "dev-user") return "Dev";
  return "Teammate";
}

async function namesFor(sql: Awaited<ReturnType<typeof getSql>>, ids: string[]) {
  const map = new Map<string, string>();
  if (!ids.length) return map;
  const rows = await sql.query<{ id: string; name: string | null; email: string | null; emp_name: string | null }>(
    `select u.id, u.name, u.email, e.name as emp_name
     from "user" u
     left join employees e on lower(e.email) = lower(u.email)
     where u.id = any($1::text[])`,
    [ids],
  );
  for (const r of rows) map.set(r.id, labelOf(r.emp_name || r.name, r.email, r.id));
  for (const id of ids) if (!map.has(id)) map.set(id, labelOf(null, null, id));
  return map;
}

async function assertMember(sql: Awaited<ReturnType<typeof getSql>>, conversationId: number, userId: string) {
  const row = await sql.query<{ n: number }>(
    `select count(*)::int as n from chat_members where conversation_id = $1 and user_id = $2`,
    [conversationId, userId],
  );
  if (!Number(row[0]?.n)) throw new Error("Not in this thread.");
}

export const chatHeartbeat = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ inCall: z.boolean().optional() }))
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    await sql.query(
      `insert into chat_presence (user_id, shop_id, last_seen, in_call)
       values ($1, $2, now(), $3)
       on conflict (user_id) do update set
         shop_id = excluded.shop_id,
         last_seen = now(),
         in_call = excluded.in_call`,
      [context.userId, shopId, Boolean(data?.inCall)],
    );
    const { actorFor } = await import("@/lib/chat-channels");
    const { emitPresence } = await import("@/lib/chat-live");
    const { actor } = await actorFor(context.userId);
    emitPresence(actor);
    return { ok: true };
  });

export const listChatPeople = createServerFn({ method: "GET" })
  .middleware([chatDataMiddleware])
  .handler(async ({ context }): Promise<ChatPerson[]> => {
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const rows = await sql.query<{
      user_id: string;
      name: string | null;
      emp_name: string | null;
      email: string | null;
      last_seen: string | null;
      in_call: boolean | null;
      show_active: boolean | null;
    }>(
      `select u.id as user_id, u.name, e.name as emp_name, coalesce(u.email, e.email) as email,
              p.last_seen, p.in_call, coalesce(f.show_active, true) as show_active
       from "user" u
       left join employees e
         on lower(e.email) = lower(u.email) and e.shop_id = $1 and e.active = true
       left join chat_presence p on p.user_id = u.id
       left join chat_prefs f on f.user_id = u.id
       where u.id = $2
          or (e.id is not null)
          or exists (
            select 1 from employees x
            where x.shop_id = $1 and x.user_id = u.id and x.active = true
          )
       order by coalesce(e.name, u.name, u.email)`,
      [shopId, context.userId],
    );
    const seen = new Set<string>();
    const out: ChatPerson[] = [];
    for (const r of rows) {
      if (seen.has(r.user_id)) continue;
      seen.add(r.user_id);
      const seenAt = r.last_seen ? new Date(r.last_seen).getTime() : 0;
      out.push({
        userId: r.user_id,
        name: labelOf(r.emp_name || r.name, r.email, r.user_id),
        email: r.email || "",
        online: r.show_active !== false && Date.now() - seenAt < 45_000,
        inCall: Boolean(r.in_call) && Date.now() - seenAt < 45_000,
      });
    }
    return out;
  });

export const listChatThreads = createServerFn({ method: "GET" })
  .middleware([chatDataMiddleware])
  .handler(async ({ context }): Promise<ChatThread[]> => {
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    await sql.query(
      `insert into chat_presence (user_id, shop_id, last_seen, in_call)
       values ($1, $2, now(), false)
       on conflict (user_id) do update set shop_id = excluded.shop_id, last_seen = now()`,
      [context.userId, shopId],
    );
    const convos = await sql.query<{
      id: number;
      kind: string;
      title: string;
      updated_at: string;
    }>(
      `select c.id, c.kind, c.title, c.updated_at
       from chat_conversations c
       join chat_members m on m.conversation_id = c.id
       where m.user_id = $1 and c.shop_id = $2
       order by c.updated_at desc
       limit 80`,
      [context.userId, shopId],
    );
    if (!convos.length) return [];
    const ids = convos.map((c) => Number(c.id));
    const memberRows = await sql.query<{ conversation_id: number; user_id: string }>(
      `select conversation_id, user_id from chat_members where conversation_id = any($1::int[])`,
      [ids],
    );
    const lastRows = await sql.query<{
      conversation_id: number;
      body: string;
      kind: string;
      created_at: string;
      deleted_at: string | null;
    }>(
      `select distinct on (conversation_id) conversation_id, body, kind, created_at, deleted_at
       from chat_messages
       where conversation_id = any($1::int[])
       order by conversation_id, id desc`,
      [ids],
    );
    const lastBy = new Map(lastRows.map((r) => [Number(r.conversation_id), r]));
    const membersBy = new Map<number, string[]>();
    const allUsers = new Set<string>();
    for (const r of memberRows) {
      const cid = Number(r.conversation_id);
      const cur = membersBy.get(cid) ?? [];
      cur.push(r.user_id);
      membersBy.set(cid, cur);
      allUsers.add(r.user_id);
    }
    const names = await namesFor(sql, [...allUsers]);
    const built = convos.map((c) => {
      const cid = Number(c.id);
      const memberIds = membersBy.get(cid) ?? [];
      const last = lastBy.get(cid);
      const others = memberIds.filter((id) => id !== context.userId);
      const title =
        c.kind === "group" && c.title
          ? c.title
          : others.map((id) => names.get(id) || "Teammate").join(", ") || "You";
      return {
        id: cid,
        kind: (c.kind === "group" ? "group" : "direct") as "direct" | "group",
        title,
        members: memberIds.map((id) => ({ userId: id, name: names.get(id) || "Teammate" })),
        lastBody: last?.deleted_at ? "This message was deleted." : last?.body || "",
        lastAt: last ? String(last.created_at) : String(c.updated_at),
        lastKind: last?.kind || "",
        unreadCount: 0,
      };
    });
    const unread = await threadUnreadCounts(
      (text, params) => sql.query(text, params),
      context.userId,
      convos.map((row) => Number(row.id)),
    );
    return built.map((thread) => ({ ...thread, unreadCount: unread.get(thread.id) ?? 0 }));
  });

export const openDirect = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ userId: z.string().min(1) }))
  .handler(async ({ context, data }) => {
    const me = await requireModuleEdit(context.userId, "chat", "Chat");
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const id = await openDirectFor(me, (text, params) => sql.query(text, params), {
      shopId,
      userId: context.userId,
      otherUserId: data.userId,
    });
    return { id };
  });

export const openGroup = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(
    z.object({
      title: z.string().max(80).optional(),
      userIds: z.array(z.string().min(1)).min(1).max(GROUP_MEMBER_CAP - 1),
    }),
  )
  .handler(async ({ context, data }) => {
    const me = await requireModuleEdit(context.userId, "chat", "Chat");
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const id = await openGroupFor(me, (text, params) => sql.query(text, params), {
      shopId,
      userId: context.userId,
      title: data.title || "",
      userIds: data.userIds,
      cap: GROUP_MEMBER_CAP,
    });
    return { id };
  });

async function loadMessages(
  sql: Awaited<ReturnType<typeof getSql>>,
  conversationId: number,
  after?: number,
): Promise<ChatMessage[]> {
  const rows = await sql.query<{
    id: number;
    user_id: string;
    kind: string;
    body: string;
    created_at: string;
    edited_at: string | null;
    deleted_at: string | null;
  }>(
    after
      ? `select id, user_id, kind, body, created_at, edited_at, deleted_at
         from chat_messages where conversation_id = $1 and id > $2 order by id limit 200`
      : `select id, user_id, kind, body, created_at, edited_at, deleted_at
         from chat_messages where conversation_id = $1 order by id desc limit 120`,
    after ? [conversationId, after] : [conversationId],
  );
  const ordered = after ? rows : [...rows].reverse();
  const ids = ordered.map((row) => Number(row.id));
  const mentionRows = ids.length
    ? await sql.query<{ message_id: number; mentioned_user_id: string }>(
        `select message_id, mentioned_user_id from chat_mention where surface = 'thread' and message_id = any($1::int[])`,
        [ids],
      )
    : [];
  const fileRows = ids.length
    ? await sql.query<{ id: number; message_id: number; filename: string; size_bytes: number; content_type: string }>(
        `select id, message_id, filename, size_bytes, content_type from chat_attachment
          where surface = 'thread' and message_id = any($1::int[]) order by id`,
        [ids],
      )
    : [];
  const names = await namesFor(sql, [...new Set(ordered.map((r) => r.user_id))]);
  return ordered.map((r) => {
    const deleted = Boolean(r.deleted_at);
    return {
      id: Number(r.id),
      userId: r.user_id,
      name: names.get(r.user_id) || "Teammate",
      kind: r.kind,
      body: deleted ? "" : r.body,
      createdAt: String(r.created_at),
      editedAt: r.edited_at ? String(r.edited_at) : null,
      deleted,
      mentions: deleted
        ? []
        : mentionRows.filter((item) => Number(item.message_id) === Number(r.id)).map((item) => ({ userId: item.mentioned_user_id })),
      attachments: deleted
        ? []
        : fileRows
            .filter((item) => Number(item.message_id) === Number(r.id))
            .map((item) => ({
              id: Number(item.id),
              filename: item.filename,
              sizeBytes: Number(item.size_bytes),
              contentType: item.content_type,
            })),
    };
  });
}

export const listChatMessages = createServerFn({ method: "GET" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ conversationId: z.number().int().positive(), after: z.number().int().optional() }))
  .handler(async ({ context, data }): Promise<ChatMessage[]> => {
    const sql = await getSql();
    await assertMember(sql, data.conversationId, context.userId);
    return loadMessages(sql, data.conversationId, data.after);
  });

export const sendChat = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(
    z.object({
      conversationId: z.number().int().positive(),
      body: z.string().min(1).max(4000),
      kind: z.enum(["text", "call", "hangup"]).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    const me = await requireModuleEdit(context.userId, "chat", "Chat");
    const sql = await getSql();
    await assertMember(sql, data.conversationId, context.userId);
    const kind = data.kind || "text";
    const messageId = await insertChatMessage(me, (text, params) => sql.query(text, params), {
      conversationId: data.conversationId,
      userId: context.userId,
      kind,
      body: data.body.trim(),
    });
    const { actorFor, staffIdsFor } = await import("@/lib/chat-channels");
    const { actor } = await actorFor(context.userId);
    if (kind === "text") {
      const { noteThreadMentions } = await import("@/lib/chat-stage2-core");
      const staffIds = await staffIdsFor(actor);
      await noteThreadMentions(
        (text, params) => sql.query(text, params),
        actor,
        messageId,
        data.conversationId,
        data.body.trim(),
        staffIds,
      );
    }
    await sql.query(`update chat_conversations set updated_at = now() where id = $1`, [data.conversationId]);
    const { emitThreadChange } = await import("@/lib/chat-live");
    const { parseMentions } = await import("@/lib/chat-channels-core");
    await emitThreadChange(sql, actor, data.conversationId, data.body.trim(), parseMentions(data.body).map((m) => m.userId));
    return loadMessages(sql, data.conversationId);
  });

export const pushSignal = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(
    z.object({
      conversationId: z.number().int().positive(),
      toUser: z.string().min(1),
      payload: z.string().min(1).max(20000),
    }),
  )
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const sql = await getSql();
    await assertMember(sql, data.conversationId, context.userId);
    const posted = await sql.query<{ id: number }>(
      `insert into chat_signals (conversation_id, from_user, to_user, payload) values ($1, $2, $3, $4) returning id`,
      [data.conversationId, context.userId, data.toUser, data.payload],
    );
    const { actorFor } = await import("@/lib/chat-channels");
    const { emitSignal } = await import("@/lib/chat-live");
    const { actor } = await actorFor(context.userId);
    emitSignal(actor, actor.shopId, {
      id: Number(posted[0].id),
      conversationId: data.conversationId,
      fromUser: context.userId,
      toUser: data.toUser,
      payload: data.payload,
    });
    void import("@/lib/call-phone-ring")
      .then((mod) =>
        mod.onDirectSignal({
          actorId: context.userId,
          conversationId: data.conversationId,
          toUser: data.toUser,
          payload: data.payload,
        }),
      )
      .catch(() => undefined);
    return { ok: true };
  });

export const pullSignals = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ after: z.number().int().optional() }))
  .handler(async ({ context, data }): Promise<ChatSignal[]> => {
    const sql = await getSql();
    const rows = await pullHeldSignals((text, params) => sql.query(text, params), context.userId, data.after ?? 0);
    await import("@/lib/call-phone-ring")
      .then((mod) => mod.expireDueRings(context.userId))
      .catch(() => undefined);
    return rows;
  });

export type ChatPrefs = {
  showActive: boolean;
  ring: boolean;
  defaultMedia: "audio" | "video";
  notifyMessages: boolean;
  notifyMentions: boolean;
  notifyCalls: boolean;
  notifyPrivateBody: boolean;
};

const DEFAULT_PREFS: ChatPrefs = {
  showActive: true,
  ring: true,
  defaultMedia: "video",
  notifyMessages: false,
  notifyMentions: false,
  notifyCalls: false,
  notifyPrivateBody: false,
};

async function loadPrefs(sql: Awaited<ReturnType<typeof getSql>>, userId: string): Promise<ChatPrefs> {
  try {
    const rows = await sql.query<{
      show_active: boolean;
      ring: boolean;
      default_media: string;
      notify_messages: boolean | null;
      notify_mentions: boolean | null;
      notify_calls: boolean | null;
      notify_private_body: boolean | null;
    }>(
      `select show_active, ring, default_media, notify_messages, notify_mentions, notify_calls, notify_private_body
         from chat_prefs where user_id = $1`,
      [userId],
    );
    const r = rows[0];
    if (!r) return { ...DEFAULT_PREFS };
    return {
      showActive: r.show_active !== false,
      ring: r.ring !== false,
      defaultMedia: r.default_media === "audio" ? "audio" : "video",
      notifyMessages: r.notify_messages === true,
      notifyMentions: r.notify_mentions === true,
      notifyCalls: r.notify_calls === true,
      notifyPrivateBody: r.notify_private_body === true,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export const getChatPrefs = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<ChatPrefs> => {
    const sql = await getSql();
    return loadPrefs(sql, context.userId);
  });

export const setChatPrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      showActive: z.boolean(),
      ring: z.boolean(),
      defaultMedia: z.enum(["audio", "video"]),
      notifyMessages: z.boolean().optional(),
      notifyMentions: z.boolean().optional(),
      notifyCalls: z.boolean().optional(),
      notifyPrivateBody: z.boolean().optional(),
    }),
  )
  .handler(async ({ context, data }): Promise<ChatPrefs> => {
    const sql = await getSql();
    const prev = await loadPrefs(sql, context.userId);
    const next: ChatPrefs = {
      showActive: data.showActive,
      ring: data.ring,
      defaultMedia: data.defaultMedia,
      notifyMessages: data.notifyMessages ?? prev.notifyMessages,
      notifyMentions: data.notifyMentions ?? prev.notifyMentions,
      notifyCalls: data.notifyCalls ?? prev.notifyCalls,
      notifyPrivateBody: data.notifyPrivateBody ?? prev.notifyPrivateBody,
    };
    await sql.query(
      `insert into chat_prefs (
         user_id, show_active, ring, default_media,
         notify_messages, notify_mentions, notify_calls, notify_private_body
       ) values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (user_id) do update set
         show_active = excluded.show_active,
         ring = excluded.ring,
         default_media = excluded.default_media,
         notify_messages = excluded.notify_messages,
         notify_mentions = excluded.notify_mentions,
         notify_calls = excluded.notify_calls,
         notify_private_body = excluded.notify_private_body`,
      [
        context.userId,
        next.showActive,
        next.ring,
        next.defaultMedia,
        next.notifyMessages,
        next.notifyMentions,
        next.notifyCalls,
        next.notifyPrivateBody,
      ],
    );
    return next;
  });

export const listChatMutes = createServerFn({ method: "GET" })
  .middleware([chatDataMiddleware])
  .handler(async ({ context }): Promise<{ surface: "channel" | "thread"; targetId: number; muted: boolean }[]> => {
    const sql = await getSql();
    const rows = await sql.query<{ surface: string; target_id: number; muted: boolean }>(
      `select surface, target_id, muted from chat_mute where user_id = $1 and muted = true`,
      [context.userId],
    );
    return rows.map((row) => ({
      surface: row.surface === "thread" ? "thread" : "channel",
      targetId: Number(row.target_id),
      muted: row.muted !== false,
    }));
  });

export const setChatMute = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(
    z.object({
      surface: z.enum(["channel", "thread"]),
      targetId: z.number().int().positive(),
      muted: z.boolean(),
    }),
  )
  .handler(async ({ context, data }) => {
    const sql = await getSql();
    await sql.query(
      `insert into chat_mute (user_id, surface, target_id, muted)
       values ($1, $2, $3, $4)
       on conflict (user_id, surface, target_id) do update set muted = excluded.muted`,
      [context.userId, data.surface, data.targetId, data.muted],
    );
    return data;
  });

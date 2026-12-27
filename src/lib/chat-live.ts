/**
 * Load who a signed-in person may hear, then publish chat events onto the bus.
 * Callers already checked auth. This does not open a socket.
 */
import { canManageChannels, type ChannelActor } from "./chat-channels-core.ts";
import { emitChatLive } from "./chat-live-bus.ts";
import { canSeeLiveEvent, frameFor, type LiveEvent, type LiveFrame, type LiveViewer, type NotifyPrefs } from "./chat-live-core.ts";
import type { Sql } from "./db.ts";

export async function loadLiveViewer(sql: Sql, actor: ChannelActor): Promise<LiveViewer> {
  const shops = [...new Set(actor.shopIds.map((id) => id.trim()).filter(Boolean))];
  const priv = await sql.query<{ id: number }>(
    `select c.id from chat_channel c
      join chat_channel_member m on m.channel_id = c.id and m.user_id = $1
     where c.company_id = $2 and c.visibility = 'private'`,
    [actor.userId, actor.companyId],
  );
  const threads = shops.length
    ? await sql.query<{ id: number }>(
        `select c.id from chat_conversations c
          join chat_members m on m.conversation_id = c.id and m.user_id = $1
         where c.shop_id = any($2::text[])`,
        [actor.userId, shops],
      )
    : [];
  return {
    userId: actor.userId,
    companyId: actor.companyId,
    shopIds: shops,
    privateChannelIds: priv.map((row) => Number(row.id)),
    managesChannels: canManageChannels(actor),
    threadIds: threads.map((row) => Number(row.id)),
  };
}

export async function loadNotifyPrefs(sql: Sql, userId: string): Promise<NotifyPrefs> {
  try {
    const rows = await sql.query<{
      notify_messages: boolean | null;
      notify_mentions: boolean | null;
      notify_calls: boolean | null;
      notify_private_body: boolean | null;
    }>(
      `select notify_messages, notify_mentions, notify_calls, notify_private_body
         from chat_prefs where user_id = $1`,
      [userId],
    );
    const row = rows[0];
    return {
      messages: row?.notify_messages === true,
      mentions: row?.notify_mentions === true,
      calls: row?.notify_calls === true,
      privateBody: row?.notify_private_body === true,
    };
  } catch {
    return { messages: false, mentions: false, calls: false, privateBody: false };
  }
}

export async function mutedTarget(sql: Sql, userId: string, surface: "channel" | "thread", targetId: number): Promise<boolean> {
  if (!targetId) return false;
  try {
    const rows = await sql.query<{ muted: boolean }>(
      `select muted from chat_mute where user_id = $1 and surface = $2 and target_id = $3`,
      [userId, surface, targetId],
    );
    return rows[0]?.muted === true;
  } catch {
    return false;
  }
}

export async function deliverLive(sql: Sql, actor: ChannelActor, event: LiveEvent): Promise<LiveFrame | null> {
  const viewer = await loadLiveViewer(sql, actor);
  if (!canSeeLiveEvent(event, viewer)) return null;
  const prefs = await loadNotifyPrefs(sql, actor.userId);
  const surface = event.conversationId ? "thread" : "channel";
  const target = event.conversationId || event.channelId;
  const muted = await mutedTarget(sql, actor.userId, surface, target);
  return frameFor(event, viewer, prefs, muted);
}

export async function emitTopicChange(
  sql: Sql,
  actor: ChannelActor,
  topicId: number,
  preview: string,
  mentionUserIds: string[] = [],
): Promise<void> {
  const rows = await sql.query<{
    id: number;
    company_id: string;
    shop_id: string;
    visibility: string;
    name: string;
    topic_id: number;
    title: string;
  }>(
    `select c.id, c.company_id, c.shop_id, c.visibility, c.name, t.id as topic_id, t.title
       from chat_topic t
       join chat_channel c on c.id = t.channel_id
      where t.id = $1 and c.company_id = $2
      limit 1`,
    [topicId, actor.companyId],
  );
  const row = rows[0];
  if (!row) return;
  emitChatLive({
    companyId: row.company_id,
    shopIds: row.shop_id ? [row.shop_id] : [],
    companyWide: !row.shop_id,
    channelId: Number(row.id),
    topicId: Number(row.topic_id),
    conversationId: 0,
    privateChannel: row.visibility === "private",
    toUser: "",
    mentionUserIds,
    kind: "topic-messages",
    title: `${row.name} · ${row.title}`,
    preview: preview.slice(0, 140),
  });
  emitChatLive({
    companyId: row.company_id,
    shopIds: row.shop_id ? [row.shop_id] : [],
    companyWide: !row.shop_id,
    channelId: Number(row.id),
    topicId: 0,
    conversationId: 0,
    privateChannel: row.visibility === "private",
    toUser: "",
    mentionUserIds: [],
    kind: "topics",
    title: row.name,
    preview: "",
  });
}

export async function emitThreadChange(
  sql: Sql,
  actor: ChannelActor,
  conversationId: number,
  preview: string,
  mentionUserIds: string[] = [],
): Promise<void> {
  const rows = await sql.query<{ id: number; shop_id: string; title: string }>(
    `select id, shop_id, title from chat_conversations where id = $1 and shop_id = any($2::text[]) limit 1`,
    [conversationId, actor.shopIds],
  );
  const row = rows[0];
  if (!row) return;
  emitChatLive({
    companyId: actor.companyId,
    shopIds: [row.shop_id],
    companyWide: false,
    channelId: 0,
    topicId: 0,
    conversationId: Number(row.id),
    privateChannel: false,
    toUser: "",
    mentionUserIds,
    kind: "thread-messages",
    title: row.title || "Thread",
    preview: preview.slice(0, 140),
  });
}

export function emitSignal(actor: ChannelActor, shopId: string, signal: { id: number; conversationId: number; fromUser: string; toUser: string; payload: string }): void {
  emitChatLive({
    companyId: actor.companyId,
    shopIds: [shopId],
    companyWide: false,
    channelId: 0,
    topicId: 0,
    conversationId: signal.conversationId,
    privateChannel: false,
    toUser: signal.toUser,
    mentionUserIds: [],
    kind: "signal",
    title: "Incoming call",
    preview: "Incoming call",
    signal: { id: signal.id, conversationId: signal.conversationId, fromUser: signal.fromUser, payload: signal.payload },
  });
}

export function emitPresence(actor: ChannelActor): void {
  emitChatLive({
    companyId: actor.companyId,
    shopIds: [actor.shopId],
    companyWide: false,
    channelId: 0,
    topicId: 0,
    conversationId: 0,
    privateChannel: false,
    toUser: "",
    mentionUserIds: [],
    kind: "presence",
    title: "",
    preview: "",
  });
}

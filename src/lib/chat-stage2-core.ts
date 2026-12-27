/**
 * Thread half of chat stage 2: search, edit, delete, unread, and file pointers.
 * Channel rules stay in chat-channels-core.ts. Bytes stay in chat-files.ts.
 */
import {
  DELETE_REFUSED,
  EDIT_REFUSED,
  MESSAGE_MAX,
  SEARCH_TOO_SHORT,
  ChannelError,
  assertChannelVisible,
  canManageChannels,
  parseMentions,
  type ChannelActor,
  type Query,
  type SearchHit,
} from "./chat-channels-core.ts";

export const THREAD_NOT_FOUND = "Thread not found.";
export const FILE_NOT_FOUND = "File not found.";

export type ThreadMessage = {
  id: number;
  conversationId: number;
  userId: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  mentions: { userId: string }[];
  attachments: { id: number; filename: string; sizeBytes: number; contentType: string }[];
};

function shopsOf(actor: ChannelActor): string[] {
  return [...new Set(actor.shopIds.map((shop) => shop.trim()).filter(Boolean))];
}

function stamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (value == null || value === "") return "";
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function cleanBody(raw: string): string {
  const body = raw.trim();
  if (!body || body.length > MESSAGE_MAX) throw new ChannelError(`A message needs 1 to ${MESSAGE_MAX} characters.`);
  return body;
}

export async function requireThread(q: Query, actor: ChannelActor, conversationId: number): Promise<{ id: number; shopId: string }> {
  const shops = shopsOf(actor);
  const rows = await q<{ id: number; shop_id: string }>(
    `select c.id, c.shop_id
       from chat_conversations c
       join chat_members m on m.conversation_id = c.id and m.user_id = $1
      where c.id = $2 and c.shop_id = any($3::text[])
      limit 1`,
    [actor.userId, conversationId, shops],
  );
  if (!rows[0]) throw new ChannelError(THREAD_NOT_FOUND);
  return { id: Number(rows[0].id), shopId: rows[0].shop_id };
}

export async function threadUnreadCounts(q: Query, userId: string, conversationIds: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  if (!conversationIds.length) return out;
  const rows = await q<{ conversation_id: number; n: number }>(
    `select m.conversation_id, count(*)::int as n
       from chat_messages m
      where m.conversation_id = any($1::int[])
        and m.deleted_at is null
        and m.user_id <> $2
        and m.kind = 'text'
        and m.id > coalesce((
          select r.last_read_message_id from chat_read r
          where r.user_id = $2 and r.surface = 'thread' and r.target_id = m.conversation_id
        ), 0)
      group by m.conversation_id`,
    [conversationIds, userId],
  );
  for (const row of rows) out.set(Number(row.conversation_id), Number(row.n));
  return out;
}

export async function markThreadRead(q: Query, actor: ChannelActor, conversationId: number, messageId: number): Promise<void> {
  const thread = await requireThread(q, actor, conversationId);
  await q(
    `insert into chat_read (user_id, surface, target_id, company_id, shop_id, last_read_message_id, read_at)
     values ($1, 'thread', $2, $3, $4, $5, now())
     on conflict (user_id, surface, target_id) do update set
       last_read_message_id = greatest(chat_read.last_read_message_id, excluded.last_read_message_id),
       read_at = now()`,
    [actor.userId, thread.id, actor.companyId, actor.shopId, Math.max(0, Math.floor(messageId))],
  );
}

async function writeThreadMentions(q: Query, actor: ChannelActor, messageId: number, conversationId: number, body: string, staffIds?: readonly string[]) {
  const allowed = staffIds ? new Set(staffIds) : null;
  const mentions = parseMentions(body).filter((item) => !allowed || allowed.has(item.userId) || item.userId === actor.userId);
  await q(`delete from chat_mention where surface = 'thread' and message_id = $1`, [messageId]);
  for (const mention of mentions) {
    await q(
      `insert into chat_mention (company_id, shop_id, surface, message_id, conversation_id, mentioned_user_id)
       values ($1, $2, 'thread', $3, $4, $5)`,
      [actor.companyId, actor.shopId, messageId, conversationId, mention.userId],
    );
  }
}

export async function noteThreadMentions(
  q: Query,
  actor: ChannelActor,
  messageId: number,
  conversationId: number,
  body: string,
  staffIds?: readonly string[],
) {
  await requireThread(q, actor, conversationId);
  await writeThreadMentions(q, actor, messageId, conversationId, body, staffIds);
}

type ThreadRow = {
  id: number;
  conversation_id: number;
  user_id: string;
  body: string;
  created_at: unknown;
  edited_at: unknown;
  deleted_at: unknown;
};

async function visibleThreadMessage(q: Query, actor: ChannelActor, messageId: number): Promise<ThreadRow> {
  const rows = await q<ThreadRow>(
    `select m.id, m.conversation_id, m.user_id, m.body, m.created_at, m.edited_at, m.deleted_at
       from chat_messages m
       join chat_conversations c on c.id = m.conversation_id
      where m.id = $1 and c.shop_id = any($2::text[])
      limit 1`,
    [messageId, shopsOf(actor)],
  );
  if (!rows[0]) throw new ChannelError("Message not found.");
  await requireThread(q, actor, Number(rows[0].conversation_id));
  return rows[0];
}

async function logThread(q: Query, actor: ChannelActor, messageId: number, action: "edit" | "delete", before: string, after: string) {
  await q(
    `insert into chat_message_event (company_id, shop_id, surface, message_id, action, actor_id, body_before, body_after)
     values ($1, $2, 'thread', $3, $4, $5, $6, $7)`,
    [actor.companyId, actor.shopId, messageId, action, actor.userId, before, after],
  );
}

export async function editThreadMessage(
  q: Query,
  actor: ChannelActor,
  messageId: number,
  body: string,
  staffIds?: readonly string[],
): Promise<void> {
  const row = await visibleThreadMessage(q, actor, messageId);
  if (row.deleted_at) throw new ChannelError("Message not found.");
  if (row.user_id !== actor.userId) throw new ChannelError(EDIT_REFUSED);
  const next = cleanBody(body);
  await logThread(q, actor, Number(row.id), "edit", row.body, next);
  await q(`update chat_messages set body = $1, edited_at = now() where id = $2 and deleted_at is null`, [next, row.id]);
  await writeThreadMentions(q, actor, Number(row.id), Number(row.conversation_id), next, staffIds);
}

export async function deleteThreadMessage(q: Query, actor: ChannelActor, messageId: number): Promise<void> {
  const row = await visibleThreadMessage(q, actor, messageId);
  if (!row.deleted_at && row.user_id !== actor.userId && !canManageChannels(actor)) throw new ChannelError(DELETE_REFUSED);
  if (!row.deleted_at) {
    await logThread(q, actor, Number(row.id), "delete", row.body, "");
    await q(`update chat_messages set deleted_at = now(), deleted_by = $1 where id = $2`, [actor.userId, row.id]);
  }
}

export async function searchThreadMessages(q: Query, actor: ChannelActor, term: string): Promise<SearchHit[]> {
  const clean = term.trim().slice(0, 80);
  if (clean.length < 2) throw new ChannelError(SEARCH_TOO_SHORT);
  const like = `%${clean.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
  const rows = await q<{ id: number; conversation_id: number; body: string; created_at: unknown; title: string }>(
    `select m.id, m.conversation_id, m.body, m.created_at, c.title
       from chat_messages m
       join chat_conversations c on c.id = m.conversation_id
       join chat_members mem on mem.conversation_id = c.id and mem.user_id = $1
      where c.shop_id = any($2::text[])
        and m.deleted_at is null
        and m.kind = 'text'
        and m.body ilike $3 escape '\\'
      order by m.id desc
      limit 40`,
    [actor.userId, shopsOf(actor), like],
  );
  return rows.map((row) => ({
    surface: "thread" as const,
    messageId: Number(row.id),
    channelId: null,
    topicId: null,
    conversationId: Number(row.conversation_id),
    title: row.title || "Thread",
    body: row.body,
    createdAt: stamp(row.created_at),
  }));
}

export async function prepareThreadFile(q: Query, actor: ChannelActor, conversationId: number): Promise<{ conversationId: number; shopId: string }> {
  const thread = await requireThread(q, actor, conversationId);
  return { conversationId: thread.id, shopId: thread.shopId };
}

export async function recordThreadFile(
  q: Query,
  actor: ChannelActor,
  input: {
    conversationId: number;
    shopId: string;
    body: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
    sha256: string;
    volumeId: number;
    volumeKey: string;
  },
): Promise<{ messageId: number; attachmentId: number }> {
  await requireThread(q, actor, input.conversationId);
  const posted = await q<{ id: number }>(
    `insert into chat_messages (conversation_id, user_id, kind, body) values ($1, $2, 'text', $3) returning id`,
    [input.conversationId, actor.userId, input.body],
  );
  const messageId = Number(posted[0].id);
  const file = await q<{ id: number }>(
    `insert into chat_attachment (
       company_id, shop_id, surface, conversation_id, message_id,
       filename, content_type, size_bytes, sha256, volume_id, volume_key, uploaded_by
     ) values ($1, $2, 'thread', $3, $4, $5, $6, $7, $8, $9, $10, $11)
     returning id`,
    [
      actor.companyId,
      input.shopId,
      input.conversationId,
      messageId,
      input.filename,
      input.contentType,
      input.sizeBytes,
      input.sha256,
      input.volumeId,
      input.volumeKey,
      actor.userId,
    ],
  );
  await q(`update chat_conversations set updated_at = now() where id = $1`, [input.conversationId]);
  return { messageId, attachmentId: Number(file[0].id) };
}

export type VisibleFile = {
  shopId: string;
  volumeId: number;
  volumeKey: string;
  filename: string;
  contentType: string;
};

export async function visibleChatFile(q: Query, actor: ChannelActor, attachmentId: number): Promise<VisibleFile> {
  const rows = await q<{
    shop_id: string;
    surface: string;
    channel_id: number | null;
    conversation_id: number | null;
    message_id: number;
    filename: string;
    content_type: string;
    volume_id: number | null;
    volume_key: string | null;
    company_id: string;
  }>(
    `select shop_id, surface, channel_id, conversation_id, message_id, filename, content_type, volume_id, volume_key, company_id
       from chat_attachment where id = $1 limit 1`,
    [attachmentId],
  );
  const row = rows[0];
  if (!row || row.company_id !== actor.companyId) throw new ChannelError(FILE_NOT_FOUND);
  if (row.surface === "channel") {
    if (!row.channel_id) throw new ChannelError(FILE_NOT_FOUND);
    try {
      await assertChannelVisible(q, actor, Number(row.channel_id));
    } catch {
      throw new ChannelError(FILE_NOT_FOUND);
    }
    const deleted = await q<{ deleted_at: unknown }>(
      `select deleted_at from chat_channel_message where id = $1 and company_id = $2`,
      [row.message_id, actor.companyId],
    );
    if (!deleted[0] || deleted[0].deleted_at) throw new ChannelError(FILE_NOT_FOUND);
  } else {
    if (!row.conversation_id) throw new ChannelError(FILE_NOT_FOUND);
    try {
      await requireThread(q, actor, Number(row.conversation_id));
    } catch {
      throw new ChannelError(FILE_NOT_FOUND);
    }
    const deleted = await q<{ deleted_at: unknown }>(
      `select deleted_at from chat_messages where id = $1`,
      [row.message_id],
    );
    if (!deleted[0] || deleted[0].deleted_at) throw new ChannelError(FILE_NOT_FOUND);
  }
  if (!shopsOf(actor).includes(row.shop_id) && row.surface === "thread") throw new ChannelError(FILE_NOT_FOUND);
  if (!row.volume_id || !row.volume_key) throw new ChannelError(FILE_NOT_FOUND);
  return {
    shopId: row.shop_id,
    volumeId: Number(row.volume_id),
    volumeKey: row.volume_key,
    filename: row.filename,
    contentType: row.content_type,
  };
}

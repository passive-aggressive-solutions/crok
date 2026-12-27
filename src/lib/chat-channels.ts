import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { chatDataMiddleware, requireModuleEdit } from "@/lib/module-access";
import {
  CHANNEL_DESCRIPTION_MAX,
  CHANNEL_NAME_MAX,
  MESSAGE_MAX,
  TOPIC_TITLE_MAX,
  canManageChannels,
  createChannel,
  joinChannel,
  listChannelMemberIds,
  listChannels,
  listTopicMessages,
  listTopics,
  moveMessage,
  renameChannel,
  renameTopic,
  replyTopic,
  resolveCompanyId,
  setChannelArchived,
  setChannelMembers,
  startTopic,
  type ChannelActor,
  type ChannelPost,
  type ChannelSummary,
  type Query,
  type TopicSummary,
} from "@/lib/chat-channels-core";
import { getSql, withTransaction } from "@/lib/db";

/**
 * Signed-in channel calls. The actor's company and shops are resolved here.
 * chat-channels-core applies them on every read and write.
 *
 * The desk polls listChatChannels (a summary), listChatTopics for the open
 * channel, and listChatTopicMessages for the open topic. Stage 3 can replace
 * that poll without changing these shapes.
 */

export type { ChannelSummary, TopicSummary };

export type ChatChannelMessage = ChannelPost & { name: string };

const nameInput = z.string().min(1).max(CHANNEL_NAME_MAX);
const titleInput = z.string().min(1).max(TOPIC_TITLE_MAX);
const bodyInput = z.string().min(1).max(MESSAGE_MAX);
const descriptionInput = z.string().max(CHANNEL_DESCRIPTION_MAX);

function labelOf(name: string | null | undefined, email: string | null | undefined, id: string) {
  const trimmed = (name || "").trim();
  if (trimmed) return trimmed;
  const local = (email || "").split("@")[0];
  if (local) return local;
  if (id === "dev-user") return "Dev";
  return "Teammate";
}

export async function actorFor(userId: string): Promise<{ actor: ChannelActor; q: Query }> {
  const [me, shopId, sql] = await Promise.all([shopAccessFor(userId), shopIdFor(userId), getSql()]);
  const who = await sql.query<{ email: string | null }>(`select email from "user" where id = $1`, [userId]);
  const email = who[0]?.email?.trim() ?? "";
  const seats = await sql.query<{ shop_id: string }>(
    `select distinct shop_id from employees
      where active = true
        and shop_id <> ''
        and (user_id = $1 or ($2 <> '' and lower(email) = lower($2)))`,
    [userId, email],
  );
  const shopIds = [...new Set(seats.map((seat) => seat.shop_id))];
  if (shopId && !shopIds.includes(shopId)) shopIds.push(shopId);
  const q: Query = (text, params) => sql.query(text, params);
  const companyId = await resolveCompanyId(q, shopIds);
  return {
    q,
    actor: {
      userId,
      companyId,
      shopIds,
      shopId,
      role: me.role,
      isOwner: me.isOwner,
      isDeveloper: me.isDeveloper,
    },
  };
}

async function namesFor(ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!ids.length) return map;
  const sql = await getSql();
  const rows = await sql.query<{ id: string; name: string | null; email: string | null; emp_name: string | null }>(
    `select u.id, u.name, u.email, e.name as emp_name
       from "user" u
       left join employees e on lower(e.email) = lower(u.email)
      where u.id = any($1::text[])`,
    [ids],
  );
  for (const row of rows) map.set(row.id, labelOf(row.emp_name || row.name, row.email, row.id));
  for (const id of ids) if (!map.has(id)) map.set(id, labelOf(null, null, id));
  return map;
}

async function withNames(posts: ChannelPost[]): Promise<ChatChannelMessage[]> {
  const names = await namesFor([...new Set(posts.map((post) => post.userId))]);
  return posts.map((post) => ({ ...post, name: names.get(post.userId) || "Teammate" }));
}

export async function staffIdsFor(actor: ChannelActor): Promise<string[]> {
  const sql = await getSql();
  const rows = await sql.query<{ user_id: string }>(
    `select distinct user_id from (
       select e.user_id
         from employees e
        where e.active = true and e.user_id is not null and e.shop_id = any($1::text[])
       union
       select u.id as user_id
         from "user" u
         join employees e on lower(e.email) = lower(u.email)
        where e.active = true and e.shop_id = any($1::text[])
     ) people
     where user_id is not null and user_id <> ''`,
    [actor.shopIds],
  );
  return [...new Set([actor.userId, ...rows.map((row) => row.user_id)])];
}

export const listChatChannels = createServerFn({ method: "GET" })
  .middleware([chatDataMiddleware])
  .handler(async ({ context }): Promise<{ canManage: boolean; channels: ChannelSummary[] }> => {
    const { actor, q } = await actorFor(context.userId);
    return { canManage: canManageChannels(actor), channels: await listChannels(q, actor) };
  });

export const listChatTopics = createServerFn({ method: "GET" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ channelId: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<TopicSummary[]> => {
    const { actor, q } = await actorFor(context.userId);
    return listTopics(q, actor, data.channelId);
  });

export const listChatTopicMessages = createServerFn({ method: "GET" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ topicId: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<ChatChannelMessage[]> => {
    const { actor, q } = await actorFor(context.userId);
    return withNames(await listTopicMessages(q, actor, data.topicId));
  });

export const listChatChannelMembers = createServerFn({ method: "GET" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ channelId: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<string[]> => {
    const { actor, q } = await actorFor(context.userId);
    return listChannelMemberIds(q, actor, data.channelId);
  });

export const createChatChannel = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(
    z.object({
      name: nameInput,
      description: descriptionInput,
      visibility: z.enum(["public", "private"]),
    }),
  )
  .handler(async ({ context, data }): Promise<ChannelSummary> => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    return withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return createChannel(q, actor, data);
    });
  });

export const renameChatChannel = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(
    z.object({
      channelId: z.number().int().positive(),
      name: nameInput,
      description: descriptionInput,
    }),
  )
  .handler(async ({ context, data }): Promise<ChannelSummary> => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    return withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return renameChannel(q, actor, data);
    });
  });

export const archiveChatChannel = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ channelId: z.number().int().positive(), archived: z.boolean() }))
  .handler(async ({ context, data }): Promise<ChannelSummary> => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    return withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return setChannelArchived(q, actor, data.channelId, data.archived);
    });
  });

export const joinChatChannel = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ channelId: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<ChannelSummary> => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    return withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return joinChannel(q, actor, data.channelId);
    });
  });

export const setChatChannelMembers = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(
    z.object({
      channelId: z.number().int().positive(),
      userIds: z.array(z.string().min(1)).max(200),
    }),
  )
  .handler(async ({ context, data }): Promise<{ userIds: string[] }> => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    const staffIds = await staffIdsFor(actor);
    const userIds = await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return setChannelMembers(q, actor, data.channelId, data.userIds, staffIds);
    });
    return { userIds };
  });

export const startChatTopic = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ channelId: z.number().int().positive(), title: titleInput, body: bodyInput }))
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    const staffIds = await staffIdsFor(actor);
    const started = await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      const made = await startTopic(q, actor, data, staffIds);
      return { topic: made.topic, messages: await withNames(made.messages) };
    });
    const { emitTopicChange } = await import("@/lib/chat-live");
    const { parseMentions } = await import("@/lib/chat-channels-core");
    const sql = await getSql();
    await emitTopicChange(sql, actor, started.topic.id, data.body, parseMentions(data.body).map((item) => item.userId));
    return started;
  });

export const replyChatTopic = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ topicId: z.number().int().positive(), body: bodyInput }))
  .handler(async ({ context, data }): Promise<ChatChannelMessage[]> => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    const staffIds = await staffIdsFor(actor);
    const posts = await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return replyTopic(q, actor, data, staffIds);
    });
    const named = await withNames(posts);
    const { emitTopicChange } = await import("@/lib/chat-live");
    const { parseMentions } = await import("@/lib/chat-channels-core");
    const sql = await getSql();
    await emitTopicChange(sql, actor, data.topicId, data.body, parseMentions(data.body).map((item) => item.userId));
    return named;
  });

export const renameChatTopic = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ topicId: z.number().int().positive(), title: titleInput }))
  .handler(async ({ context, data }): Promise<TopicSummary> => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    return withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return renameTopic(q, actor, data.topicId, data.title);
    });
  });

export const moveChatMessage = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ messageId: z.number().int().positive(), topicId: z.number().int().positive() }))
  .handler(async ({ context, data }): Promise<ChatChannelMessage> => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    const post = await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return moveMessage(q, actor, data.messageId, data.topicId);
    });
    const [named] = await withNames([post]);
    return named;
  });

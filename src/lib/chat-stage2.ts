import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { chatDataMiddleware, requireModuleEdit } from "@/lib/module-access";
import { actorFor, staffIdsFor } from "@/lib/chat-channels";
import {
  deleteChannelMessage,
  editChannelMessage,
  markTopicRead,
  searchChannelMessages,
} from "@/lib/chat-channels-core";
import { saveChatAttachment } from "@/lib/chat-files";
import {
  deleteThreadMessage,
  editThreadMessage,
  markThreadRead,
  searchThreadMessages,
} from "@/lib/chat-stage2-core";
import { getSql, withTransaction } from "@/lib/db";
import type { Query } from "@/lib/chat-channels-core";

const bodyInput = z.string().min(1).max(4000);

export const searchChat = createServerFn({ method: "GET" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ term: z.string().min(2).max(80) }))
  .handler(async ({ context, data }) => {
    const { actor, q } = await actorFor(context.userId);
    const [channels, threads] = await Promise.all([
      searchChannelMessages(q, actor, data.term),
      searchThreadMessages(q, actor, data.term),
    ]);
    return [...channels, ...threads].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 40);
  });

export const editChatChannelMessage = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ messageId: z.number().int().positive(), body: bodyInput }))
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    const staffIds = await staffIdsFor(actor);
    const post = await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return editChannelMessage(q, actor, data.messageId, data.body, staffIds);
    });
    const { emitTopicChange } = await import("@/lib/chat-live");
    const sql = await getSql();
    await emitTopicChange(sql, actor, post.topicId, data.body, post.mentions.map((item) => item.userId));
    return post;
  });

export const deleteChatChannelMessage = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ messageId: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    const post = await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return deleteChannelMessage(q, actor, data.messageId);
    });
    const { emitTopicChange } = await import("@/lib/chat-live");
    const sql = await getSql();
    await emitTopicChange(sql, actor, post.topicId, "", []);
    return post;
  });

export const editChatThreadMessage = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ messageId: z.number().int().positive(), body: bodyInput }))
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    const staffIds = await staffIdsFor(actor);
    await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      await editThreadMessage(q, actor, data.messageId, data.body, staffIds);
    });
    const { emitThreadChange } = await import("@/lib/chat-live");
    const { parseMentions } = await import("@/lib/chat-channels-core");
    const sql = await getSql();
    const rows = await sql.query<{ conversation_id: number }>(`select conversation_id from chat_messages where id = $1`, [data.messageId]);
    if (rows[0]) {
      await emitThreadChange(sql, actor, Number(rows[0].conversation_id), data.body, parseMentions(data.body).map((item) => item.userId));
    }
    return { ok: true as const };
  });

export const deleteChatThreadMessage = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ messageId: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    const sql = await getSql();
    const rows = await sql.query<{ conversation_id: number }>(`select conversation_id from chat_messages where id = $1`, [data.messageId]);
    await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      await deleteThreadMessage(q, actor, data.messageId);
    });
    if (rows[0]) {
      const { emitThreadChange } = await import("@/lib/chat-live");
      await emitThreadChange(sql, actor, Number(rows[0].conversation_id), "", []);
    }
    return { ok: true as const };
  });

export const markChatTopicRead = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ topicId: z.number().int().positive(), messageId: z.number().int().nonnegative() }))
  .handler(async ({ context, data }) => {
    const { actor, q } = await actorFor(context.userId);
    await markTopicRead(q, actor, data.topicId, data.messageId);
    return { ok: true as const };
  });

export const markChatThreadRead = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(z.object({ conversationId: z.number().int().positive(), messageId: z.number().int().nonnegative() }))
  .handler(async ({ context, data }) => {
    const { actor, q } = await actorFor(context.userId);
    await markThreadRead(q, actor, data.conversationId, data.messageId);
    return { ok: true as const };
  });

export const uploadChatFile = createServerFn({ method: "POST" })
  .middleware([chatDataMiddleware])
  .inputValidator(
    z.object({
      surface: z.enum(["channel", "thread"]),
      topicId: z.number().int().positive().optional(),
      conversationId: z.number().int().positive().optional(),
      filename: z.string().min(1).max(180),
      contentType: z.string().max(120).optional(),
      caption: z.string().max(4000).optional(),
      bytes: z.string().min(1).max(35_000_000),
    }),
  )
  .handler(async ({ context, data }) => {
    await requireModuleEdit(context.userId, "chat", "Chat");
    const { actor } = await actorFor(context.userId);
    const sql = await getSql();
    const bytes = Buffer.from(data.bytes, "base64");
    const saved = await saveChatAttachment(sql, actor, {
      bytes,
      filename: data.filename,
      contentType: data.contentType || "application/octet-stream",
      surface: data.surface,
      topicId: data.topicId,
      conversationId: data.conversationId,
      caption: data.caption,
    });
    if (data.surface === "channel" && data.topicId) {
      const { emitTopicChange } = await import("@/lib/chat-live");
      await emitTopicChange(sql, actor, data.topicId, data.filename, []);
    }
    if (data.surface === "thread" && data.conversationId) {
      const { emitThreadChange } = await import("@/lib/chat-live");
      await emitThreadChange(sql, actor, data.conversationId, data.filename, []);
    }
    return saved;
  });

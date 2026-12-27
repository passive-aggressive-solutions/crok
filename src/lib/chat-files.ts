/**
 * Chat attachments. The scan runs inside putModuleFile before the volume write.
 */
import { ChannelError, prepareChannelFile, recordChannelFile, type ChannelActor, type Query } from "./chat-channels-core.ts";
import { prepareThreadFile, recordThreadFile } from "./chat-stage2-core.ts";
import { getModuleFile, putModuleFile } from "./module-volume.ts";
import type { Sql } from "./db.ts";

export const CHAT_FILE_MAX = 25 * 1024 * 1024;
export const CHAT_FILE_TOO_BIG = "That file is over 25 MB.";
export const CHAT_FILE_EMPTY = "That file is empty.";

export function chatFilename(name: string): string {
  const base = name.split(/[/\\]/).pop()?.replace(/[\r\n\0]/g, "").trim() ?? "";
  const clean = base.slice(0, 180);
  return clean || "file";
}

export async function saveChatAttachment(
  sql: Sql,
  actor: ChannelActor,
  input: {
    bytes: Buffer;
    filename: string;
    contentType: string;
    surface: "channel" | "thread";
    topicId?: number;
    conversationId?: number;
    caption?: string;
  },
): Promise<{ messageId: number; attachmentId: number }> {
  if (!input.bytes.length) throw new ChannelError(CHAT_FILE_EMPTY);
  if (input.bytes.length > CHAT_FILE_MAX) throw new ChannelError(CHAT_FILE_TOO_BIG);
  const filename = chatFilename(input.filename);
  const contentType = (input.contentType || "application/octet-stream").slice(0, 120) || "application/octet-stream";
  const caption = (input.caption || "").trim();
  const body = caption || filename;
  const q: Query = (text, params) => sql.query(text, params);
  if (input.surface === "channel") {
    if (!input.topicId) throw new ChannelError("Topic not found.");
    const target = await prepareChannelFile(q, actor, input.topicId);
    const stored = await putModuleFile(sql, { moduleId: "chat", shopId: actor.shopId, bytes: input.bytes });
    return recordChannelFile(q, actor, {
      channelId: target.channelId,
      topicId: target.topicId,
      body,
      filename,
      contentType,
      sizeBytes: input.bytes.length,
      sha256: stored.sha256,
      volumeId: stored.volumeId,
      volumeKey: stored.id,
    });
  }
  if (!input.conversationId) throw new ChannelError("Thread not found.");
  const thread = await prepareThreadFile(q, actor, input.conversationId);
  const stored = await putModuleFile(sql, { moduleId: "chat", shopId: thread.shopId, bytes: input.bytes });
  return recordThreadFile(q, actor, {
    conversationId: input.conversationId,
    shopId: thread.shopId,
    body,
    filename,
    contentType,
    sizeBytes: input.bytes.length,
    sha256: stored.sha256,
    volumeId: stored.volumeId,
    volumeKey: stored.id,
  });
}

export async function openChatAttachment(
  sql: Sql,
  actor: ChannelActor,
  attachmentId: number,
): Promise<{ filename: string; contentType: string; bytes: Buffer }> {
  const { visibleChatFile } = await import("./chat-stage2-core.ts");
  const q: Query = (text, params) => sql.query(text, params);
  const file = await visibleChatFile(q, actor, attachmentId);
  const shops = new Set(actor.shopIds);
  const sameShop = shops.has(file.shopId) || actor.shopId === file.shopId;
  const bytes = await getModuleFile(sql, {
    moduleId: "chat",
    volumeId: file.volumeId,
    shopId: file.shopId,
    callerShopId: sameShop ? file.shopId : actor.shopId,
    id: file.volumeKey,
    // Company channel files are readable across shops the caller can see the channel from.
    bypass: !sameShop,
  });
  return { filename: file.filename, contentType: file.contentType, bytes };
}

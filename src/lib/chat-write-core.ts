/**
 * Chat writes that a view grant must not perform. The server functions call these
 * after the same edit check. Reads stay on the chat screen gate.
 */
import { assertModuleEdit, type ModuleCaller } from "./module-grant-core.ts";

export type RowQuery = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export async function openDirectFor(
  me: ModuleCaller,
  q: RowQuery,
  input: { shopId: string; userId: string; otherUserId: string },
): Promise<number> {
  assertModuleEdit(me, "chat", "Chat");
  if (input.otherUserId === input.userId) throw new Error("That is you.");
  const existing = await q<{ id: number }>(
    `select c.id
     from chat_conversations c
     join chat_members a on a.conversation_id = c.id and a.user_id = $1
     join chat_members b on b.conversation_id = c.id and b.user_id = $2
     where c.shop_id = $3 and c.kind = 'direct'
       and (select count(*) from chat_members m where m.conversation_id = c.id) = 2
     limit 1`,
    [input.userId, input.otherUserId, input.shopId],
  );
  if (existing[0]) return Number(existing[0].id);
  const row = await q<{ id: number }>(
    `insert into chat_conversations (shop_id, kind, title, created_by)
     values ($1, 'direct', '', $2) returning id`,
    [input.shopId, input.userId],
  );
  const id = Number(row[0]?.id);
  await q(`insert into chat_members (conversation_id, user_id) values ($1, $2), ($1, $3)`, [
    id,
    input.userId,
    input.otherUserId,
  ]);
  return id;
}

export async function openGroupFor(
  me: ModuleCaller,
  q: RowQuery,
  input: { shopId: string; userId: string; title: string; userIds: string[]; cap: number },
): Promise<number> {
  assertModuleEdit(me, "chat", "Chat");
  const ids = [...new Set([input.userId, ...input.userIds])].slice(0, input.cap);
  const row = await q<{ id: number }>(
    `insert into chat_conversations (shop_id, kind, title, created_by)
     values ($1, 'group', $2, $3) returning id`,
    [input.shopId, input.title.trim(), input.userId],
  );
  const id = Number(row[0]?.id);
  for (const uid of ids) {
    await q(`insert into chat_members (conversation_id, user_id) values ($1, $2) on conflict do nothing`, [id, uid]);
  }
  return id;
}

export async function insertChatMessage(
  me: ModuleCaller,
  q: RowQuery,
  input: { conversationId: number; userId: string; kind: string; body: string },
): Promise<number> {
  assertModuleEdit(me, "chat", "Chat");
  const posted = await q<{ id: number }>(
    `insert into chat_messages (conversation_id, user_id, kind, body) values ($1, $2, $3, $4) returning id`,
    [input.conversationId, input.userId, input.kind, input.body],
  );
  return Number(posted[0]?.id);
}

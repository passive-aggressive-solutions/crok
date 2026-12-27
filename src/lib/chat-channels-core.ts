/**
 * Company channels and topics for Chat.
 *
 * A channel belongs to one company. shop_id empty means the whole company.
 * A non-empty shop_id is limited to people who can access that shop. Every
 * read filters company and shop, so another company or a shop the caller
 * cannot access answers the same not-found as a missing id.
 *
 * Stage 3 (live updates and browser notifications) should replace the poll.
 * Direct and group threads stay in chat.ts. Edit, delete, search, mentions,
 * and unread for channel messages live in this file.
 */

export type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export const CHANNEL_NAME_MAX = 80;
export const CHANNEL_DESCRIPTION_MAX = 500;
export const TOPIC_TITLE_MAX = 120;
export const MESSAGE_MAX = 4000;
export const GENERAL_CHANNEL = "general";
export const GENERAL_DESCRIPTION = "Company-wide board.";

export const CHANNEL_NOT_FOUND = "Channel not found.";
export const TOPIC_NOT_FOUND = "Topic not found.";
export const MESSAGE_NOT_FOUND = "Message not found.";
export const MANAGE_REFUSED = "Only an owner or admin can change channels.";
export const ARCHIVED_CHANNEL = "That channel is archived.";
export const JOIN_BEFORE_POST = "Join the channel before posting.";
export const NAME_TAKEN = "A channel with that name already exists.";
export const STAFF_REFUSED = "That person is not in a shop you can access.";
export const PRIVATE_MEMBERSHIP = "An owner or admin adds people to a private channel.";
export const PUBLIC_MEMBERSHIP = "People join a public channel themselves.";
export const EDIT_REFUSED = "You can edit your own messages.";
export const DELETE_REFUSED = "You can delete your own messages.";
export const DELETED_PLACEHOLDER = "This message was deleted.";
export const SEARCH_TOO_SHORT = "Type at least 2 characters.";

const MENTION_RE = /@\[([^\]\n]{1,80})\]\(([^)\s]{1,64})\)/g;

/** Mentions typed from the staff list: @[Name](userId). */
export function parseMentions(body: string): { name: string; userId: string }[] {
  const seen = new Set<string>();
  const out: { name: string; userId: string }[] = [];
  for (const match of body.matchAll(MENTION_RE)) {
    const userId = match[2].trim();
    const name = match[1].trim();
    if (!userId || !name || seen.has(userId)) continue;
    seen.add(userId);
    out.push({ name, userId });
  }
  return out;
}

export class ChannelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChannelError";
  }
}

export type ChannelActor = {
  userId: string;
  companyId: string;
  /** Shops this person may access. Empty means no shop access. */
  shopIds: readonly string[];
  /** Shop stamped on rows they write. */
  shopId: string;
  role: string;
  isOwner: boolean;
  isDeveloper: boolean;
};

export type ChannelVisibility = "public" | "private";

export type ChannelSummary = {
  id: number;
  name: string;
  description: string;
  visibility: ChannelVisibility;
  archived: boolean;
  joined: boolean;
  topicCount: number;
  lastActivity: string | null;
  unreadCount: number;
};

export type TopicSummary = {
  id: number;
  channelId: number;
  title: string;
  replyCount: number;
  messageCount: number;
  lastActivity: string;
  unreadCount: number;
};

export type ChatAttachmentRef = {
  id: number;
  filename: string;
  sizeBytes: number;
  contentType: string;
};

export type ChannelPost = {
  id: number;
  channelId: number;
  topicId: number;
  userId: string;
  body: string;
  createdAt: string;
  editedAt: string | null;
  deleted: boolean;
  mentions: { userId: string }[];
  attachments: ChatAttachmentRef[];
};

export type SearchHit = {
  surface: "channel" | "thread";
  messageId: number;
  channelId: number | null;
  topicId: number | null;
  conversationId: number | null;
  title: string;
  body: string;
  createdAt: string;
};

type ChannelRow = {
  id: number;
  company_id: string;
  shop_id: string;
  name: string;
  description: string;
  visibility: string;
  archived: boolean | string | number;
  joined?: boolean | string | number;
  topic_count?: number | string;
  last_activity?: unknown;
  unread_count?: number | string;
};

type TopicRow = {
  id: number;
  channel_id: number;
  title: string;
  message_count: number | string;
  last_activity_at: unknown;
  unread_count?: number | string;
};

type PostRow = {
  id: number;
  channel_id: number;
  topic_id: number;
  user_id: string;
  body: string;
  created_at: unknown;
  edited_at?: unknown;
  deleted_at?: unknown;
};

/** Owner, admin, or the install developer. Estimators and viewers cannot. */
export function canManageChannels(actor: { role: string; isOwner: boolean; isDeveloper: boolean }): boolean {
  if (actor.isOwner || actor.isDeveloper) return true;
  const role = actor.role.trim().toLowerCase();
  return role === "owner" || role === "admin";
}

function shopsOf(actor: ChannelActor): string[] {
  return [...new Set(actor.shopIds.map((shop) => shop.trim()).filter(Boolean))];
}

function asBool(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1;
}

function stamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (value == null || value === "") return "";
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function isDuplicate(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === "23505" || /duplicate key value/i.test(String((err as Error)?.message ?? err));
}

function cleanName(raw: string, max: number, label: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > max || /[\r\n]/.test(raw)) {
    throw new ChannelError(`${label} needs 1 to ${max} characters.`);
  }
  return name;
}

function cleanDescription(raw: string): string {
  const description = raw.trim();
  if (description.length > CHANNEL_DESCRIPTION_MAX) {
    throw new ChannelError(`Description needs at most ${CHANNEL_DESCRIPTION_MAX} characters.`);
  }
  return description;
}

function cleanBody(raw: string): string {
  const body = raw.trim();
  if (!body || body.length > MESSAGE_MAX) {
    throw new ChannelError(`A message needs 1 to ${MESSAGE_MAX} characters.`);
  }
  return body;
}

function assertManage(actor: ChannelActor) {
  if (!canManageChannels(actor)) throw new ChannelError(MANAGE_REFUSED);
}

/**
 * Company for this person's shops. A company row whose shop_id is one of
 * theirs wins. Otherwise the only (or first) company row, or "1" when the
 * table is empty. Callers still pass that id into every channel statement.
 */
export async function resolveCompanyId(q: Query, shopIds: readonly string[]): Promise<string> {
  const shops = [...new Set(shopIds.map((shop) => shop.trim()).filter(Boolean))];
  const matched = await q<{ id: string }>(
    `select id::text as id from company
      where shop_id <> '' and shop_id = any($1::text[])
      order by id
      limit 1`,
    [shops],
  );
  if (matched[0]?.id) return String(matched[0].id);
  const any = await q<{ id: string }>(`select id::text as id from company order by id limit 1`);
  return any[0]?.id ? String(any[0].id) : "1";
}

/** Insert #general when this company does not have one. Does not write messages. */
export async function ensureGeneralChannel(q: Query, companyId: string): Promise<number> {
  const company = companyId.trim();
  if (!company) throw new ChannelError(CHANNEL_NOT_FOUND);
  const existing = await q<{ id: number }>(
    `select id from chat_channel
      where company_id = $1 and lower(btrim(name)) = $2
      limit 1`,
    [company, GENERAL_CHANNEL],
  );
  if (existing[0]) return Number(existing[0].id);
  try {
    const inserted = await q<{ id: number }>(
      `insert into chat_channel (company_id, shop_id, name, description, visibility, archived, created_by)
       values ($1, '', $2, $3, 'public', false, '')
       returning id`,
      [company, GENERAL_CHANNEL, GENERAL_DESCRIPTION],
    );
    return Number(inserted[0].id);
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    const again = await q<{ id: number }>(
      `select id from chat_channel
        where company_id = $1 and lower(btrim(name)) = $2
        limit 1`,
      [company, GENERAL_CHANNEL],
    );
    if (!again[0]) throw err;
    return Number(again[0].id);
  }
}

function scope(actor: ChannelActor) {
  const shops = shopsOf(actor);
  return {
    shops,
    hasShop: shops.length > 0,
    manage: canManageChannels(actor),
  };
}

const CHANNEL_WHERE = `
  c.company_id = $1
  and (
    ($2::bool and c.shop_id = '')
    or c.shop_id = any($3::text[])
  )
  and (
    (c.visibility = 'public' and c.archived = false)
    or $4::bool
    or exists (
      select 1 from chat_channel_member m
      where m.channel_id = c.id and m.user_id = $5
    )
  )
`;

function toSummary(row: ChannelRow): ChannelSummary {
  const last = stamp(row.last_activity);
  return {
    id: Number(row.id),
    name: row.name,
    description: row.description ?? "",
    visibility: row.visibility === "private" ? "private" : "public",
    archived: asBool(row.archived),
    joined: asBool(row.joined),
    topicCount: Number(row.topic_count ?? 0),
    lastActivity: last || null,
    unreadCount: Number(row.unread_count ?? 0),
  };
}

const CHANNEL_SELECT = `
  select c.id, c.company_id, c.shop_id, c.name, c.description, c.visibility, c.archived,
         exists (
           select 1 from chat_channel_member m
           where m.channel_id = c.id and m.user_id = $5
         ) as joined,
         (select count(*)::int from chat_topic t where t.channel_id = c.id and t.company_id = c.company_id) as topic_count,
         (select max(t.last_activity_at) from chat_topic t where t.channel_id = c.id and t.company_id = c.company_id) as last_activity,
         (
           select coalesce(sum(topic_unread), 0)::int from (
             select (
               select count(*)::int from chat_channel_message m
               where m.topic_id = t.id and m.company_id = c.company_id
                 and m.deleted_at is null and m.user_id <> $5
                 and m.id > coalesce((
                   select r.last_read_message_id from chat_read r
                   where r.user_id = $5 and r.surface = 'topic' and r.target_id = t.id
                 ), 0)
             ) as topic_unread
             from chat_topic t
             where t.channel_id = c.id and t.company_id = c.company_id
           ) unread_rows
         ) as unread_count
    from chat_channel c
`;

export async function listChannels(q: Query, actor: ChannelActor): Promise<ChannelSummary[]> {
  await ensureGeneralChannel(q, actor.companyId);
  const { shops, hasShop, manage } = scope(actor);
  const rows = await q<ChannelRow>(
    `${CHANNEL_SELECT}
      where ${CHANNEL_WHERE}
      order by c.archived asc, coalesce(
        (select max(t.last_activity_at) from chat_topic t where t.channel_id = c.id and t.company_id = c.company_id),
        c.updated_at
      ) desc, lower(c.name) asc
      limit 100`,
    [actor.companyId, hasShop, shops, manage, actor.userId],
  );
  return rows.map(toSummary);
}

async function requireChannel(q: Query, actor: ChannelActor, channelId: number): Promise<ChannelRow> {
  const { shops, hasShop, manage } = scope(actor);
  const rows = await q<ChannelRow>(
    `${CHANNEL_SELECT}
      where c.id = $6 and ${CHANNEL_WHERE}
      limit 1`,
    [actor.companyId, hasShop, shops, manage, actor.userId, channelId],
  );
  if (!rows[0]) throw new ChannelError(CHANNEL_NOT_FOUND);
  return rows[0];
}

async function isMember(q: Query, channelId: number, userId: string): Promise<boolean> {
  const rows = await q<{ n: number }>(
    `select count(*)::int as n from chat_channel_member where channel_id = $1 and user_id = $2`,
    [channelId, userId],
  );
  return Number(rows[0]?.n) > 0;
}

async function addMember(q: Query, channelId: number, userId: string, shopId: string) {
  await q(
    `insert into chat_channel_member (channel_id, user_id, shop_id)
     values ($1, $2, $3)
     on conflict (channel_id, user_id) do nothing`,
    [channelId, userId, shopId],
  );
}

function assertCanPost(row: ChannelRow, joined: boolean) {
  if (asBool(row.archived)) throw new ChannelError(ARCHIVED_CHANNEL);
  if (!joined) throw new ChannelError(JOIN_BEFORE_POST);
}

export async function createChannel(
  q: Query,
  actor: ChannelActor,
  input: { name: string; description: string; visibility: ChannelVisibility },
): Promise<ChannelSummary> {
  assertManage(actor);
  if (!shopsOf(actor).length) throw new ChannelError(CHANNEL_NOT_FOUND);
  const name = cleanName(input.name, CHANNEL_NAME_MAX, "A channel name");
  const description = cleanDescription(input.description);
  const visibility: ChannelVisibility = input.visibility === "private" ? "private" : "public";
  let id = 0;
  try {
    const inserted = await q<{ id: number }>(
      `insert into chat_channel (company_id, shop_id, name, description, visibility, archived, created_by)
       values ($1, '', $2, $3, $4, false, $5)
       returning id`,
      [actor.companyId, name, description, visibility, actor.userId],
    );
    id = Number(inserted[0].id);
  } catch (err) {
    if (isDuplicate(err)) throw new ChannelError(NAME_TAKEN);
    throw err;
  }
  await addMember(q, id, actor.userId, actor.shopId);
  return requireChannel(q, actor, id).then(toSummary);
}

export async function renameChannel(
  q: Query,
  actor: ChannelActor,
  input: { channelId: number; name: string; description: string },
): Promise<ChannelSummary> {
  assertManage(actor);
  const row = await requireChannel(q, actor, input.channelId);
  const name = cleanName(input.name, CHANNEL_NAME_MAX, "A channel name");
  const description = cleanDescription(input.description);
  try {
    await q(
      `update chat_channel
          set name = $1, description = $2, updated_at = now()
        where id = $3 and company_id = $4`,
      [name, description, row.id, actor.companyId],
    );
  } catch (err) {
    if (isDuplicate(err)) throw new ChannelError(NAME_TAKEN);
    throw err;
  }
  return requireChannel(q, actor, Number(row.id)).then(toSummary);
}

export async function setChannelArchived(q: Query, actor: ChannelActor, channelId: number, archived: boolean): Promise<ChannelSummary> {
  assertManage(actor);
  const row = await requireChannel(q, actor, channelId);
  await q(
    `update chat_channel set archived = $1, updated_at = now() where id = $2 and company_id = $3`,
    [archived, row.id, actor.companyId],
  );
  return requireChannel(q, actor, Number(row.id)).then(toSummary);
}

export async function joinChannel(q: Query, actor: ChannelActor, channelId: number): Promise<ChannelSummary> {
  const row = await requireChannel(q, actor, channelId);
  if (row.visibility !== "public") throw new ChannelError(PRIVATE_MEMBERSHIP);
  if (asBool(row.archived)) throw new ChannelError(ARCHIVED_CHANNEL);
  await addMember(q, Number(row.id), actor.userId, actor.shopId);
  return requireChannel(q, actor, Number(row.id)).then(toSummary);
}

export async function listChannelMemberIds(q: Query, actor: ChannelActor, channelId: number): Promise<string[]> {
  const row = await requireChannel(q, actor, channelId);
  if (row.visibility === "private" && !canManageChannels(actor) && !asBool(row.joined)) {
    throw new ChannelError(CHANNEL_NOT_FOUND);
  }
  const members = await q<{ user_id: string }>(
    `select user_id from chat_channel_member where channel_id = $1 order by joined_at, user_id`,
    [row.id],
  );
  return members.map((member) => member.user_id);
}

/**
 * Replace private-channel membership. Newly added people must be in staffIds
 * (the shops the caller can access). People already on the channel can stay.
 */
export async function setChannelMembers(
  q: Query,
  actor: ChannelActor,
  channelId: number,
  userIds: readonly string[],
  staffIds: readonly string[],
): Promise<string[]> {
  assertManage(actor);
  const row = await requireChannel(q, actor, channelId);
  if (row.visibility !== "private") throw new ChannelError(PUBLIC_MEMBERSHIP);
  const next = [...new Set(userIds.map((id) => id.trim()).filter(Boolean))];
  const staff = new Set(staffIds.map((id) => id.trim()).filter(Boolean));
  staff.add(actor.userId);
  const current = await q<{ user_id: string }>(
    `select user_id from chat_channel_member where channel_id = $1`,
    [row.id],
  );
  const have = new Set(current.map((member) => member.user_id));
  for (const id of next) {
    if (!have.has(id) && !staff.has(id)) throw new ChannelError(STAFF_REFUSED);
  }
  await q(`delete from chat_channel_member where channel_id = $1 and not (user_id = any($2::text[]))`, [
    row.id,
    next,
  ]);
  for (const id of next) {
    if (!have.has(id)) await addMember(q, Number(row.id), id, actor.shopId);
  }
  return listChannelMemberIds(q, actor, Number(row.id));
}

function toTopic(row: TopicRow): TopicSummary {
  const messageCount = Number(row.message_count ?? 0);
  return {
    id: Number(row.id),
    channelId: Number(row.channel_id),
    title: row.title,
    messageCount,
    replyCount: Math.max(0, messageCount - 1),
    lastActivity: stamp(row.last_activity_at),
    unreadCount: Number(row.unread_count ?? 0),
  };
}

async function listTopicsFor(q: Query, actor: ChannelActor, channelId: number): Promise<TopicSummary[]> {
  const rows = await q<TopicRow>(
    `select t.id, t.channel_id, t.title, t.last_activity_at,
            (select count(*)::int from chat_channel_message m
              where m.topic_id = t.id and m.company_id = t.company_id) as message_count,
            (select count(*)::int from chat_channel_message m
              where m.topic_id = t.id and m.company_id = t.company_id
                and m.deleted_at is null and m.user_id <> $3
                and m.id > coalesce((
                  select r.last_read_message_id from chat_read r
                  where r.user_id = $3 and r.surface = 'topic' and r.target_id = t.id
                ), 0)) as unread_count
       from chat_topic t
      where t.channel_id = $1 and t.company_id = $2
      order by t.last_activity_at desc, t.id desc`,
    [channelId, actor.companyId, actor.userId],
  );
  return rows.map(toTopic);
}

export async function listTopics(q: Query, actor: ChannelActor, channelId: number): Promise<TopicSummary[]> {
  const row = await requireChannel(q, actor, channelId);
  return listTopicsFor(q, actor, Number(row.id));
}

async function requireTopic(q: Query, actor: ChannelActor, topicId: number): Promise<{ channel: ChannelRow; topicId: number; title: string }> {
  const found = await q<{ id: number; channel_id: number; title: string }>(
    `select id, channel_id, title from chat_topic where id = $1 and company_id = $2 limit 1`,
    [topicId, actor.companyId],
  );
  if (!found[0]) throw new ChannelError(TOPIC_NOT_FOUND);
  let channel: ChannelRow;
  try {
    channel = await requireChannel(q, actor, Number(found[0].channel_id));
  } catch (err) {
    if (err instanceof ChannelError && err.message === CHANNEL_NOT_FOUND) throw new ChannelError(TOPIC_NOT_FOUND);
    throw err;
  }
  return { channel, topicId: Number(found[0].id), title: found[0].title };
}

function toPost(
  row: PostRow,
  mentions: { userId: string }[] = [],
  attachments: ChatAttachmentRef[] = [],
): ChannelPost {
  const deleted = row.deleted_at != null && String(row.deleted_at) !== "";
  const edited = stamp(row.edited_at);
  return {
    id: Number(row.id),
    channelId: Number(row.channel_id),
    topicId: Number(row.topic_id),
    userId: row.user_id,
    body: deleted ? "" : row.body,
    createdAt: stamp(row.created_at),
    editedAt: edited || null,
    deleted,
    mentions: deleted ? [] : mentions,
    attachments: deleted ? [] : attachments,
  };
}

async function decoratePosts(q: Query, rows: PostRow[]): Promise<ChannelPost[]> {
  const ids = rows.map((row) => Number(row.id));
  const mentions = ids.length
    ? await q<{ message_id: number; mentioned_user_id: string }>(
        `select message_id, mentioned_user_id from chat_mention
          where surface = 'channel' and message_id = any($1::int[])`,
        [ids],
      )
    : [];
  const files = ids.length
    ? await q<{ id: number; message_id: number; filename: string; size_bytes: number; content_type: string }>(
        `select id, message_id, filename, size_bytes, content_type from chat_attachment
          where surface = 'channel' and message_id = any($1::int[])
          order by id`,
        [ids],
      )
    : [];
  return rows.map((row) =>
    toPost(
      row,
      mentions.filter((item) => Number(item.message_id) === Number(row.id)).map((item) => ({ userId: item.mentioned_user_id })),
      files
        .filter((item) => Number(item.message_id) === Number(row.id))
        .map((item) => ({
          id: Number(item.id),
          filename: item.filename,
          sizeBytes: Number(item.size_bytes),
          contentType: item.content_type,
        })),
    ),
  );
}

export async function listTopicMessages(q: Query, actor: ChannelActor, topicId: number): Promise<ChannelPost[]> {
  const topic = await requireTopic(q, actor, topicId);
  const rows = await q<PostRow>(
    `select id, channel_id, topic_id, user_id, body, created_at, edited_at, deleted_at
       from chat_channel_message
      where topic_id = $1 and channel_id = $2 and company_id = $3
      order by id asc
      limit 500`,
    [topic.topicId, topic.channel.id, actor.companyId],
  );
  return decoratePosts(q, rows);
}

async function touchTopic(q: Query, topicId: number, companyId: string) {
  await q(
    `update chat_topic t
        set last_activity_at = coalesce(
              (select max(m.created_at) from chat_channel_message m where m.topic_id = t.id and m.company_id = t.company_id),
              t.created_at
            ),
            updated_at = now()
      where t.id = $1 and t.company_id = $2`,
    [topicId, companyId],
  );
}

async function touchChannel(q: Query, channelId: number, companyId: string) {
  await q(`update chat_channel set updated_at = now() where id = $1 and company_id = $2`, [channelId, companyId]);
}

export async function startTopic(
  q: Query,
  actor: ChannelActor,
  input: { channelId: number; title: string; body: string },
  staffIds?: readonly string[],
): Promise<{ topic: TopicSummary; messages: ChannelPost[] }> {
  const row = await requireChannel(q, actor, input.channelId);
  assertCanPost(row, await isMember(q, Number(row.id), actor.userId));
  const title = cleanName(input.title, TOPIC_TITLE_MAX, "A topic title");
  const body = cleanBody(input.body);
  const inserted = await q<{ id: number }>(
    `insert into chat_topic (channel_id, company_id, shop_id, title, created_by)
     values ($1, $2, $3, $4, $5)
     returning id`,
    [row.id, actor.companyId, actor.shopId, title, actor.userId],
  );
  const topicId = Number(inserted[0].id);
  const posted = await q<{ id: number }>(
    `insert into chat_channel_message (channel_id, topic_id, company_id, shop_id, user_id, body)
     values ($1, $2, $3, $4, $5, $6)
     returning id`,
    [row.id, topicId, actor.companyId, actor.shopId, actor.userId, body],
  );
  await writeChannelMentions(q, actor, Number(posted[0].id), Number(row.id), topicId, body, staffIds);
  await touchTopic(q, topicId, actor.companyId);
  await touchChannel(q, Number(row.id), actor.companyId);
  const topics = await listTopicsFor(q, actor, Number(row.id));
  const topic = topics.find((item) => item.id === topicId);
  if (!topic) throw new ChannelError(TOPIC_NOT_FOUND);
  return { topic, messages: await listTopicMessages(q, actor, topicId) };
}

export async function replyTopic(
  q: Query,
  actor: ChannelActor,
  input: { topicId: number; body: string },
  staffIds?: readonly string[],
): Promise<ChannelPost[]> {
  const topic = await requireTopic(q, actor, input.topicId);
  assertCanPost(topic.channel, await isMember(q, Number(topic.channel.id), actor.userId));
  const body = cleanBody(input.body);
  const posted = await q<{ id: number }>(
    `insert into chat_channel_message (channel_id, topic_id, company_id, shop_id, user_id, body)
     values ($1, $2, $3, $4, $5, $6)
     returning id`,
    [topic.channel.id, topic.topicId, actor.companyId, actor.shopId, actor.userId, body],
  );
  await writeChannelMentions(q, actor, Number(posted[0].id), Number(topic.channel.id), topic.topicId, body, staffIds);
  await touchTopic(q, topic.topicId, actor.companyId);
  await touchChannel(q, Number(topic.channel.id), actor.companyId);
  return listTopicMessages(q, actor, topic.topicId);
}

export async function renameTopic(q: Query, actor: ChannelActor, topicId: number, title: string): Promise<TopicSummary> {
  assertManage(actor);
  const topic = await requireTopic(q, actor, topicId);
  const next = cleanName(title, TOPIC_TITLE_MAX, "A topic title");
  await q(
    `update chat_topic set title = $1, updated_at = now() where id = $2 and company_id = $3`,
    [next, topic.topicId, actor.companyId],
  );
  const topics = await listTopicsFor(q, actor, Number(topic.channel.id));
  const found = topics.find((item) => item.id === topic.topicId);
  if (!found) throw new ChannelError(TOPIC_NOT_FOUND);
  return found;
}

export async function moveMessage(q: Query, actor: ChannelActor, messageId: number, topicId: number): Promise<ChannelPost> {
  assertManage(actor);
  const rows = await q<{ id: number; channel_id: number; topic_id: number }>(
    `select id, channel_id, topic_id from chat_channel_message
      where id = $1 and company_id = $2
      limit 1`,
    [messageId, actor.companyId],
  );
  if (!rows[0]) throw new ChannelError(MESSAGE_NOT_FOUND);
  let channel: ChannelRow;
  try {
    channel = await requireChannel(q, actor, Number(rows[0].channel_id));
  } catch (err) {
    if (err instanceof ChannelError) throw new ChannelError(MESSAGE_NOT_FOUND);
    throw err;
  }
  const dest = await q<{ id: number; channel_id: number }>(
    `select id, channel_id from chat_topic where id = $1 and company_id = $2 limit 1`,
    [topicId, actor.companyId],
  );
  if (!dest[0] || Number(dest[0].channel_id) !== Number(channel.id)) throw new ChannelError(TOPIC_NOT_FOUND);
  const fromId = Number(rows[0].topic_id);
  const toId = Number(dest[0].id);
  if (fromId !== toId) {
    await q(
      `update chat_channel_message set topic_id = $1 where id = $2 and company_id = $3 and channel_id = $4`,
      [toId, messageId, actor.companyId, channel.id],
    );
    await touchTopic(q, fromId, actor.companyId);
    await touchTopic(q, toId, actor.companyId);
    await touchChannel(q, Number(channel.id), actor.companyId);
  }
  const posts = await listTopicMessages(q, actor, toId);
  const post = posts.find((item) => item.id === Number(rows[0].id));
  if (!post) throw new ChannelError(MESSAGE_NOT_FOUND);
  return post;
}

async function writeChannelMentions(
  q: Query,
  actor: ChannelActor,
  messageId: number,
  channelId: number,
  topicId: number,
  body: string,
  staffIds?: readonly string[],
) {
  const allowed = staffIds ? new Set(staffIds) : null;
  const mentions = parseMentions(body).filter((item) => !allowed || allowed.has(item.userId) || item.userId === actor.userId);
  await q(`delete from chat_mention where surface = 'channel' and message_id = $1`, [messageId]);
  for (const mention of mentions) {
    await q(
      `insert into chat_mention (company_id, shop_id, surface, message_id, channel_id, topic_id, mentioned_user_id)
       values ($1, $2, 'channel', $3, $4, $5, $6)`,
      [actor.companyId, actor.shopId, messageId, channelId, topicId, mention.userId],
    );
  }
}

async function logChannelEvent(
  q: Query,
  actor: ChannelActor,
  messageId: number,
  action: "edit" | "delete",
  before: string,
  after: string,
) {
  await q(
    `insert into chat_message_event (company_id, shop_id, surface, message_id, action, actor_id, body_before, body_after)
     values ($1, $2, 'channel', $3, $4, $5, $6, $7)`,
    [actor.companyId, actor.shopId, messageId, action, actor.userId, before, after],
  );
}

type OwnedMessage = PostRow & { deleted_at: unknown };

async function visibleChannelMessage(q: Query, actor: ChannelActor, messageId: number): Promise<OwnedMessage> {
  const rows = await q<OwnedMessage>(
    `select id, channel_id, topic_id, user_id, body, created_at, edited_at, deleted_at
       from chat_channel_message
      where id = $1 and company_id = $2
      limit 1`,
    [messageId, actor.companyId],
  );
  if (!rows[0]) throw new ChannelError(MESSAGE_NOT_FOUND);
  try {
    await requireChannel(q, actor, Number(rows[0].channel_id));
  } catch (err) {
    if (err instanceof ChannelError) throw new ChannelError(MESSAGE_NOT_FOUND);
    throw err;
  }
  return rows[0];
}

export async function editChannelMessage(
  q: Query,
  actor: ChannelActor,
  messageId: number,
  body: string,
  staffIds?: readonly string[],
): Promise<ChannelPost> {
  const row = await visibleChannelMessage(q, actor, messageId);
  if (row.deleted_at) throw new ChannelError(MESSAGE_NOT_FOUND);
  if (row.user_id !== actor.userId) throw new ChannelError(EDIT_REFUSED);
  const next = cleanBody(body);
  await logChannelEvent(q, actor, Number(row.id), "edit", row.body, next);
  await q(
    `update chat_channel_message set body = $1, edited_at = now()
      where id = $2 and company_id = $3 and deleted_at is null`,
    [next, row.id, actor.companyId],
  );
  await writeChannelMentions(q, actor, Number(row.id), Number(row.channel_id), Number(row.topic_id), next, staffIds);
  const posts = await listTopicMessages(q, actor, Number(row.topic_id));
  const post = posts.find((item) => item.id === Number(row.id));
  if (!post) throw new ChannelError(MESSAGE_NOT_FOUND);
  return post;
}

export async function deleteChannelMessage(q: Query, actor: ChannelActor, messageId: number): Promise<ChannelPost> {
  const row = await visibleChannelMessage(q, actor, messageId);
  if (!row.deleted_at && row.user_id !== actor.userId && !canManageChannels(actor)) throw new ChannelError(DELETE_REFUSED);
  if (!row.deleted_at) {
    await logChannelEvent(q, actor, Number(row.id), "delete", row.body, "");
    await q(
      `update chat_channel_message set deleted_at = now(), deleted_by = $1
        where id = $2 and company_id = $3`,
      [actor.userId, row.id, actor.companyId],
    );
  }
  const posts = await listTopicMessages(q, actor, Number(row.topic_id));
  const post = posts.find((item) => item.id === Number(row.id));
  if (!post) throw new ChannelError(MESSAGE_NOT_FOUND);
  return post;
}

export async function markTopicRead(q: Query, actor: ChannelActor, topicId: number, messageId: number): Promise<void> {
  const topic = await requireTopic(q, actor, topicId);
  const readTo = Math.max(0, Math.floor(messageId));
  await q(
    `insert into chat_read (user_id, surface, target_id, company_id, shop_id, last_read_message_id, read_at)
     values ($1, 'topic', $2, $3, $4, $5, now())
     on conflict (user_id, surface, target_id) do update set
       last_read_message_id = greatest(chat_read.last_read_message_id, excluded.last_read_message_id),
       read_at = now()`,
    [actor.userId, topic.topicId, actor.companyId, actor.shopId, readTo],
  );
}

function searchLike(term: string): string {
  const clean = term.trim().slice(0, 80);
  if (clean.length < 2) throw new ChannelError(SEARCH_TOO_SHORT);
  return `%${clean.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

export async function searchChannelMessages(q: Query, actor: ChannelActor, term: string): Promise<SearchHit[]> {
  const like = searchLike(term);
  const { shops, hasShop, manage } = scope(actor);
  const rows = await q<{
    id: number;
    channel_id: number;
    topic_id: number;
    body: string;
    created_at: unknown;
    topic_title: string;
    channel_name: string;
  }>(
    `select m.id, m.channel_id, m.topic_id, m.body, m.created_at, t.title as topic_title, c.name as channel_name
       from chat_channel_message m
       join chat_topic t on t.id = m.topic_id and t.company_id = m.company_id
       join chat_channel c on c.id = m.channel_id and c.company_id = m.company_id
      where m.company_id = $1
        and m.deleted_at is null
        and m.body ilike $6 escape '\\'
        and (
          ($2::bool and c.shop_id = '')
          or c.shop_id = any($3::text[])
        )
        and (
          (c.visibility = 'public' and c.archived = false)
          or $4::bool
          or exists (
            select 1 from chat_channel_member mem
            where mem.channel_id = c.id and mem.user_id = $5
          )
        )
      order by m.id desc
      limit 40`,
    [actor.companyId, hasShop, shops, manage, actor.userId, like],
  );
  return rows.map((row) => ({
    surface: "channel" as const,
    messageId: Number(row.id),
    channelId: Number(row.channel_id),
    topicId: Number(row.topic_id),
    conversationId: null,
    title: `${row.channel_name} · ${row.topic_title}`,
    body: row.body,
    createdAt: stamp(row.created_at),
  }));
}

export async function assertChannelVisible(q: Query, actor: ChannelActor, channelId: number): Promise<void> {
  await requireChannel(q, actor, channelId);
}

export async function prepareChannelFile(q: Query, actor: ChannelActor, topicId: number): Promise<{ channelId: number; topicId: number }> {
  const topic = await requireTopic(q, actor, topicId);
  assertCanPost(topic.channel, await isMember(q, Number(topic.channel.id), actor.userId));
  return { channelId: Number(topic.channel.id), topicId: topic.topicId };
}

export async function recordChannelFile(
  q: Query,
  actor: ChannelActor,
  input: {
    channelId: number;
    topicId: number;
    body: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
    sha256: string;
    volumeId: number;
    volumeKey: string;
  },
): Promise<{ messageId: number; attachmentId: number }> {
  const posted = await q<{ id: number }>(
    `insert into chat_channel_message (channel_id, topic_id, company_id, shop_id, user_id, body)
     values ($1, $2, $3, $4, $5, $6)
     returning id`,
    [input.channelId, input.topicId, actor.companyId, actor.shopId, actor.userId, input.body],
  );
  const messageId = Number(posted[0].id);
  const file = await q<{ id: number }>(
    `insert into chat_attachment (
       company_id, shop_id, surface, channel_id, topic_id, message_id,
       filename, content_type, size_bytes, sha256, volume_id, volume_key, uploaded_by
     ) values ($1, $2, 'channel', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     returning id`,
    [
      actor.companyId,
      actor.shopId,
      input.channelId,
      input.topicId,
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
  await writeChannelMentions(q, actor, messageId, input.channelId, input.topicId, input.body);
  await touchTopic(q, input.topicId, actor.companyId);
  await touchChannel(q, input.channelId, actor.companyId);
  return { messageId, attachmentId: Number(file[0].id) };
}

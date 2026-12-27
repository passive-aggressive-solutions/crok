/**
 * Channel permissions, company and shop isolation, topic order, and moving a message.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  ARCHIVED_CHANNEL,
  CHANNEL_NOT_FOUND,
  GENERAL_CHANNEL,
  JOIN_BEFORE_POST,
  MANAGE_REFUSED,
  MESSAGE_NOT_FOUND,
  STAFF_REFUSED,
  TOPIC_NOT_FOUND,
  createChannel,
  ensureGeneralChannel,
  joinChannel,
  listChannels,
  listTopicMessages,
  listTopics,
  moveMessage,
  renameTopic,
  replyTopic,
  resolveCompanyId,
  setChannelArchived,
  setChannelMembers,
  startTopic,
  type ChannelActor,
  type Query,
} from "./chat-channels-core.ts";

function actor(over: Partial<ChannelActor> = {}): ChannelActor {
  return {
    userId: "ada",
    companyId: "1",
    shopIds: ["shop-a"],
    shopId: "shop-a",
    role: "admin",
    isOwner: false,
    isDeveloper: false,
    ...over,
  };
}

async function rejected(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error("expected a refusal");
}

describe("chat channels and topics", { concurrency: 1 }, () => {
  let q: Query;

  before(async () => {
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      create table company (
        id int primary key,
        name text not null default '',
        shop_id text not null default ''
      );
      insert into company (id, name, shop_id) values
        (1, 'Harbor', 'shop-a'),
        (2, 'Other Co', 'shop-b');
    `);
    const migration = readFileSync(join(import.meta.dirname, "../../migrations/0166_chat_channels.sql"), "utf8");
    const stage2 = readFileSync(join(import.meta.dirname, "../../migrations/0167_chat_stage2.sql"), "utf8");
    await db.exec("begin");
    await db.exec(migration);
    await db.exec(stage2);
    await db.exec("commit");
  });

  it("seeds one public general channel per company and no messages", async () => {
    const rows = await q<{ company_id: string; name: string; visibility: string; shop_id: string }>(
      `select company_id, name, visibility, shop_id from chat_channel order by company_id`,
    );
    assert.deepEqual(
      rows.map((row) => [row.company_id, row.name, row.visibility, row.shop_id]),
      [
        ["1", GENERAL_CHANNEL, "public", ""],
        ["2", GENERAL_CHANNEL, "public", ""],
      ],
    );
    const topics = await q<{ n: number }>(`select count(*)::int as n from chat_topic`);
    const messages = await q<{ n: number }>(`select count(*)::int as n from chat_channel_message`);
    assert.equal(Number(topics[0].n), 0);
    assert.equal(Number(messages[0].n), 0);
    const again = await ensureGeneralChannel(q, "1");
    const count = await q<{ n: number }>(
      `select count(*)::int as n from chat_channel where company_id = '1' and lower(name) = 'general'`,
    );
    assert.equal(Number(count[0].n), 1);
    assert.equal(again > 0, true);
  });

  it("resolves the company whose shop matches, otherwise the first company", async () => {
    assert.equal(await resolveCompanyId(q, ["shop-b"]), "2");
    assert.equal(await resolveCompanyId(q, ["shop-a"]), "1");
    assert.equal(await resolveCompanyId(q, ["shop-z"]), "1");
    assert.equal(await resolveCompanyId(q, []), "1");
  });

  it("refuses create and archive from a non-admin", async () => {
    const staff = actor({ userId: "bea", role: "estimator" });
    assert.equal(
      await rejected(createChannel(q, staff, { name: "field", description: "", visibility: "public" })),
      MANAGE_REFUSED,
    );
    const made = await createChannel(q, actor(), { name: "field", description: "Jobs", visibility: "public" });
    assert.equal(
      await rejected(setChannelArchived(q, staff, made.id, true)),
      MANAGE_REFUSED,
    );
    assert.equal(
      await rejected(setChannelArchived(q, actor({ userId: "cam", role: "project_manager" }), made.id, true)),
      MANAGE_REFUSED,
    );
    const owner = actor({ userId: "oak", role: "owner", isOwner: true });
    const named = await createChannel(q, owner, { name: "owners", description: "", visibility: "private" });
    assert.equal(named.visibility, "private");
    const archived = await setChannelArchived(q, actor(), made.id, true);
    assert.equal(archived.archived, true);
  });

  it("hides a private channel until the person is a member", async () => {
    const admin = actor();
    const staff = actor({ userId: "bea", role: "estimator" });
    const secret = await createChannel(q, admin, { name: "leads", description: "Bids", visibility: "private" });
    const staffList = await listChannels(q, staff);
    assert.equal(staffList.some((channel) => channel.id === secret.id), false);
    assert.equal(await rejected(listTopics(q, staff, secret.id)), CHANNEL_NOT_FOUND);
    assert.equal(
      await rejected(setChannelMembers(q, staff, secret.id, [staff.userId], [staff.userId])),
      MANAGE_REFUSED,
    );
    await setChannelMembers(q, admin, secret.id, [admin.userId, staff.userId], [admin.userId, staff.userId]);
    const after = await listChannels(q, staff);
    assert.equal(after.some((channel) => channel.name === "leads" && channel.joined), true);
    const outsider = "not-in-shop";
    assert.equal(
      await rejected(setChannelMembers(q, admin, secret.id, [admin.userId, outsider], [admin.userId, staff.userId])),
      STAFF_REFUSED,
    );
  });

  it("keeps another company's channels and messages hidden", async () => {
    const home = actor();
    const other = actor({ userId: "zoe", companyId: "2", shopIds: ["shop-b"], shopId: "shop-b", role: "owner", isOwner: true });
    const made = await createChannel(q, home, { name: "yard", description: "Harbor only", visibility: "public" });
    await joinChannel(q, home, made.id);
    const started = await startTopic(q, home, { channelId: made.id, title: "Gate", body: "Harbor gate code" });
    const otherList = await listChannels(q, other);
    assert.equal(otherList.some((channel) => channel.name === "yard"), false);
    assert.equal(otherList.every((channel) => channel.name === GENERAL_CHANNEL), true);
    assert.equal(await rejected(listTopics(q, other, made.id)), CHANNEL_NOT_FOUND);
    assert.equal(await rejected(listTopicMessages(q, other, started.topic.id)), TOPIC_NOT_FOUND);
    assert.equal(await rejected(moveMessage(q, other, started.messages[0].id, started.topic.id)), MESSAGE_NOT_FOUND);
    await q(
      `insert into chat_channel_member (channel_id, user_id, shop_id) values ($1, $2, 'shop-b')
       on conflict do nothing`,
      [made.id, other.userId],
    );
    assert.equal((await listChannels(q, other)).some((channel) => channel.id === made.id), false);
    const leaked = await q<{ n: number }>(
      `select count(*)::int as n from chat_channel_message where company_id = '2' and body = 'Harbor gate code'`,
    );
    assert.equal(Number(leaked[0].n), 0);
  });

  it("hides a channel and its messages for a shop the person cannot access", async () => {
    const locked = await q<{ id: number }>(
      `insert into chat_channel (company_id, shop_id, name, description, visibility, created_by)
       values ('1', 'shop-b', 'shop-b-only', 'Restricted', 'public', 'bea')
       returning id`,
    );
    const channelId = Number(locked[0].id);
    const topic = await q<{ id: number }>(
      `insert into chat_topic (channel_id, company_id, shop_id, title, created_by)
       values ($1, '1', 'shop-b', 'Hidden', 'bea')
       returning id`,
      [channelId],
    );
    await q(
      `insert into chat_channel_message (channel_id, topic_id, company_id, shop_id, user_id, body)
       values ($1, $2, '1', 'shop-b', 'bea', 'shop b secret')`,
      [channelId, topic[0].id],
    );
    const home = actor({ userId: "ada", shopIds: ["shop-a"], shopId: "shop-a" });
    const listed = await listChannels(q, home);
    assert.equal(listed.some((channel) => channel.name === "shop-b-only"), false);
    assert.equal(await rejected(listTopics(q, home, channelId)), CHANNEL_NOT_FOUND);
    assert.equal(await rejected(listTopicMessages(q, home, Number(topic[0].id))), TOPIC_NOT_FOUND);
    const mate = actor({ userId: "bea", shopIds: ["shop-b"], shopId: "shop-b", role: "estimator" });
    const visible = await listChannels(q, mate);
    assert.equal(visible.some((channel) => channel.name === "shop-b-only"), true);
    const posts = await listTopicMessages(q, mate, Number(topic[0].id));
    assert.equal(posts.some((post) => post.body === "shop b secret"), true);
    const none = actor({ userId: "no-shop", shopIds: [], shopId: "" });
    assert.equal((await listChannels(q, none)).length, 0);
  });

  it("lists topics by last activity with reply counts, and move keeps order", async () => {
    const admin = actor({ userId: "ada", role: "admin" });
    const board = await createChannel(q, admin, { name: "board", description: "", visibility: "public" });
    const alpha = await startTopic(q, admin, { channelId: board.id, title: "Alpha", body: "first" });
    const beta = await startTopic(q, admin, { channelId: board.id, title: "Beta", body: "second" });
    await q(`update chat_channel_message set created_at = '2026-05-01 12:00:00+00' where id = $1`, [alpha.messages[0].id]);
    await q(`update chat_topic set last_activity_at = '2026-05-01 12:00:00+00' where id = $1`, [alpha.topic.id]);
    await q(`update chat_channel_message set created_at = '2026-05-02 12:00:00+00' where id = $1`, [beta.messages[0].id]);
    await q(`update chat_topic set last_activity_at = '2026-05-02 12:00:00+00' where id = $1`, [beta.topic.id]);
    const newestFirst = await listTopics(q, admin, board.id);
    assert.deepEqual(
      newestFirst.map((topic) => [topic.title, topic.replyCount, topic.messageCount]),
      [
        ["Beta", 0, 1],
        ["Alpha", 0, 1],
      ],
    );
    const replied = await replyTopic(q, admin, { topicId: alpha.topic.id, body: "follow up" });
    const follow = replied.find((post) => post.body === "follow up");
    assert.ok(follow);
    await q(`update chat_channel_message set created_at = '2026-05-03 12:00:00+00' where id = $1`, [follow.id]);
    await q(`update chat_topic set last_activity_at = '2026-05-03 12:00:00+00' where id = $1`, [alpha.topic.id]);
    const afterReply = await listTopics(q, admin, board.id);
    assert.deepEqual(
      afterReply.map((topic) => [topic.title, topic.replyCount]),
      [
        ["Alpha", 1],
        ["Beta", 0],
      ],
    );
    const staff = actor({ userId: "bea", role: "estimator" });
    assert.equal(await rejected(renameTopic(q, staff, alpha.topic.id, "Renamed")), MANAGE_REFUSED);
    assert.equal(await rejected(moveMessage(q, staff, follow.id, beta.topic.id)), MANAGE_REFUSED);
    const renamed = await renameTopic(q, admin, alpha.topic.id, "Alpha renamed");
    assert.equal(renamed.title, "Alpha renamed");
    const moved = await moveMessage(q, admin, follow.id, beta.topic.id);
    assert.equal(moved.topicId, beta.topic.id);
    assert.equal(moved.body, "follow up");
    const alphaPosts = await listTopicMessages(q, admin, alpha.topic.id);
    const betaPosts = await listTopicMessages(q, admin, beta.topic.id);
    assert.deepEqual(alphaPosts.map((post) => post.body), ["first"]);
    assert.deepEqual(betaPosts.map((post) => post.body), ["second", "follow up"]);
    const counts = await listTopics(q, admin, board.id);
    const byTitle = Object.fromEntries(counts.map((topic) => [topic.title, topic]));
    assert.equal(byTitle["Alpha renamed"].replyCount, 0);
    assert.equal(byTitle["Alpha renamed"].messageCount, 1);
    assert.equal(byTitle.Beta.replyCount, 1);
    assert.equal(byTitle.Beta.messageCount, 2);
    assert.equal(byTitle.Beta.lastActivity > byTitle["Alpha renamed"].lastActivity, true);
    const other = await createChannel(q, admin, { name: "other-board", description: "", visibility: "public" });
    const elsewhere = await startTopic(q, admin, { channelId: other.id, title: "Elsewhere", body: "nope" });
    assert.equal(await rejected(moveMessage(q, admin, alpha.messages[0].id, elsewhere.topic.id)), TOPIC_NOT_FOUND);
    await q(
      `insert into chat_channel_message (channel_id, topic_id, company_id, shop_id, user_id, body)
       values ($1, $2, '2', 'shop-b', 'zoe', 'wrong company')`,
      [board.id, beta.topic.id],
    );
    const clean = await listTopicMessages(q, admin, beta.topic.id);
    assert.equal(clean.some((post) => post.body === "wrong company"), false);
  });

  it("requires a join before posting and blocks an archived channel", async () => {
    const admin = actor();
    const staff = actor({ userId: "bea", role: "estimator" });
    const room = await createChannel(q, admin, { name: "break", description: "", visibility: "public" });
    assert.equal(
      await rejected(startTopic(q, staff, { channelId: room.id, title: "Lunch", body: "noon" })),
      JOIN_BEFORE_POST,
    );
    await joinChannel(q, staff, room.id);
    const topic = await startTopic(q, staff, { channelId: room.id, title: "Lunch", body: "noon" });
    assert.equal(topic.messages[0].body, "noon");
    await setChannelArchived(q, admin, room.id, true);
    assert.equal(
      await rejected(replyTopic(q, staff, { topicId: topic.topic.id, body: "still here" })),
      ARCHIVED_CHANNEL,
    );
    const open = await listChannels(q, staff);
    assert.equal(open.find((channel) => channel.id === room.id)?.archived, true);
  });

  it("does not let a missing shop read general from the other company", async () => {
    const stranger = actor({
      userId: "stranger",
      companyId: "9",
      shopIds: ["shop-z"],
      shopId: "shop-z",
      role: "estimator",
    });
    const listed = await listChannels(q, stranger);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].name, GENERAL_CHANNEL);
    const harbor = await q<{ id: number }>(
      `select id from chat_channel where company_id = '1' and name = 'general'`,
    );
    assert.equal(await rejected(listTopics(q, stranger, Number(harbor[0].id))), CHANNEL_NOT_FOUND);
    const own = await q<{ id: number; company_id: string }>(
      `select id, company_id from chat_channel where id = $1`,
      [listed[0].id],
    );
    assert.equal(own[0].company_id, "9");
    const messages = await q<{ n: number }>(
      `select count(*)::int as n from chat_channel_message where company_id = '9'`,
    );
    assert.equal(Number(messages[0].n), 0);
  });

  it("refuses a move of a message the caller cannot see", async () => {
    const admin = actor();
    const hidden = await q<{ id: number }>(
      `select id from chat_channel where company_id = '1' and name = 'shop-b-only'`,
    );
    const topic = await q<{ id: number }>(
      `select id from chat_topic where channel_id = $1 limit 1`,
      [hidden[0].id],
    );
    const post = await q<{ id: number }>(
      `select id from chat_channel_message where topic_id = $1 and company_id = '1' limit 1`,
      [topic[0].id],
    );
    const board = await q<{ id: number }>(`select id from chat_channel where company_id = '1' and name = 'board'`);
    const dest = await q<{ id: number }>(
      `select id from chat_topic where channel_id = $1 and company_id = '1' limit 1`,
      [board[0].id],
    );
    assert.equal(await rejected(moveMessage(q, admin, Number(post[0].id), Number(dest[0].id))), MESSAGE_NOT_FOUND);
  });
});

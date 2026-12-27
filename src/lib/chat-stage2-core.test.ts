/**
 * Stage 2: search isolation, edit and delete permissions, and scan refusal.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import {
  DELETE_REFUSED,
  EDIT_REFUSED,
  createChannel,
  deleteChannelMessage,
  editChannelMessage,
  joinChannel,
  searchChannelMessages,
  setChannelMembers,
  startTopic,
  type ChannelActor,
  type Query,
} from "./chat-channels-core.ts";
import { FileScanError, installFileScan } from "./file-scan.ts";
import { CHAT_FILE_TOO_BIG, saveChatAttachment } from "./chat-files.ts";
import { installVolumeHost, memoryVolumeHost } from "./module-volume.ts";
import { deleteThreadMessage, editThreadMessage, searchThreadMessages, visibleChatFile } from "./chat-stage2-core.ts";
import type { Sql } from "./db.ts";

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

describe("chat stage 2", { concurrency: 1 }, () => {
  let q: Query;
  let sql: Sql;

  before(async () => {
    const db = new PGlite();
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    sql = (async () => []) as unknown as Sql;
    sql.query = q;
    await db.exec(`
      create table company (
        id int primary key,
        name text not null default '',
        shop_id text not null default ''
      );
      insert into company (id, name, shop_id) values (1, 'Harbor', 'shop-a'), (2, 'Other', 'shop-b');
      create table chat_conversations (
        id serial primary key,
        shop_id text not null,
        kind text not null default 'direct',
        title text not null default '',
        created_by text not null,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create table chat_members (
        conversation_id int not null,
        user_id text not null,
        primary key (conversation_id, user_id)
      );
      create table chat_messages (
        id serial primary key,
        conversation_id int not null,
        user_id text not null,
        kind text not null default 'text',
        body text not null default '',
        created_at timestamptz not null default now()
      );
      create table storage_volume (
        id serial primary key, name text not null unique, node text not null, pool text not null,
        dataset text not null, quota_bytes bigint not null default 0, mount_path text not null default '',
        purpose text not null default '', status text not null default 'planned', created_by text not null default ''
      );
      create table company_module_volume (
        module_id text not null, volume_id int not null unique, primary key (module_id, volume_id)
      );
    `);
    const root = join(import.meta.dirname, "..", "..");
    await db.exec("begin");
    await db.exec(readFileSync(join(root, "migrations/0166_chat_channels.sql"), "utf8"));
    await db.exec(readFileSync(join(root, "migrations/0167_chat_stage2.sql"), "utf8"));
    await db.exec("commit");
    const vol = await q<{ id: number }>(
      `insert into storage_volume (name, node, pool, dataset, quota_bytes, mount_path, purpose, status, created_by)
       values ('chat', 'node2', 'knox', 'knox/crok/chat-files', 1000000, '/srv/crok/chat-files', 'files', 'ready', 'ada')
       returning id`,
    );
    await q(`insert into company_module_volume (module_id, volume_id) values ('chat', $1)`, [vol[0].id]);
    installVolumeHost(memoryVolumeHost());
    installFileScan(async () => "clean");
  });

  after(() => {
    installVolumeHost(null);
    installFileScan(null);
  });

  it("hides private and other-shop messages from search", async () => {
    const admin = actor();
    const staff = actor({ userId: "bea", role: "estimator" });
    const other = actor({ userId: "zoe", companyId: "2", shopIds: ["shop-b"], shopId: "shop-b", role: "owner", isOwner: true });
    const secret = await createChannel(q, admin, { name: "bids", description: "", visibility: "private" });
    await startTopic(q, admin, { channelId: secret.id, title: "Number", body: "private bid 8841" });
    assert.equal((await searchChannelMessages(q, staff, "8841")).length, 0);
    assert.equal((await searchChannelMessages(q, other, "8841")).length, 0);
    await setChannelMembers(q, admin, secret.id, [admin.userId, staff.userId], [admin.userId, staff.userId]);
    const found = await searchChannelMessages(q, staff, "8841");
    assert.equal(found.length, 1);
    assert.equal(found[0].body, "private bid 8841");
    const room = await createChannel(q, admin, { name: "yard-talk", description: "", visibility: "public" });
    await joinChannel(q, admin, room.id);
    await startTopic(q, admin, { channelId: room.id, title: "Gate", body: "yard code 2290" });
    assert.equal((await searchChannelMessages(q, other, "2290")).length, 0);
    const locked = await q<{ id: number }>(
      `insert into chat_channel (company_id, shop_id, name, description, visibility, created_by)
       values ('1', 'shop-b', 'shop-b-board', '', 'public', 'bea') returning id`,
    );
    const topic = await q<{ id: number }>(
      `insert into chat_topic (channel_id, company_id, shop_id, title, created_by)
       values ($1, '1', 'shop-b', 'Hidden', 'bea') returning id`,
      [locked[0].id],
    );
    await q(
      `insert into chat_channel_message (channel_id, topic_id, company_id, shop_id, user_id, body)
       values ($1, $2, '1', 'shop-b', 'bea', 'shop b only phrase')`,
      [locked[0].id, topic[0].id],
    );
    assert.equal((await searchChannelMessages(q, admin, "shop b only")).length, 0);
    const mate = actor({ userId: "bea", shopIds: ["shop-b"], shopId: "shop-b", role: "estimator" });
    assert.equal((await searchChannelMessages(q, mate, "shop b only")).length, 1);

    const convo = await q<{ id: number }>(
      `insert into chat_conversations (shop_id, kind, title, created_by) values ('shop-a', 'direct', 'Ada', 'ada') returning id`,
    );
    await q(`insert into chat_members (conversation_id, user_id) values ($1, 'ada'), ($1, 'bea')`, [convo[0].id]);
    await q(
      `insert into chat_messages (conversation_id, user_id, kind, body) values ($1, 'ada', 'text', 'thread phrase 441')`,
      [convo[0].id],
    );
    assert.equal((await searchThreadMessages(q, admin, "441")).length, 1);
    assert.equal((await searchThreadMessages(q, mate, "441")).length, 0);
  });

  it("lets the author edit, and only an owner or admin delete someone else's message", async () => {
    const admin = actor();
    const staff = actor({ userId: "bea", role: "estimator" });
    const room = await createChannel(q, admin, { name: "notes", description: "", visibility: "public" });
    await joinChannel(q, staff, room.id);
    const topic = await startTopic(q, staff, { channelId: room.id, title: "Plan", body: "first draft" });
    const messageId = topic.messages[0].id;
    assert.equal(await rejected(editChannelMessage(q, admin, messageId, "rewritten")), EDIT_REFUSED);
    const edited = await editChannelMessage(q, staff, messageId, "second draft");
    assert.equal(edited.body, "second draft");
    assert.ok(edited.editedAt);
    const logged = await q<{ action: string; body_before: string; body_after: string }>(
      `select action, body_before, body_after from chat_message_event where surface = 'channel' and message_id = $1 order by id`,
      [messageId],
    );
    assert.equal(logged.at(-1)?.action, "edit");
    assert.equal(logged.at(-1)?.body_before, "first draft");
    assert.equal(logged.at(-1)?.body_after, "second draft");
    assert.equal(await rejected(deleteChannelMessage(q, actor({ userId: "cam", role: "estimator" }), messageId)), DELETE_REFUSED);
    const removed = await deleteChannelMessage(q, admin, messageId);
    assert.equal(removed.deleted, true);
    assert.equal(removed.body, "");
    const again = await q<{ action: string }>(
      `select action from chat_message_event where surface = 'channel' and message_id = $1 and action = 'delete'`,
      [messageId],
    );
    assert.equal(again.length, 1);
    const convo = await q<{ id: number }>(
      `insert into chat_conversations (shop_id, kind, title, created_by) values ('shop-a', 'direct', 'Edit', 'ada') returning id`,
    );
    await q(`insert into chat_members (conversation_id, user_id) values ($1, 'ada'), ($1, 'bea'), ($1, 'cam')`, [convo[0].id]);
    const posted = await q<{ id: number }>(
      `insert into chat_messages (conversation_id, user_id, kind, body) values ($1, 'bea', 'text', 'mine') returning id`,
      [convo[0].id],
    );
    assert.equal(await rejected(editThreadMessage(q, admin, Number(posted[0].id), "nope")), EDIT_REFUSED);
    await editThreadMessage(q, staff, Number(posted[0].id), "mine edited");
    assert.equal(await rejected(deleteThreadMessage(q, actor({ userId: "cam", role: "viewer" }), Number(posted[0].id))), DELETE_REFUSED);
    await deleteThreadMessage(q, admin, Number(posted[0].id));
    const gone = await q<{ deleted_at: string | null }>(`select deleted_at from chat_messages where id = $1`, [posted[0].id]);
    assert.ok(gone[0].deleted_at);
  });

  it("refuses an infected file and a file when the scanner is down", async () => {
    const admin = actor();
    const room = await createChannel(q, admin, { name: "files", description: "", visibility: "public" });
    const topic = await startTopic(q, admin, { channelId: room.id, title: "Drop", body: "ready" });
    installFileScan(async () => "infected");
    const infected = await rejected(
      saveChatAttachment(sql, admin, {
        bytes: Buffer.from("bad"),
        filename: "bad.txt",
        contentType: "text/plain",
        surface: "channel",
        topicId: topic.topic.id,
      }),
    );
    assert.match(infected, /rejected|threat/i);
    installFileScan(async () => "unavailable");
    const down = await rejected(
      saveChatAttachment(sql, admin, {
        bytes: Buffer.from("later"),
        filename: "later.txt",
        contentType: "text/plain",
        surface: "channel",
        topicId: topic.topic.id,
      }),
    );
    assert.match(down, /unavailable/i);
    await assert.rejects(
      () =>
        saveChatAttachment(sql, admin, {
          bytes: Buffer.alloc(25 * 1024 * 1024 + 1),
          filename: "big.bin",
          contentType: "application/octet-stream",
          surface: "channel",
          topicId: topic.topic.id,
        }),
      new RegExp(CHAT_FILE_TOO_BIG),
    );
    installFileScan(async () => "clean");
    const saved = await saveChatAttachment(sql, admin, {
      bytes: Buffer.from("hello file"),
      filename: "note.txt",
      contentType: "text/plain",
      surface: "channel",
      topicId: topic.topic.id,
    });
    assert.ok(saved.attachmentId > 0);
    const stranger = actor({ userId: "zoe", companyId: "2", shopIds: ["shop-b"], shopId: "shop-b", role: "owner", isOwner: true });
    assert.equal(await rejected(visibleChatFile(q, stranger, saved.attachmentId)), "File not found.");
    const row = await q<{ company_id: string; shop_id: string }>(
      `select company_id, shop_id from chat_attachment where id = $1`,
      [saved.attachmentId],
    );
    assert.equal(row[0].company_id, "1");
    assert.equal(row[0].shop_id, "shop-a");
  });
});

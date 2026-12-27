/**
 * View grants can read surveys, banners, expenses, and chat.
 * Edit and admin can change them. Owner and developer stay full.
 */
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createBannerFor } from "./banners-core.ts";
import { insertChatMessage, openDirectFor, openGroupFor, type RowQuery } from "./chat-write-core.ts";
import { insertExpenseRow } from "./expense-access-core.ts";
import {
  MODULE_OFF,
  assertModuleEdit,
  assertModuleRead,
  canEditModule,
  moduleViewOnly,
  type ModuleCaller,
} from "./module-grant-core.ts";
import { createSurveyFor, submitSurveyFor } from "./surveys-core.ts";
import type { RosterPerson } from "./audience.ts";

const root = join(import.meta.dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

function body(file: string, symbol: string): string {
  const text = read(file);
  const start = text.search(new RegExp(`export (?:async )?function ${symbol}\\b|export const ${symbol}\\b`));
  assert.ok(start >= 0, `${file} ${symbol}`);
  const rest = text.slice(start + 1);
  const next = rest.search(/\nexport /);
  return text.slice(start, next < 0 ? undefined : start + 1 + next);
}

const view = (moduleId: string): ModuleCaller => ({ isOwner: false, isDeveloper: false, access: { [moduleId]: "view" } });
const edit = (moduleId: string): ModuleCaller => ({ isOwner: false, isDeveloper: false, access: { [moduleId]: "edit" } });
const none = (moduleId: string): ModuleCaller => ({ isOwner: false, isDeveloper: false, access: { [moduleId]: "none" } });

function quietQuery(): RowQuery {
  return async () => {
    throw new Error("query ran");
  };
}

describe("module grant", () => {
  for (const [moduleId, label] of [
    ["surveys", "Surveys"],
    ["banners", "Banners"],
    ["expense", "Expense"],
    ["chat", "Chat"],
  ] as const) {
    it(`${label}: none is blocked, view can read, edit and admin can write, owner stays full`, () => {
      assert.throws(() => assertModuleRead(none(moduleId), moduleId, label), new RegExp(MODULE_OFF));
      assert.doesNotThrow(() => assertModuleRead(view(moduleId), moduleId, label));
      assert.throws(() => assertModuleEdit(view(moduleId), moduleId, label), new RegExp(moduleViewOnly(label)));
      assert.equal(canEditModule(view(moduleId), moduleId), false);
      assert.doesNotThrow(() => assertModuleEdit(edit(moduleId), moduleId, label));
      assert.doesNotThrow(() => assertModuleEdit({ isOwner: false, isDeveloper: false, access: { [moduleId]: "admin" } }, moduleId, label));
      assert.doesNotThrow(() => assertModuleEdit({ isOwner: true, isDeveloper: false, access: { [moduleId]: "none" } }, moduleId, label));
      assert.doesNotThrow(() => assertModuleEdit({ isOwner: false, isDeveloper: true, access: {} }, moduleId, label));
    });
  }
});

describe("view-only writes refuse and edit writes land", () => {
  let q: RowQuery;

  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`
      create table employees (
        id serial primary key,
        shop_id text not null default '',
        user_id text,
        name text not null default '',
        email text not null default '',
        role text not null default 'estimator',
        active boolean not null default true
      );
      create table employee_access (
        employee_id int not null,
        module_id text not null,
        access text not null default 'none',
        primary key (employee_id, module_id)
      );
      create table shop_roles (
        id serial primary key,
        shop_id text not null,
        slug text not null,
        label text not null,
        is_system boolean not null default false,
        defaults text not null default '{}'
      );
      create table expense_items (
        id serial primary key,
        user_id text,
        project_id int,
        document_id int,
        vendor text,
        amount double precision,
        spent_on date,
        cost_code text,
        notes text,
        payment_source_id int,
        job_cost_code_id int,
        job_material_id int
      );
    `);
    const mig = join(root, "migrations");
    await db.exec(readFileSync(join(mig, "0018_chat.sql"), "utf8"));
    await db.exec(readFileSync(join(mig, "0175_surveys.sql"), "utf8"));
    await db.exec(readFileSync(join(mig, "0176_banners.sql"), "utf8"));
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("survey create and answer: view is refused before a query, edit stores a row", async () => {
    await assert.rejects(
      createSurveyFor(view("surveys"), quietQuery(), "shop-1", "user-a", "User A", {
        title: "Weekly check",
        anonymous: false,
        audience: "all",
        openAt: "2020-01-01T00:00:00.000Z",
        closeAt: "2099-01-01T00:00:00.000Z",
        questions: [{ kind: "text", prompt: "Note", options: [] }],
      }),
      /view Surveys but not change/,
    );
    const made = await createSurveyFor(edit("surveys"), q, "shop-1", "user-a", "User A", {
      title: "Weekly check",
      anonymous: false,
      audience: "all",
      openAt: "2020-01-01T00:00:00.000Z",
      closeAt: "2099-01-01T00:00:00.000Z",
      questions: [{ kind: "text", prompt: "Note", options: [] }],
    });
    assert.ok(made.id > 0);
    const person: RosterPerson = { userId: "user-a", name: "User A", role: "estimator", department: "Field" };
    const card = (await q<{ id: number }>(`select id from survey_question where survey_id = $1`, [made.id]))[0];
    await assert.rejects(
      submitSurveyFor(view("surveys"), quietQuery(), "shop-1", "user-a", person, made.id, [{ questionId: Number(card.id), value: "Fine" }]),
      /view Surveys but not change/,
    );
    await submitSurveyFor(edit("surveys"), q, "shop-1", "user-a", person, made.id, [{ questionId: Number(card.id), value: "Fine" }]);
    const answers = await q<{ n: number }>(`select count(*)::int as n from survey_answer where survey_id = $1`, [made.id]);
    assert.equal(answers[0]?.n, 1);
  });

  it("banner post: view is refused before a query, edit stores a row", async () => {
    await assert.rejects(
      createBannerFor(view("banners"), quietQuery(), "shop-1", "user-a", "User A", {
        message: "Shop picnic",
        severity: "info",
        audience: "all",
        startsAt: "2020-01-01T00:00:00.000Z",
        endsAt: "2099-01-01T00:00:00.000Z",
        timesheet: false,
      }),
      /view Banners but not change/,
    );
    const made = await createBannerFor(edit("banners"), q, "shop-1", "user-a", "User A", {
      message: "Shop picnic",
      severity: "info",
      audience: "all",
      startsAt: "2020-01-01T00:00:00.000Z",
      endsAt: "2099-01-01T00:00:00.000Z",
      timesheet: false,
    });
    assert.ok(made.id > 0);
    const rows = await q<{ n: number }>(`select count(*)::int as n from banner where id = $1`, [made.id]);
    assert.equal(rows[0]?.n, 1);
  });

  it("chat direct, group, and send: view is refused before a query, edit stores rows", async () => {
    await assert.rejects(
      openDirectFor(view("chat"), quietQuery(), { shopId: "shop-1", userId: "user-a", otherUserId: "user-b" }),
      /view Chat but not change/,
    );
    await assert.rejects(
      openGroupFor(view("chat"), quietQuery(), { shopId: "shop-1", userId: "user-a", title: "Crew", userIds: ["user-b"], cap: 8 }),
      /view Chat but not change/,
    );
    const direct = await openDirectFor(edit("chat"), q, { shopId: "shop-1", userId: "user-a", otherUserId: "user-b" });
    const group = await openGroupFor(edit("chat"), q, { shopId: "shop-1", userId: "user-a", title: "Crew", userIds: ["user-b"], cap: 8 });
    assert.ok(direct > 0 && group > 0 && direct !== group);
    await assert.rejects(
      insertChatMessage(view("chat"), quietQuery(), { conversationId: direct, userId: "user-a", kind: "text", body: "Hello" }),
      /view Chat but not change/,
    );
    const messageId = await insertChatMessage(edit("chat"), q, { conversationId: direct, userId: "user-a", kind: "text", body: "Hello" });
    const rows = await q<{ body: string }>(`select body from chat_messages where id = $1`, [messageId]);
    assert.equal(rows[0]?.body, "Hello");
  });

  it("expense accept: view is refused before a query, edit stores a row", async () => {
    await assert.rejects(
      insertExpenseRow(view("expense"), quietQuery(), {
        userId: "user-a",
        projectId: 1,
        documentId: 1,
        vendor: "Supply",
        amount: 12,
        spentOn: "2026-03-02",
        costCode: "Material",
        notes: "Receipt",
        paymentSourceId: null,
      }),
      /view Expense but not change/,
    );
    const id = await insertExpenseRow(edit("expense"), q, {
      userId: "user-a",
      projectId: 1,
      documentId: 1,
      vendor: "Supply",
      amount: 12,
      spentOn: "2026-03-02",
      costCode: "Material",
      notes: "Receipt",
      paymentSourceId: null,
    });
    const rows = await q<{ vendor: string }>(`select vendor from expense_items where id = $1`, [id]);
    assert.equal(rows[0]?.vendor, "Supply");
  });
});

describe("server functions call the grant before a write", () => {
  const writes: [string, string][] = [
    ["src/lib/surveys.ts", "addSurvey"],
    ["src/lib/surveys.ts", "answerSurvey"],
    ["src/lib/banners.ts", "addBanner"],
    ["src/lib/ingest.ts", "addExpenseReceipt"],
    ["src/lib/ingest.ts", "finishExpenseUpload"],
    ["src/lib/ingest.ts", "postDocument"],
    ["src/lib/ingest.ts", "rejectDocument"],
    ["src/lib/ingest.ts", "extractDocument"],
    ["src/lib/file-chunks.ts", "startFileUpload"],
    ["src/lib/file-chunks.ts", "putFileChunk"],
    ["src/lib/approvals.ts", "resubmitMyReceipt"],
    ["src/lib/approvals.ts", "takeBackMyReceipt"],
    ["src/lib/chat.ts", "openDirect"],
    ["src/lib/chat.ts", "openGroup"],
    ["src/lib/chat.ts", "sendChat"],
    ["src/lib/chat.ts", "pushSignal"],
    ["src/lib/chat-channels.ts", "createChatChannel"],
    ["src/lib/chat-channels.ts", "renameChatChannel"],
    ["src/lib/chat-channels.ts", "archiveChatChannel"],
    ["src/lib/chat-channels.ts", "joinChatChannel"],
    ["src/lib/chat-channels.ts", "setChatChannelMembers"],
    ["src/lib/chat-channels.ts", "startChatTopic"],
    ["src/lib/chat-channels.ts", "replyChatTopic"],
    ["src/lib/chat-channels.ts", "renameChatTopic"],
    ["src/lib/chat-channels.ts", "moveChatMessage"],
    ["src/lib/chat-stage2.ts", "editChatChannelMessage"],
    ["src/lib/chat-stage2.ts", "deleteChatChannelMessage"],
    ["src/lib/chat-stage2.ts", "editChatThreadMessage"],
    ["src/lib/chat-stage2.ts", "deleteChatThreadMessage"],
    ["src/lib/chat-stage2.ts", "uploadChatFile"],
    ["src/lib/rtc.ts", "endGroupCall"],
    ["src/lib/rtc.ts", "muteGroupMember"],
    ["src/lib/rtc.ts", "removeGroupMember"],
    ["src/lib/rtc.server.ts", "issueGroupToken"],
  ];
  const reads: [string, string][] = [
    ["src/lib/ingest.ts", "listDocuments"],
    ["src/lib/ingest.ts", "listExpenses"],
    ["src/lib/approvals.ts", "myReceiptStatuses"],
    ["src/lib/rtc.ts", "groupCallStatus"],
    ["src/lib/rtc.ts", "listOpenGroupCalls"],
    ["src/lib/rtc.ts", "leaveGroupCall"],
  ];

  it("each write checks edit access before it changes a row", () => {
    const gate = /requireModuleEdit\(|assertModuleEdit\(/;
    const change = /insert into |update |delete from |createSurveyFor\(|submitSurveyFor\(|createBannerFor\(|openDirectFor\(|openGroupFor\(|insertChatMessage\(|insertExpenseRow\(|saveExpenseBuffer\(|createChannel\(|joinChannel\(|replyTopic\(|saveChatAttachment\(/;
    for (const [file, symbol] of writes) {
      const chunk = body(file, symbol);
      assert.match(chunk, gate, symbol);
      const at = chunk.search(gate);
      const writeAt = chunk.search(change);
      if (writeAt >= 0) assert.ok(at < writeAt, `${symbol} checks access before the write`);
    }
  });

  it("expense and chat reads check that the module is open", () => {
    for (const [file, symbol] of reads) {
      assert.match(body(file, symbol), /requireModuleRead\(|assertModuleRead\(/, symbol);
    }
    assert.match(read("src/lib/module-access.ts"), /assertModuleRead\(me, "chat", "Chat"\)/);
    assert.match(read("src/routes/api/chat-file.ts"), /requireModuleRead\(/);
    assert.match(read("src/routes/api/chat-live.ts"), /requireModuleRead\(/);
  });

  it("the desks hide write controls behind a view-only hint", () => {
    for (const file of [
      "src/components/surveys-desk.tsx",
      "src/components/banners-desk.tsx",
      "src/routes/expense.tsx",
      "src/components/shop-chat.tsx",
      "src/components/chat-board.tsx",
    ]) {
      assert.match(read(file), /View only/, file);
    }
    assert.match(read("src/components/surveys-desk.tsx"), /canEdit/);
    assert.match(read("src/routes/expense.tsx"), /canEditModule/);
    assert.match(read("src/components/shop-chat.tsx"), /canEditModule/);
  });
});

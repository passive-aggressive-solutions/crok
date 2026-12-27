import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  BODY_MAX,
  DAILY_LIMIT,
  FeedbackError,
  canDeleteItem,
  canEditItem,
  cleanText,
  deleteItem,
  editItem,
  feedbackTitle,
  getItem,
  isFeedbackAdmin,
  listItems,
  setStatus,
  setVote,
  submitItem,
  summarize,
  type FeedbackViewer,
  type Query,
} from "./feedback-core.ts";

const viewer = (userId: string, shopId = "shop-1", isAdmin = false): FeedbackViewer => ({
  userId,
  shopId,
  isAdmin,
  name: userId.toUpperCase(),
});
const ann = viewer("ann");
const bob = viewer("bob");
const cat = viewer("cat");
const dan = viewer("dan");
const boss = viewer("boss", "shop-1", true);
const other = viewer("zed", "shop-2");
const otherAdmin = viewer("zoe", "shop-2", true);

describe("feedback rules", () => {
  it("admins are owner, developer, or Reports admins", () => {
    const base = { role: "estimator", isOwner: false, isDeveloper: false, access: {} as Record<string, string> };
    assert.equal(isFeedbackAdmin(base), false);
    assert.equal(isFeedbackAdmin({ ...base, role: "Admin" }), false);
    assert.equal(isFeedbackAdmin({ ...base, role: "admin", access: { report: "edit" } }), false);
    assert.equal(isFeedbackAdmin({ ...base, role: "admin", access: { report: "admin" } }), true);
    assert.equal(isFeedbackAdmin({ ...base, role: "owner" }), true);
    assert.equal(isFeedbackAdmin({ ...base, role: "developer" }), true);
    assert.equal(isFeedbackAdmin({ ...base, isOwner: true }), true);
    assert.equal(isFeedbackAdmin({ ...base, isDeveloper: true }), true);
    assert.equal(isFeedbackAdmin({ ...base, access: { report: "admin" } }), true);
    assert.equal(isFeedbackAdmin({ ...base, access: { report: "edit" } }), false);
  });
  it("authors edit/delete only while New; admins may delete any", () => {
    assert.ok(canEditItem(ann, { userId: "ann", status: "new" }));
    assert.ok(!canEditItem(ann, { userId: "ann", status: "planned" }));
    assert.ok(!canEditItem(bob, { userId: "ann", status: "new" }));
    assert.ok(!canEditItem(boss, { userId: "ann", status: "new" }));
    assert.ok(canDeleteItem(boss, { userId: "ann", status: "done" }));
    assert.ok(!canDeleteItem(bob, { userId: "ann", status: "new" }));
  });
  it("keeps text plain and bounded", () => {
    assert.equal(cleanText("  hi\u0000 <b>there</b>\r\n ", 50, "x"), "hi <b>there</b>");
    assert.throws(() => cleanText("   ", 50, "x"), FeedbackError);
    assert.throws(() => cleanText("a".repeat(BODY_MAX + 1), BODY_MAX, "x"), FeedbackError);
    assert.throws(() => cleanText(5, 50, "x"), FeedbackError);
    assert.equal(cleanText("", 10, "x", true), "");
    assert.equal(feedbackTitle("\nFirst line\nsecond"), "First line");
    assert.equal(feedbackTitle("x".repeat(100), 10).length, 10);
  });
});

describe("feedback store (PGLite)", () => {
  let q: Query;
  before(async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    const dir = join(import.meta.dirname, "..", "..", "migrations");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(join(dir, f), "utf8"));
    }
    q = async <T>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
  });

  it("submits with the author's own vote and rejects bad input", async () => {
    const a = await submitItem(q, ann, { kind: "feature", body: "  Dark mode for print  " });
    assert.equal(a.body, "Dark mode for print");
    assert.equal(a.votes, 1);
    assert.ok(a.myVote && a.mine && a.canEdit && a.canDelete);
    assert.equal(a.authorName, "ANN");
    await assert.rejects(submitItem(q, ann, { kind: "rant", body: "x" }), FeedbackError);
    await assert.rejects(submitItem(q, ann, { kind: "bug", body: " " }), FeedbackError);
    await assert.rejects(submitItem(q, ann, { kind: "bug", body: "x".repeat(BODY_MAX + 1) }), FeedbackError);
  });

  it("one vote per user per item (idempotent, unique in the database)", async () => {
    const item = await submitItem(q, ann, { kind: "bug", body: "Totals wrap on phones" });
    await setVote(q, bob, { id: item.id, on: true });
    const twice = await setVote(q, bob, { id: item.id, on: true });
    assert.equal(twice.votes, 2);
    assert.ok(twice.myVote);
    await assert.rejects(
      q(`insert into feedback_votes (item_id, user_id) values ($1::uuid, 'bob')`, [item.id]),
      /duplicate key|unique/i,
    );
    const off = await setVote(q, bob, { id: item.id, on: false });
    assert.equal(off.votes, 1);
    assert.equal((await setVote(q, bob, { id: item.id, on: false })).votes, 1);
  });

  it("only the author edits/deletes, only while New; only admins change status", async () => {
    const item = await submitItem(q, ann, { kind: "feature", body: "Export to CSV" });
    await assert.rejects(editItem(q, bob, { id: item.id, body: "hijack" }), FeedbackError);
    await assert.rejects(deleteItem(q, bob, { id: item.id }), FeedbackError);
    await assert.rejects(setStatus(q, ann, { id: item.id, status: "done" }), FeedbackError);
    const edited = await editItem(q, ann, { id: item.id, body: "Export to CSV and Excel", kind: "feature" });
    assert.equal(edited.body, "Export to CSV and Excel");
    const planned = await setStatus(q, boss, { id: item.id, status: "planned", adminNote: "Next sprint" });
    assert.equal(planned.status, "planned");
    assert.equal(planned.adminNote, "Next sprint");
    await assert.rejects(editItem(q, ann, { id: item.id, body: "late edit" }), FeedbackError);
    await assert.rejects(deleteItem(q, ann, { id: item.id }), FeedbackError);
    await assert.rejects(setStatus(q, boss, { id: item.id, status: "bogus" }), FeedbackError);
    assert.deepEqual(await deleteItem(q, boss, { id: item.id }), { id: item.id });
  });

  it("marking a duplicate merges votes into the target", async () => {
    const dup = await submitItem(q, ann, { kind: "feature", body: "Gantt view" }); // ann
    await setVote(q, bob, { id: dup.id, on: true });
    await setVote(q, cat, { id: dup.id, on: true });
    const orig = await submitItem(q, dan, { kind: "feature", body: "Schedule chart" }); // dan
    await setVote(q, bob, { id: orig.id, on: true }); // bob voted on both
    const third = await submitItem(q, cat, { kind: "feature", body: "Timeline" });
    await setStatus(q, boss, { id: third.id, status: "duplicate", duplicateOf: dup.id }); // chained later

    await assert.rejects(setStatus(q, boss, { id: dup.id, status: "duplicate", duplicateOf: dup.id }), FeedbackError);
    await assert.rejects(setStatus(q, boss, { id: orig.id, status: "duplicate", duplicateOf: third.id }), FeedbackError);

    const marked = await setStatus(q, boss, { id: dup.id, status: "duplicate", duplicateOf: orig.id });
    assert.equal(marked.status, "duplicate");
    assert.equal(marked.duplicateOf, orig.id);
    const target = await getItem(q, boss, orig.id);
    assert.equal(target.votes, 4); // dan, bob, ann, cat (bob counted once)
    const repointed = await getItem(q, boss, third.id);
    assert.equal(repointed.duplicateOf, orig.id);
    await assert.rejects(setVote(q, bob, { id: dup.id, on: true }), FeedbackError);
  });

  it("is scoped to the caller's shop", async () => {
    const mine = await submitItem(q, ann, { kind: "bug", body: "Shop one only" });
    const theirs = await submitItem(q, other, { kind: "bug", body: "Shop two only" });
    const listOne = await listItems(q, ann);
    const listTwo = await listItems(q, other);
    assert.ok(listOne.some((i) => i.id === mine.id) && !listOne.some((i) => i.id === theirs.id));
    assert.ok(listTwo.some((i) => i.id === theirs.id) && !listTwo.some((i) => i.id === mine.id));
    await assert.rejects(getItem(q, other, mine.id), FeedbackError);
    await assert.rejects(setVote(q, other, { id: mine.id, on: true }), FeedbackError);
    await assert.rejects(setStatus(q, otherAdmin, { id: mine.id, status: "done" }), FeedbackError);
    await assert.rejects(deleteItem(q, otherAdmin, { id: mine.id }), FeedbackError);
    await assert.rejects(
      setStatus(q, boss, { id: mine.id, status: "duplicate", duplicateOf: theirs.id }),
      FeedbackError,
    );
    assert.equal((await getItem(q, ann, mine.id)).votes, 1);
  });

  it(`limits each user to ${DAILY_LIMIT} submissions a day`, async () => {
    const spam = viewer("spammer");
    for (let i = 0; i < DAILY_LIMIT; i++) await submitItem(q, spam, { kind: "bug", body: `n${i}` });
    await assert.rejects(submitItem(q, spam, { kind: "bug", body: "one more" }), /tomorrow/);
  });

  it("summarizes top open ideas and bugs by votes and counts by status", async () => {
    const s = summarize(await listItems(q, bob));
    assert.ok(s.topIdeas.length <= 5 && s.topBugs.length <= 5);
    assert.ok(s.topIdeas.every((i) => i.kind === "feature" && ["new", "planned", "in_progress"].includes(i.status)));
    assert.equal(s.topIdeas[0].body, "Schedule chart");
    assert.equal(s.counts.duplicate, 2);
    assert.ok(s.newThisWeek > 0);
    assert.equal(s.top?.body, "Schedule chart");
  });
});

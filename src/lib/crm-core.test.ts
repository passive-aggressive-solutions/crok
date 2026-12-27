import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  CrmError,
  DEMO_ACCOUNTS,
  addActivity,
  clearDemo,
  cleanAmount,
  cleanDate,
  crmRights,
  deleteAccount,
  deleteActivity,
  deleteOpportunity,
  effectiveProbability,
  getDashboard,
  getOpportunity,
  hasDemo,
  linkJob,
  listAccounts,
  listActivities,
  listFollowUps,
  listOpportunities,
  moveStage,
  saveAccount,
  getClientWork,
  listAssignees,
  listContacts,
  placeCard,
  reorderContacts,
  reorderTasks,
  clientKey,
  saveContact,
  saveOpportunity,
  seedDemo,
  setTaskDone,
  summarize,
  type CrmViewer,
  type Query,
} from "./crm-core.ts";
const viewer = (userId: string, shopId = "shop-1", canEdit = true, isAdmin = false): CrmViewer => ({
  userId,
  shopId,
  name: userId.toUpperCase(),
  canEdit,
  isAdmin,
});
const ann = viewer("ann");
const bob = viewer("bob");
const reader = viewer("rita", "shop-1", false);
const admin = viewer("doug", "shop-1", true, true);
const other = viewer("zed", "shop-2", true, true);

describe("crm rules", () => {
  it("maps the CRM grant to rights; owners and developers are admins", () => {
    assert.deepEqual(crmRights({ level: "none", isOwner: false, isDeveloper: false }), { canView: false, canEdit: false, isAdmin: false });
    assert.deepEqual(crmRights({ level: "view", isOwner: false, isDeveloper: false }), { canView: true, canEdit: false, isAdmin: false });
    assert.deepEqual(crmRights({ level: "edit", isOwner: false, isDeveloper: false }), { canView: true, canEdit: true, isAdmin: false });
    assert.deepEqual(crmRights({ level: "admin", isOwner: false, isDeveloper: false }), { canView: true, canEdit: true, isAdmin: true });
    assert.equal(crmRights({ level: "none", isOwner: true, isDeveloper: false }).isAdmin, true);
    assert.equal(crmRights({ level: "bogus", isOwner: false, isDeveloper: false }).canView, false);
  });
  it("probability defaults by stage, can be overridden, and is fixed once closed", () => {
    assert.equal(effectiveProbability({ stage: "quoted", probability: null }), 50);
    assert.equal(effectiveProbability({ stage: "quoted", probability: 80 }), 80);
    assert.equal(effectiveProbability({ stage: "won", probability: 10 }), 100);
    assert.equal(effectiveProbability({ stage: "lost", probability: 90 }), 0);
  });
  it("cleans money and dates", () => {
    assert.equal(cleanAmount("$1,234.567"), 1234.57);
    assert.throws(() => cleanAmount(-1), CrmError);
    assert.throws(() => cleanAmount("abc"), CrmError);
    assert.equal(cleanDate(""), null);
    assert.equal(cleanDate("2026-02-28"), "2026-02-28");
    assert.throws(() => cleanDate("2026-02-30"), CrmError);
  });
  it("summarizes pipeline, weighted value and win rate", () => {
    const d = summarize([
      { stage: "lead", amount: 1000, probability: null, closeReason: "" },
      { stage: "quoted", amount: 2000, probability: null, closeReason: "" },
      { stage: "quoted", amount: 4000, probability: 50, closeReason: "" },
      { stage: "won", amount: 500, probability: null, closeReason: "Price" },
      { stage: "lost", amount: 700, probability: null, closeReason: "Price" },
      { stage: "lost", amount: 300, probability: null, closeReason: "Schedule / lead time" },
    ]);
    assert.equal(d.openCount, 3);
    assert.equal(d.openValue, 7000);
    assert.equal(d.weightedValue, 200 + 1000 + 2000);
    assert.equal(d.winRate, 33.3);
    assert.equal(d.wonValue, 500);
    assert.deepEqual(d.lossReasons[0], { reason: "Price", count: 1 });
    assert.equal(summarize([]).winRate, null);
  });
  it("the stage upgrade lives in the CRM migration", () => {
    const file = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0033_crm.sql"), "utf8");
    assert.match(file, /do \$crm\$/);
    assert.match(file, /quoted/);
  });
  it("demo data is clearly labeled", () => {
    for (const a of DEMO_ACCOUNTS) assert.match(a.name, /^\[Demo\] /);
  });
});

describe("crm store (PGLite)", () => {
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

  it("accounts, contacts, opportunities, stage moves, activities and follow-ups", async () => {
    const acct = await saveAccount(q, ann, { name: "  Acme Mills ", kind: "customer" });
    assert.equal(acct.name, "Acme Mills");
    await assert.rejects(saveAccount(q, bob, { name: "acme mills" }), /already exists/);
    await assert.rejects(saveAccount(q, reader, { name: "Nope" }), /view CRM but not change/);
    await assert.rejects(saveAccount(q, ann, { name: "X", kind: "alien" }), CrmError);

    const c = await saveContact(q, ann, { accountId: acct.id, name: "Pat", email: "pat@acme.test" });
    await assert.rejects(saveContact(q, ann, { accountId: acct.id, name: "Bad", email: "nope" }), /email/);

    const opp = await saveOpportunity(q, ann, { accountId: acct.id, contactId: c.id, name: "Line 1 retrofit", amount: "10,000", closeDate: "2026-11-01" });
    assert.equal(opp.stage, "lead");
    assert.equal(opp.weighted, 2000);
    assert.equal(opp.contactName, "Pat");
    assert.equal(opp.closeDate, "2026-11-01");

    const moved = await moveStage(q, bob, { id: opp.id, stage: "quoted" });
    assert.equal(moved.stage, "quoted");
    await assert.rejects(moveStage(q, ann, { id: opp.id, stage: "lost" }), /Loss reason/);
    await assert.rejects(moveStage(q, ann, { id: opp.id, stage: "lost", reason: "Bad vibes" }), /from the list/);

    const due = new Date(Date.now() - 3600_000).toISOString();
    const task = await addActivity(q, ann, { opportunityId: opp.id, kind: "task", body: "Send proposal", dueAt: due });
    assert.equal(task.accountId, acct.id);
    await assert.rejects(addActivity(q, ann, { opportunityId: opp.id, kind: "task", body: "x" }), /due date/);
    await addActivity(q, ann, { accountId: acct.id, kind: "call", body: "Left voicemail" });

    let fu = await listFollowUps(q, ann);
    assert.equal(fu.tasks.length, 1);
    assert.equal(fu.noNextStep.length, 0);
    const withTask = await getOpportunity(q, ann, opp.id);
    assert.equal(withTask.nextTaskBody, "Send proposal");
    assert.equal((await getDashboard(q, ann)).overdueTasks, 1);

    await setTaskDone(q, ann, { id: task.id, done: true });
    fu = await listFollowUps(q, ann);
    assert.equal(fu.tasks.length, 0);
    assert.equal(fu.noNextStep.length, 1, "open opp with no open task needs a next step");

    const won = await moveStage(q, ann, { id: opp.id, stage: "won", reason: "Price", note: "beat by 3%" });
    assert.equal(won.closeReason, "Price");
    assert.equal(won.weighted, 10000);
    const linked = await linkJob(q, ann, { id: opp.id, jobNumber: "000042-2026" });
    assert.equal(linked.jobNumber, "000042-2026");

    const timeline = await listActivities(q, ann, { opportunityId: opp.id });
    assert.deepEqual(timeline.filter((a) => a.kind === "stage").map((a) => a.body), ["Quoted → Won (Price: beat by 3%)", "Lead → Quoted"]);
    await assert.rejects(deleteActivity(q, ann, timeline.find((a) => a.kind === "stage")!.id), /Stage history/);
    await assert.rejects(deleteActivity(q, bob, task.id), /author/);

    const accounts = await listAccounts(q, ann);
    assert.equal(accounts[0].wonValue, 10000);
    assert.equal(accounts[0].contactCount, 1);

    const dash = await getDashboard(q, ann);
    assert.equal(dash.wonCount, 1);
    assert.equal(dash.winRate, 100);

    // Another shop sees nothing and cannot touch these rows.
    assert.equal((await listAccounts(q, other)).length, 0);
    assert.equal((await listOpportunities(q, other)).length, 0);
    await assert.rejects(getOpportunity(q, other, opp.id), /not found/);
    await assert.rejects(moveStage(q, other, { id: opp.id, stage: "lost", reason: "Price" }), /not found/);
    await assert.rejects(addActivity(q, other, { accountId: acct.id, kind: "note", body: "hi" }), /not found/);
    await assert.rejects(deleteAccount(q, other, acct.id), /not found/);

    await assert.rejects(deleteOpportunity(q, bob, opp.id), /owner or a CRM admin/);
    await assert.rejects(deleteAccount(q, ann, acct.id), /admin/);
  });

  it("v1: contacts with role/mobile keep a dragged order; other shops can't reorder", async () => {
    const acct = await saveAccount(q, ann, { name: "Order Test Co" });
    const a = await saveContact(q, ann, { accountId: acct.id, name: "Zed", role: "Purchasing", mobile: "555-0101" });
    const b = await saveContact(q, ann, { accountId: acct.id, name: "Amy" });
    const c = await saveContact(q, ann, { accountId: acct.id, name: "Bo" });
    assert.deepEqual((await listContacts(q, ann, acct.id)).map((x) => x.name), ["Zed", "Amy", "Bo"]);
    assert.equal(a.role, "Purchasing");
    assert.equal(a.mobile, "555-0101");
    await reorderContacts(q, ann, { accountId: acct.id, ids: [c.id, a.id, b.id] });
    assert.deepEqual((await listContacts(q, ann, acct.id)).map((x) => x.name), ["Bo", "Zed", "Amy"]);
    await assert.rejects(reorderContacts(q, other, { accountId: acct.id, ids: [a.id] }), /not found/);
    await assert.rejects(reorderContacts(q, reader, { accountId: acct.id, ids: [a.id] }), /view CRM/);
    await assert.rejects(reorderContacts(q, ann, { accountId: acct.id, ids: [a.id, a.id] }), /changed/);
  });

  it("v1: pipeline drag places cards in order; closing still needs a reason; linking a proposal makes it Quoted", async () => {
    const acct = await saveAccount(q, ann, { name: "Board Co" });
    const o1 = await saveOpportunity(q, ann, { accountId: acct.id, name: "One" });
    const o2 = await saveOpportunity(q, ann, { accountId: acct.id, name: "Two" });
    const o3 = await saveOpportunity(q, ann, { accountId: acct.id, name: "Three" });
    await placeCard(q, ann, { id: o3.id, stage: "lead", orderedIds: [o3.id, o1.id, o2.id] });
    const leads = (await listOpportunities(q, ann, { accountId: acct.id })).filter((o) => o.stage === "lead").map((o) => o.name);
    assert.deepEqual(leads, ["Three", "One", "Two"]);
    const q2 = await placeCard(q, ann, { id: o2.id, stage: "quoted", orderedIds: [o2.id] });
    assert.equal(q2.stage, "quoted");
    await assert.rejects(placeCard(q, ann, { id: o1.id, stage: "won", orderedIds: [o1.id] }), /Win reason/);
    await assert.rejects(placeCard(q, ann, { id: o1.id, stage: "won", orderedIds: [] }), /changed/);
    const won = await placeCard(q, ann, { id: o1.id, stage: "won", orderedIds: [o1.id], reason: "Price" });
    assert.equal(won.stage, "won");
    const linked = await linkJob(q, ann, { id: o3.id, jobNumber: "26-0042" });
    assert.equal(linked.stage, "quoted");
    assert.equal(linked.jobNumber, "26-0042");
  });

  it("v1: follow-ups can be assigned to shop people and reordered", async () => {
    await q(`insert into employees (shop_id, user_id, name, email, active) values ('shop-1','bob','Bob B','bob@x.test',true), ('shop-2','zed','Zed','z@x.test',true)`);
    const people = await listAssignees(q, ann);
    assert.ok(people.some((p) => p.userId === "bob"));
    assert.ok(!people.some((p) => p.userId === "zed"));
    const acct = await saveAccount(q, ann, { name: "Task Co" });
    const due = new Date(Date.now() + 86400_000).toISOString();
    const t1 = await addActivity(q, ann, { accountId: acct.id, kind: "task", body: "Call back", dueAt: due, assigneeUserId: "bob" });
    assert.equal(t1.assignedName, "Bob B");
    await assert.rejects(addActivity(q, ann, { accountId: acct.id, kind: "task", body: "x", dueAt: due, assigneeUserId: "zed" }), /this shop/);
    const t2 = await addActivity(q, bob, { accountId: acct.id, kind: "task", body: "Site walk", dueAt: due });
    let mine = (await listFollowUps(q, bob)).tasks.map((t) => t.id);
    assert.ok(mine.includes(t1.id) && mine.includes(t2.id));
    const order = [t2.id, ...mine.filter((id) => id !== t2.id)];
    await reorderTasks(q, bob, order);
    mine = (await listFollowUps(q, bob)).tasks.map((t) => t.id);
    assert.deepEqual(mine, order);
    await assert.rejects(reorderTasks(q, ann, [t2.id]), /changed/);
  });

  it("v1: client page lists estimates, jobs and change orders matched by client name or linked proposal", async () => {
    assert.equal(clientKey("  Acme   Mills "), "acme mills");
    const acct = await saveAccount(q, ann, { name: "Work Co" });
    const [e1] = await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client) values ('shop-1', 2026, 1, '26-0101', 'Panel', ' work  co ') returning id`);
    const [j1] = await q<{ id: number }>(`insert into projects (user_id, year, seq, number, name, client, status) values ('shop-1', 2026, 2, '26-0102', 'MCC', 'Other name', 'active') returning id`);
    await q(`insert into projects (user_id, year, seq, number, name, client) values ('someone-else', 2026, 3, '26-0103', 'Hidden', 'Work Co')`);
    await q(`insert into change_orders (user_id, project_id, number, title, amount) values ('shop-1', $1, 'CO-1', 'Add VFD', 1200)`, [j1.id]);
    const o = await saveOpportunity(q, ann, { accountId: acct.id, name: "MCC bid" });
    await linkJob(q, ann, { id: o.id, jobNumber: "26-0102" });
    const w = await getClientWork(q, ann, { accountId: acct.id, dataUserId: "shop-1" });
    assert.deepEqual(w.estimates.map((p) => p.id), [Number(e1.id)]);
    assert.deepEqual(w.jobs.map((p) => p.number), ["26-0102"]);
    assert.equal(w.jobs[0].linked, true);
    assert.deepEqual(w.changeOrders.map((c) => [c.projectNumber, c.title, c.amount]), [["26-0102", "Add VFD", 1200]]);
    await assert.rejects(getClientWork(q, other, { accountId: acct.id, dataUserId: "shop-2" }), /not found/);
  });

  it("v1 upgrade: an old-draft table with the six stages migrates to lead/quoted/won/lost", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`create table crm_opportunities (id uuid primary key default gen_random_uuid(), shop_id text not null, stage text not null default 'lead' check (stage in ('lead','qualified','bid','negotiation','won','lost')))`);
    await db.exec(`insert into crm_opportunities (shop_id, stage) values ('s','qualified'),('s','bid'),('s','negotiation'),('s','won')`);
    const file = readFileSync(join(import.meta.dirname, "..", "..", "migrations", "0033_crm.sql"), "utf8");
    const stmt = file.split("\n").find((l) => l.startsWith("do $crm$"))!;
    await db.exec(stmt);
    const rows = (await db.query<{ stage: string }>(`select stage from crm_opportunities order by stage`)).rows.map((r) => r.stage);
    assert.deepEqual(rows, ["lead", "quoted", "quoted", "won"]);
    await assert.rejects(db.exec(`insert into crm_opportunities (shop_id, stage) values ('s','bid')`));
    await db.exec(stmt); // second run is a no-op
  });

  it("demo data: admin-only, labeled, loads once, clears cleanly", async () => {
    await assert.rejects(seedDemo(q, ann), /admin/);
    assert.equal(await hasDemo(q, admin), false);
    assert.deepEqual(await seedDemo(q, admin), { added: true });
    assert.deepEqual(await seedDemo(q, admin), { added: false });
    const accts = (await listAccounts(q, admin)).filter((a) => a.isDemo);
    assert.equal(accts.length, DEMO_ACCOUNTS.length);
    const opps = (await listOpportunities(q, admin)).filter((o) => o.isDemo);
    assert.ok(opps.length >= 8);
    assert.ok(opps.some((o) => o.stage === "lost" && o.closeReason));
    const fu = await listFollowUps(q, admin);
    assert.ok(fu.tasks.length >= 3);
    await assert.rejects(clearDemo(q, ann), /admin/);
    const { removed } = await clearDemo(q, admin);
    assert.equal(removed, DEMO_ACCOUNTS.length);
    assert.equal((await listOpportunities(q, admin)).filter((o) => o.isDemo).length, 0);
    assert.equal((await listAccounts(q, admin)).filter((a) => a.isDemo).length, 0);
    assert.ok((await listAccounts(q, admin)).some((a) => a.name === "Acme Mills"), "real account survives");
  });
});

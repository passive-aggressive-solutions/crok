/**
 * Manufacturing notices: outbox atomicity, delivery idempotency,
 * email only for approvals, holds, and late items, and the closed-module 404.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { Query } from "../approvals-settings.ts";
import { isModuleNotFound, MODULE_NOT_FOUND } from "../module-gate.ts";
import { createWorkOrder } from "./work-orders.ts";
import {
  MFG_EMAIL_KINDS,
  MFG_EVENT_KINDS,
  defaultEmail,
  defaultKinds,
  deliversEmail,
  emailWanted,
  eventMark,
  nextAttemptAt,
  shopDay,
} from "./notify-core.ts";
import {
  deliverMfgOutbox,
  enqueueMfgEvent,
  listMfgBell,
  manufactureNoticeGate,
  runMfgNoticeSweep,
  saveMfgBrowserOptIn,
  setMfgNoticeMailer,
  sweepMfgLate,
  type MfgMail,
} from "./notify.ts";

const root = new URL("../../..", import.meta.url);
const read = (rel: string) => readFileSync(new URL(rel, root), "utf8");

const PARENTS = `
  create table field_jobs (
    id serial primary key,
    number text not null default '',
    name text not null default '',
    source_project_id int
  );
  create table employees (
    id serial primary key,
    shop_id text not null,
    user_id text not null,
    role text not null default '',
    active boolean not null default true,
    email text not null default ''
  );
  create table shop_roles (
    shop_id text not null,
    slug text not null,
    label text not null default ''
  );
  create table "user" (
    id text primary key,
    email text not null default ''
  );
  create table company_module (
    module_id text primary key,
    status text,
    installed boolean not null default false,
    ready boolean not null default false
  );
`;

async function openDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(PARENTS);
  await db.exec(read("migrations/0247_work_orders.sql"));
  await db.exec(read("migrations/0248_work_order_bom.sql"));
  await db.exec(read("migrations/0253_mfg_notices.sql"));
  const q: Query = async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows;
  return { db, q };
}

describe("notice rules", () => {
  it("emails only approvals, holds, and late items", () => {
    assert.deepEqual([...MFG_EMAIL_KINDS], ["release_approval_needed", "ncr_close_needed", "wo_held", "item_late", "inspection_hold", "po.late"]);
    for (const kind of MFG_EVENT_KINDS) {
      assert.equal(deliversEmail(kind), (MFG_EMAIL_KINDS as readonly string[]).includes(kind), kind);
    }
    assert.equal(deliversEmail("kit_picked"), false);
    assert.equal(deliversEmail("wo_created"), false);
    assert.equal(defaultKinds("Manufacturing Manager").length, MFG_EVENT_KINDS.length);
    assert.equal(defaultKinds("estimator").includes("wo_created"), false);
    assert.equal(defaultKinds("estimator").includes("wo_held"), true);
    assert.equal(defaultEmail("manufacturing_manager", "wo_held"), true);
    assert.equal(defaultEmail("manufacturing_manager", "wo_created"), false);
    assert.equal(defaultEmail("estimator", "item_late"), false);
    assert.equal(emailWanted({ role: "manufacturing_manager", kind: "kit_picked", customized: true, savedEmail: true }), false);
    assert.equal(eventMark("wo_held").label, "Hold");
    assert.equal(eventMark("item_late").mark, "!");
    assert.equal(shopDay(new Date("2026-11-28T15:00:00Z")), "2026-11-28");
    assert.equal(shopDay(new Date("2026-11-28T03:00:00Z")), "2026-11-27");
    assert.equal(nextAttemptAt(1, new Date("2026-01-01T00:00:00Z")).toISOString(), "2026-01-01T00:01:00.000Z");
    assert.equal(nextAttemptAt(3, new Date("2026-01-01T00:00:00Z")).toISOString(), "2026-01-01T00:04:00.000Z");
    const sql = `${read("migrations/0253_mfg_notices.sql")}\n${read("migrations/0254_receiving_stock.sql")}\n${read("migrations/0257_mfg_purchasing.sql")}\n${read("migrations/0273_shipping.sql")}`;
    for (const kind of MFG_EVENT_KINDS) assert.match(sql, new RegExp(`'${kind}'`));
    assert.equal(deliversEmail("inspection_hold"), true);
    assert.equal(deliversEmail("received"), false);
    assert.equal(eventMark("inspection_hold").label, "Hold");
    assert.equal(eventMark("putaway_done").mark, "✓");
    assert.equal(eventMark("stock_adjusted").label, "Adjust");
    assert.match(read("migrations/down/0253_mfg_notices.sql"), /drop table if exists mfg_event_outbox/);
    assert.match(read("src/lib/company-archive-registry.ts"), /mfg_event_outbox/);
    assert.match(read("scripts/crok-worker.mjs"), /sweep_mfg_notices/);
    assert.match(read("scripts/job-tasks.mjs"), /export async function sweep_mfg_notices/);
  });

  it("returns 404 while Manufacture is closed and for a person at none", async () => {
    const closed = {
      async query<T>(text: string): Promise<T[]> {
        if (text.includes("information_schema")) return [{ ok: true }] as T[];
        if (text.includes("from company_module")) return [{ module_id: "manufacture", status: "planned" }] as T[];
        return [];
      },
    };
    const open = {
      async query<T>(text: string): Promise<T[]> {
        if (text.includes("information_schema")) return [{ ok: true }] as T[];
        if (text.includes("from company_module")) return [{ module_id: "manufacture", status: "live" }] as T[];
        return [];
      },
    };
    assert.equal(isModuleNotFound(await manufactureNoticeGate(closed, { userId: "ada", role: "owner", isOwner: true })), true);
    assert.equal(isModuleNotFound(await manufactureNoticeGate(open, { userId: "bea", role: "estimator", isOwner: false, access: {} })), true);
    const allowed = await manufactureNoticeGate(open, { userId: "ada", role: "owner", isOwner: true });
    assert.equal(isModuleNotFound(allowed), false);
    if (!isModuleNotFound(allowed)) assert.equal(allowed.level, "admin");
    const src = read("src/lib/manufacturing/notify-api.ts");
    const fns = [...src.matchAll(/export const (\w+) = createServerFn/g)].map((match) => match[1]);
    assert.ok(fns.length >= 6);
    for (const name of fns) {
      const body = src.slice(src.indexOf(`export const ${name}`), src.indexOf("export const", src.indexOf(`export const ${name}`) + 10));
      assert.match(body, /authMiddleware/, name);
      assert.match(body, /MODULE_NOT_FOUND/, name);
    }
    assert.equal(MODULE_NOT_FOUND.status, 404);
    assert.equal(MODULE_NOT_FOUND.error, "not_found");
  });
});

describe("outbox and delivery", () => {
  it("writes the outbox in the same transaction as the work order", async () => {
    const { db, q } = await openDb();
    await assert.rejects(
      db.transaction(async (tx) => {
        const tq: Query = async <T>(text: string, params?: unknown[]) => (await tx.query<T>(text, params)).rows;
        await createWorkOrder(tq, {
          shopId: "shop",
          userId: "ada",
          title: "Spare breaker",
          woType: "general",
          discipline: "electrical",
          kind: "stock",
          fieldJobId: null,
          projectId: null,
          amount: 40,
        });
        throw new Error("rollback");
      }),
      /rollback/,
    );
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from work_orders`))[0]?.n, 0);
    assert.equal((await q<{ n: number }>(`select count(*)::int as n from mfg_event_outbox`))[0]?.n, 0);

    await createWorkOrder(q, {
      shopId: "shop",
      userId: "ada",
      title: "Spare breaker",
      woType: "general",
      discipline: "electrical",
      kind: "stock",
      fieldJobId: null,
      projectId: null,
      amount: 40,
    });
    const rows = await q<{ kind: string }>(`select kind from mfg_event_outbox where shop_id = 'shop'`);
    assert.deepEqual(rows.map((row) => row.kind), ["wo_created"]);
  });

  it("delivers once, and email only for approvals, holds, and late items", async () => {
    const { q } = await openDb();
    await q(
      `insert into employees (shop_id, user_id, role, email) values
       ('shop', 'mgr', 'manufacturing_manager', 'mgr@shop.test'),
       ('shop', 'est', 'estimator', 'est@shop.test')`,
    );
    await q(`insert into "user" (id, email) values ('mgr', 'mgr@shop.test'), ('est', 'est@shop.test')`);
    await q(
      `insert into shop_roles (shop_id, slug, label) values
       ('shop', 'manufacturing_manager', 'Manufacturing Manager'),
       ('shop', 'estimator', 'Estimator')`,
    );
    const sent: MfgMail[] = [];
    setMfgNoticeMailer(async (mail) => {
      sent.push(mail);
    });
    try {
      // next_attempt_at defaults to SQL now(). The sweep clock must be at or after that, or nothing is due.
      // A fixed time of 2026-11-28 15:00 UTC failed CI later that morning (Hold email count was 0).
      const now = new Date("2099-01-01T12:00:00Z");
      const closed = await runMfgNoticeSweep(q, now);
      assert.equal(closed.closed, true);
      assert.equal(closed.delivered, 0);

      await enqueueMfgEvent(q, {
        shopId: "shop", kind: "wo_created", subjectKind: "work_order", subjectId: "1", actorId: "ada",
        title: "Work order created: Panel", detail: "electrical", href: "/manufacture",
        dedupeKey: "wo-created:1", recipientIds: ["mgr", "est"],
      });
      await enqueueMfgEvent(q, {
        shopId: "shop", kind: "wo_held", subjectKind: "work_order", subjectId: "1", actorId: "ada",
        title: "On hold: Panel", detail: "electrical", href: "/manufacture",
        dedupeKey: "wo-held:1", recipientIds: ["mgr", "est"],
      });
      await enqueueMfgEvent(q, {
        shopId: "shop", kind: "release_approval_needed", subjectKind: "work_order", subjectId: "2", actorId: "est",
        title: "Release approval: Panel", detail: "electrical", href: "/approvals?tab=shop&kind=work_order&id=2",
        dedupeKey: "release-approval:2", recipientIds: ["mgr"],
      });
      await enqueueMfgEvent(q, {
        shopId: "shop", kind: "kit_picked", subjectKind: "bom_line", subjectId: "9", actorId: "ada",
        title: "Kit picked: Breaker", detail: "1", href: "/manufacture",
        dedupeKey: "kit-picked:9", recipientIds: ["mgr"],
      });
      await q(
        `insert into mfg_notify_prefs (shop_id, user_id, customized, browser_opt_in) values ('shop', 'mgr', true, true)`,
      );
      await q(
        `insert into mfg_event_subscriptions (shop_id, user_id, kind, email) values
         ('shop', 'mgr', 'wo_created', true),
         ('shop', 'mgr', 'wo_held', true),
         ('shop', 'mgr', 'release_approval_needed', true),
         ('shop', 'mgr', 'kit_picked', true),
         ('shop', 'mgr', 'item_late', true)`,
      );
      await saveMfgBrowserOptIn(q, "shop", "mgr", true);

      await q(`insert into company_module (module_id, status, installed, ready) values ('manufacture', 'live', true, true)`);
      await q(
        `insert into work_orders (shop_id, wo_type, kind, status, discipline, title, due_on, created_by)
         values ('shop', 'general', 'job', 'released', 'electrical', 'Panel', '2020-01-01', 'ada')`,
      );

      const first = await runMfgNoticeSweep(q, now);
      assert.equal(first.closed, false);
      assert.equal(first.late, 1);
      const lateAgain = await sweepMfgLate(q, now);
      assert.equal(lateAgain, 0);
      await deliverMfgOutbox(q, now);

      const kinds = sent.map((mail) => mail.subject);
      assert.equal(kinds.some((subject) => subject.includes("Work order created")), false);
      assert.equal(kinds.some((subject) => subject.includes("Kit picked")), false);
      assert.equal(kinds.filter((subject) => subject.startsWith("Hold:")).length, 1);
      assert.equal(kinds.filter((subject) => subject.startsWith("Approval:")).length, 1);
      assert.equal(kinds.filter((subject) => subject.startsWith("Late:")).length, 1);
      assert.equal(sent.every((mail) => mail.to === "mgr@shop.test"), true);

      const before = (await q<{ n: number }>(`select count(*)::int as n from mfg_notifications`))[0]!.n;
      const emails = (await q<{ n: number }>(`select count(*)::int as n from mfg_deliveries where channel = 'email'`))[0]!.n;
      const browsers = (await q<{ n: number }>(`select count(*)::int as n from mfg_deliveries where channel = 'browser'`))[0]!.n;
      assert.ok(before > 0);
      assert.equal(emails, 3);
      assert.ok(browsers > 0);
      assert.equal((await q<{ n: number }>(`select count(*)::int as n from mfg_deliveries where channel = 'browser' and user_id = 'est'`))[0]?.n, 0);

      const bell = await listMfgBell(q, "shop", "mgr");
      assert.equal(bell.some((item) => item.kind === "wo_held" && item.mark === "!" && item.tone === "Hold"), true);

      sent.length = 0;
      await deliverMfgOutbox(q, new Date("2099-01-01T13:00:00Z"));
      assert.equal(sent.length, 0);
      assert.equal((await q<{ n: number }>(`select count(*)::int as n from mfg_notifications`))[0]?.n, before);
      assert.equal((await q<{ n: number }>(`select count(*)::int as n from mfg_deliveries where channel = 'email'`))[0]?.n, emails);
      assert.equal((await q<{ n: number }>(`select count(*)::int as n from mfg_event_outbox where kind = 'item_late'`))[0]?.n, 1);
    } finally {
      setMfgNoticeMailer(null);
    }
  });
});

/**
 * Manufacturing outbox. The row is written on the same query as the shop-floor
 * change. Delivery, mail, and the late sweep run later and can be repeated.
 */
import { assertModuleOpen, isModuleNotFound, MODULE_NOT_FOUND, type ModuleNotFound } from "../module-gate.ts";
import {
  approvalHref,
  defaultEmail,
  defaultKinds,
  deliversEmail,
  emailWanted,
  eventMark,
  isMfgEventKind,
  isNoticeLead,
  isShipKind,
  isShippingRole,
  isSupplyKind,
  isSupplyRole,
  MFG_SHIP_KINDS,
  MFG_EVENT_KINDS,
  MFG_EVENT_LABELS,
  MFG_MAX_ATTEMPTS,
  nextAttemptAt,
  shopDay,
  wantsEvent,
  type MfgEventKind,
} from "./notify-core.ts";
import { manufacturingAreaLevel, type ManufacturingAccess, type ManufacturingActor } from "./roles.ts";

type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;

export { approvalHref, deliversEmail, eventMark, MFG_EVENT_KINDS, MFG_EVENT_LABELS, shopDay };

type GateSql = { query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]> };

/** Closed module, or a person at none, is the same 404 as a missing page. */
export async function manufactureNoticeGate(
  sql: Pick<GateSql, "query">,
  actor: ManufacturingActor,
): Promise<ModuleNotFound | { level: Exclude<ManufacturingAccess, "none"> }> {
  const gate = await assertModuleOpen(sql, "manufacture");
  if (isModuleNotFound(gate)) return MODULE_NOT_FOUND;
  const level = manufacturingAreaLevel(actor, "manufacture");
  if (level === "none") return MODULE_NOT_FOUND;
  return { level };
}

export type MfgEventDraft = {
  shopId: string;
  kind: MfgEventKind;
  subjectKind: string;
  subjectId: string;
  actorId: string;
  title: string;
  detail?: string;
  href?: string;
  dedupeKey: string;
  recipientIds: readonly string[];
};

export type MfgMail = { shopId: string; to: string; subject: string; text: string };
type Mailer = (mail: MfgMail) => Promise<void>;

async function defaultMailer(mail: MfgMail): Promise<void> {
  throw new Error(`Manufacturing notice mail is not set (${mail.shopId}).`);
}

let mailer: Mailer = defaultMailer;

/** Tests replace the sender. Pass null to restore the shop mailer. */
export function setMfgNoticeMailer(next: Mailer | null): void {
  mailer = next ?? defaultMailer;
}

async function tableReady(q: Query, name: string): Promise<boolean> {
  const rows = await q<{ reg: string | null }>(`select to_regclass($1) as reg`, [name]);
  return Boolean(rows[0]?.reg);
}

function idsOf(raw: unknown): string[] {
  const value = typeof raw === "string" ? JSON.parse(raw) as unknown : raw;
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => String(item ?? "").trim()).filter(Boolean))];
}

export type NoticePerson = { userId: string; role: string; label: string; email: string };

/** People who start with every event: the next actor for a floor notice. */
/** Manufacturing leads, the purchasing role, and the job's project manager. */
/** Manufacturing leads, the shipping role, and the job's project manager. */
export async function shipmentAudience(q: Query, shopId: string, pmUserId: string | null): Promise<string[]> {
  const people = await noticePeople(q, shopId);
  const ids = people
    .filter((person) => isNoticeLead(person.role) || isNoticeLead(person.label) || isShippingRole(person.role) || isShippingRole(person.label))
    .map((person) => person.userId);
  if (pmUserId) ids.push(pmUserId);
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
}

export async function supplyAudience(q: Query, shopId: string, pmUserId: string | null): Promise<string[]> {
  const people = await noticePeople(q, shopId);
  const ids = people
    .filter((person) => isNoticeLead(person.role) || isNoticeLead(person.label) || isSupplyRole(person.role) || isSupplyRole(person.label))
    .map((person) => person.userId);
  if (pmUserId) ids.push(pmUserId);
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
}

export async function leadRecipients(q: Query, shopId: string, except: readonly string[] = []): Promise<string[]> {
  const people = await noticePeople(q, shopId);
  const skip = new Set(except);
  return people
    .filter((person) => !skip.has(person.userId))
    .filter((person) => defaultKinds(person.role).length === MFG_EVENT_KINDS.length || defaultKinds(person.label).length === MFG_EVENT_KINDS.length)
    .map((person) => person.userId);
}

async function noticePeople(q: Query, shopId: string): Promise<NoticePerson[]> {
  if (!(await tableReady(q, "employees"))) return [];
  try {
    const rows = await q<{ user_id: string; role: string; label: string; email: string }>(
      `select e.user_id, coalesce(e.role, '') as role, coalesce(r.label, '') as label,
              coalesce(nullif(btrim(u.email), ''), nullif(btrim(e.email), ''), '') as email
         from employees e
         left join shop_roles r on r.shop_id = e.shop_id and r.slug = e.role
         left join "user" u on u.id = e.user_id
        where e.shop_id = $1 and e.active is not false and coalesce(btrim(e.user_id), '') <> ''`,
      [shopId],
    );
    return rows.map((row) => ({ userId: row.user_id, role: row.role, label: row.label, email: row.email }));
  } catch {
    const rows = await q<{ user_id: string; role: string; email: string }>(
      `select user_id, coalesce(role, '') as role, coalesce(email, '') as email
         from employees
        where shop_id = $1 and active is not false and coalesce(btrim(user_id), '') <> ''`,
      [shopId],
    ).catch(() => [] as { user_id: string; role: string; email: string }[]);
    return rows.map((row) => ({ userId: row.user_id, role: row.role, label: "", email: row.email }));
  }
}

export async function enqueueMfgEvent(q: Query, input: MfgEventDraft): Promise<number | null> {
  if (!(await tableReady(q, "mfg_event_outbox"))) return null;
  const title = input.title.trim().slice(0, 200);
  if (!title || !isMfgEventKind(input.kind)) return null;
  const recipients = [...new Set(input.recipientIds.map((id) => id.trim()).filter(Boolean))];
  const rows = await q<{ id: string | number }>(
    `insert into mfg_event_outbox (
       shop_id, kind, subject_kind, subject_id, actor_id, title, detail, href, dedupe_key, recipient_ids
     ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
     on conflict (shop_id, dedupe_key) do nothing
     returning id`,
    [
      input.shopId,
      input.kind,
      input.subjectKind,
      input.subjectId,
      input.actorId,
      title,
      (input.detail ?? "").slice(0, 500),
      input.href ?? "/manufacture",
      input.dedupeKey,
      JSON.stringify(recipients),
    ],
  );
  const id = rows[0] ? Number(rows[0].id) : null;
  if (id == null || !(await tableReady(q, "mfg_todos"))) return id;
  for (const userId of recipients) {
    await q(
      `insert into mfg_todos (shop_id, user_id, outbox_id, kind, subject_kind, subject_id, title, href)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (shop_id, user_id, kind, subject_kind, subject_id) do nothing`,
      [input.shopId, userId, id, input.kind, input.subjectKind, input.subjectId, title, input.href ?? "/manufacture"],
    );
  }
  return id;
}

/** Same query as the business change. A missing outbox table leaves the change alone. */
export async function noteMfg(q: Query, input: MfgEventDraft): Promise<void> {
  await enqueueMfgEvent(q, input);
}

export async function closeMfgTodos(q: Query, shopId: string, kind: MfgEventKind, subjectKind: string, subjectId: string): Promise<void> {
  if (!(await tableReady(q, "mfg_todos"))) return;
  await q(
    `update mfg_todos set done_at = now()
      where shop_id = $1 and kind = $2 and subject_kind = $3 and subject_id = $4 and done_at is null`,
    [shopId, kind, subjectKind, subjectId],
  );
}

export type MfgSubscriptionView = {
  kind: MfgEventKind;
  label: string;
  on: boolean;
  email: boolean;
  emailAllowed: boolean;
  mark: string;
  tone: string;
};

export async function readMfgSubscriptionView(q: Query, shopId: string, userId: string, role: string): Promise<{
  browserOptIn: boolean;
  customized: boolean;
  rows: MfgSubscriptionView[];
}> {
  const prefs = await tableReady(q, "mfg_notify_prefs")
    ? await q<{ browser_opt_in: boolean; customized: boolean }>(
      `select browser_opt_in, customized from mfg_notify_prefs where shop_id = $1 and user_id = $2`,
      [shopId, userId],
    )
    : [];
  const saved = await tableReady(q, "mfg_event_subscriptions")
    ? await q<{ kind: string; email: boolean }>(
      `select kind, email from mfg_event_subscriptions where shop_id = $1 and user_id = $2`,
      [shopId, userId],
    )
    : [];
  const customized = Boolean(prefs[0]?.customized);
  const savedKinds = saved.map((row) => row.kind);
  const emailByKind = new Map(saved.map((row) => [row.kind, row.email]));
  return {
    browserOptIn: Boolean(prefs[0]?.browser_opt_in),
    customized,
    rows: MFG_EVENT_KINDS.map((kind) => {
      const mark = eventMark(kind);
      return {
        kind,
        label: MFG_EVENT_LABELS[kind],
        on: wantsEvent({ role, kind, customized, savedKinds }),
        email: emailWanted({ role, kind, customized, savedEmail: Boolean(emailByKind.get(kind)) }),
        emailAllowed: deliversEmail(kind),
        mark: mark.mark,
        tone: mark.label,
      };
    }),
  };
}

export async function saveMfgSubscriptions(
  q: Query,
  shopId: string,
  userId: string,
  rows: readonly { kind: string; on: boolean; email: boolean }[],
): Promise<void> {
  if (!(await tableReady(q, "mfg_event_subscriptions"))) return;
  await q(`delete from mfg_event_subscriptions where shop_id = $1 and user_id = $2`, [shopId, userId]);
  for (const row of rows) {
    if (!row.on || !isMfgEventKind(row.kind)) continue;
    await q(
      `insert into mfg_event_subscriptions (shop_id, user_id, kind, email) values ($1, $2, $3, $4)
       on conflict (shop_id, user_id, kind) do update set email = excluded.email`,
      [shopId, userId, row.kind, deliversEmail(row.kind) && row.email],
    );
  }
  await q(
    `insert into mfg_notify_prefs (shop_id, user_id, customized) values ($1, $2, true)
     on conflict (shop_id, user_id) do update set customized = true`,
    [shopId, userId],
  );
}

export async function saveMfgBrowserOptIn(q: Query, shopId: string, userId: string, on: boolean): Promise<void> {
  if (!(await tableReady(q, "mfg_notify_prefs"))) return;
  await q(
    `insert into mfg_notify_prefs (shop_id, user_id, browser_opt_in) values ($1, $2, $3)
     on conflict (shop_id, user_id) do update set browser_opt_in = excluded.browser_opt_in`,
    [shopId, userId, on],
  );
}

export type MfgBellItem = {
  id: number;
  kind: string;
  title: string;
  detail: string;
  href: string;
  mark: string;
  tone: string;
  read: boolean;
  createdAt: string;
};

export async function listMfgBell(q: Query, shopId: string, userId: string): Promise<MfgBellItem[]> {
  if (!(await tableReady(q, "mfg_notifications"))) return [];
  const rows = await q<{
    id: string | number; kind: string; title: string; detail: string; href: string; read_at: string | null; created_at: string;
  }>(
    `select id, kind, title, detail, href, read_at::text as read_at, created_at::text as created_at
       from mfg_notifications
      where shop_id = $1 and user_id = $2
      order by id desc
      limit 30`,
    [shopId, userId],
  );
  return rows.map((row) => {
    const mark = eventMark(row.kind);
    return {
      id: Number(row.id),
      kind: row.kind,
      title: row.title,
      detail: row.detail,
      href: row.href,
      mark: mark.mark,
      tone: mark.label,
      read: row.read_at != null,
      createdAt: row.created_at,
    };
  });
}

export async function markMfgRead(q: Query, shopId: string, userId: string, id: number): Promise<void> {
  if (!(await tableReady(q, "mfg_notifications"))) return;
  await q(
    `update mfg_notifications set read_at = now()
      where shop_id = $1 and user_id = $2 and id = $3 and read_at is null`,
    [shopId, userId, id],
  );
}

export type MfgEventRow = {
  id: number;
  kind: MfgEventKind;
  title: string;
  detail: string;
  href: string;
  status: string;
  subjectKind: string;
  subjectId: string;
  mark: string;
  tone: string;
  label: string;
  createdAt: string;
};

export async function listMfgEvents(q: Query, shopId: string): Promise<MfgEventRow[]> {
  if (!(await tableReady(q, "mfg_event_outbox"))) return [];
  const rows = await q<{
    id: string | number; kind: string; title: string; detail: string; href: string; status: string;
    subject_kind: string; subject_id: string; created_at: string;
  }>(
    `select id, kind, title, detail, href, status, subject_kind, subject_id, created_at::text as created_at
       from mfg_event_outbox
      where shop_id = $1
      order by id desc
      limit 80`,
    [shopId],
  );
  return rows.filter((row): row is typeof row & { kind: MfgEventKind } => isMfgEventKind(row.kind)).map((row) => {
    const mark = eventMark(row.kind);
    return {
      id: Number(row.id),
      kind: row.kind,
      title: row.title,
      detail: row.detail,
      href: row.href,
      status: row.status,
      subjectKind: row.subject_kind,
      subjectId: row.subject_id,
      mark: mark.mark,
      tone: mark.label,
      label: MFG_EVENT_LABELS[row.kind],
      createdAt: row.created_at,
    };
  });
}

type OutboxRow = {
  id: string | number;
  shop_id: string;
  kind: string;
  title: string;
  detail: string;
  href: string;
  recipient_ids: unknown;
  attempts: number;
};

async function prefsFor(q: Query, shopId: string): Promise<Map<string, { browser: boolean; customized: boolean }>> {
  const map = new Map<string, { browser: boolean; customized: boolean }>();
  if (!(await tableReady(q, "mfg_notify_prefs"))) return map;
  const rows = await q<{ user_id: string; browser_opt_in: boolean; customized: boolean }>(
    `select user_id, browser_opt_in, customized from mfg_notify_prefs where shop_id = $1`,
    [shopId],
  );
  for (const row of rows) map.set(row.user_id, { browser: row.browser_opt_in, customized: row.customized });
  return map;
}

async function subsFor(q: Query, shopId: string): Promise<Map<string, Map<string, boolean>>> {
  const map = new Map<string, Map<string, boolean>>();
  if (!(await tableReady(q, "mfg_event_subscriptions"))) return map;
  const rows = await q<{ user_id: string; kind: string; email: boolean }>(
    `select user_id, kind, email from mfg_event_subscriptions where shop_id = $1`,
    [shopId],
  );
  for (const row of rows) {
    const bag = map.get(row.user_id) ?? new Map<string, boolean>();
    bag.set(row.kind, row.email);
    map.set(row.user_id, bag);
  }
  return map;
}

async function alreadySent(q: Query, outboxId: number, userId: string, channel: string): Promise<boolean> {
  const rows = await q<{ ok: number }>(
    `select 1 as ok from mfg_deliveries where outbox_id = $1 and user_id = $2 and channel = $3`,
    [outboxId, userId, channel],
  );
  return rows.length > 0;
}

async function recordDelivery(q: Query, shopId: string, outboxId: number, userId: string, channel: string): Promise<boolean> {
  const rows = await q<{ outbox_id: number }>(
    `insert into mfg_deliveries (shop_id, outbox_id, user_id, channel, status)
     values ($1, $2, $3, $4, 'sent')
     on conflict (outbox_id, user_id, channel) do nothing
     returning outbox_id`,
    [shopId, outboxId, userId, channel],
  );
  return rows.length > 0;
}

async function deliverOne(q: Query, id: number, now: Date): Promise<{ delivered: boolean; mailed: number; failed: boolean }> {
  const rows = await q<OutboxRow>(
    `select id, shop_id, kind, title, detail, href, recipient_ids, attempts
       from mfg_event_outbox where id = $1 and status = 'pending'`,
    [id],
  );
  const row = rows[0];
  if (!row || !isMfgEventKind(row.kind)) return { delivered: false, mailed: 0, failed: false };
  const people = await noticePeople(q, row.shop_id);
  const byId = new Map(people.map((person) => [person.userId, person]));
  const named = idsOf(row.recipient_ids);
  const audience = named.length ? named : people.map((person) => person.userId);
  const prefs = await prefsFor(q, row.shop_id);
  const subs = await subsFor(q, row.shop_id);
  let mailed = 0;
  let failed = false;
  let error = "";
  for (const userId of audience) {
    const person = byId.get(userId) ?? { userId, role: "", label: "", email: "" };
    const bag = subs.get(userId);
    const customized = Boolean(prefs.get(userId)?.customized);
    const savedKinds = bag ? [...bag.keys()] : [];
    const namedSupply = named.includes(userId) && isSupplyKind(row.kind) && !customized;
    const namedShip = named.includes(userId) && isShipKind(row.kind) && !customized;
    if (!wantsEvent({ role: person.role, roleLabel: person.label, kind: row.kind, customized, savedKinds }) && !namedSupply && !namedShip) continue;
    await q(
      `insert into mfg_notifications (shop_id, user_id, outbox_id, kind, title, detail, href)
       values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (outbox_id, user_id) do nothing`,
      [row.shop_id, userId, id, row.kind, row.title, row.detail, row.href],
    );
    await recordDelivery(q, row.shop_id, id, userId, "bell");
    if (prefs.get(userId)?.browser) await recordDelivery(q, row.shop_id, id, userId, "browser");
    const savedEmail = Boolean(bag?.get(row.kind));
    if (!emailWanted({ role: person.role, roleLabel: person.label, kind: row.kind, customized, savedEmail })) continue;
    if (await alreadySent(q, id, userId, "email")) continue;
    const email = person.email.trim();
    if (!email.includes("@")) continue;
    try {
      const mark = eventMark(row.kind);
      await mailer({
        shopId: row.shop_id,
        to: email,
        subject: `${mark.label}: ${row.title}`,
        text: `${row.title}\n${row.detail}\n${row.href}\n`,
      });
      await recordDelivery(q, row.shop_id, id, userId, "email");
      mailed += 1;
    } catch (err) {
      failed = true;
      error = err instanceof Error ? err.message : "Mail failed";
    }
  }
  if (failed) {
    const attempts = Number(row.attempts) + 1;
    const dead = attempts >= MFG_MAX_ATTEMPTS;
    await q(
      `update mfg_event_outbox
          set attempts = $2, next_attempt_at = $3, last_error = $4, status = $5
        where id = $1 and status = 'pending'`,
      [id, attempts, nextAttemptAt(attempts, now).toISOString(), error.slice(0, 300), dead ? "dead" : "pending"],
    );
    return { delivered: dead, mailed, failed: true };
  }
  await q(
    `update mfg_event_outbox
        set status = 'delivered', delivered_at = now(), last_error = ''
      where id = $1 and status = 'pending'`,
    [id],
  );
  return { delivered: true, mailed, failed: false };
}

export async function deliverMfgOutbox(
  q: Query,
  now = new Date(),
  kinds?: readonly string[],
): Promise<{ delivered: number; mailed: number }> {
  if (!(await tableReady(q, "mfg_event_outbox"))) return { delivered: 0, mailed: 0 };
  const due = await q<{ id: string | number }>(
    `select id from mfg_event_outbox
      where status = 'pending' and next_attempt_at <= $1
        and ($2::text[] is null or kind = any($2::text[]))
      order by id
      limit 40`,
    [now.toISOString(), kinds ?? null],
  );
  let delivered = 0;
  let mailed = 0;
  for (const row of due) {
    const result = await deliverOne(q, Number(row.id), now);
    if (result.delivered) delivered += 1;
    mailed += result.mailed;
  }
  return { delivered, mailed };
}

export async function sweepMfgLate(q: Query, now = new Date()): Promise<number> {
  if (!(await tableReady(q, "mfg_event_outbox")) || !(await tableReady(q, "work_orders"))) return 0;
  const day = shopDay(now);
  let rows: { id: string | number; shop_id: string; title: string; number: string | null; due_on: string; created_by: string }[] = [];
  try {
    rows = await q(
      `select id, shop_id, title, number, due_on::text as due_on, created_by
         from work_orders
        where due_on is not null and due_on < $1::date and status not in ('complete', 'closed')
        order by shop_id, id`,
      [day],
    );
  } catch {
    return 0;
  }
  let added = 0;
  for (const row of rows) {
    const due = String(row.due_on).slice(0, 10);
    const id = await enqueueMfgEvent(q, {
      shopId: row.shop_id,
      kind: "item_late",
      subjectKind: "work_order",
      subjectId: String(row.id),
      actorId: "",
      title: `Late: ${row.number || row.title}`,
      detail: row.title,
      href: "/manufacture",
      dedupeKey: `item-late:${row.id}:${due}`,
      recipientIds: await leadRecipients(q, row.shop_id, []),
    });
    if (id != null) {
      const fresh = await q<{ status: string }>(`select status from mfg_event_outbox where id = $1`, [id]);
      if (fresh[0]?.status === "pending" && Number(row.id) > 0) added += 1;
    }
  }
  return added;
}

/**
 * Runs work as one shop: crok.shop_id is set for that transaction only.
 * The worker passes one that takes a pooled connection per shop.
 */
export type ShopRunner = <T>(shopId: string, fn: (q: Query) => Promise<T>) => Promise<T>;

/**
 * Shop runner on a single connection (PGLite, a test, or one checked-out client).
 * Do not use it with a pool: begin and commit must reach the same connection.
 */
export function sameConnectionShopRunner(q: Query): ShopRunner {
  return async <T>(shopId: string, fn: (q: Query) => Promise<T>): Promise<T> => {
    await q("begin");
    try {
      await q(`select set_config('crok.shop_id', $1, true), set_config('crok.user_id', '', true)`, [shopId]);
      const out = await fn(q);
      await q("commit");
      return out;
    } catch (err) {
      await q("rollback").catch(() => undefined);
      throw err;
    }
  };
}

type LateRow = { id: string | number; shop_id: string; order_ref: string; vendor: string; expected_on: string; pm_user: string | null };

/**
 * Placed purchase orders tied to a shortage, past the expected day.
 * Shortage links are forced to the shop, so the sweep lists the shops with a
 * late order first (purchase_requests is not shop-forced), then reads each
 * shop inside its own shop transaction. One shop failing does not stop the rest.
 */
export async function sweepPoLate(q: Query, now = new Date(), inShop: ShopRunner = sameConnectionShopRunner(q)): Promise<number> {
  if (!(await tableReady(q, "mfg_event_outbox")) || !(await tableReady(q, "purchase_requests"))) return 0;
  if (!(await tableReady(q, "purchase_shortage_links"))) return 0;
  const day = shopDay(now);
  let shops: string[] = [];
  try {
    shops = (await q<{ shop_id: string }>(
      `select distinct r.shop_id
         from purchase_requests r
        where r.status in ('ordered', 'partial')
          and r.expected_on is not null
          and r.expected_on < $1::date
          and coalesce(r.shop_id, '') <> ''
        order by r.shop_id`,
      [day],
    )).map((row) => String(row.shop_id));
  } catch {
    return 0;
  }
  let added = 0;
  for (const shopId of shops) {
    let rows: LateRow[] = [];
    try {
      // Only the shortage-link read needs the shop. The notice writes stay on q, as before.
      rows = await inShop(shopId, (sq) => lateRowsForShop(sq, shopId, day));
    } catch {
      continue;
    }
    added += await enqueuePoLate(q, rows);
  }
  return added;
}

function lateRowsForShop(q: Query, shopId: string, day: string): Promise<LateRow[]> {
  return q<LateRow>(
    `select r.id, r.shop_id, coalesce(r.order_ref, '') as order_ref, coalesce(r.vendor, '') as vendor,
            r.expected_on::text as expected_on, e.user_id as pm_user
       from purchase_requests r
       left join field_jobs f on f.id = r.field_job_id
       left join employees e on e.id = f.pm_employee_id and e.active is not false
      where r.shop_id = $2
        and r.status in ('ordered', 'partial')
        and r.expected_on is not null
        and r.expected_on < $1::date
        and exists (
          select 1 from purchase_shortage_links l
           where l.request_id = r.id and l.shop_id = r.shop_id and l.released_at is null
        )
      order by r.id`,
    [day, shopId],
  );
}

async function enqueuePoLate(q: Query, rows: readonly LateRow[]): Promise<number> {
  let added = 0;
  for (const row of rows) {
    const due = String(row.expected_on).slice(0, 10);
    const label = row.order_ref || row.vendor || `Request ${row.id}`;
    const id = await enqueueMfgEvent(q, {
      shopId: row.shop_id,
      kind: "po.late",
      subjectKind: "purchase_request",
      subjectId: String(row.id),
      actorId: "",
      title: `PO late: ${label}`,
      detail: due,
      href: "/purchasing",
      dedupeKey: `po-late:${row.id}:${due}`,
      recipientIds: await supplyAudience(q, row.shop_id, row.pm_user),
    });
    if (id != null) added += 1;
  }
  return added;
}

/**
 * Worker entry. A closed Manufacture module still delivers shipment notices
 * when Shipping is open. Both closed delivers nothing.
 */
export async function runMfgNoticeSweep(
  q: Query,
  now = new Date(),
  inShop: ShopRunner = sameConnectionShopRunner(q),
): Promise<{ delivered: number; late: number; mailed: number; closed: boolean }> {
  const sql = { query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => q<T>(text, params) };
  const manufactureOpen = !isModuleNotFound(await assertModuleOpen(sql, "manufacture"));
  const shippingOpen = !isModuleNotFound(await assertModuleOpen(sql, "shipping"));
  if (!manufactureOpen && !shippingOpen) return { delivered: 0, late: 0, mailed: 0, closed: true };
  const late = manufactureOpen ? (await sweepMfgLate(q, now)) + (await sweepPoLate(q, now, inShop)) : 0;
  const sent = await deliverMfgOutbox(q, now, manufactureOpen ? undefined : MFG_SHIP_KINDS);
  return { delivered: sent.delivered, late, mailed: sent.mailed, closed: false };
}

export function subscriptionSeed(role: string): { kind: MfgEventKind; email: boolean }[] {
  return defaultKinds(role).map((kind) => ({ kind, email: defaultEmail(role, kind) }));
}

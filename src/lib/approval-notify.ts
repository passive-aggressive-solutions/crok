/**
 * Mail the people an approval is routed to, and a read-only copy to developers
 * who have Testing on. Mail trouble never fails the approval itself.
 * Developer Test Mode does not add anyone to the approver list.
 */
import { isLegacyPurchase, isLegacySupervisor, loadApprovalLevels } from "./approval-levels.ts";
import { approvalLinks, mailBodies, routedApproverIds, type ApprovalKind, type RoutePerson } from "./approval-route-core.ts";
import { approvalSettings, type Query } from "./approvals-settings.ts";
import { cleanBands, DEFAULT_BANDS, type Band } from "./estimate-signoff-core.ts";
import { testerCopyRecipients } from "./developer-test-core.ts";
import { getSql } from "./db";
import { publicOrigin } from "./public-origin.ts";
import { isDeveloperEmail, isOwnerEmail } from "./shop.ts";

export type ApprovalFanout = {
  shopId: string;
  kind: ApprovalKind;
  phase: "request" | "approved" | "rejected" | "reopened";
  title: string;
  detail: string;
  amount: number;
  subjectUserId: string;
  pmUserId?: string | null;
  payeeUserIds?: string[];
  authors?: string[];
  id?: number | null;
  weekStart?: string | null;
};

async function bandsFor(q: Query, shopId: string): Promise<{ on: boolean; bands: Band[] }> {
  const base = await approvalSettings(q, shopId);
  try {
    const rows = await q<{ shop_id: string; estimates: boolean; estimate_bands: unknown }>(
      `select shop_id, estimates, estimate_bands from approval_settings where shop_id = any($1::text[])`,
      [["*", shopId]],
    );
    const row = rows.find((r) => r.shop_id === shopId) ?? rows.find((r) => r.shop_id === "*");
    const raw = typeof row?.estimate_bands === "string" ? JSON.parse(row.estimate_bands) : row?.estimate_bands;
    const bands = row ? cleanBands(raw) : cleanBands(DEFAULT_BANDS);
    return { on: base.enabled && (row ? Boolean(row.estimates) : true), bands };
  } catch {
    return { on: false, bands: cleanBands(DEFAULT_BANDS) };
  }
}

async function people(q: Query, shopId: string): Promise<RoutePerson[]> {
  const rows = await q<{ user_id: string; role: string; active: boolean; role_label: string; email: string; sup_user: string | null; is_manager: boolean }>(
    `select e.user_id, e.role, e.active, coalesce(r.label, '') as role_label,
            coalesce(nullif(btrim(u.email), ''), nullif(btrim(e.email), ''), '') as email,
            s.user_id as sup_user, e.is_manager
       from employees e
       left join shop_roles r on r.shop_id = e.shop_id and r.slug = e.role
       left join "user" u on u.id = e.user_id
       left join employees s on s.id = e.supervisor_employee_id and s.shop_id = e.shop_id and s.active
      where e.shop_id = $1 and coalesce(btrim(e.user_id), '') <> ''`,
    [shopId],
  );
  return rows.map((row) => ({
    userId: row.user_id,
    role: row.role,
    roleLabel: row.role_label,
    isOwner: row.role.trim().toLowerCase() === "owner" || isOwnerEmail(row.email),
    isDeveloper: row.role.trim().toLowerCase() === "developer" || isDeveloperEmail(row.email),
    active: row.active !== false,
    email: row.email,
    isManager: row.is_manager === true,
  }));
}

function absolute(path: string): string {
  const origin = publicOrigin(process.env);
  return origin ? `${origin}${path}` : path;
}

export type NamedFanout = {
  shopId: string;
  recipientIds: readonly string[];
  phase: ApprovalFanout["phase"];
  title: string;
  detail: string;
  href: string;
  copyHref: string;
};

async function sendApprovalMail(q: Query, event: NamedFanout): Promise<void> {
  const shopPeople = await people(q, event.shopId).catch(() => [] as RoutePerson[]);
  const byId = new Map(shopPeople.map((person) => [person.userId, person.email]));
  const bodies = mailBodies({
    phase: event.phase,
    title: event.title,
    detail: event.detail,
    href: absolute(event.href),
    copyHref: absolute(event.copyHref),
  });
  const { sendSystemMail } = await import("./system-mail.server.ts");
  const sent = new Set<string>();
  for (const id of event.recipientIds) {
    const email = (byId.get(id) || "").trim();
    if (!email.includes("@") || sent.has(email.toLowerCase())) continue;
    sent.add(email.toLowerCase());
    await sendSystemMail("system", { to: email, subject: bodies.original.subject, text: bodies.original.text }, { shopId: event.shopId, logTag: "crok-approval" }).catch(() => "logged" as const);
  }
  const master = await q<{ enabled: boolean }>(`select enabled from developer_test_mode where shop_id = $1`, [event.shopId]).catch(() => [] as { enabled: boolean }[]);
  const testers = await q<{ user_id: string; testing: boolean; email: string }>(
    `select t.user_id, t.testing, coalesce(nullif(btrim(u.email), ''), nullif(btrim(e.email), ''), '') as email
       from developer_testers t
       left join "user" u on u.id = t.user_id
       left join employees e on e.shop_id = t.shop_id and e.user_id = t.user_id
      where t.shop_id = $1`,
    [event.shopId],
  ).catch(() => [] as { user_id: string; testing: boolean; email: string }[]);
  const copies = testerCopyRecipients({
    masterOn: master.length ? Boolean(master[0].enabled) : true,
    testers: testers.map((row) => ({ userId: row.user_id, testing: row.testing, email: row.email })),
  });
  for (const copy of copies) {
    await sendSystemMail("system", { to: copy.email, subject: bodies.copy.subject, text: bodies.copy.text }, { shopId: event.shopId, logTag: "crok-approval-copy" }).catch(() => "logged" as const);
  }
}

/** Mail a named list. Same letter and tester copy as an approval request. Never throws. */
export async function fanoutToPeople(event: NamedFanout): Promise<void> {
  try {
    const sql = await getSql();
    const q: Query = (text, params) => sql.query(text, params);
    await sendApprovalMail(q, event);
  } catch (err) {
    console.error("[approval-notify]", err instanceof Error ? err.message : err);
  }
}

/** Sends the original to routed approvers and a copy to testers. Never throws. */
export async function fanoutApproval(event: ApprovalFanout): Promise<void> {
  try {
    const sql = await getSql();
    const q: Query = (text, params) => sql.query(text, params);
    const shopPeople = await people(q, event.shopId).catch(() => [] as RoutePerson[]);
    const levels = await loadApprovalLevels(q, event.shopId);
    const chosen = event.kind === "timesheet" || event.kind === "pto" ? levels.timesheets : event.kind === "purchase" ? levels.purchases : levels.receipts;
    const legacy = event.kind === "purchase" ? isLegacyPurchase(chosen) : isLegacySupervisor(chosen);
    const signoff = event.kind === "estimate" ? await bandsFor(q, event.shopId) : { on: false, bands: cleanBands(DEFAULT_BANDS) };
    const ids = new Set(routedApproverIds({
      kind: event.kind,
      people: shopPeople,
      subjectUserId: event.subjectUserId,
      supervisorUserId: await supervisorOf(q, event.shopId, event.subjectUserId),
      pmUserId: event.pmUserId,
      payeeUserIds: event.payeeUserIds,
      authors: event.authors,
      amount: event.amount,
      levels: chosen,
      legacyLevels: legacy,
      bands: signoff.bands,
      signoffOn: signoff.on,
    }));
    if (event.phase !== "request") ids.add(event.subjectUserId);
    const links = approvalLinks({ kind: event.kind, id: event.id, userId: event.subjectUserId, weekStart: event.weekStart });
    await sendApprovalMail(q, {
      shopId: event.shopId,
      recipientIds: [...ids],
      phase: event.phase,
      title: event.title,
      detail: event.detail,
      href: links.href,
      copyHref: links.copyHref,
    });
  } catch (err) {
    console.error("[approval-notify]", err instanceof Error ? err.message : err);
  }
}

async function supervisorOf(q: Query, shopId: string, userId: string): Promise<string | null> {
  try {
    const rows = await q<{ sup: string | null }>(
      `select s.user_id as sup
         from employees e
         left join employees s on s.id = e.supervisor_employee_id and s.shop_id = e.shop_id and s.active and coalesce(btrim(s.user_id), '') <> ''
        where e.shop_id = $1 and e.user_id = $2
        limit 1`,
      [shopId, userId],
    );
    return rows[0]?.sup ?? null;
  } catch {
    return null;
  }
}


/**
 * Nonconformance reports. Close-out waits on the approvals chain.
 * Importing reports, and deleting more than one, spend the step-up grant.
 */
import type { Approver, QueueItem } from "../approvals-core.ts";
import { customLevelRule } from "../approval-levels.ts";
import type { Query } from "../approvals-settings.ts";
import { approvalHref, closeMfgTodos, leadRecipients, noteMfg } from "./notify.ts";
import { commitMajorStep } from "../auth/mfa-methods-core.ts";
import {
  cleanNote,
  cleanQcLabel,
  dispositionLabel,
  formatNcrNumber,
  isNcrDisposition,
  parseNcrImport,
  type NcrDisposition,
  type NcrStatus,
} from "./qc-core.ts";
import type { StepGate } from "./qc.ts";

export type NcrRow = {
  id: number;
  number: string;
  workOrderId: number | null;
  qcCheckId: number | null;
  title: string;
  description: string;
  status: NcrStatus;
  disposition: NcrDisposition | null;
  dispositionNote: string;
  raisedBy: string;
  raisedAt: string;
  closedBy: string;
  closedAt: string | null;
  closeNote: string;
  approvalStatus: string;
};

export type NcrVisit = { id: number; note: string; visitedBy: string; visitedAt: string };

const APPROVE_LEVELS = [{ from: 0, roles: ["admin", "owner", "manufacturing_manager"], supervisor: false, pm: false }];

function num(value: string | number | null | undefined): number {
  return Number(value) || 0;
}

function missingRelation(err: unknown): boolean {
  const code = err && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "42P01" || code === "42703") return true;
  const message = err instanceof Error ? err.message : "";
  return /does not exist/i.test(message);
}

function mayApprove(actor: Approver, raisedBy: string): { ok: boolean; reason: string } {
  return customLevelRule(APPROVE_LEVELS, 0, actor, { userId: raisedBy }, "timesheet");
}

async function takeNumber(q: Query, shopId: string): Promise<string> {
  const rows = await q<{ n: string | number }>(
    `insert into ncr_pools (shop_id, next_no) values ($1, 2)
     on conflict (shop_id) do update set next_no = ncr_pools.next_no + 1
     returning next_no - 1 as n`,
    [shopId],
  );
  return formatNcrNumber(num(rows[0]?.n) || 1);
}

async function event(q: Query, shopId: string, id: number, action: string, actor: string, note = "") {
  await q(
    `insert into ncr_events (shop_id, ncr_id, action, actor, note) values ($1, $2, $3, $4, $5)`,
    [shopId, id, action, actor, note],
  );
}

type DbNcr = {
  id: string | number;
  number: string | null;
  work_order_id: string | number | null;
  qc_check_id: string | number | null;
  title: string;
  description: string;
  status: string;
  disposition: string | null;
  disposition_note: string;
  raised_by: string;
  raised_at: string;
  closed_by: string;
  closed_at: string | null;
  close_note: string;
  approval_status: string;
};

function mapNcr(row: DbNcr): NcrRow {
  const status: NcrStatus = row.status === "closed" || row.status === "dispositioned" ? row.status : "open";
  return {
    id: num(row.id),
    number: row.number || "",
    workOrderId: row.work_order_id == null ? null : num(row.work_order_id),
    qcCheckId: row.qc_check_id == null ? null : num(row.qc_check_id),
    title: row.title,
    description: row.description,
    status,
    disposition: row.disposition && isNcrDisposition(row.disposition) ? row.disposition : null,
    dispositionNote: row.disposition_note,
    raisedBy: row.raised_by,
    raisedAt: row.raised_at,
    closedBy: row.closed_by,
    closedAt: row.closed_at,
    closeNote: row.close_note,
    approvalStatus: row.approval_status,
  };
}

const NCR_SQL = `
  select id, number, work_order_id, qc_check_id, title, description, status, disposition,
         disposition_note, raised_by, raised_at::text as raised_at, closed_by,
         closed_at::text as closed_at, close_note, approval_status
    from ncrs
`;

export async function listNcrs(q: Query, shopId: string): Promise<NcrRow[]> {
  const rows = await q<DbNcr>(`${NCR_SQL} where shop_id = $1 order by id`, [shopId]);
  return rows.map(mapNcr);
}

async function loadOne(q: Query, shopId: string, id: number): Promise<NcrRow | null> {
  const rows = await q<DbNcr>(`${NCR_SQL} where shop_id = $1 and id = $2`, [shopId, id]);
  return rows[0] ? mapNcr(rows[0]) : null;
}

export async function readNcr(q: Query, shopId: string, id: number): Promise<{ ncr: NcrRow; visits: NcrVisit[] } | null> {
  const ncr = await loadOne(q, shopId, id);
  if (!ncr) return null;
  const visits = await q<{ id: string | number; note: string; visited_by: string; visited_at: string }>(
    `select id, note, visited_by, visited_at::text as visited_at from ncr_visits
      where shop_id = $1 and ncr_id = $2 order by id`,
    [shopId, id],
  );
  return {
    ncr,
    visits: visits.map((row) => ({
      id: num(row.id),
      note: row.note,
      visitedBy: row.visited_by,
      visitedAt: row.visited_at,
    })),
  };
}

export async function raiseNcr(
  q: Query,
  input: {
    shopId: string;
    userId: string;
    title: string;
    description: string;
    workOrderId: number | null;
    qcCheckId: number | null;
  },
): Promise<NcrRow> {
  const title = cleanQcLabel(input.title);
  if (!title) throw new Error("A report needs a title.");
  if (input.workOrderId != null) {
    const orders = await q<{ id: number }>(`select id from work_orders where shop_id = $1 and id = $2`, [
      input.shopId,
      input.workOrderId,
    ]);
    if (!orders[0]) throw new Error("That work order was not found.");
  }
  if (input.qcCheckId != null) {
    const checks = await q<{ id: number; result: string; work_order_id: string | number; label: string }>(
      `select id, result, work_order_id, label from qc_checks where shop_id = $1 and id = $2`,
      [input.shopId, input.qcCheckId],
    );
    const check = checks[0];
    if (!check) throw new Error("That check was not found.");
    if (check.result !== "fail") throw new Error("Raise a nonconformance from a failed check.");
    if (input.workOrderId != null && num(check.work_order_id) !== input.workOrderId) {
      throw new Error("That check is on a different work order.");
    }
  }
  const number = await takeNumber(q, input.shopId);
  const rows = await q<{ id: string | number }>(
    `insert into ncrs (shop_id, number, work_order_id, qc_check_id, title, description, raised_by)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning id`,
    [
      input.shopId,
      number,
      input.workOrderId,
      input.qcCheckId,
      title,
      cleanNote(input.description, 2000),
      input.userId,
    ],
  );
  const id = num(rows[0]?.id);
  await event(q, input.shopId, id, "raise", input.userId);
  await noteMfg(q, {
    shopId: input.shopId,
    kind: "ncr_opened",
    subjectKind: "ncr",
    subjectId: String(id),
    actorId: input.userId,
    title: `Nonconformance opened: ${title}`,
    detail: number,
    href: "/manufacture",
    dedupeKey: `ncr-opened:${id}`,
    recipientIds: await leadRecipients(q, input.shopId, []),
  });
  if (input.qcCheckId != null) await closeMfgTodos(q, input.shopId, "qc_check_failed", "qc_check", String(input.qcCheckId));
  const saved = await loadOne(q, input.shopId, id);
  if (!saved) throw new Error("That report was not stored.");
  return saved;
}

export async function setNcrDisposition(
  q: Query,
  shopId: string,
  userId: string,
  id: number,
  disposition: NcrDisposition,
  note: string,
): Promise<NcrRow> {
  if (!isNcrDisposition(disposition)) throw new Error("Pick use as is, rework, repair, scrap, or return to vendor.");
  const current = await loadOne(q, shopId, id);
  if (!current) throw new Error("That report was not found.");
  if (current.status === "closed") throw new Error("A closed report stays closed.");
  const text = cleanNote(note, 500);
  if (!text) throw new Error("Write the disposition note.");
  await q(
    `update ncrs
        set disposition = $3, disposition_note = $4, disposition_by = $5, disposition_at = now(),
            status = 'dispositioned', approval_status = case when approval_status = 'pending' then 'none' else approval_status end,
            updated_at = now()
      where shop_id = $1 and id = $2 and status <> 'closed'`,
    [shopId, id, disposition, text, userId],
  );
  await event(q, shopId, id, "disposition", userId, disposition);
  const saved = await loadOne(q, shopId, id);
  if (!saved) throw new Error("That report was not found.");
  return saved;
}

export async function addNcrVisit(q: Query, shopId: string, userId: string, id: number, note: string): Promise<NcrVisit> {
  const current = await loadOne(q, shopId, id);
  if (!current) throw new Error("That report was not found.");
  if (current.status === "closed") throw new Error("A closed report has no further visits.");
  const text = cleanNote(note, 500);
  if (!text) throw new Error("Write what the visit found.");
  const rows = await q<{ id: string | number; visited_at: string }>(
    `insert into ncr_visits (shop_id, ncr_id, note, visited_by) values ($1, $2, $3, $4)
     returning id, visited_at::text as visited_at`,
    [shopId, id, text, userId],
  );
  await event(q, shopId, id, "visit", userId);
  return { id: num(rows[0]?.id), note: text, visitedBy: userId, visitedAt: rows[0]?.visited_at ?? "" };
}

export async function askNcrClose(q: Query, shopId: string, userId: string, id: number, note: string): Promise<NcrRow> {
  const current = await loadOne(q, shopId, id);
  if (!current) throw new Error("That report was not found.");
  if (current.status !== "dispositioned" || !current.disposition) throw new Error("Set a disposition before close-out.");
  const text = cleanNote(note, 500);
  if (text.length < 3) throw new Error("Write the close-out note.");
  await q(
    `update ncrs set approval_status = 'pending', close_note = $3, updated_at = now()
      where shop_id = $1 and id = $2 and status = 'dispositioned'`,
    [shopId, id, text],
  );
  await event(q, shopId, id, "close-ask", userId, text);
  await noteMfg(q, {
    shopId,
    kind: "ncr_close_needed",
    subjectKind: "ncr",
    subjectId: String(id),
    actorId: userId,
    title: `Close-out approval: ${current.number}`,
    detail: current.title,
    href: approvalHref("ncr", id),
    dedupeKey: `ncr-close:${id}`,
    recipientIds: await leadRecipients(q, shopId, [userId]),
  });
  const saved = await loadOne(q, shopId, id);
  if (!saved) throw new Error("That report was not found.");
  return saved;
}

export async function decideNcr(
  q: Query,
  actor: Approver,
  id: number,
  decision: "approved" | "rejected",
  reason = "",
): Promise<{ id: number; label: string; submitter: string; amount: number }> {
  const current = await loadOne(q, actor.shopId, id);
  if (!current || current.approvalStatus !== "pending") throw new Error("That report is not waiting.");
  const rule = mayApprove(actor, current.raisedBy);
  if (!rule.ok) throw new Error(rule.reason || "You cannot approve this report.");
  if (decision === "rejected") {
    await q(
      `update ncrs set approval_status = 'rejected', updated_at = now()
        where shop_id = $1 and id = $2 and approval_status = 'pending'`,
      [actor.shopId, id],
    );
    await event(q, actor.shopId, id, "rejected", actor.userId, reason);
  } else {
    await q(
      `update ncrs
          set status = 'closed', approval_status = 'approved', closed_by = $3, closed_at = now(), updated_at = now()
        where shop_id = $1 and id = $2 and approval_status = 'pending' and status = 'dispositioned'`,
      [actor.shopId, id, actor.userId],
    );
    await event(q, actor.shopId, id, "approved", actor.userId);
    await noteMfg(q, {
      shopId: actor.shopId,
      kind: "ncr_closed",
      subjectKind: "ncr",
      subjectId: String(id),
      actorId: actor.userId,
      title: `Nonconformance closed: ${current.number}`,
      detail: current.title,
      href: "/manufacture",
      dedupeKey: `ncr-closed:${id}`,
      recipientIds: current.raisedBy ? [current.raisedBy] : await leadRecipients(q, actor.shopId, []),
    });
    await closeMfgTodos(q, actor.shopId, "ncr_opened", "ncr", String(id));
    await closeMfgTodos(q, actor.shopId, "ncr_close_needed", "ncr", String(id));
  }
  return { id, label: `${current.number} ${current.title}`.trim(), submitter: current.raisedBy, amount: 0 };
}

async function deleteBody(q: Query, shopId: string, ids: number[]): Promise<{ deleted: number }> {
  const rows = await q<{ id: string | number }>(
    `delete from ncrs where shop_id = $1 and id = any($2::bigint[]) and status <> 'closed' returning id`,
    [shopId, ids],
  );
  return { deleted: rows.length };
}

export async function deleteNcrs(
  q: Query,
  shopId: string,
  ids: number[],
  step: StepGate,
  bulk: boolean,
): Promise<{ deleted: number }> {
  const clean = [...new Set(ids.map((id) => Math.floor(id)).filter((id) => id > 0))];
  if (!clean.length) throw new Error("Pick reports to delete.");
  if (bulk || clean.length > 1) {
    const { value } = await commitMajorStep(
      q,
      step.userId,
      "manufacture.ncr-delete",
      step.grantId,
      step.env,
      "ncrs",
      () => deleteBody(q, shopId, clean),
    );
    return value;
  }
  return deleteBody(q, shopId, clean);
}

async function importBody(q: Query, shopId: string, userId: string, text: string): Promise<{ reports: number }> {
  const parsed = parseNcrImport(text);
  if (parsed.error) throw new Error(parsed.error);
  for (const row of parsed.rows) {
    const raised = await raiseNcr(q, {
      shopId,
      userId,
      title: row.title,
      description: row.description,
      workOrderId: null,
      qcCheckId: null,
    });
    if (row.disposition) await setNcrDisposition(q, shopId, userId, raised.id, row.disposition, "Imported disposition.");
  }
  return { reports: parsed.rows.length };
}

export async function importNcrs(
  q: Query,
  shopId: string,
  userId: string,
  text: string,
  step: StepGate,
): Promise<{ reports: number }> {
  const { value } = await commitMajorStep(
    q,
    step.userId,
    "manufacture.ncr-import",
    step.grantId,
    step.env,
    "ncr-import",
    () => importBody(q, shopId, userId, text),
  );
  return value;
}

export async function appendNcrQueue(q: Query, actor: Approver, items: QueueItem[], view: string): Promise<QueueItem[]> {
  const status = view === "approved" ? "approved" : view === "rejected" ? "rejected" : view === "pending" ? "pending" : "";
  if (!status) return items;
  try {
    const rows = await q<DbNcr>(
      `${NCR_SQL} where shop_id = $1 and approval_status = $2 order by id`,
      [actor.shopId, status],
    );
    const extra: QueueItem[] = rows.map((row) => {
      const ncr = mapNcr(row);
      const rule = mayApprove(actor, ncr.raisedBy);
      const approvalStatus = status === "approved" ? "approved" : status === "rejected" ? "rejected" : "pending";
      return {
        key: `ncr:${ncr.id}`,
        ref: { kind: "ncr", id: ncr.id },
        kind: "ncr",
        userId: ncr.raisedBy,
        name: ncr.raisedBy,
        supervisor: "",
        status: approvalStatus,
        title: `NCR ${ncr.number} ${ncr.title}`.trim(),
        detail: [dispositionLabel(ncr.disposition), ncr.description].filter(Boolean).join(" · "),
        amount: 0,
        hours: 0,
        date: "",
        submittedAt: ncr.raisedAt,
        rejectReason: "",
        decidedBy: ncr.closedBy,
        decidedAt: ncr.closedAt ?? "",
        canApprove: approvalStatus === "pending" && rule.ok,
        canReopen: false,
        why: rule.ok ? "" : rule.reason,
        documentId: null,
        filename: "",
      };
    });
    return [...items, ...extra];
  } catch (err) {
    if (missingRelation(err)) return items;
    throw err;
  }
}

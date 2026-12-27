import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertProposalEditable } from "@/lib/accepted-estimate-lock";
import { authMiddleware } from "@/lib/auth/middleware";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { assertEstimateLineAdd } from "@/lib/estimate-line-guard";
import { logNameFor, noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { loadJobForUser } from "@/lib/jobs";
import { catalogLineMisc } from "@/lib/misc-allowance";
import { ensurePartLists } from "@/lib/part-lists-db";
import { assertShopWritable } from "@/lib/module-scope-core";
import { moduleScopeFor } from "@/lib/module-scope";
import { cachedColumnExists } from "@/lib/schema-probe";
import {
  assertLineEditable,
  assertListDeletable,
  canMarkPurchased,
  describeLineChange,
  normalizePartListName,
  partListNameTaken,
} from "@/lib/part-lists-core";
import type { Job, PartListEvent } from "@/lib/types";

async function logEvent(
  userId: string,
  projectId: number,
  listId: number | null,
  lineId: number | null,
  action: string,
  detail: string,
) {
  try {
    const sql = await getSql();
    const by = await logNameFor(userId);
    await sql`
      insert into part_list_events (user_id, project_id, part_list_id, line_id, action, detail, by_user)
      values (${userId}, ${projectId}, ${listId}, ${lineId}, ${action}, ${detail}, ${by})
    `;
  } catch (err) {
    console.error("[part-lists] history", err instanceof Error ? err.message : err);
  }
}

function checkName(raw: string, job: Job, exceptId?: number): string {
  const n = normalizePartListName(raw);
  if (!n.ok) throw new Error(n.error);
  const taken = partListNameTaken(n.name, job.partLists ?? [], exceptId);
  if (taken) throw new Error(taken);
  return n.name;
}

function findList(job: Job, id: number) {
  const list = (job.partLists ?? []).find((l) => l.id === id);
  if (!list) throw new Error("Part list not found");
  return list;
}

async function guardProjectWrite(userId: string, projectId: number) {
  const scope = await moduleScopeFor(userId, "estimate");
  const sql = await getSql();
  if (!(await cachedColumnExists((text, params) => sql.query(text, params ?? []), "projects", "shop_id"))) return;
  const rows = await sql<{ shop_id: string | null }>`select shop_id from projects where id = ${projectId}`;
  assertShopWritable(scope, String(rows[0]?.shop_id ?? ""));
}

function findLine(job: Job, id: number) {
  const line = job.items.find((i) => i.id === id && i.partListId != null);
  if (!line) throw new Error("Line not found");
  return line;
}

export const createPartList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string(), name: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    await ensurePartLists();
    const job = await loadJobForUser(context.userId, data.ref);
    await guardProjectWrite(context.userId, job.id);
    assertProposalEditable(job.status, job.bidState);
    const name = checkName(data.name, job);
    const sql = await getSql();
    const sort = Math.max(0, ...(job.partLists ?? []).map((l) => l.sortOrder + 1));
    const by = await logNameFor(context.userId);
    let id: number;
    try {
      const rows = await sql<{ id: number }>`
        insert into part_lists (user_id, project_id, name, sort_order, created_by)
        values (${context.userId}, ${job.id}, ${name}, ${sort}, ${by})
        returning id
      `;
      id = Number(rows[0]?.id);
    } catch {
      throw new Error(`This estimate already has a list named ${name}.`);
    }
    await logEvent(context.userId, job.id, id, null, "create", `List ${name} created`);
    await noteChange(context.userId, "estimate", `{who} added part list ${name} on ${job.number}.`);
    return loadJobForUser(context.userId, job.number);
  });

export const renamePartList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), id: z.number(), name: z.string() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    await guardProjectWrite(context.userId, job.id);
    assertProposalEditable(job.status, job.bidState);
    const list = findList(job, data.id);
    const name = checkName(data.name, job, list.id);
    if (name === list.name) return job;
    const sql = await getSql();
    await sql`
      update part_lists set name = ${name}
      where id = ${list.id} and user_id = ${context.userId} and project_id = ${job.id}
    `;
    await logEvent(context.userId, job.id, list.id, null, "rename", `${list.name} -> ${name}`);
    return loadJobForUser(context.userId, job.number);
  });

export const deletePartList = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string(), id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    await guardProjectWrite(context.userId, job.id);
    assertProposalEditable(job.status, job.bidState);
    const list = findList(job, data.id);
    assertListDeletable(job.items.filter((i) => i.partListId === list.id));
    const sql = await getSql();
    // Double check in SQL so a line purchased a moment ago is never removed.
    const bought = await sql<{ n: number }>`
      select count(*)::int as n from line_items where part_list_id = ${list.id} and purchased = true
    `;
    if (Number(bought[0]?.n) > 0) assertListDeletable([{ purchased: true }]);
    await sql`delete from line_items where part_list_id = ${list.id} and user_id = ${context.userId} and purchased = false`;
    await sql`delete from part_lists where id = ${list.id} and user_id = ${context.userId} and project_id = ${job.id}`;
    await logEvent(context.userId, job.id, list.id, null, "delete", `List ${list.name} deleted`);
    await noteChange(context.userId, "estimate", `{who} removed part list ${list.name} from ${job.number}.`);
    return loadJobForUser(context.userId, job.number);
  });

const lineFields = {
  partNumber: z.string().max(120).optional(),
  description: z.string().max(500).optional(),
  qty: z.number().finite().optional(),
  unit: z.string().max(20).optional(),
  unitCost: z.number().finite().optional(),
  notes: z.string().max(1000).optional(),
};

export const addPartListLine = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), listId: z.number(), ...lineFields }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    await guardProjectWrite(context.userId, job.id);
    assertProposalEditable(job.status, job.bidState);
    const list = findList(job, data.listId);
    const description = (data.description ?? "").trim() || (data.partNumber ?? "").trim();
    if (!description) throw new Error("Pick a part or assembly, or type a description.");
    const sql = await getSql();
    await assertEstimateLineAdd(
      (text, params) => sql.query(text, params),
      await shopIdFor(context.userId),
      job.id,
      {
        section: "Material",
        description,
        partNumber: (data.partNumber ?? "").trim(),
        unitCost: data.unitCost ?? 0,
        qty: data.qty ?? 1,
      },
    );
    const sort = job.items.length ? Math.max(...job.items.map((i) => i.sortOrder)) + 1 : 0;
    const shopId = await shopIdFor(context.userId);
    const lineMisc = await catalogLineMisc(
      (text, params) => sql.query(text, params),
      shopId,
      "Material",
      (data.partNumber ?? "").trim(),
      null,
      data.unitCost ?? 0,
      job.miscPct,
    );
    const rows = await sql<{ id: number }>`
      insert into line_items
        (user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
         part_list_id, line_notes, misc_applies, misc_base)
      values (
        ${context.userId}, ${job.id}, 'Material', ${(data.partNumber ?? "").trim()}, ${description},
        ${data.qty ?? 1}, ${data.unit || "ea"}, ${data.unitCost ?? 0}, ${sort},
        ${list.id}, ${(data.notes ?? "").trim()}, ${lineMisc.applies}, ${lineMisc.base}
      )
      returning id
    `;
    await logEvent(
      context.userId, job.id, list.id, Number(rows[0]?.id), "add",
      `${data.qty ?? 1} x ${data.partNumber || description}`,
    );
    return loadJobForUser(context.userId, job.number);
  });

export const updatePartListLine = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), id: z.number(), ...lineFields }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    await guardProjectWrite(context.userId, job.id);
    assertProposalEditable(job.status, job.bidState);
    const line = findLine(job, data.id);
    assertLineEditable(line);
    const next = {
      part: data.partNumber ?? line.partNumber,
      description: data.description ?? line.description,
      qty: data.qty ?? line.qty,
      unit: data.unit ?? line.unit,
      cost: data.unitCost ?? line.unitCost,
      notes: data.notes ?? line.notes ?? "",
    };
    const sql = await getSql();
    const done = await sql<{ id: number }>`
      update line_items set
        part_number = ${next.part}, description = ${next.description}, qty = ${next.qty},
        unit = ${next.unit}, unit_cost = ${next.cost}, line_notes = ${next.notes}
      where id = ${line.id} and user_id = ${context.userId} and project_id = ${job.id}
        and purchased = false
      returning id
    `;
    if (!done[0]) assertLineEditable({ purchased: true });
    const detail = describeLineChange(
      { part: line.partNumber, description: line.description, qty: line.qty, unit: line.unit, cost: line.unitCost, notes: line.notes ?? "" },
      next,
    );
    if (detail) await logEvent(context.userId, job.id, line.partListId ?? null, line.id, "edit", detail);
    return loadJobForUser(context.userId, job.number);
  });

export const deletePartListLine = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string(), id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const job = await loadJobForUser(context.userId, data.ref);
    await guardProjectWrite(context.userId, job.id);
    assertProposalEditable(job.status, job.bidState);
    const line = findLine(job, data.id);
    assertLineEditable(line);
    const sql = await getSql();
    const done = await sql<{ id: number }>`
      delete from line_items
      where id = ${line.id} and user_id = ${context.userId} and project_id = ${job.id} and purchased = false
      returning id
    `;
    if (!done[0]) assertLineEditable({ purchased: true });
    await logEvent(
      context.userId, job.id, line.partListId ?? null, line.id, "remove",
      `${line.qty} x ${line.partNumber || line.description}`,
    );
    return loadJobForUser(context.userId, job.number);
  });

/**
 * Stand-in for the Purchasing module: owners, admins and developers only.
 * Marking locks the line; unmarking (to fix a mistake) unlocks it. Both are logged.
 */
export const setPartLinePurchased = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ ref: z.string(), id: z.number(), purchased: z.boolean() }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canMarkPurchased(me)) throw new Error("Only an owner or admin can mark lines purchased.");
    // Retired: buying runs through job material purchase requests (a job plus a real cost code,
    // PM approval, then Purchasing). Unmarking an old line is still allowed to fix mistakes.
    if (data.purchased) throw new Error("Purchasing moved to job material: request it from the job on the Jobs screen.");
    const job = await loadJobForUser(context.userId, data.ref);
    await guardProjectWrite(context.userId, job.id);
    assertProposalEditable(job.status, job.bidState);
    const line = findLine(job, data.id);
    const sql = await getSql();
    const by = await logNameFor(context.userId);
    if (data.purchased) {
      await sql`
        update line_items set purchased = true, purchased_at = now(), purchased_by = ${by}
        where id = ${line.id} and user_id = ${context.userId} and project_id = ${job.id}
      `;
    } else {
      await sql`
        update line_items set purchased = false, purchased_at = null, purchased_by = null
        where id = ${line.id} and user_id = ${context.userId} and project_id = ${job.id}
      `;
    }
    await logEvent(
      context.userId, job.id, line.partListId ?? null, line.id,
      data.purchased ? "purchased" : "unpurchased",
      `${line.partNumber || line.description}`,
    );
    return loadJobForUser(context.userId, job.number);
  });

export const canMarkPartsPurchased = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => canMarkPurchased(await shopAccessFor(context.userId)));

export const listPartListEvents = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string(), listId: z.number() }).parse(input))
  .handler(async ({ context, data }): Promise<PartListEvent[]> => {
    const job = await loadJobForUser(context.userId, data.ref);
    findList(job, data.listId);
    const sql = await getSql();
    const rows = await sql<{
      id: number; part_list_id: number | null; line_id: number | null;
      action: string; detail: string; by_user: string; at: string | Date;
    }>`
      select id, part_list_id, line_id, action, detail, by_user, at from part_list_events
      where user_id = ${context.userId} and project_id = ${job.id} and part_list_id = ${data.listId}
      order by at desc, id desc limit 50
    `;
    return rows.map((r) => ({
      id: Number(r.id),
      partListId: r.part_list_id == null ? null : Number(r.part_list_id),
      lineId: r.line_id == null ? null : Number(r.line_id),
      action: r.action,
      detail: r.detail,
      byUser: r.by_user,
      at: new Date(r.at).toISOString(),
    }));
  });

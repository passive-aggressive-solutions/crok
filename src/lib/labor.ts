import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import type { Query } from "@/lib/accounting-core";
import { getSql, withTransaction } from "@/lib/db";
import { shopAccessFor } from "@/lib/access";
import { shopUsersFor } from "@/lib/job-guard";
import { scopeFrom, type ShopActor } from "@/lib/job-shop-actions";
import {
  deleteAssignmentFor,
  laborDeskFor,
  laborUtilFor,
  laborVarianceFor,
  saveAssignmentFor,
  saveCapacityFor,
  type LaborScope,
} from "@/lib/labor-actions";
import { maybeSeedLaborFixture } from "@/lib/labor-fixture";

const dateZ = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

async function actor(userId: string): Promise<{ me: ShopActor; scope: LaborScope; q: Query; employeeId: number | null }> {
  const [access, base, sql] = await Promise.all([shopAccessFor(userId), shopUsersFor(userId), getSql()]);
  const me: ShopActor = {
    role: access.role,
    isOwner: access.isOwner,
    isDeveloper: access.isDeveloper,
    platformDeveloper: access.platformDeveloper,
    access: access.access,
  };
  // Labor never follows the platform bypass. The shop id comes from the caller, not the client.
  const scoped = scopeFrom(me, base.shopId, base.users);
  const q: Query = (text, params) => sql.query(text, params);
  return {
    me,
    scope: { shopId: scoped.shopId, users: scoped.users },
    q,
    employeeId: access.employeeId > 0 ? access.employeeId : null,
  };
}

export const getLaborDesk = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ start: dateZ, end: dateZ }).parse(input))
  .handler(async ({ context, data }) => {
    const { me, scope, q, employeeId } = await actor(context.userId);
    await maybeSeedLaborFixture(q, scope.shopId, data.start);
    return laborDeskFor(q, me, scope, employeeId, data.start, data.end);
  });

const laborWeeksZ = z.number().int().min(2).max(12);
const laborMonthsZ = z.union([z.literal(3), z.literal(6), z.literal(9), z.literal(12)]);

export const getLaborUtil = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({ today: dateZ, weeks: laborWeeksZ.optional(), months: laborMonthsZ.optional() })
      .refine((value) => value.weeks == null || value.months == null, "Pick weeks or months.")
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await actor(context.userId);
    await maybeSeedLaborFixture(q, scope.shopId, data.today);
    return laborUtilFor(q, me, scope, data.today, { weeks: data.weeks, months: data.months });
  });

export const getLaborVariance = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ start: dateZ, end: dateZ }).parse(input))
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await actor(context.userId);
    await maybeSeedLaborFixture(q, scope.shopId, data.end);
    return laborVarianceFor(q, me, scope, data.start, data.end);
  });

export const saveLaborAssignment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        id: z.number().int().positive().optional(),
        employeeId: z.number().int().positive(),
        fieldJobId: z.number().int().positive(),
        costCodeId: z.number().int().positive().nullable().optional(),
        start: dateZ,
        end: dateZ,
        allocationPct: z.number().int().min(1).max(100),
        note: z.string().max(500).optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { me, scope } = await actor(context.userId);
    const id = await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return saveAssignmentFor(q, me, scope, context.userId, data);
    });
    await noteChange(
      context.userId,
      "labor",
      data.id ? `{who} updated a labor assignment.` : `{who} added a labor assignment.`,
    );
    return { ok: true as const, id };
  });

export const deleteLaborAssignment = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number().int().positive() }).parse(input))
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await actor(context.userId);
    await deleteAssignmentFor(q, me, scope, data.id);
    await noteChange(context.userId, "labor", `{who} deleted a labor assignment.`);
    return { ok: true as const };
  });

export const saveLaborCapacity = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        dayHours: z.number().positive().max(24),
        weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await actor(context.userId);
    const capacity = await saveCapacityFor(q, me, scope, data.dayHours, data.weekdays);
    await noteChange(context.userId, "labor", `{who} updated labor capacity.`);
    return { ok: true as const, capacity };
  });

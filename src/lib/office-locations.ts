/**
 * Office location server functions. Signed in (authMiddleware). The shop comes
 * from shopAccessFor / shopUsersFor / scopeFrom — never from the client. Owner
 * and Admin edit. Everyone in the shop can read. Another shop cannot.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Query } from "@/lib/accounting-core";
import { shopAccessFor } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { officeAddress, syncOfficePin } from "@/lib/company-map";
import { getSql, withTransaction } from "@/lib/db";
import { shopUsersFor } from "@/lib/job-guard";
import { scopeFrom, type ShopActor } from "@/lib/job-shop-actions";
import type { ShopScope } from "@/lib/job-guard-core";
import {
  archiveOfficeFor,
  canEditOffices,
  createOfficeFor,
  listOfficesFor,
  listPeopleHomeFor,
  myOfficeTimeZoneFor,
  reorderOfficesFor,
  restoreOfficeFor,
  setHomeOfficeFor,
  setJobOfficeFor,
  setMainOfficeFor,
  updateOfficeFor,
  type OfficeLocation,
} from "@/lib/office-locations-core";

const officeInput = z.object({
  name: z.string().max(120),
  code: z.string().max(10).nullable().optional(),
  address1: z.string().max(200).optional(),
  address2: z.string().max(200).optional(),
  city: z.string().max(80).optional(),
  region: z.string().max(80).optional(),
  postalCode: z.string().max(20).optional(),
  country: z.string().max(80).optional(),
  phone: z.string().max(40).optional(),
  email: z.string().max(120).nullable().optional(),
  timeZone: z.string().max(64).optional(),
  showOnEstimate: z.boolean().optional(),
  taxPct: z.number().min(0).max(1).optional(),
});

async function caller(userId: string): Promise<{ me: ShopActor; scope: ShopScope; q: Query }> {
  const [me, base, sql] = await Promise.all([shopAccessFor(userId), shopUsersFor(userId), getSql()]);
  const actor: ShopActor = {
    role: me.role,
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
    platformDeveloper: me.platformDeveloper,
    access: me.access,
  };
  const q: Query = (text, params) => sql.query(text, params);
  return { me: actor, scope: scopeFrom(actor, base.shopId, base.users), q };
}

export const listOfficeLocations = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ canEdit: boolean; offices: OfficeLocation[] }> => {
    const { me, scope, q } = await caller(context.userId);
    return { canEdit: canEditOffices(me), offices: await listOfficesFor(q, scope) };
  });

export const createOfficeLocation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(officeInput)
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await caller(context.userId);
    const office = await createOfficeFor(q, me, scope, context.userId, data);
    await syncOfficePin(scope.shopId, context.userId, office.id, "", officeAddress(office));
    await noteChange(context.userId, "company", `{who} added office ${office.name}.`);
    return office;
  });

export const updateOfficeLocation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(officeInput.extend({ id: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await caller(context.userId);
    const before = (await listOfficesFor(q, scope)).find((office) => office.id === data.id);
    const office = await updateOfficeFor(q, me, scope, context.userId, data.id, data);
    await syncOfficePin(scope.shopId, context.userId, office.id, before ? officeAddress(before) : "", officeAddress(office));
    await noteChange(context.userId, "company", `{who} updated office ${office.name}.`);
    return office;
  });

export const archiveOfficeLocation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await caller(context.userId);
    const office = await archiveOfficeFor(q, me, scope, context.userId, data.id);
    await noteChange(context.userId, "company", `{who} archived office ${office.name}.`);
    return office;
  });

export const restoreOfficeLocation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await caller(context.userId);
    const office = await restoreOfficeFor(q, me, scope, context.userId, data.id);
    await noteChange(context.userId, "company", `{who} restored office ${office.name}.`);
    return office;
  });

export const setMainOfficeLocation = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ context, data }) => {
    const { me, scope } = await caller(context.userId);
    const office = await withTransaction(async (tx) => {
      const q: Query = (text, params) => tx.query(text, params);
      return setMainOfficeFor(q, me, scope, context.userId, data.id);
    });
    await noteChange(context.userId, "company", `{who} set ${office.name} as the main office.`);
    return office;
  });

export const reorderOfficeLocations = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ ids: z.array(z.number().int().positive()).max(500) }))
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await caller(context.userId);
    return reorderOfficesFor(q, me, scope, context.userId, data.ids);
  });

export const listHomeOffices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const { me, scope, q } = await caller(context.userId);
    const [offices, people] = await Promise.all([listOfficesFor(q, scope), listPeopleHomeFor(q, scope)]);
    return { canEdit: canEditOffices(me), offices, people };
  });

export const setEmployeeHomeOffice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ employeeId: z.number().int().positive(), officeId: z.number().int().positive().nullable() }))
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await caller(context.userId);
    await setHomeOfficeFor(q, me, scope, context.userId, data.employeeId, data.officeId);
    return { ok: true as const };
  });

export const setJobOffice = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(z.object({ jobId: z.number().int().positive(), officeId: z.number().int().positive().nullable() }))
  .handler(async ({ context, data }) => {
    const { me, scope, q } = await caller(context.userId);
    await setJobOfficeFor(q, me, scope, context.userId, data.jobId, data.officeId);
    await noteChange(context.userId, "job", `{who} set the office on a job.`);
    return { ok: true as const };
  });

/** The signed-in person's CROK time zone (home office, else main office). "" means not set. */
export const myOfficeTimeZone = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<{ timeZone: string }> => {
    const { scope, q } = await caller(context.userId);
    return { timeZone: await myOfficeTimeZoneFor(q, scope, context.userId) };
  });

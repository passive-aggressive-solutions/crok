import { isApprovalAdmin } from "@/lib/approvals-core";
import { noteChange } from "@/lib/changelog";
import { crokpitMiddleware } from "@/lib/crokpit";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { getSql } from "@/lib/db";
import { requireTables } from "@/lib/schema-ready";
import { shopUsersFor } from "@/lib/job-guard";
import { scopeFrom, type ShopActor } from "@/lib/job-shop-actions";
import { listOfficesFor, setHomeOfficeFor, type OfficeLocation } from "@/lib/office-locations-core";
import type { Query } from "@/lib/accounting-core";

const fields = z.object({
  employeeId: z.number(),
  employeeNo: z.string().optional(),
  preferredName: z.string().optional(),
  phone: z.string().optional(),
  title: z.string().optional(),
  department: z.string().optional(),
  hireDate: z.string().optional(),
  status: z.string().optional(),
  exempt: z.boolean().optional(),
  address: z.string().optional(),
  city: z.string().optional(),
  state: z.string().optional(),
  postal: z.string().optional(),
  country: z.string().optional(),
  emergencyName: z.string().optional(),
  emergencyPhone: z.string().optional(),
  manager: z.string().optional(),
  homeOfficeId: z.number().int().positive().nullable().optional(),
  ptoHours: z.number().min(0).max(10000).optional(),
});

async function ensure() {
  const sql = await getSql();
  await requireTables((text, params) => sql.query(text, params), ["employee_records", "employees"], "Employee records");
}

async function shopContext(userId: string) {
  const [me, base, sql] = await Promise.all([shopAccessFor(userId), shopUsersFor(userId), getSql()]);
  const actor: ShopActor = {
    role: me.role,
    isOwner: me.isOwner,
    isDeveloper: me.isDeveloper,
    platformDeveloper: me.platformDeveloper,
    access: me.access,
  };
  const q: Query = (text, params) => sql.query(text, params);
  return { me: actor, scope: scopeFrom(actor, base.shopId, base.users), q, sql, shopId: base.shopId };
}

export type EmployeeRecordView = {
  person: { id: number; name: string; email: string } | null;
  record: Record<string, string | number | boolean | null> | null;
  homeOfficeId: number | null;
  ptoHours: number;
  offices: OfficeLocation[];
};

export const listEmployeePeople = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async ({ context }) => {
    await ensure();
    const shopId = await shopIdFor(context.userId);
    const sql = await getSql();
    const rows = await sql.query<{ id: number; name: string; email: string }>(
      `select id, name, email from employees where active = true and shop_id = $1 order by name`,
      [shopId],
    );
    const { isShowcaseRead } = await import("@/lib/showcase.server");
    if (await isShowcaseRead(context.userId)) {
      const { maskEmployeeForShowcase } = await import("@/lib/showcase-core");
      return rows.map((row) => maskEmployeeForShowcase(row));
    }
    return rows;
  });

export const getEmployeeRecord = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ employeeId: z.number() }))
  .handler(async ({ context, data }): Promise<EmployeeRecordView> => {
    await ensure();
    const { scope, q, sql } = await shopContext(context.userId);
    const who = await sql.query<{ id: number; name: string; email: string; home_office_id: number | null; pto_hours: number }>(
      `select id, name, email, home_office_id, pto_hours from employees where id = $1 and shop_id = $2`,
      [data.employeeId, scope.shopId],
    );
    if (!who[0]) return { person: null, record: null, homeOfficeId: null, ptoHours: 0, offices: await listOfficesFor(q, scope) };
    const rows = await sql.query<Record<string, string | number | boolean | null>>(
      `select * from employee_records where employee_id = $1`,
      [data.employeeId],
    );
    const view: EmployeeRecordView = {
      person: { id: who[0].id, name: who[0].name, email: who[0].email },
      record: rows[0] ?? null,
      homeOfficeId: who[0].home_office_id == null ? null : Number(who[0].home_office_id),
      ptoHours: Number(who[0].pto_hours) || 0,
      offices: await listOfficesFor(q, scope),
    };
    const { isShowcaseRead } = await import("@/lib/showcase.server");
    if (await isShowcaseRead(context.userId)) {
      const { maskEmployeeRecordForShowcase } = await import("@/lib/showcase-core");
      return maskEmployeeRecordForShowcase(view);
    }
    return view;
  });

export const saveEmployeeRecord = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(fields)
  .handler(async ({ context, data }) => {
    await ensure();
    const { me, scope, q, sql } = await shopContext(context.userId);
    const who = await sql.query<{ id: number }>(
      `select id from employees where id = $1 and shop_id = $2`,
      [data.employeeId, scope.shopId],
    );
    if (!who[0]) throw new Error("That person is not on this shop.");
    await sql.query(
      `insert into employee_records (
         employee_id, employee_no, preferred_name, phone, title, department, hire_date, status, exempt,
         address, city, state, postal, country, emergency_name, emergency_phone, manager
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       on conflict (employee_id) do update set
         employee_no = excluded.employee_no,
         preferred_name = excluded.preferred_name,
         phone = excluded.phone,
         title = excluded.title,
         department = excluded.department,
         hire_date = excluded.hire_date,
         status = excluded.status,
         exempt = excluded.exempt,
         address = excluded.address,
         city = excluded.city,
         state = excluded.state,
         postal = excluded.postal,
         country = excluded.country,
         emergency_name = excluded.emergency_name,
         emergency_phone = excluded.emergency_phone,
         manager = excluded.manager`,
      [
        data.employeeId,
        data.employeeNo || "",
        data.preferredName || "",
        data.phone || "",
        data.title || "",
        data.department || "",
        data.hireDate || "",
        data.status || "active",
        Boolean(data.exempt),
        data.address || "",
        data.city || "",
        data.state || "",
        data.postal || "",
        data.country || "",
        data.emergencyName || "",
        data.emergencyPhone || "",
        data.manager || "",
      ],
    );
    if (data.homeOfficeId !== undefined) {
      await setHomeOfficeFor(q, me, scope, context.userId, data.employeeId, data.homeOfficeId);
    }
    if (data.ptoHours != null && Number.isFinite(data.ptoHours)) {
      const next = Math.round(data.ptoHours * 100) / 100;
      const cur = await sql.query<{ name: string; pto_hours: number }>(
        `select name, pto_hours from employees where id = $1 and shop_id = $2`,
        [data.employeeId, scope.shopId],
      );
      const prev = Math.round((Number(cur[0]?.pto_hours) || 0) * 100) / 100;
      if (cur[0] && next !== prev) {
        if (!isApprovalAdmin(me)) throw new Error("Only an owner or admin can set PTO hours.");
        await sql.query(`update employees set pto_hours = $1 where id = $2 and shop_id = $3`, [next, data.employeeId, scope.shopId]);
        await noteChange(context.userId, "people", `{who} set ${cur[0].name}'s PTO hours to ${next}.`);
      }
    }
    return { id: data.employeeId };
  });

/**
 * Org chart for any signed-in person on the viewer role or above.
 * CROKPIT itself stays owner-only. This read does not use that gate.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { shopAccessFor, shopIdFor } from "@/lib/access";
import { getSql } from "@/lib/db";
import { cachedColumnExists, cachedTableExists } from "@/lib/schema-probe";
import { noteChange } from "@/lib/changelog";
import { z } from "zod";
import {
  ORG_CHART_DENIED,
  buildOrgChart,
  buildStaffOrg,
  canArrangeOrgChart,
  canReadOrgChart,
  orgMoveError,
  type OrgNode,
  type OrgPersonInput,
  type OrgRoleInput,
  type StaffPerson,
} from "@/lib/org-chart-core";

type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export type OrgPersonLink = { id: number; supervisorId: number | null; isManager: boolean };

export type OrgChartView = { nodes: OrgNode[]; people: OrgPersonLink[] };

export async function readOrgChart(q: Query, shopId: string): Promise<OrgChartView> {
  const [hasRank, hasReports, hasOffice, hasOffices] = await Promise.all([
    cachedColumnExists(q, "shop_roles", "rank"),
    cachedColumnExists(q, "shop_roles", "reports_to"),
    cachedColumnExists(q, "employees", "home_office_id"),
    cachedTableExists(q, "office_locations"),
  ]);
  const rankSql = hasRank ? "rank" : "null::int as rank";
  const reportsSql = hasReports ? "reports_to" : "null::text as reports_to";
  const roles = await q<{ slug: string; label: string; rank: number | null; reports_to: string | null }>(
    `select slug, label, ${rankSql}, ${reportsSql}
       from shop_roles
      where shop_id = $1`,
    [shopId],
  );
  const officeJoin = hasOffice && hasOffices
    ? "left join office_locations o on o.id = e.home_office_id and o.shop_id = e.shop_id"
    : "";
  const officeCol = hasOffice && hasOffices ? "coalesce(o.name, '')" : "''";
  const [hasManager, hasSupervisor] = await Promise.all([
    cachedColumnExists(q, "employees", "is_manager"),
    cachedColumnExists(q, "employees", "supervisor_employee_id"),
  ]);
  const staff = hasManager && hasSupervisor;
  const managerSql = staff ? "e.is_manager" : "false as is_manager";
  const supervisorSql = staff ? "e.supervisor_employee_id" : "null::int as supervisor_employee_id";
  const people = await q<{
    id: number;
    name: string;
    role: string;
    office: string;
    is_manager: boolean;
    supervisor_employee_id: number | null;
  }>(
    `select e.id, e.name, e.role, ${managerSql}, ${supervisorSql}, ${officeCol} as office
       from employees e
       ${officeJoin}
      where e.shop_id = $1
        and e.active = true`,
    [shopId],
  );
  const roleRows: OrgRoleInput[] = roles.map((row) => ({
    slug: String(row.slug ?? ""),
    label: String(row.label ?? ""),
    rank: row.rank == null ? null : Number(row.rank),
    reportsTo: row.reports_to == null ? null : String(row.reports_to),
  }));
  const labels = new Map(roleRows.map((role) => [role.slug, role.label]));
  if (!staff) {
    const personRows: OrgPersonInput[] = people.map((row) => ({
      id: Number(row.id),
      name: String(row.name ?? ""),
      office: String(row.office ?? ""),
      roleSlug: String(row.role ?? ""),
    }));
    return { nodes: buildOrgChart(roleRows, personRows), people: [] };
  }
  const staffRows: StaffPerson[] = people.map((row) => {
    const roleSlug = String(row.role ?? "");
    return {
      id: Number(row.id),
      name: String(row.name ?? ""),
      office: String(row.office ?? ""),
      roleSlug,
      roleLabel: labels.get(roleSlug) || roleSlug.replace(/_/g, " ") || "Viewer",
      isManager: row.is_manager === true,
      supervisorId: row.supervisor_employee_id == null ? null : Number(row.supervisor_employee_id),
    };
  });
  const links: OrgPersonLink[] = staffRows.map((person) => ({
    id: person.id,
    supervisorId: person.supervisorId,
    isManager: person.isManager,
  }));
  return { nodes: buildStaffOrg(staffRows), people: links };
}

export const loadOrgChart = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await shopAccessFor(context.userId);
    if (!canReadOrgChart(me)) throw new Error(ORG_CHART_DENIED);
    const sql = await getSql();
    const view = await readOrgChart((text, params) => sql.query(text, params), await shopIdFor(context.userId));
    return { ...view, canArrange: canArrangeOrgChart(me) };
  });

export const moveOrgPerson = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator((input: unknown) =>
    z
      .object({
        employeeId: z.number().int().positive(),
        supervisorEmployeeId: z.number().int().positive().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canReadOrgChart(me)) throw new Error(ORG_CHART_DENIED);
    if (!canArrangeOrgChart(me)) throw new Error("Only an owner or admin can move people on the org chart.");
    const sql = await getSql();
    const shopId = await shopIdFor(context.userId);
    const q = <T>(text: string, params?: unknown[]) => sql.query<T>(text, params ?? []);
    const rows = await q<{ id: number; name: string; supervisor_employee_id: number | null; is_manager: boolean }>(
      `select id, name, supervisor_employee_id, is_manager
         from employees
        where shop_id = $1
          and active = true`,
      [shopId],
    );
    const people = rows.map((row) => ({
      id: Number(row.id),
      supervisorId: row.supervisor_employee_id == null ? null : Number(row.supervisor_employee_id),
      isManager: row.is_manager === true,
    }));
    const problem = orgMoveError(people, data.employeeId, data.supervisorEmployeeId);
    if (problem) throw new Error(problem);
    await q(`update employees set supervisor_employee_id = $1 where id = $2 and shop_id = $3`, [
      data.supervisorEmployeeId,
      data.employeeId,
      shopId,
    ]);
    const name = rows.find((row) => Number(row.id) === data.employeeId)?.name || "a person";
    await noteChange(context.userId, "people", `{who} set ${name}'s manager on the org chart.`);
    return { ok: true as const };
  });

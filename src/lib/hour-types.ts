import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { Query } from "./accounting-core.ts";
import { authMiddleware } from "./auth/middleware.ts";
import {
  STANDARD_HOUR_TYPES,
  SHOP_HOUR_CODE,
  adjustedHours,
  canEditHourTypes,
  hourTypeLabelError,
  type TemplateHours,
} from "./hour-types-core.ts";
import { nonNegativeHours } from "./catalog-editor.ts";

/** Loaded inside a handler. A node test imports this file and does not resolve the `@/` alias those modules use. */
async function queryForHandler(): Promise<Query> {
  const { getSql } = await import("./db.ts");
  const sql = await getSql();
  const q: Query = (text, params) => sql.query(text, params);
  return q;
}

async function ownerFor(userId: string): Promise<string> {
  const { catalogOwner } = await import("./catalog-owner.ts");
  return catalogOwner(userId);
}

async function accessFor(userId: string) {
  const { shopAccessFor } = await import("./access.ts");
  return shopAccessFor(userId);
}

async function shopFor(userId: string): Promise<string> {
  const { shopIdFor } = await import("./access.ts");
  return shopIdFor(userId);
}

const DENIED = "Only an Owner or Admin can change hour types.";

type HourTypeRow = {
  id: number;
  code: string;
  label: string;
  sort_order: number;
  source_column: string;
  active: boolean;
  adjustment_pct: number;
};

export type HourType = {
  id: number;
  code: string;
  label: string;
  sortOrder: number;
  sourceColumn: string;
  active: boolean;
  adjustmentPct: number;
  inline: boolean;
};

function mapType(row: HourTypeRow): HourType {
  const standard = STANDARD_HOUR_TYPES.find((type) => type.code === row.code);
  return {
    id: Number(row.id),
    code: row.code,
    label: row.label,
    sortOrder: Number(row.sort_order) || 0,
    sourceColumn: row.source_column || "",
    active: row.active !== false,
    adjustmentPct: Number(row.adjustment_pct) || 0,
    inline: standard?.inline ?? false,
  };
}

/** The eight template types, for a shop the migration had not seen yet. One insert, not a walk of parts. */
export async function ensureStandardHourTypes(q: Query, companyId: string): Promise<void> {
  if (!companyId.trim()) return;
  const values = STANDARD_HOUR_TYPES.map((type) => `('${type.code}', '${type.label.replace(/'/g, "''")}', ${type.sortOrder}, '${type.sourceColumn}')`).join(",");
  await q(
    `insert into hour_types (company_id, code, label, sort_order, source_column, active, adjustment_pct)
     select $1, types.code, types.label, types.sort_order, types.source_column, true, 0
     from (values ${values}) as types(code, label, sort_order, source_column)
     where not exists (
       select 1 from hour_types existing
       where existing.company_id = $1 and lower(btrim(existing.code)) = lower(types.code)
     )`,
    [companyId],
  );
}

export async function readHourTypes(q: Query, companyId: string): Promise<HourType[]> {
  await ensureStandardHourTypes(q, companyId);
  const rows = await q<HourTypeRow>(
    `select id, code, label, sort_order, source_column, active, adjustment_pct
     from hour_types where company_id = $1
     order by sort_order, id`,
    [companyId],
  );
  return rows.map(mapType);
}

/** Template row DA–DH onto part_hours. Shop Hours (DC) is stored here and does not replace labor_hours. */
export async function savePartTemplateHours(q: Query, companyId: string, partId: number, hours: readonly TemplateHours[]): Promise<void> {
  if (!partId) return;
  await ensureStandardHourTypes(q, companyId);
  const types = await q<{ id: number; code: string }>(
    `select id, code from hour_types where company_id = $1`,
    [companyId],
  );
  const byCode = new Map(types.map((row) => [row.code, Number(row.id)]));
  for (const item of hours) {
    const typeId = byCode.get(item.code);
    if (!typeId) continue;
    const amount = nonNegativeHours(item.hours, item.code);
    await q(
      `insert into part_hours (company_id, part_id, hour_type_id, hours)
       values ($1, $2, $3, $4)
       on conflict (company_id, part_id, hour_type_id) do update set hours = excluded.hours`,
      [companyId, partId, typeId, amount],
    );
  }
}

/** Pending price-list rows. Applied with the list, same cutover as labor_hours on the row. */
export async function saveStagedRowHours(q: Query, rowId: number, companyId: string, hours: readonly TemplateHours[]): Promise<void> {
  if (!rowId) return;
  await ensureStandardHourTypes(q, companyId);
  const types = await q<{ id: number; code: string }>(`select id, code from hour_types where company_id = $1`, [companyId]);
  const byCode = new Map(types.map((row) => [row.code, Number(row.id)]));
  for (const item of hours) {
    const typeId = byCode.get(item.code);
    if (!typeId) continue;
    await q(
      `insert into price_list_row_hours (row_id, hour_type_id, hours)
       values ($1, $2, $3)
       on conflict (row_id, hour_type_id) do update set hours = excluded.hours`,
      [rowId, typeId, nonNegativeHours(item.hours, item.code)],
    );
  }
}

/**
 * Copy staged hours onto the part. Shop (DC) is stored on the hour type only.
 * labor_hours is left as the list or the member-hour sum already wrote it.
 */
export async function applyStagedHourRows(q: Query, companyId: string, listId: number): Promise<void> {
  await q(
    `insert into part_hours (company_id, part_id, hour_type_id, hours)
     select $1, p.id, staged.hour_type_id, staged.hours
     from price_list_row_hours staged
     join price_list_rows r on r.id = staged.row_id
     join parts p
       on p.user_id = $1
      and lower(p.part_number) = lower(btrim(r.part_number))
      and btrim(r.part_number) <> ''
     where r.list_id = $2 and staged.hours is not null and staged.hours >= 0
     on conflict (company_id, part_id, hour_type_id) do update set hours = excluded.hours`,
    [companyId, listId],
  );
}

export const listHourTypes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await accessFor(context.userId);
    const companyId = await ownerFor(context.userId);
    const q = await queryForHandler();
    return { types: await readHourTypes(q, companyId), canEdit: canEditHourTypes(me) };
  });

const editInput = z.object({
  types: z.array(z.object({
    id: z.number().optional(),
    code: z.string().max(40).optional(),
    label: z.string(),
    sortOrder: z.number(),
    active: z.boolean(),
    adjustmentPct: z.number().min(0).max(1),
  })),
});

export const saveHourTypes = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => editInput.parse(input))
  .handler(async ({ context, data }) => {
    const me = await accessFor(context.userId);
    if (!canEditHourTypes(me)) throw new Error(DENIED);
    const companyId = await ownerFor(context.userId);
    const q = await queryForHandler();
    await ensureStandardHourTypes(q, companyId);
    for (const row of data.types) {
      const problem = hourTypeLabelError(row.label);
      if (problem) throw new Error(problem);
      const label = row.label.trim().replace(/\s+/g, " ");
      const pct = Math.min(1, Math.max(0, row.adjustmentPct));
      if (row.id) {
        await q(
          `update hour_types set label = $3, sort_order = $4, active = $5, adjustment_pct = $6
           where id = $2 and company_id = $1`,
          [companyId, row.id, label, row.sortOrder, row.active, pct],
        );
      } else {
        const code = (row.code || label).trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40);
        if (!code) throw new Error("Hour type name is required.");
        await q(
          `insert into hour_types (company_id, code, label, sort_order, source_column, active, adjustment_pct)
           select $1, $2, $3, $4, '', $5, $6
           where not exists (
             select 1 from hour_types where company_id = $1 and lower(btrim(code)) = lower($2)
           )`,
          [companyId, code, label, row.sortOrder, row.active, pct],
        );
      }
    }
    return { types: await readHourTypes(q, companyId), canEdit: true };
  });

export const partHourView = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ id: z.number() }).parse(input))
  .handler(async ({ context, data }) => {
    const me = await accessFor(context.userId);
    const companyId = await ownerFor(context.userId);
    const q = await queryForHandler();
    const types = await readHourTypes(q, companyId);
    const own = await q<{ code: string; hours: number; labor_hours: number; members: number }>(
      `select t.code, coalesce(ph.hours, 0) as hours, coalesce(p.labor_hours, 0) as labor_hours,
              (select count(*)::int from assembly_members m where m.user_id = p.user_id and m.assembly_id = p.id) as members
       from parts p
       join hour_types t on t.company_id = p.user_id
       left join part_hours ph on ph.company_id = p.user_id and ph.part_id = p.id and ph.hour_type_id = t.id
       where p.id = $2 and p.user_id = $1
       order by t.sort_order, t.id`,
      [companyId, data.id],
    );
    const rolled = await q<{ code: string; hours: number }>(
      `select t.code, coalesce(sum(m.qty * case when t.code = $3 then coalesce(c.labor_hours, 0) else coalesce(ch.hours, 0) end), 0) as hours
       from assembly_members m
       join parts c on c.id = m.component_id
       join hour_types t on t.company_id = $1
       left join part_hours ch on ch.company_id = $1 and ch.part_id = c.id and ch.hour_type_id = t.id
       where m.user_id = $1 and m.assembly_id = $2
       group by t.code`,
      [companyId, data.id, SHOP_HOUR_CODE],
    );
    const roll = new Map(rolled.map((row) => [row.code, Number(row.hours) || 0]));
    const labor = Number(own[0]?.labor_hours) || 0;
    const members = Number(own[0]?.members) || 0;
    return {
      canEdit: canEditHourTypes(me),
      members,
      types: types.map((type) => ({
        ...type,
        hours: type.code === SHOP_HOUR_CODE ? labor : Number(own.find((row) => row.code === type.code)?.hours) || 0,
        rollup: members > 0 ? (roll.get(type.code) ?? 0) : null,
      })),
    };
  });

const hoursInput = z.object({
  id: z.number(),
  laborHours: z.number().optional(),
  values: z.array(z.object({ code: z.string(), hours: z.number() })),
});

export const savePartHours = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => hoursInput.parse(input))
  .handler(async ({ context, data }) => {
    const companyId = await ownerFor(context.userId);
    const q = await queryForHandler();
    const parent = await q<{ id: number }>(`select id from parts where id = $2 and user_id = $1`, [companyId, data.id]);
    if (!parent[0]) throw new Error("Part not found");
    if (data.laborHours != null) {
      const hours = nonNegativeHours(data.laborHours, "Shop hours");
      await q(`update parts set labor_hours = $3 where id = $2 and user_id = $1`, [companyId, data.id, hours]);
    }
    const template: TemplateHours[] = data.values
      .filter((row) => row.code !== SHOP_HOUR_CODE)
      .map((row) => ({ code: row.code, column: "", hours: nonNegativeHours(row.hours, row.code) }));
    if (data.laborHours != null) template.push({ code: SHOP_HOUR_CODE, column: "DC", hours: nonNegativeHours(data.laborHours, "Shop hours") });
    await savePartTemplateHours(q, companyId, data.id, template);
    return { ok: true as const };
  });

export const estimateHourSummary = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => z.object({ ref: z.string() }).parse(input))
  .handler(async ({ context, data }) => {
    const companyId = await shopFor(context.userId);
    const q = await queryForHandler();
    const ref = data.ref.trim();
    const projects = await q<{ id: number }>(
      `select id from projects where user_id = $1 and (number = $2 or estimate_number = $2) limit 1`,
      [context.userId, ref],
    );
    const projectId = projects[0]?.id;
    if (!projectId) return { sections: [] as { section: string; totals: { code: string; label: string; hours: number }[] }[] };
    const types = await readHourTypes(q, companyId);
    const lines = await q<{ section: string; qty: number; part_id: number | null; labor_hours: number }>(
      `select li.section, li.qty, p.id as part_id, coalesce(p.labor_hours, 0) as labor_hours
       from line_items li
       left join lateral (
         select id, labor_hours from parts
         where user_id = $1 and btrim(li.part_number) <> '' and lower(part_number) = lower(btrim(li.part_number))
         order by coalesce(is_assembly, false) desc, id
         limit 1
       ) p on true
       where li.user_id = $2 and li.project_id = $3`,
      [companyId, context.userId, projectId],
    );
    const partIds = [...new Set(lines.map((row) => Number(row.part_id)).filter((id) => id > 0))];
    const stored = partIds.length
      ? await q<{ part_id: number; code: string; hours: number }>(
          `select ph.part_id, t.code, ph.hours
           from part_hours ph
           join hour_types t on t.id = ph.hour_type_id
           where ph.company_id = $1 and ph.part_id = any($2::int[])`,
          [companyId, partIds],
        )
      : [];
    const byPart = new Map<number, Map<string, number>>();
    for (const row of stored) {
      const bag = byPart.get(Number(row.part_id)) ?? new Map<string, number>();
      bag.set(row.code, Number(row.hours) || 0);
      byPart.set(Number(row.part_id), bag);
    }
    const sections = new Map<string, Map<string, number>>();
    for (const line of lines) {
      const section = line.section || "Material";
      const bag = sections.get(section) ?? new Map<string, number>();
      const partBag = line.part_id ? byPart.get(Number(line.part_id)) : undefined;
      for (const type of types) {
        if (!type.active) continue;
        const perUnit = type.code === SHOP_HOUR_CODE ? Number(line.labor_hours) || 0 : partBag?.get(type.code) ?? 0;
        bag.set(type.code, (bag.get(type.code) ?? 0) + adjustedHours(perUnit, Number(line.qty) || 0, type.adjustmentPct));
      }
      sections.set(section, bag);
    }
    return {
      sections: [...sections.entries()].map(([section, bag]) => ({
        section,
        totals: types.filter((type) => type.active).map((type) => ({ code: type.code, label: type.label, hours: bag.get(type.code) ?? 0 })),
      })),
    };
  });

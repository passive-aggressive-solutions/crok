import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { assertCanEditEstimateSetup, estimateSetupShop } from "@/lib/estimate-setup";
import { isLaborLinkCode, laborLinkTypes, type LaborLinkCode } from "@/lib/hour-labor-core";

export type HourLaborLink = {
  code: LaborLinkCode;
  label: string;
  tabItemId: number | null;
};

const emptyLinks = (): HourLaborLink[] =>
  laborLinkTypes().map((type) => ({ code: type.code, label: type.label, tabItemId: null }));

export const listHourLaborLinks = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<HourLaborLink[]> => {
    const shopId = await estimateSetupShop(context.userId);
    const sql = await getSql();
    const tables = await sql.query<{ ready: string | null }>(
      `select to_regclass('public.hour_labor_links')::text as ready`,
    );
    if (!tables[0]?.ready) return emptyLinks();
    const rows = await sql.query<{ hour_code: string; tab_item_id: number | null }>(
      `select hour_code, tab_item_id from hour_labor_links where shop_id = $1`,
      [shopId],
    );
    const byCode = new Map(rows.map((row) => [row.hour_code, row.tab_item_id == null ? null : Number(row.tab_item_id)]));
    return laborLinkTypes().map((type) => ({
      code: type.code,
      label: type.label,
      tabItemId: byCode.has(type.code) ? (byCode.get(type.code) ?? null) : null,
    }));
  });

export const setHourLaborLink = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        code: z.string(),
        tabItemId: z.number().int().positive().nullable(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!isLaborLinkCode(data.code)) throw new Error("That hour type is not on the list.");
    const shopId = await assertCanEditEstimateSetup(context.userId);
    const sql = await getSql();
    const tables = await sql.query<{ ready: string | null }>(
      `select to_regclass('public.hour_labor_links')::text as ready`,
    );
    if (!tables[0]?.ready) throw new Error("Hour rates are not ready yet.");
    const type = laborLinkTypes().find((row) => row.code === data.code);
    if (!type) throw new Error("That hour type is not on the list.");
    if (data.tabItemId == null) {
      await sql.query(`delete from hour_labor_links where shop_id = $1 and hour_code = $2`, [shopId, data.code]);
      await noteChange(context.userId, "list", `{who} cleared the ${type.label} hour rate.`);
      return { ok: true as const, code: data.code, tabItemId: null };
    }
    const item = await sql.query<{ id: number; name: string; section: string; active: boolean }>(
      `select id, name, section, active from tab_items where id = $1 and user_id = $2 limit 1`,
      [data.tabItemId, shopId],
    );
    const row = item[0];
    if (!row || row.section !== "Labor" || row.active === false) {
      throw new Error("That labor line is not on this list.");
    }
    await sql.query(
      `insert into hour_labor_links (shop_id, hour_code, tab_item_id, updated_at)
       values ($1, $2, $3, now())
       on conflict (shop_id, hour_code) do update
         set tab_item_id = excluded.tab_item_id, updated_at = now()`,
      [shopId, data.code, row.id],
    );
    await noteChange(context.userId, "list", `{who} linked ${type.label} to ${row.name}.`);
    return { ok: true as const, code: data.code, tabItemId: row.id };
  });

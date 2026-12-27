import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { shopAccessFor } from "@/lib/access";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { inShopTransaction } from "@/lib/shop-tx";
import { authMiddleware } from "@/lib/auth/middleware";
import { catalogOwner } from "@/lib/catalog-owner";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { mergePlainDuplicate } from "@/lib/part-duplicate-merge";
import { duplicateGroups, type DuplicatePart } from "@/lib/part-match";
import { canDeletePartTypes } from "@/lib/part-types-core";

const DENIED = "Only an Owner or Admin can merge duplicate parts.";

export const listDuplicateParts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const me = await shopAccessFor(context.userId);
    if (!canDeletePartTypes(me)) return { canMerge: false, count: 0, groups: [] as ReturnType<typeof duplicateGroups> };
    const owner = await catalogOwner(context.userId);
    const sql = await getSql();
    const rows = await sql.query<{
      id: number;
      part_number: string;
      description: string;
      manufacturer: string;
      unit_cost: number;
      list_price: number;
      active: boolean;
    }>(
      `select id, part_number, description, coalesce(manufacturer, '') as manufacturer, unit_cost,
              coalesce(list_price, 0) as list_price, coalesce(active, true) as active
       from parts
       where user_id = $1 and coalesce(is_assembly, false) = false and coalesce(active, true)`,
      [owner],
    );
    const parts: DuplicatePart[] = rows.map((row) => ({
      id: Number(row.id),
      partNumber: row.part_number,
      description: row.description ?? "",
      manufacturer: row.manufacturer ?? "",
      unitCost: Number(row.unit_cost) || 0,
      listPrice: Number(row.list_price) || 0,
      isAssembly: false,
      active: true,
    }));
    const groups = duplicateGroups(parts);
    return { canMerge: true, count: groups.length, groups: groups.slice(0, 100) };
  });

export const mergeDuplicateParts = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({
      keeperId: z.number().int().positive(),
      duplicateIds: z.array(z.number().int().positive()).min(1).max(20),
      confirm: z.string().max(120),
      grantId: z.string().max(80),
    }).parse(input),
  )
  .handler(async ({ context, data }) => {
    const me = await shopAccessFor(context.userId);
    if (!canDeletePartTypes(me)) throw new Error(DENIED);
    const owner = await catalogOwner(context.userId);
    const sql = await getSql();
    const keeper = await sql.query<{ part_number: string }>(
      `select part_number from parts where id = $1 and user_id = $2 and coalesce(is_assembly, false) = false`,
      [data.keeperId, owner],
    );
    const number = keeper[0]?.part_number ?? "";
    if (!number || data.confirm.trim() !== number) {
      throw new Error("Type the keeper part number. Nothing was merged.");
    }
    const ids = [...new Set(data.duplicateIds)].filter((id) => id !== data.keeperId);
    if (!ids.length) throw new Error("Pick a duplicate to retire. Nothing was merged.");
    const { value, proof } = await inShopTransaction((tx) =>
      commitMajorStep(tx, context.userId, "parts.merge", data.grantId, process.env, String(data.keeperId), async () => {
        for (const id of ids) await mergePlainDuplicate(tx, owner, data.keeperId, id);
        return ids.length;
      }),
    );
    await noteChange(
      context.userId,
      "part",
      `{who} merged duplicate parts into ${number} and retired ${value} duplicate${value === 1 ? "" : "s"}.`,
    );
    return { ok: true as const, retired: value, proof };
  });

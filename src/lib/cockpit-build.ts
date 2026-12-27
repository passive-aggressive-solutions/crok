import { crokpitMiddleware } from "@/lib/crokpit";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertStorageAdmin } from "@/lib/access";
import { getSql } from "@/lib/db";
import { noteChange } from "@/lib/changelog";

export type ModuleBuild = {
  slug: string;
  store: "simple" | "ceph" | null;
  status: "not-created" | "recorded" | "requested";
  unit: string;
  host?: string;
};

async function ensureTable() {
  const sql = await getSql();
}

export const listModuleBuilds = createServerFn({ method: "GET" })
  .middleware([crokpitMiddleware])
  .handler(async (): Promise<ModuleBuild[]> => {
    await ensureTable();
    const sql = await getSql();
    const rows = await sql.query<{ slug: string; store: string; status: string; unit: string; host: string | null }>(
      `select slug, store, status, unit, host from cockpit_modules`,
    );
    return rows.map((row) => ({
      slug: row.slug,
      store: row.store === "ceph" ? "ceph" : "simple",
      status: row.status === "requested" ? "requested" : row.status === "recorded" ? "recorded" : "not-created",
      unit: row.unit,
      host: row.host || undefined,
    }));
  });

export const buildAccounting = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ store: z.enum(["simple", "ceph"]) }))
  .handler(async ({ context, data }) => {
    await assertStorageAdmin(context.userId);
    await ensureTable();
    const sql = await getSql();
    await sql.query(
      `insert into vault_pockets (slug, label, sort_order)
       values ('accounting', 'Accounting', 40)
       on conflict (slug) do nothing`,
    );
    await sql.query(
      `insert into cockpit_modules (slug, store, status, unit)
       values ('accounting', $1, 'recorded', 'Accounting')
       on conflict (slug) do update set store = excluded.store, status = 'recorded'`,
      [data.store],
    );
    await noteChange(context.userId, "storage", `{who} recorded the Accounting module on the ${data.store} store.`);
    return { slug: "accounting", store: data.store, status: "recorded" as const, unit: "Accounting" };
  });

export const requestAccountingHost = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .handler(async ({ context }) => {
    await assertStorageAdmin(context.userId);
    await ensureTable();
    const sql = await getSql();
    const spec = "the accounting container account. Unprivileged. Do not clone 998. Store from the module row. IP not assigned.";
    const rows = await sql.query<{ slug: string }>(`select slug from cockpit_modules where slug = 'accounting'`);
    if (!rows.length) throw new Error("Record Accounting before requesting the container.");
    await sql.query(
      `update cockpit_modules set status = 'requested', host = $1 where slug = 'accounting'`,
      [spec],
    );
    await noteChange(context.userId, "storage", "{who} requested the Accounting container.");
    return { status: "requested" as const, host: spec };
  });

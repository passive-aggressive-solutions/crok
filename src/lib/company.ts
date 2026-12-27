import { crokpitMiddleware } from "@/lib/crokpit";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertStorageAdmin } from "@/lib/access";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql, type Sql } from "@/lib/db";
import {
  APP_MODULES,
  CROK_MODULE_ID,
  LEGACY_CROK_MODULE_ID,
  CHAT_MODULE_ID,
  isOpenStatus,
  MODULE_REGISTRY,
  MODULE_STATUSES,
  MODULE_STATUS_LABEL,
  STATUS_LOCKED,
  normalizeModuleId,
  type ModuleStatus,
} from "@/lib/modules";
import { moduleStatusWrite, readModuleOverrides, statusColumnReady } from "@/lib/module-status";

const SIZES = ["small", "shop", "catalog"] as const;
const LOCKED = new Set([CROK_MODULE_ID, LEGACY_CROK_MODULE_ID, "storage", "me"]);

export type CompanyModule = {
  id: string;
  label: string;
  installed: boolean;
  size: (typeof SIZES)[number];
  volume: string;
  ready: boolean;
};

export type CompanyRecord = {
  name: string;
  shopId: string;
  modules: CompanyModule[];
};

export async function ensureCompanyTables(sql: Sql) {
  await sql.query(`insert into company (id) values (1) on conflict (id) do nothing`);
}

export const getCompany = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async (): Promise<CompanyRecord> => {
    const sql = await getSql();
    await ensureCompanyTables(sql);
    const row = await sql.query<{ name: string; shop_id: string }>(`select name, shop_id from company where id = 1`);
    const mods = await sql.query<{ module_id: string; installed: boolean; size: string; volume: string; ready: boolean }>(
      `select module_id, installed, size, volume, ready from company_module`,
    );
    const byId = new Map<string, (typeof mods)[number]>();
    // Legacy "boss" rows map to "crok"; a real "crok" row wins.
    for (const m of mods) if (m.module_id === LEGACY_CROK_MODULE_ID) byId.set(CROK_MODULE_ID, m);
    for (const m of mods) if (m.module_id !== LEGACY_CROK_MODULE_ID) byId.set(m.module_id, m);
    return {
      name: row[0]?.name ?? "",
      shopId: row[0]?.shop_id ?? "",
      modules: APP_MODULES.map((mod) => {
        const saved = byId.get(mod.id);
        const locked = LOCKED.has(mod.id);
        return {
          id: mod.id,
          label: mod.label,
          installed: locked || Boolean(saved?.installed),
          size: SIZES.includes(saved?.size as (typeof SIZES)[number]) ? (saved?.size as (typeof SIZES)[number]) : "shop",
          volume: saved?.volume ?? "",
          ready: locked || Boolean(saved?.ready),
        };
      }),
    };
  });

export const saveCompany = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(
    z.object({
      name: z.string().max(80),
      shopId: z.string().max(40),
      /** Optional: the Settings pane only saves the name and shop id now. */
      modules: z.array(
        z.object({
          id: z.string(),
          installed: z.boolean(),
          size: z.enum(SIZES),
          volume: z.string().max(80),
          ready: z.boolean(),
        }),
      ).optional(),
    }),
  )
  .handler(async ({ context, data }) => {
    await assertStorageAdmin(context.userId);
    const sql = await getSql();
    await ensureCompanyTables(sql);
    const before = await sql.query<{ module_id: string; ready: boolean }>(`select module_id, ready from company_module`);
    const wasReady = new Map(before.map((r) => [normalizeModuleId(r.module_id), r.ready]));
    await sql.query(`update company set name = $1, shop_id = $2 where id = 1`, [data.name.trim(), data.shopId.trim()]);
    for (const input of data.modules ?? []) {
      const mod = { ...input, id: normalizeModuleId(input.id) };
      const locked = LOCKED.has(mod.id);
      const installed = locked || mod.installed;
      const volume = mod.volume.trim();
      // No volume requirement any more: installed + ready is enough.
      const ready = locked || (installed && mod.ready);
      await sql.query(
        `insert into company_module (module_id, installed, size, volume, ready)
         values ($1, $2, $3, $4, $5)
         on conflict (module_id) do update set installed = excluded.installed, size = excluded.size, volume = excluded.volume, ready = excluded.ready`,
        [mod.id, installed, mod.size, volume, ready],
      );
      if (ready && !wasReady.get(mod.id) && !locked) {
        const label = APP_MODULES.find((m) => m.id === mod.id)?.label ?? mod.id;
        await noteChange(context.userId, "company", `{who} enabled ${label}.`);
      }
    }
    await noteChange(context.userId, "company", data.modules ? `{who} defined the company.` : `{who} updated the company record.`);
    return getCompany();
  });

export type ModuleStatusRow = { id: string; status: ModuleStatus; builtIn: ModuleStatus; overridden: boolean; locked: boolean };

/** Every registry module with its built-in status and the company override. */
export const getModuleStatuses = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async (): Promise<{ ready: boolean; modules: ModuleStatusRow[] }> => {
    const sql = await getSql();
    const ready = await statusColumnReady(sql);
    const overrides = ready ? await readModuleOverrides(sql) : {};
    return {
      ready,
      modules: MODULE_REGISTRY.map((m) => {
        const locked = STATUS_LOCKED.has(m.id);
        const o = locked ? undefined : overrides[m.id];
        return { id: m.id, status: o ?? m.status, builtIn: m.status, overridden: Boolean(o && o !== m.status), locked };
      }),
    };
  });

/** Owner override for one module's status; null goes back to the built-in status. */
export const setModuleStatus = createServerFn({ method: "POST" })
  .middleware([crokpitMiddleware])
  .inputValidator(z.object({ id: z.string().max(40), status: z.enum(MODULE_STATUSES as [ModuleStatus, ...ModuleStatus[]]).nullable() }))
  .handler(async ({ context, data }) => {
    await assertStorageAdmin(context.userId);
    const id = normalizeModuleId(data.id);
    const mod = MODULE_REGISTRY.find((m) => m.id === id);
    if (!mod) throw new Error("That module is not in CROK.");
    if (STATUS_LOCKED.has(id)) throw new Error(`${mod.label} is always on.`);
    const sql = await getSql();
    if (!(await statusColumnReady(sql))) throw new Error("Module status turns on when this change reaches production.");
    const status = data.status && data.status !== mod.status ? data.status : null;
    if (id === CHAT_MODULE_ID && status && !isOpenStatus(status)) {
      throw new Error("Chat stays on. Only group calls hide when group video is off.");
    }
    const write = moduleStatusWrite(id, status);
    await sql.query(write.text, write.params);
    const label = mod.title ?? mod.label;
    await noteChange(
      context.userId,
      "company",
      status ? `{who} set ${label} to ${MODULE_STATUS_LABEL[status]}.` : `{who} put ${label} back to ${MODULE_STATUS_LABEL[mod.status]}.`,
    );
    return { id, status: status ?? mod.status };
  });

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { requireTables } from "@/lib/schema-ready";
import { assertCanEditEstimateSetup, estimateSetupShop } from "@/lib/estimate-setup";
import { pushDraftAdminMoney } from "@/lib/misc-live";
import { parseBusinessTabs } from "@/lib/sections";

export type PrintPrefs = {
  overheadPct: number;
  profitPct: number;
  taxPct: number;
  taxExempt: boolean;
  businessPct: number;
  businessTabs: string[];
  overheadMode: "rate" | "fixed";
  overheadAmount: number;
  profitMode: "rate" | "fixed";
  profitAmount: number;
  businessMode: "rate" | "fixed";
  businessAmount: number;
  taxMaterial: boolean;
  taxLabor: boolean;
  laborBasis: "percent" | "hours";
  laborProfitPct: number | null;
  materialProfitPct: number | null;
  /** 0.045 is 4.5%. Copied onto a new estimate. 0 adds nothing. */
  miscPct: number;
  printShowParts: boolean;
  printShowNotes: boolean;
  printShowSigs: boolean;
  printValidDays: number;
  termsId: number | null;
  printLogoId: number | null;
};

export const PRINT_PREF_DEFAULTS: PrintPrefs = {
  overheadPct: 0.1,
  profitPct: 0.15,
  taxPct: 0.0825,
  taxExempt: false,
  businessPct: 0,
  businessTabs: [],
  overheadMode: "rate",
  overheadAmount: 0,
  profitMode: "rate",
  profitAmount: 0,
  businessMode: "rate",
  businessAmount: 0,
  taxMaterial: true,
  taxLabor: false,
  laborBasis: "percent",
  laborProfitPct: null,
  materialProfitPct: null,
  miscPct: 0,
  printShowParts: true,
  printShowNotes: true,
  printShowSigs: true,
  printValidDays: 30,
  termsId: null,
  printLogoId: null,
};

let ready = false;

async function ensurePrefs() {
  if (ready) return;
  const sql = await getSql();
  await requireTables((text, params) => sql.query(text, params), ["print_prefs"], "Print settings");
  ready = true;
}

type PrefRow = {
  overhead_pct: number;
  profit_pct: number;
  tax_pct: number;
  tax_exempt: boolean;
  business_pct?: number;
  business_tabs?: string;
  overhead_mode?: string | null;
  overhead_amount?: number | null;
  profit_mode?: string | null;
  profit_amount?: number | null;
  business_mode?: string | null;
  business_amount?: number | null;
  tax_material?: boolean | null;
  tax_labor?: boolean | null;
  labor_basis?: string | null;
  labor_profit_pct?: number | null;
  material_profit_pct?: number | null;
  misc_pct?: number | null;
  print_show_parts: boolean;
  print_show_notes: boolean;
  print_show_sigs: boolean;
  print_valid_days: number;
  terms_id: number | null;
  print_logo_id: number | null;
};

function num(v: unknown, fallback: number) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function mapRow(r: PrefRow | undefined): PrintPrefs {
  if (!r) return { ...PRINT_PREF_DEFAULTS };
  return {
    overheadPct: num(r.overhead_pct, PRINT_PREF_DEFAULTS.overheadPct),
    profitPct: num(r.profit_pct, PRINT_PREF_DEFAULTS.profitPct),
    taxPct: num(r.tax_pct, PRINT_PREF_DEFAULTS.taxPct),
    taxExempt: Boolean(r.tax_exempt),
    businessPct: num(r.business_pct, 0),
    businessTabs: parseBusinessTabs(r.business_tabs),
    overheadMode: r.overhead_mode === "fixed" ? "fixed" : "rate",
    overheadAmount: num(r.overhead_amount, 0),
    profitMode: r.profit_mode === "fixed" ? "fixed" : "rate",
    profitAmount: num(r.profit_amount, 0),
    businessMode: r.business_mode === "fixed" ? "fixed" : "rate",
    businessAmount: num(r.business_amount, 0),
    taxMaterial: r.tax_material !== false,
    taxLabor: Boolean(r.tax_labor),
    laborBasis: r.labor_basis === "hours" ? "hours" : "percent",
    laborProfitPct: r.labor_profit_pct == null ? null : num(r.labor_profit_pct, PRINT_PREF_DEFAULTS.profitPct),
    materialProfitPct: r.material_profit_pct == null ? null : num(r.material_profit_pct, PRINT_PREF_DEFAULTS.profitPct),
    miscPct: num(r.misc_pct, 0),
    printShowParts: r.print_show_parts !== false,
    printShowNotes: r.print_show_notes !== false,
    printShowSigs: r.print_show_sigs !== false,
    printValidDays: Math.max(1, Math.round(num(r.print_valid_days, 30)) || 30),
    termsId: r.terms_id ? Number(r.terms_id) : null,
    printLogoId: r.print_logo_id ? Number(r.print_logo_id) : null,
  };
}

export async function readPrintPrefsRow(userId: string): Promise<PrintPrefs | null> {
  await ensurePrefs();
  const sql = await getSql();
  const rows = await sql<PrefRow>`
    select overhead_pct, profit_pct, tax_pct, tax_exempt, business_pct, business_tabs,
           overhead_mode, overhead_amount, profit_mode, profit_amount,
           business_mode, business_amount, tax_material, tax_labor,
           labor_basis, labor_profit_pct, material_profit_pct, misc_pct,
           print_show_parts, print_show_notes, print_show_sigs,
           print_valid_days, terms_id, print_logo_id
    from print_prefs where user_id = ${userId} limit 1
  `;
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function readPrintPrefs(userId: string): Promise<PrintPrefs> {
  return (await readPrintPrefsRow(userId)) ?? { ...PRINT_PREF_DEFAULTS };
}

export async function writePrintPrefs(userId: string, prefs: PrintPrefs): Promise<PrintPrefs> {
  await ensurePrefs();
  const sql = await getSql();
  const days = Math.max(1, Math.round(Number(prefs.printValidDays)) || 30);
  const tabs = JSON.stringify(parseBusinessTabs(prefs.businessTabs));
  const rows = await sql<PrefRow>`
    insert into print_prefs (
      user_id, overhead_pct, profit_pct, tax_pct, tax_exempt,
      business_pct, business_tabs,
      overhead_mode, overhead_amount, profit_mode, profit_amount,
      business_mode, business_amount, tax_material, tax_labor,
      labor_basis, labor_profit_pct, material_profit_pct, misc_pct,
      print_show_parts, print_show_notes, print_show_sigs,
      print_valid_days, terms_id, print_logo_id, updated_at
    )
    values (
      ${userId}, ${prefs.overheadPct}, ${prefs.profitPct}, ${prefs.taxPct}, ${prefs.taxExempt},
      ${prefs.businessPct || 0}, ${tabs},
      ${prefs.overheadMode === "fixed" ? "fixed" : "rate"}, ${prefs.overheadAmount || 0},
      ${prefs.profitMode === "fixed" ? "fixed" : "rate"}, ${prefs.profitAmount || 0},
      ${prefs.businessMode === "fixed" ? "fixed" : "rate"}, ${prefs.businessAmount || 0},
      ${prefs.taxMaterial !== false}, ${prefs.taxLabor === true},
      ${prefs.laborBasis === "hours" ? "hours" : "percent"},
      ${prefs.laborProfitPct},
      ${prefs.materialProfitPct},
      ${prefs.miscPct || 0},
      ${prefs.printShowParts}, ${prefs.printShowNotes}, ${prefs.printShowSigs},
      ${days}, ${prefs.termsId}, ${prefs.printLogoId}, now()
    )
    on conflict (user_id) do update set
      overhead_pct = excluded.overhead_pct,
      profit_pct = excluded.profit_pct,
      tax_pct = excluded.tax_pct,
      tax_exempt = excluded.tax_exempt,
      business_pct = excluded.business_pct,
      business_tabs = excluded.business_tabs,
      overhead_mode = excluded.overhead_mode,
      overhead_amount = excluded.overhead_amount,
      profit_mode = excluded.profit_mode,
      profit_amount = excluded.profit_amount,
      business_mode = excluded.business_mode,
      business_amount = excluded.business_amount,
      tax_material = excluded.tax_material,
      tax_labor = excluded.tax_labor,
      labor_basis = excluded.labor_basis,
      labor_profit_pct = excluded.labor_profit_pct,
      material_profit_pct = excluded.material_profit_pct,
      misc_pct = excluded.misc_pct,
      print_show_parts = excluded.print_show_parts,
      print_show_notes = excluded.print_show_notes,
      print_show_sigs = excluded.print_show_sigs,
      print_valid_days = excluded.print_valid_days,
      terms_id = excluded.terms_id,
      print_logo_id = excluded.print_logo_id,
      updated_at = now()
    returning overhead_pct, profit_pct, tax_pct, tax_exempt, business_pct, business_tabs,
              overhead_mode, overhead_amount, profit_mode, profit_amount,
              business_mode, business_amount, tax_material, tax_labor,
              labor_basis, labor_profit_pct, material_profit_pct, misc_pct,
              print_show_parts, print_show_notes, print_show_sigs,
              print_valid_days, terms_id, print_logo_id
  `;
  if (!rows[0]) throw new Error("Settings did not save");
  return mapRow(rows[0]);
}

const prefsInput = z.object({
  overheadPct: z.coerce.number(),
  profitPct: z.coerce.number(),
  taxPct: z.coerce.number(),
  taxExempt: z.coerce.boolean(),
  businessPct: z.coerce.number().optional(),
  businessTabs: z.array(z.string()).optional(),
  overheadMode: z.enum(["rate", "fixed"]).optional(),
  overheadAmount: z.coerce.number().optional(),
  profitMode: z.enum(["rate", "fixed"]).optional(),
  profitAmount: z.coerce.number().optional(),
  businessMode: z.enum(["rate", "fixed"]).optional(),
  businessAmount: z.coerce.number().optional(),
  taxMaterial: z.coerce.boolean().optional(),
  taxLabor: z.coerce.boolean().optional(),
  laborBasis: z.enum(["percent", "hours"]).optional(),
  laborProfitPct: z.union([z.null(), z.coerce.number()]).optional(),
  materialProfitPct: z.union([z.null(), z.coerce.number()]).optional(),
  miscPct: z.coerce.number().optional(),
  printShowParts: z.coerce.boolean(),
  printShowNotes: z.coerce.boolean(),
  printShowSigs: z.coerce.boolean(),
  printValidDays: z.coerce.number().int().min(1).max(3650),
  termsId: z.union([z.coerce.number(), z.null()]),
  printLogoId: z.union([z.coerce.number(), z.null()]),
});

export const getPrintPrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => readPrintPrefs(await estimateSetupShop(context.userId)));

export const setPrintPrefs = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => prefsInput.parse(input))
  .handler(async ({ context, data }) => {
    const shopId = await assertCanEditEstimateSetup(context.userId);
    const saved = await writePrintPrefs(shopId, {
      ...data,
      businessPct: data.businessPct ?? 0,
      businessTabs: parseBusinessTabs(data.businessTabs),
      overheadMode: data.overheadMode === "fixed" ? "fixed" : "rate",
      overheadAmount: data.overheadAmount ?? 0,
      profitMode: data.profitMode === "fixed" ? "fixed" : "rate",
      profitAmount: data.profitAmount ?? 0,
      businessMode: data.businessMode === "fixed" ? "fixed" : "rate",
      businessAmount: data.businessAmount ?? 0,
      taxMaterial: data.taxMaterial !== false,
      taxLabor: data.taxLabor === true,
      laborBasis: data.laborBasis === "hours" ? "hours" : "percent",
      laborProfitPct: data.laborProfitPct === undefined ? null : data.laborProfitPct,
      materialProfitPct: data.materialProfitPct === undefined ? null : data.materialProfitPct,
      miscPct: Number(data.miscPct) || 0,
    });
    const sql = await getSql();
    await pushDraftAdminMoney((text, params) => sql.query(text, params), shopId, {
      overhead_pct: saved.overheadPct,
      profit_pct: saved.profitPct,
      tax_pct: saved.taxPct,
      tax_exempt: saved.taxExempt,
      misc_pct: saved.miscPct,
      overhead_mode: saved.overheadMode,
      overhead_amount: saved.overheadAmount,
      profit_mode: saved.profitMode,
      profit_amount: saved.profitAmount,
      labor_basis: saved.laborBasis,
      labor_profit_pct: saved.laborProfitPct,
      material_profit_pct: saved.materialProfitPct,
      tax_material: saved.taxMaterial,
      tax_labor: saved.taxLabor,
    });
    await noteChange(context.userId, "settings", `{who} saved shop print settings.`);
    return saved;
  });

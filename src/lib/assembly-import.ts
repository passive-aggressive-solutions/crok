import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { commitMajorStep } from "@/lib/auth/mfa-methods-core";
import { assemblyImportScope } from "@/lib/import-step-scope";
import { inShopTransaction } from "@/lib/shop-tx";
import { sharedSourceFormat } from "@/lib/shared-import-meta";
import { catalogOwner } from "@/lib/catalog-owner";
import { noteChange } from "@/lib/changelog";
import { getSql } from "@/lib/db";
import { ASSEMBLY_ROLLUP_SQL } from "@/lib/assembly-rollup";
import { stampPartOffice } from "@/lib/part-office";

type MemberIn = { assemblyName: string; componentPn: string; qty: number; notes?: string; catalog?: string };

export const previewAssemblyImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      rows: z
        .array(
          z.object({
            assemblyName: z.string(),
            componentPn: z.string(),
            qty: z.number(),
            notes: z.string().optional(),
            catalog: z.string().optional(),
          }),
        )
        .max(8000),
    }),
  )
  .handler(async ({ context, data }) => {
    const owner = await catalogOwner(context.userId);
    const sql = await getSql();
    const pns = [...new Set(data.rows.map((r) => r.componentPn.trim()).filter(Boolean))];
    const found = new Map<string, { id: number; is_assembly: boolean }>();
    if (pns.length) {
      const hits = await sql.query<{ id: number; part_number: string; is_assembly: boolean }>(
        `select id, part_number, coalesce(is_assembly,false) as is_assembly
         from parts where user_id = $1 and lower(part_number) = any($2::text[])`,
        [owner, pns.map((p) => p.toLowerCase())],
      );
      for (const h of hits) found.set(h.part_number.toLowerCase(), { id: Number(h.id), is_assembly: h.is_assembly });
    }
    const issues: string[] = [];
    const rows = data.rows.map((r, i) => {
      const name = r.assemblyName.trim();
      const pn = r.componentPn.trim();
      const problems: string[] = [];
      if (!name) problems.push("Missing assembly name");
      if (!pn) problems.push("Missing component part number");
      if (!Number.isFinite(r.qty) || r.qty <= 0) problems.push("Qty must be greater than 0");
      const hit = pn ? found.get(pn.toLowerCase()) : undefined;
      if (pn && !hit) problems.push(`No catalog part ${pn}`);
      if (hit?.is_assembly) problems.push(`${pn} is an assembly — kits only take parts`);
      if (problems.length) issues.push(`Row ${i + 2}: ${problems.join(". ")}`);
      return {
        assemblyName: name,
        componentPn: pn,
        qty: r.qty,
        notes: (r.notes || "").trim(),
        componentId: hit && !hit.is_assembly ? hit.id : 0,
        issue: problems.join(". "),
      };
    });
    const kits = new Set(rows.filter((r) => !r.issue).map((r) => r.assemblyName.toLowerCase()));
    return {
      rows,
      kitCount: kits.size,
      lineCount: rows.filter((r) => !r.issue).length,
      issueCount: rows.filter((r) => r.issue).length,
      issues: issues.slice(0, 12),
      ok: rows.some((r) => !r.issue) && rows.every((r) => !r.issue),
    };
  });

export const commitAssemblyImport = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .inputValidator(
    z.object({
      catalogs: z.array(z.string()).optional(),
      sourceFormat: z.string().max(20).optional(),
      grantId: z.string().max(80).optional(),
      rows: z.array(
        z.object({
          assemblyName: z.string(),
          componentPn: z.string(),
          qty: z.number(),
          notes: z.string().optional(),
          catalog: z.string().optional(),
        }),
      ),
    }),
  )
  .handler(async ({ context, data }) => {
    const owner = await catalogOwner(context.userId);
    const format = sharedSourceFormat(data.sourceFormat) ?? "crok";
    const catalogs = [...(data.catalogs ?? [])].filter(Boolean);
    const preview = await previewAssemblyImport({ data: { rows: data.rows } });
    if (!preview.ok) throw new Error(preview.issues[0] || "Fix the missing parts before import.");
    const scope = await assemblyImportScope({ rows: data.rows, catalogs, sourceFormat: format });
    const { value, proof } = await inShopTransaction(async (q) =>
      commitMajorStep(q, context.userId, "assembly.import", data.grantId ?? "", process.env, scope, async () => {
        const grouped = new Map<string, MemberIn[]>();
        for (const r of data.rows) {
          const key = r.assemblyName.trim();
          const cur = grouped.get(key) ?? [];
          cur.push(r);
          grouped.set(key, cur);
        }
        const numbers = await q<{ part_number: string }>(
          `select part_number from parts where user_id = $1 and coalesce(is_assembly,false) = true`,
          [owner],
        );
        let seq = 0;
        for (const row of numbers) {
          const m = /^ASM-(\d+)$/i.exec(row.part_number);
          if (m) seq = Math.max(seq, Number(m[1]));
        }
        let made = 0;
        for (const [name, members] of grouped) {
          seq += 1;
          const number = `ASM-${String(seq).padStart(6, "0")}`;
          const notes = members.map((m) => m.notes).find((n) => n) || "";
          const fromSheet = [...new Set(members.map((m) => (m.catalog || "").trim()).filter(Boolean))];
          const kitCatalogs = fromSheet.length ? fromSheet : catalogs;
          const inserted = await q<{ id: number }>(
            `insert into parts (
               user_id, part_number, description, part_type, section, manufacturer, mfg_part,
               vendor, uom, unit, unit_cost, list_price, notes, active, is_assembly, is_locked, catalogs, source_format
             ) values (
               $1, $2, $3, 'Assembly', 'Assembly', 'Assembly', $2, 'Internal', 'ea', 'ea', 0, 0, $4,
               true, true, false, $5, $6
             ) returning id`,
            [owner, number, name, notes, JSON.stringify(kitCatalogs), format],
          );
          const id = Number(inserted[0].id);
          await stampPartOffice(q, id, owner);
          const ids = preview.rows.filter((r) => r.assemblyName === name && r.componentId);
          for (const m of ids) {
            await q(
              `insert into assembly_members (user_id, assembly_id, component_id, qty, source_format) values ($1, $2, $3, $4, $5)`,
              [owner, id, m.componentId, m.qty, format],
            );
          }
          await q(ASSEMBLY_ROLLUP_SQL, [id]);
          made += 1;
        }
        return { made };
      }),
    );
    await noteChange(context.userId, "assembly", `{who} imported ${value.made} assemblies.`);
    return { made: value.made, proof };
  });

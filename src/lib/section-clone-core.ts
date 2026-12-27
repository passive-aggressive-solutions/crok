/**
 * Copy one estimate section onto a draft.
 * Lines keep the source values. Nothing is read from a price list or a part,
 * and the source rows are not updated.
 */

import { assertProposalEditable, proposalIsEditable } from "./accepted-estimate-lock.ts";
import {
  canonicalSectionName,
  cleanSectionName,
  sectionNameTaken,
} from "./estimate-sections-core.ts";
import { copySectionImageLinks } from "./section-images-db.ts";

export type CloneQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

/** Default name for a copied section. Stored names stop at 80 characters. */
export function copySectionName(sourceName: string): string {
  const named = cleanSectionName(`Copy of ${canonicalSectionName(sourceName)}`);
  return named.ok ? named.name : "Copy";
}

type ProjectRow = { id: number; status: string; bid_state: string | null };
type SectionRow = {
  id: number;
  name: string;
  business_pct: number | null;
  business_material: boolean | null;
  business_labor: boolean | null;
  business_rest: boolean | null;
  description: string | null;
  inhouse_hours: number | null;
  field_hours: number | null;
};
type NameRow = { id: number; name: string };

function duplicateName(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code?: unknown }).code) : "";
  if (code === "23505") return true;
  const message = err instanceof Error ? err.message : "";
  return /duplicate key|unique constraint/i.test(message);
}

/**
 * Inserts a new section and its lines on the target draft.
 * Source lines and the source section are only read.
 */
export async function copySectionOnto(
  query: CloneQuery,
  input: {
    userId: string;
    targetProjectId: number;
    sourceProjectId: number;
    sourceSectionId: number;
    name: string;
  },
): Promise<{ sectionId: number; name: string }> {
  const targets = await query<ProjectRow>(
    `select id, status, bid_state from projects where id = $1 and user_id = $2 limit 1`,
    [input.targetProjectId, input.userId],
  );
  const target = targets[0];
  if (!target) throw new Error("Estimate not found");
  if (!proposalIsEditable(target.status, target.bid_state)) {
    assertProposalEditable(target.status, target.bid_state);
    throw new Error("Open a draft estimate to copy a section.");
  }
  const sources = await query<SectionRow>(
    `select id, name, business_pct, business_material, business_labor, business_rest,
            description, inhouse_hours, field_hours
       from estimate_sections
      where id = $1 and project_id = $2 and user_id = $3
      limit 1`,
    [input.sourceSectionId, input.sourceProjectId, input.userId],
  );
  const source = sources[0];
  if (!source) throw new Error("Section not found");
  const named = cleanSectionName(input.name);
  if (!named.ok) throw new Error(named.error);
  const name = canonicalSectionName(named.name);
  const existing = await query<NameRow>(
    `select id, name from estimate_sections where project_id = $1 and user_id = $2`,
    [input.targetProjectId, input.userId],
  );
  if (sectionNameTaken(name, existing.map((row) => ({ id: Number(row.id), name: row.name })))) {
    throw new Error("That section is already on this estimate.");
  }
  let made: { id: number }[];
  const flagCols = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'estimate_sections'
        and column_name in ('proposal_notes', 'print_images')`,
  );
  const flagNames = new Set(flagCols.map((col) => col.column_name));
  let proposalNotes = false;
  let printImages = false;
  if (flagNames.size) {
    const selected = [...flagNames];
    const flags = await query<Record<string, boolean | null>>(
      `select ${selected.join(", ")} from estimate_sections where id = $1`,
      [input.sourceSectionId],
    );
    const flagRow = flags[0] ?? {};
    proposalNotes = flagRow.proposal_notes === true;
    printImages = flagRow.print_images === true;
  }
  const insertParams: unknown[] = [
    input.userId,
    input.targetProjectId,
    name,
    Number(source.business_pct) || 0,
    Boolean(source.business_material),
    Boolean(source.business_labor),
    Boolean(source.business_rest),
    source.description ?? "",
    Number(source.inhouse_hours) || 0,
    Number(source.field_hours) || 0,
  ];
  const extraCols: string[] = [];
  const extraVals: string[] = [];
  if (flagNames.has("proposal_notes")) {
    extraCols.push("proposal_notes");
    insertParams.push(proposalNotes);
    extraVals.push(`$${insertParams.length}`);
  }
  if (flagNames.has("print_images")) {
    extraCols.push("print_images");
    insertParams.push(printImages);
    extraVals.push(`$${insertParams.length}`);
  }
  const noteCol = extraCols.length ? `, ${extraCols.join(", ")}` : "";
  const noteVal = extraVals.length ? `, ${extraVals.join(", ")}` : "";
  try {
    made = await query<{ id: number }>(
      `insert into estimate_sections (
         user_id, project_id, name, sort_order, is_default, locked,
         business_pct, business_material, business_labor, business_rest,
         description, inhouse_hours, field_hours${noteCol}
       )
       values (
         $1, $2, $3,
         (select coalesce(max(sort_order), -1) + 1 from estimate_sections where project_id = $2),
         (select count(*) = 0 from estimate_sections where project_id = $2),
         false,
         $4, $5, $6, $7, $8, $9, $10${noteVal}
       )
       returning id`,
      insertParams,
    );
  } catch (err) {
    if (duplicateName(err)) throw new Error("That section is already on this estimate.");
    throw err;
  }
  const sectionId = Number(made[0]?.id);
  if (!sectionId) throw new Error("Could not copy the section.");
  await copySectionImageLinks(
    { query },
    input.sourceProjectId,
    input.sourceSectionId,
    input.targetProjectId,
    sectionId,
  );
  const sameProject = input.sourceProjectId === input.targetProjectId;
  const baseCols = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'line_items' and column_name = 'misc_base'`,
  );
  const miscBase = baseCols.length ? ", misc_base" : "";
  const resolvedCols = await query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = 'line_items' and column_name = 'misc_resolved'`,
  );
  const miscResolved = resolvedCols.length ? ", misc_resolved" : "";
  await query(
    `insert into line_items (
       user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
       part_list_id, line_notes, purchased, source_format, estimate_section_id, price_list,
       eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours,
       misc_applies${miscBase}${miscResolved}
     )
     select $1, $2, section, part_number, description, qty, unit, unit_cost, sort_order,
            case when $3::boolean then part_list_id else null end,
            coalesce(line_notes, ''), false, source_format, $4, price_list,
            eng_hours, eng_ot_hours, shop_hours, su_db_hours, su_db_ot_hours, sb_hours, sb_ot_hours, shop_wire_hours,
            misc_applies${miscBase}${miscResolved}
       from line_items
      where project_id = $5 and user_id = $1 and estimate_section_id = $6
      order by sort_order, id`,
    [input.userId, input.targetProjectId, sameProject, sectionId, input.sourceProjectId, input.sourceSectionId],
  );
  return { sectionId, name };
}

export type CopySource = {
  number: string;
  name: string;
  sections: { id: number; name: string }[];
};

/** Other estimates and won copies on this shop. The open estimate is left out. */
export async function listCopySources(
  query: CloneQuery,
  userId: string,
  projectId: number,
): Promise<CopySource[]> {
  const rows = await query<{
    number: string;
    name: string;
    section_id: number;
    section_name: string;
  }>(
    `select p.number, p.name, s.id as section_id, s.name as section_name
       from projects p
       join estimate_sections s on s.project_id = p.id and s.user_id = p.user_id
      where p.user_id = $1
        and p.id <> $2
        and p.status in ('estimate', 'won')
      order by p.number desc, s.sort_order, s.id`,
    [userId, projectId],
  );
  const out: CopySource[] = [];
  for (const row of rows) {
    const last = out[out.length - 1];
    const section = { id: Number(row.section_id), name: row.section_name };
    if (last && last.number === row.number) last.sections.push(section);
    else out.push({ number: row.number, name: row.name, sections: [section] });
  }
  return out;
}

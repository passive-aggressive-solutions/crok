import { ESTIMATE_READ_ONLY_MESSAGE } from "./estimate-scope-core.ts";
import { copySectionImageLinks } from "./section-images-db.ts";
import {
  canonicalSectionName,
  cleanSectionName,
  defaultSection,
  nextSectionSort,
  planSectionBatch,
  type EstimateSection,
} from "./estimate-sections-core.ts";

type Q = {
  query: <T>(text: string, params?: unknown[]) => Promise<T[]>;
};

type SectionSql = {
  id: number;
  project_id: number;
  name: string;
  sort_order: number;
  is_default: boolean;
  business_pct?: number | null;
  business_material?: boolean | null;
  business_labor?: boolean | null;
  business_rest?: boolean | null;
  locked?: boolean | null;
  description?: string | null;
  proposal_notes?: boolean | null;
  print_images?: boolean | null;
  inhouse_hours?: number | null;
  field_hours?: number | null;
  user_id?: string;
};

function mapSection(row: SectionSql): EstimateSection {
  return {
    id: Number(row.id),
    projectId: Number(row.project_id),
    name: row.name,
    sortOrder: Number(row.sort_order) || 0,
    isDefault: Boolean(row.is_default),
    businessPct: Number(row.business_pct) || 0,
    businessMaterial: Boolean(row.business_material),
    businessLabor: Boolean(row.business_labor),
    businessRest: Boolean(row.business_rest),
    locked: Boolean(row.locked),
    description: typeof row.description === "string" ? row.description : "",
    proposalNotes: row.proposal_notes === true,
    printImages: row.print_images === true,
    inhouseHours: Number(row.inhouse_hours) || 0,
    fieldHours: Number(row.field_hours) || 0,
  };
}

export async function listEstimateSections(sql: Q, projectId: number): Promise<EstimateSection[]> {
  try {
    const rows = await sql.query<SectionSql>(
      `select id, project_id, name, sort_order, is_default,
              business_pct, business_material, business_labor, business_rest, locked,
              description, inhouse_hours, field_hours, proposal_notes, print_images
         from estimate_sections where project_id = $1 order by sort_order, id`,
      [projectId],
    );
    return rows.map(mapSection);
  } catch {
    try {
      const rows = await sql.query<SectionSql>(
        `select id, project_id, name, sort_order, is_default,
                business_pct, business_material, business_labor, business_rest, locked,
                description, inhouse_hours, field_hours
           from estimate_sections where project_id = $1 order by sort_order, id`,
        [projectId],
      );
      return rows.map(mapSection);
    } catch {
      /* column set from before proposal notes, or before the blurb */
    }
  }
  try {
    const rows = await sql.query<SectionSql>(
      `select id, project_id, name, sort_order, is_default
         from estimate_sections where project_id = $1 order by sort_order, id`,
      [projectId],
    );
    return rows.map(mapSection);
  } catch {
    return [];
  }
}

/** The section a new line uses when the picker is left on the default. */
export async function ensureDefaultSection(sql: Q, userId: string, projectId: number, fallbackName: string): Promise<number | null> {
  const existing = await listEstimateSections(sql, projectId);
  const found = defaultSection(existing);
  if (found) return found.id;
  const named = cleanSectionName(fallbackName || "General");
  const name = named.ok ? canonicalSectionName(named.name) : "General";
  try {
    const made = await sql.query<{ id: number }>(
      `insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
       values ($1, $2, $3, 0, true)
       returning id`,
      [userId, projectId, name],
    );
    return made[0] ? Number(made[0].id) : null;
  } catch {
    const again = await listEstimateSections(sql, projectId);
    return defaultSection(again)?.id ?? null;
  }
}

function duplicateSection(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code?: unknown }).code) : "";
  if (code === "23505") return true;
  const message = err instanceof Error ? err.message : "";
  return /duplicate key|unique constraint/i.test(message);
}

/**
 * Insert every name in one caller's transaction. Validates before the first insert.
 * Sort order is assigned here from the rows already stored. A client index is not read.
 * `canEdit: false` writes nothing.
 */
export async function insertEstimateSections(
  sql: Q,
  input: {
    canEdit: boolean;
    userId: string;
    projectId: number;
    existing: readonly { name: string; sortOrder: number }[];
    names: readonly string[];
  },
): Promise<string[]> {
  if (!input.canEdit) throw new Error(ESTIMATE_READ_ONLY_MESSAGE);
  const plan = planSectionBatch(input.names, input.existing);
  if (!plan.ok) throw new Error(plan.error);
  const start = nextSectionSort(input.existing);
  const firstDefault = input.existing.length === 0;
  for (let i = 0; i < plan.names.length; i += 1) {
    try {
      await sql.query(
        `insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
         values ($1, $2, $3, $4, $5)`,
        [input.userId, input.projectId, plan.names[i], start + i, firstDefault && i === 0],
      );
    } catch (err) {
      if (duplicateSection(err)) throw new Error("That section is already on this estimate.");
      throw err;
    }
  }
  return plan.names;
}

type QueryFn = <T>(text: string, params?: unknown[]) => Promise<T[]>;

/**
 * Copy sections onto another project, including the blurb when that column
 * is already there. A database that has not added it yet copies the name only.
 */
export async function copyEstimateSections(
  query: QueryFn,
  sourceProjectId: number,
  destProjectId: number,
): Promise<Map<number, number>> {
  const ids = new Map<number, number>();
  let hasDescription = false;
  let hasHours = false;
  let hasProposalNotes = false;
  let hasPrintImages = false;
  try {
    const cols = await query<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'estimate_sections'
          and column_name in ('description', 'inhouse_hours', 'field_hours', 'proposal_notes', 'print_images')`,
    );
    const names = new Set(cols.map((col) => col.column_name));
    hasDescription = names.has("description");
    hasHours = names.has("inhouse_hours") && names.has("field_hours");
    hasProposalNotes = names.has("proposal_notes");
    hasPrintImages = names.has("print_images");
  } catch {
    hasDescription = false;
    hasHours = false;
    hasProposalNotes = false;
    hasPrintImages = false;
  }
  const extra = [
    ...(hasDescription ? ["description"] : []),
    ...(hasProposalNotes ? ["proposal_notes"] : []),
    ...(hasPrintImages ? ["print_images"] : []),
    ...(hasHours ? ["inhouse_hours", "field_hours"] : []),
  ];
  const rows = await query<SectionSql>(
    `select id, user_id, name, sort_order, is_default${extra.length ? `, ${extra.join(", ")}` : ""}
       from estimate_sections where project_id = $1 order by sort_order, id`,
    [sourceProjectId],
  );
  for (const section of rows) {
    const columns = ["user_id", "project_id", "name", "sort_order", "is_default", ...extra];
    const values: unknown[] = [
      section.user_id,
      destProjectId,
      section.name,
      section.sort_order,
      section.is_default,
    ];
    if (hasDescription) values.push(section.description ?? "");
    if (hasProposalNotes) values.push(section.proposal_notes === true);
    if (hasPrintImages) values.push(section.print_images === true);
    if (hasHours) {
      values.push(Number(section.inhouse_hours) || 0, Number(section.field_hours) || 0);
    }
    const made = await query<{ id: number }>(
      `insert into estimate_sections (${columns.join(", ")})
       values (${values.map((_, index) => `$${index + 1}`).join(", ")}) returning id`,
      values,
    );
    const destId = Number(made[0]?.id);
    if (!destId) continue;
    ids.set(Number(section.id), destId);
    await copySectionImageLinks(
      { query },
      sourceProjectId,
      Number(section.id),
      destProjectId,
      destId,
    );
  }
  return ids;
}

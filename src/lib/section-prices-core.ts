/**
 * Unit prices on this proposal revision.
 * A change writes line_items.unit_cost for the open draft. It does not write
 * a price list, a catalog part, or a published revision snapshot.
 */

import { assertProposalEditable, proposalIsEditable } from "./accepted-estimate-lock.ts";
import { money } from "./money.ts";

export type PriceQuery = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export type PriceSection = {
  id: number;
  locked?: boolean;
};

export type PriceLine = {
  id: number;
  partNumber?: string | null;
  description?: string | null;
  unit?: string | null;
  unitCost: number;
  estimateSectionId?: number | null;
  purchased?: boolean | null;
};

/** Same part, description, and unit are one item. A blank part still matches on the description. */
export function priceItemKey(line: {
  partNumber?: string | null;
  description?: string | null;
  unit?: string | null;
}): string {
  const part = String(line.partNumber ?? "").trim().toLowerCase();
  const description = String(line.description ?? "").trim().toLowerCase();
  const unit = String(line.unit ?? "").trim().toLowerCase();
  return `${part}\u001f${description}\u001f${unit}`;
}

export type PriceScope = "all" | readonly number[];

export function priceScopeSectionIds(
  sections: readonly PriceSection[],
  scope: PriceScope,
): { chosen: number[]; includeLoose: boolean } {
  const unlocked = sections.filter((section) => !section.locked);
  const all = scope === "all";
  const ids = all ? [] : scope;
  const chosen = all
    ? unlocked.map((section) => section.id)
    : ids.filter((id) => id > 0 && unlocked.some((section) => section.id === id));
  const only = sections.length === 1 ? sections[0] : null;
  const includeLoose = all || (only != null && !only.locked && chosen.includes(only.id)) || ids.includes(0);
  return { chosen, includeLoose };
}

export function lineInPriceScope(
  line: PriceLine,
  sections: readonly PriceSection[],
  scope: PriceScope,
): boolean {
  if (line.purchased) return false;
  const sectionId = line.estimateSectionId ?? null;
  if (sectionId != null && sections.some((section) => section.id === sectionId && section.locked)) return false;
  const { chosen, includeLoose } = priceScopeSectionIds(sections, scope);
  if (sectionId == null) return includeLoose;
  return chosen.includes(sectionId);
}

export type PriceEditorRow = {
  key: string;
  partNumber: string;
  description: string;
  unit: string;
  /** One price when every line in scope agrees. Null when they differ. */
  unitCost: number | null;
  lineCount: number;
};

export function priceEditorRows(
  lines: readonly PriceLine[],
  sections: readonly PriceSection[],
  scope: PriceScope,
): PriceEditorRow[] {
  const groups = new Map<string, PriceEditorRow & { costs: Set<number> }>();
  for (const line of lines) {
    if (!lineInPriceScope(line, sections, scope)) continue;
    const key = priceItemKey(line);
    const cost = money(Number(line.unitCost) || 0);
    const found = groups.get(key);
    if (!found) {
      groups.set(key, {
        key,
        partNumber: String(line.partNumber ?? "").trim(),
        description: String(line.description ?? "").trim(),
        unit: String(line.unit ?? "").trim(),
        unitCost: cost,
        lineCount: 1,
        costs: new Set([cost]),
      });
      continue;
    }
    found.lineCount += 1;
    found.costs.add(cost);
    found.unitCost = found.costs.size === 1 ? cost : null;
  }
  return [...groups.values()]
    .map((group) => ({
      key: group.key,
      partNumber: group.partNumber,
      description: group.description,
      unit: group.unit,
      unitCost: group.unitCost,
      lineCount: group.lineCount,
    }))
    .sort((a, b) => a.partNumber.localeCompare(b.partNumber) || a.description.localeCompare(b.description) || a.unit.localeCompare(b.unit));
}

/** Line ids whose unit price should change. Locked, purchased, and out-of-scope lines are left out. */
export function priceChangeIds(
  lines: readonly PriceLine[],
  sections: readonly PriceSection[],
  scope: PriceScope,
  key: string,
  unitCost: number,
): number[] {
  const next = money(unitCost);
  return lines
    .filter((line) => lineInPriceScope(line, sections, scope) && priceItemKey(line) === key)
    .filter((line) => money(Number(line.unitCost) || 0) !== next)
    .map((line) => line.id);
}

type ProjectRow = { id: number; status: string; bid_state: string | null };
type SectionRow = { id: number; locked: boolean | null };
type LineRow = {
  id: number;
  part_number: string | null;
  description: string | null;
  unit: string | null;
  unit_cost: number;
  estimate_section_id: number | null;
  purchased: boolean | null;
};

/**
 * Writes unit_cost on matching lines of this draft. Returns how many lines changed.
 * A submitted, accepted, or won estimate throws before any line is updated.
 */
export async function applySectionPriceChange(
  query: PriceQuery,
  input: {
    userId: string;
    projectId: number;
    scope: PriceScope;
    key: string;
    unitCost: number;
  },
): Promise<{ updated: number }> {
  const projects = await query<ProjectRow>(
    `select id, status, bid_state from projects where id = $1 and user_id = $2 limit 1`,
    [input.projectId, input.userId],
  );
  const project = projects[0];
  if (!project) throw new Error("Estimate not found");
  if (!proposalIsEditable(project.status, project.bid_state)) {
    assertProposalEditable(project.status, project.bid_state);
    throw new Error("Open a draft estimate to change prices.");
  }
  const sectionRows = await query<SectionRow>(
    `select id, locked from estimate_sections where project_id = $1 and user_id = $2 order by id`,
    [input.projectId, input.userId],
  );
  const sections: PriceSection[] = sectionRows.map((row) => ({ id: Number(row.id), locked: Boolean(row.locked) }));
  const lineRows = await query<LineRow>(
    `select id, part_number, description, unit, unit_cost, estimate_section_id, purchased
       from line_items
      where project_id = $1 and user_id = $2
      order by id`,
    [input.projectId, input.userId],
  );
  const lines: PriceLine[] = lineRows.map((row) => ({
    id: Number(row.id),
    partNumber: row.part_number,
    description: row.description,
    unit: row.unit,
    unitCost: Number(row.unit_cost) || 0,
    estimateSectionId: row.estimate_section_id == null ? null : Number(row.estimate_section_id),
    purchased: Boolean(row.purchased),
  }));
  const ids = priceChangeIds(lines, sections, input.scope, input.key, input.unitCost);
  const next = money(input.unitCost);
  for (const id of ids) {
    await query(
      `update line_items set unit_cost = $1
        where id = $2 and user_id = $3 and project_id = $4 and purchased = false
          and not exists (
            select 1 from estimate_sections s
            where s.id = line_items.estimate_section_id
              and s.project_id = line_items.project_id
              and s.locked
          )`,
      [next, id, input.userId, input.projectId],
    );
  }
  return { updated: ids.length };
}

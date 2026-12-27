/**
 * Miscellaneous flag rules with no server imports.
 * Rank matches the Lists tab gate: a saved shop_roles.rank wins, otherwise
 * defaultRankFor. Chief Estimator is 40. roleMeetsSlot is the at-or-above check.
 */
import { DEFAULT_ROLE_RANK, defaultRankFor, roleListKey, roleMeetsSlot } from "./contract-review-core.ts";
import { groupOf } from "./sections.ts";

export const MISC_FLAG_RANK_DENIED = "Only a Chief Estimator or higher can change the MISC flag.";
/** 4.5%. A stored 0 stays 0. This is the rate when a new row has no rate yet. */
export const DEFAULT_MISC_PCT = 0.045;

export type MiscFlagActor = {
  slug: string;
  label: string;
  /** shop_roles.rank when the row exists. Null when the cell is blank. */
  rank: number | null;
  /** True when a shop_roles row was read for this slug. */
  stored: boolean;
};

export type MiscChild = { qty: number; unitCost: number; miscApplies: boolean; supplied?: boolean };

export type LineMiscDecision = {
  /** The line flag written when the part is added. */
  applies: boolean;
  /**
   * Per one parent unit. Null means the line unit price.
   * An assembly stores the misc-applies children's share of that unit price.
   * The share is never above the unit price.
   */
  base: number | null;
};

/** A saved number wins, including a number below Chief Estimator. */
export function miscFlagRank(actor: MiscFlagActor): number | null {
  if (actor.stored && actor.rank != null && Number.isFinite(actor.rank)) return actor.rank;
  return defaultRankFor(actor.slug, actor.label);
}

/** Chief Estimator (rank 40) or a higher saved rank. */
export function canEditMiscFlag(actor: MiscFlagActor): boolean {
  return roleMeetsSlot({
    roleKey: roleListKey(actor.slug, actor.label),
    rank: miscFlagRank(actor),
    listed: [],
    floor: DEFAULT_ROLE_RANK.chief_estimator,
  });
}

export function refuseMiscFlagEdit(actor: MiscFlagActor): void {
  if (!canEditMiscFlag(actor)) throw new Error(MISC_FLAG_RANK_DENIED);
}

export function miscFlagActor(slug: string, label: string, rank: number | null, stored: boolean): MiscFlagActor {
  return { slug, label, rank, stored };
}

/**
 * Per one assembly, the dollars MISC may see.
 * It is the misc-applies children's share of the line's own unit price.
 * Catalog child dollars that exceed that price do not raise the base.
 * The result is never above the unit price, and never below zero.
 */
export function assemblyMiscPerUnit(unitCost: number, children: readonly MiscChild[]): { applies: boolean; base: number } {
  let all = 0;
  let misc = 0;
  let any = false;
  for (const child of children) {
    if (child.supplied) continue;
    const qty = Number(child.qty);
    const cost = Number(child.unitCost);
    if (!Number.isFinite(qty) || !Number.isFinite(cost) || !(qty > 0)) continue;
    const ext = qty * Math.max(0, cost);
    all += ext;
    if (child.miscApplies === true) {
      any = true;
      misc += ext;
    }
  }
  if (!any) return { applies: false, base: 0 };
  const unit = Number(unitCost);
  if (!Number.isFinite(unit) || !(unit > 0) || !(all > 0) || !(misc > 0)) return { applies: true, base: 0 };
  const share = Math.min(1, misc / all);
  return { applies: true, base: Math.min(unit, unit * share) };
}

/**
 * A catalog part copies its flag onto the line.
 * An assembly does not use its own price or the children's catalog dollars.
 * Its base is their misc share of the line unit price.
 * Anything that is not Material does not take the allowance.
 */
export function lineMiscFromCatalog(input: {
  section: string;
  isAssembly: boolean;
  flag: boolean;
  /** Line unit price. An assembly base is a share of this, not of the catalog rollup. */
  unitCost?: number;
  children?: readonly MiscChild[];
}): LineMiscDecision {
  if (groupOf(input.section) !== "Material") return { applies: false, base: null };
  if (!input.isAssembly) return { applies: input.flag === true, base: null };
  const priced = assemblyMiscPerUnit(Number(input.unitCost) || 0, input.children ?? []);
  return { applies: priced.applies, base: priced.base };
}

type Query = <T>(text: string, params?: unknown[]) => Promise<T[]>;

export async function insertMiscFlagAudit(
  query: Query,
  input: {
    shopId: string;
    actorId: string;
    target: "part" | "line";
    targetId: number;
    oldValue: boolean | null;
    newValue: boolean;
  },
): Promise<void> {
  if (input.oldValue === input.newValue) return;
  await query(
    `insert into misc_flag_audit (shop_id, actor_id, target, target_id, old_value, new_value)
     values ($1, $2, $3, $4, $5, $6)`,
    [input.shopId, input.actorId, input.target, input.targetId, input.oldValue, input.newValue],
  );
}

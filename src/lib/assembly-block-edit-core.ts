/**
 * Who may create, clone, lock, unlock, or edit an assembly block.
 * Same rank rule as the miscellaneous flag: Chief Estimator or higher.
 * Shop slugs may use hyphens (chief-estimator). The rank table uses underscores.
 */
import { DEFAULT_ROLE_RANK, defaultRankFor, roleListKey, roleMeetsSlot } from "./contract-review-core.ts";
import { miscFlagRank, type MiscFlagActor } from "./misc-flag-core.ts";

export const ASSEMBLY_BLOCK_EDIT_DENIED = "Only a Chief Estimator or higher can change assembly blocks.";
export const ASSEMBLY_BLOCK_LOCKED = "That block is locked. Unlock it first.";

export function canEditAssemblyBlocks(actor: MiscFlagActor): boolean {
  return roleMeetsSlot({
    roleKey: roleListKey(actor.slug, actor.label),
    rank: miscFlagRank(actor),
    listed: [],
    floor: DEFAULT_ROLE_RANK.chief_estimator,
  });
}

export function refuseAssemblyBlockEdit(actor: MiscFlagActor): void {
  if (!canEditAssemblyBlocks(actor)) throw new Error(ASSEMBLY_BLOCK_EDIT_DENIED);
}

/** Rank a slug would have before a shop saves its own number. */
export function assemblyBlockRank(slug: string, label = ""): number | null {
  return defaultRankFor(slug, label);
}

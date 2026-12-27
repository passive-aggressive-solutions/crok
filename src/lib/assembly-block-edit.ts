/**
 * Server gate for assembly block create, clone, lock, and edit.
 */
import { shopIdFor } from "@/lib/access";
import { readMiscFlagActor } from "@/lib/misc-flag";
import { canEditAssemblyBlocks, refuseAssemblyBlockEdit } from "./assembly-block-edit-core.ts";

export async function assertCanEditAssemblyBlocks(userId: string): Promise<void> {
  const shopId = await shopIdFor(userId);
  const actor = await readMiscFlagActor(userId, shopId);
  refuseAssemblyBlockEdit(actor);
}

export async function assemblyBlockEditAllowed(userId: string): Promise<boolean> {
  const shopId = await shopIdFor(userId);
  const actor = await readMiscFlagActor(userId, shopId);
  return canEditAssemblyBlocks(actor);
}

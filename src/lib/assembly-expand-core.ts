/**
 * What an expanded assembly line shows. Customer-supplied members stay on
 * the list and are left out of the share, the same way the line's MISC base is.
 */
import { assemblyMiscPerUnit, type MiscChild } from "./misc-flag-core.ts";

export const ASSEMBLY_MISC_CATALOG_NOTE = "Changes this part everywhere on drafts.";

export type AssemblyMemberView = {
  partId: number;
  partNumber: string;
  description: string;
  memberQty: number;
  unitCost: number;
  miscApplies: boolean;
  supplied: boolean;
  blockId?: number | null;
  blockName?: string;
  blockMode?: "shop" | "zero" | "rate" | null;
  blockPct?: number | null;
};

export type AssemblyChildRow = {
  partId: number;
  partNumber: string;
  description: string;
  memberQty: number;
  lineQty: number;
  /** Member qty times the estimate line qty. */
  qtyLabel: string;
  unitCost: number;
  extended: number;
  miscApplies: boolean;
  supplied: boolean;
  counted: boolean;
};

export type AssemblyMiscShare = {
  /** Misc-applies parts that count. */
  miscCount: number;
  /** Parts that count. Supplied members are not in this. */
  counted: number;
  /** Dollar weight of the misc-applies parts. This is the line's MISC share. */
  dollarShare: number;
  text: string;
};

function finite(value: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** A line can open when the catalog part is an assembly, or the line already stores an assembly base. */
export function lineOpensAssembly(input: { partNumber: string; miscBase: number | null | undefined; assemblyPartNumbers: readonly string[] }): boolean {
  if (input.miscBase != null && Number.isFinite(Number(input.miscBase))) return true;
  const part = input.partNumber.trim().toLowerCase();
  if (!part) return false;
  return input.assemblyPartNumbers.some((name) => name.trim().toLowerCase() === part);
}

export function assemblyChildRows(lineQty: number, members: readonly AssemblyMemberView[]): AssemblyChildRow[] {
  const line = finite(lineQty);
  return members.map((member) => {
    const memberQty = finite(member.memberQty);
    const unitCost = finite(member.unitCost);
    const supplied = member.supplied === true;
    const counted = !supplied && memberQty > 0;
    return {
      partId: member.partId,
      partNumber: member.partNumber,
      description: member.description,
      memberQty,
      lineQty: line,
      qtyLabel: `${memberQty} × ${line}`,
      unitCost,
      extended: memberQty * line * unitCost,
      miscApplies: member.miscApplies === true,
      supplied,
      counted,
    };
  });
}

export function assemblyMiscShare(members: readonly AssemblyMemberView[]): AssemblyMiscShare {
  let counted = 0;
  let miscCount = 0;
  const children: MiscChild[] = [];
  for (const member of members) {
    const qty = finite(member.memberQty);
    if (member.supplied || !(qty > 0)) continue;
    counted += 1;
    if (member.miscApplies === true) miscCount += 1;
    children.push({
      qty,
      unitCost: finite(member.unitCost),
      miscApplies: member.miscApplies === true,
      supplied: false,
    });
  }
  const priced = assemblyMiscPerUnit(1, children);
  return {
    miscCount,
    counted,
    dollarShare: priced.applies ? priced.base : 0,
    text: counted === 0 ? "No parts counted toward MISC" : `${miscCount} of ${counted} parts`,
  };
}

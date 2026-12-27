import { LINE_HOUR_COLUMNS, type LineHourKey } from "../line-hours-core.ts";

const HOUR_KEYS: readonly LineHourKey[] = LINE_HOUR_COLUMNS.map((column) => column.key);

/** Quantity step from the triggers. Zero is the floor. */
export function bumpedQty(current: number, delta: 1 | -1): number {
  const base = Number.isFinite(current) ? current : 0;
  return Math.max(0, Math.round(base) + delta);
}

export type DuplicateLineSource = {
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  estimateSectionId?: number | null;
  priceList?: string | null;
  engHours?: number;
  engOtHours?: number;
  shopHours?: number;
  suDbHours?: number;
  suDbOtHours?: number;
  sbHours?: number;
  sbOtHours?: number;
  shopWireHours?: number;
};

/**
 * Add-line body for a copy of the focused row. Hour buckets are marked
 * edited so the copy keeps this line's hours.
 */
export function duplicateLineData(ref: string, line: DuplicateLineSource) {
  return {
    ref,
    section: line.section || "Labor",
    partNumber: line.partNumber,
    description: line.description,
    qty: line.qty,
    unit: line.unit || "ea",
    unitCost: line.unitCost,
    estimateSectionId: line.estimateSectionId ?? null,
    priceList: line.priceList ?? null,
    engHours: line.engHours ?? 0,
    engOtHours: line.engOtHours ?? 0,
    shopHours: line.shopHours ?? 0,
    suDbHours: line.suDbHours ?? 0,
    suDbOtHours: line.suDbOtHours ?? 0,
    sbHours: line.sbHours ?? 0,
    sbOtHours: line.sbOtHours ?? 0,
    shopWireHours: line.shopWireHours ?? 0,
    editedHours: [...HOUR_KEYS],
  };
}

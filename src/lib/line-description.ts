import { groupOf } from "./sections.ts";

/**
 * What the description field shows next to a catalog or list pick.
 * A description already stored on the line wins over the catalog, the part,
 * or an imported misspelling. Text the person is typing wins over both.
 * Hours are not an input: changing them does not pick a different description.
 */
export function shownLineDescription(input: {
  catalog: string;
  saved: string | null;
  draft: string;
  touched: boolean;
}): string {
  if (input.touched) return input.draft;
  if (input.saved != null) return input.saved;
  return input.catalog;
}

export type DescriptionLine = {
  id: number;
  section: string;
  partNumber: string;
  description: string;
  estimateSectionId?: number | null;
  purchased?: boolean | null;
};

function sameText(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * The one line this description field is editing.
 * One part number in the section wins. Otherwise one line that still has
 * the catalog text, or already has the text in the field.
 * Two matches is a new line, not an edit of either.
 */
export function lineForDescription(input: {
  items: readonly DescriptionLine[];
  sectionId: number | "";
  tab: string;
  partNumber: string;
  catalogDescription: string;
  draft: string;
}): DescriptionLine | null {
  const sectionId = input.sectionId === "" ? null : input.sectionId;
  const inSection = input.items.filter((item) => {
    if (item.purchased) return false;
    if (groupOf(item.section) !== input.tab) return false;
    if (sectionId == null) return item.estimateSectionId == null;
    return item.estimateSectionId === sectionId;
  });
  const part = input.partNumber.trim();
  if (part) {
    const byPart = inSection.filter((item) => sameText(item.partNumber, part));
    if (byPart.length === 1) return byPart[0];
    if (byPart.length > 1) return null;
  }
  const catalog = input.catalogDescription.trim();
  const draft = input.draft.trim();
  const byText = inSection.filter((item) => {
    const text = item.description.trim();
    return (catalog !== "" && sameText(text, catalog)) || (draft !== "" && sameText(text, draft));
  });
  if (byText.length === 1) return byText[0];
  return null;
}

export type LineUpdateInput = {
  section?: string;
  partNumber?: string;
  description?: string;
  qty?: number;
  unit?: string;
  unitCost?: number;
  estimateSectionId?: number | null;
  engHours?: number;
  engOtHours?: number;
  shopHours?: number;
  suDbHours?: number;
  suDbOtHours?: number;
  sbHours?: number;
  sbOtHours?: number;
  shopWireHours?: number;
  miscApplies?: boolean;
};

/**
 * Parameters for the line update. A missing field is a false flag, so that
 * column stays as stored. An hour edit does not send the description, and
 * the statement does not copy a catalog or an older read into it.
 */
export function lineUpdateParams(
  input: LineUpdateInput,
  lineId: number,
  userId: string,
  projectId: number,
): unknown[] {
  const sent = (value: unknown) => value !== undefined;
  const text = (value: string | undefined) => value ?? "";
  const num = (value: number | undefined) => (value == null || !Number.isFinite(value) ? 0 : value);
  return [
    sent(input.section),
    text(input.section),
    sent(input.partNumber),
    text(input.partNumber),
    sent(input.description),
    input.description === undefined ? "" : input.description.trim(),
    sent(input.qty),
    num(input.qty),
    sent(input.unit),
    text(input.unit),
    sent(input.unitCost),
    num(input.unitCost),
    sent(input.estimateSectionId),
    input.estimateSectionId === undefined ? null : input.estimateSectionId,
    sent(input.engHours),
    num(input.engHours),
    sent(input.engOtHours),
    num(input.engOtHours),
    sent(input.shopHours),
    num(input.shopHours),
    sent(input.suDbHours),
    num(input.suDbHours),
    sent(input.suDbOtHours),
    num(input.suDbOtHours),
    sent(input.sbHours),
    num(input.sbHours),
    sent(input.sbOtHours),
    num(input.sbOtHours),
    sent(input.shopWireHours),
    num(input.shopWireHours),
    sent(input.miscApplies),
    input.miscApplies === true,
    lineId,
    userId,
    projectId,
  ];
}

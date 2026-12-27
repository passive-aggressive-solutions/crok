import { displayHours } from "./catalog-editor.ts";
import {
  emptyLineHours,
  lineHoursFromPick,
  markHourEdited,
  savedHours,
  type LineHours,
} from "./catalog-line-hours.ts";
import type { LineHourKey } from "./line-hours-core.ts";
import { moneyInput } from "./money.ts";
import { PART_PRICE_LIST } from "./part-price-sources.ts";

/**
 * Add-line draft on an estimate.
 * A catalog pick is one record (id, assembly flag, part number). Description,
 * unit, cost, and quantity come from that record only. The next chip, keystroke,
 * tab, add, or cancel starts clean so the next part cannot keep the last one.
 */

export type CatalogList = "parts" | "assemblies";

export type PickedCatalogItem = {
  id: number;
  isAssembly: boolean;
  partNumber: string;
};

export type CatalogPick = {
  id: number;
  partNumber: string;
  description: string;
  uom: string;
  unit: string;
  unitCost: number;
  isAssembly: boolean;
  engHours?: number;
  engOtHours?: number;
  shopHours?: number;
  suDbHours?: number;
  suDbOtHours?: number;
  sbHours?: number;
  sbOtHours?: number;
  shopWireHours?: number;
  /** Sub-parts total. Present only when the picked item has sub-parts. */
  estimateCost?: number;
  priceFlag?: string;
  /** List the price came from. Absent means the stored part price. */
  priceList?: string;
};

export type TabListPick = {
  id: number;
  code: string;
  name: string;
  description: string;
  uom: string;
  unitCost: number;
};

export type MaterialDraft = {
  picked: PickedCatalogItem | null;
  /** Row on a non-material tab list. Never a catalog id. */
  tabItemId: number | null;
  part: string;
  desc: string;
  qty: string;
  unit: string;
  cost: string;
  eng: string;
  shop: string;
  /** Catalog precision. The eng and shop strings are the two-decimal display. */
  hours: LineHours;
  /** Buckets the person typed. The rest keep catalog precision. */
  editedHours: LineHourKey[];
  descTouched: boolean;
  /** Description came from a line already saved on this section. A catalog refresh leaves it. */
  descHeld: boolean;
  costTouched: boolean;
  /** Named list for a material pick. Null until a part is picked. */
  priceList: string | null;
};

export type MaterialDraftEvent =
  | { type: "listChange" }
  | { type: "sectionChange"; tabItem?: TabListPick | null }
  | { type: "added"; tabItem?: TabListPick | null }
  | { type: "cancelled"; tabItem?: TabListPick | null }
  | { type: "typePart"; partNumber: string }
  | { type: "pick"; item: CatalogPick }
  | { type: "editDesc"; desc: string }
  | { type: "holdSavedDescription"; desc: string }
  | { type: "editQty"; qty: string }
  | { type: "editUnit"; unit: string }
  | { type: "editCost"; cost: string }
  | { type: "editEng"; eng: string }
  | { type: "editShop"; shop: string }
  | { type: "applyTabItem"; item: TabListPick; force: boolean };

export type MaterialAddPayload = {
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  tabItemId: number | null;
  engHours: number;
  engOtHours: number;
  shopHours: number;
  suDbHours: number;
  suDbOtHours: number;
  sbHours: number;
  sbOtHours: number;
  shopWireHours: number;
  editedHours: LineHourKey[];
  priceList: string | null;
};

export type RowEdit = {
  description: string;
  qty: string;
  unitCost: string;
};

export type RowEditPayload = {
  description: string;
  qty: number;
  unitCost: number;
};

export function emptyMaterialDraft(): MaterialDraft {
  return {
    picked: null,
    tabItemId: null,
    part: "",
    desc: "",
    qty: "1",
    unit: "ea",
    cost: "",
    eng: "",
    shop: "",
    hours: emptyLineHours(),
    editedHours: [],
    descTouched: false,
    descHeld: false,
    costTouched: false,
    priceList: null,
  };
}

function blankKeepingPart(part: string): MaterialDraft {
  return { ...emptyMaterialDraft(), part };
}

function applyTabItem(state: MaterialDraft, item: TabListPick, force: boolean): MaterialDraft {
  // A quiet list refresh must not switch the row the person already picked.
  if (!force && state.tabItemId != null && state.tabItemId !== item.id) return state;
  const same = state.tabItemId != null && state.tabItemId === item.id;
  const next: MaterialDraft = {
    ...state,
    picked: null,
    tabItemId: item.id,
    part: item.code,
    unit: item.uom || "ea",
  };
  // Same list row: a corrected description stays. A different row starts clean.
  const keepDesc = same && (state.descTouched || state.descHeld);
  if (!keepDesc && (force || !state.descTouched)) {
    next.desc = item.description || item.name;
    next.descHeld = false;
    if (force) next.descTouched = false;
  }
  const keepCost = same && state.costTouched;
  if (!keepCost && (force || !state.costTouched)) {
    next.cost = moneyInput(item.unitCost);
    if (force) next.costTouched = false;
  }
  return next;
}

function finishLine(event: { tabItem?: TabListPick | null }): MaterialDraft {
  const blank = emptyMaterialDraft();
  if (!event.tabItem) return blank;
  return applyTabItem(blank, event.tabItem, true);
}

export function reduceMaterialDraft(
  state: MaterialDraft,
  event: MaterialDraftEvent,
): MaterialDraft {
  switch (event.type) {
    case "listChange":
      return emptyMaterialDraft();
    case "sectionChange":
    case "added":
    case "cancelled":
      return finishLine(event);
    case "typePart":
      if (state.picked && state.picked.partNumber !== event.partNumber) {
        return blankKeepingPart(event.partNumber);
      }
      return { ...state, part: event.partNumber };
    case "pick":
      return {
        picked: {
          id: event.item.id,
          isAssembly: event.item.isAssembly,
          partNumber: event.item.partNumber,
        },
        tabItemId: null,
        part: event.item.partNumber,
        desc: event.item.priceFlag ? `${event.item.description} — ${event.item.priceFlag}` : event.item.description,
        qty: "1",
        unit: event.item.uom || event.item.unit || "ea",
        cost: moneyInput(event.item.estimateCost ?? event.item.unitCost),
        eng: event.item.engHours == null ? "" : displayHours(event.item.engHours),
        shop: event.item.shopHours == null ? "" : displayHours(event.item.shopHours),
        hours: lineHoursFromPick(event.item),
        editedHours: [],
        descTouched: false,
        descHeld: false,
        costTouched: false,
        priceList: event.item.priceList?.trim() || PART_PRICE_LIST,
      };
    case "editDesc":
      return { ...state, desc: event.desc, descTouched: true, descHeld: false };
    case "holdSavedDescription":
      if (state.descTouched) return state;
      if (state.desc === event.desc && state.descHeld) return state;
      return { ...state, desc: event.desc, descHeld: true };
    case "editQty":
      return { ...state, qty: event.qty };
    case "editUnit":
      return { ...state, unit: event.unit };
    case "editCost":
      return { ...state, cost: event.cost, costTouched: true };
    case "editEng":
      return { ...state, eng: event.eng, editedHours: markHourEdited(state.editedHours, "engHours") };
    case "editShop":
      return { ...state, shop: event.shop, editedHours: markHourEdited(state.editedHours, "shopHours") };
    case "applyTabItem":
      return applyTabItem(state, event.item, event.force);
    default:
      return state;
  }
}

/**
 * Fields the Add button sends. A mismatched pick cannot contribute description or cost.
 * `header` is the first line on the tab (the summary). It is not this line.
 * Filling an empty description from it saved a second row at qty 1, unit ea,
 * cost 0, and a blank part number — the same words as the priced line.
 */
function payloadHours(draft: MaterialDraft): LineHours & { editedHours: LineHourKey[] } {
  const hours = { ...draft.hours };
  if (draft.editedHours.includes("engHours")) hours.engHours = savedHours(Number(draft.eng) || 0);
  if (draft.editedHours.includes("shopHours")) hours.shopHours = savedHours(Number(draft.shop) || 0);
  return { ...hours, editedHours: [...draft.editedHours] };
}

/** What Add sends. The estimate editor and a shell use this same object. */
export function addLineData(input: {
  ref: string;
  section: string;
  estimateSectionId: number | null;
  payload: MaterialAddPayload;
}): {
  ref: string;
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  estimateSectionId: number | null;
  engHours: number;
  engOtHours: number;
  shopHours: number;
  suDbHours: number;
  suDbOtHours: number;
  sbHours: number;
  sbOtHours: number;
  shopWireHours: number;
  editedHours: LineHourKey[];
  priceList: string | null;
} {
  const payload = input.payload;
  return {
    ref: input.ref,
    section: input.section,
    partNumber: payload.partNumber,
    description: payload.description,
    qty: payload.qty,
    unit: payload.unit,
    unitCost: payload.unitCost,
    estimateSectionId: input.estimateSectionId,
    engHours: payload.engHours,
    engOtHours: payload.engOtHours,
    shopHours: payload.shopHours,
    suDbHours: payload.suDbHours,
    suDbOtHours: payload.suDbOtHours,
    sbHours: payload.sbHours,
    sbOtHours: payload.sbOtHours,
    shopWireHours: payload.shopWireHours,
    editedHours: payload.editedHours,
    priceList: input.section === "Material" ? payload.priceList : null,
  };
}

export function materialAddPayload(draft: MaterialDraft, header = ""): MaterialAddPayload {
  void header;
  const ready =
    draft.picked && draft.picked.partNumber !== draft.part
      ? reduceMaterialDraft(draft, { type: "typePart", partNumber: draft.part })
      : draft;
  return {
    partNumber: ready.part,
    description: ready.desc.trim(),
    qty: Number(ready.qty) || 0,
    unit: ready.unit || "ea",
    unitCost: Number(ready.cost) || 0,
    tabItemId: ready.picked ? null : ready.tabItemId,
    ...payloadHours(ready),
    priceList: ready.picked ? ready.priceList : null,
  };
}

/** Editor state for a saved row. Taken from that row alone. */
export function rowEditFromLine(row: {
  description: string;
  qty: number;
  unitCost: number;
}): RowEdit {
  return {
    description: row.description,
    qty: String(row.qty),
    unitCost: moneyInput(row.unitCost),
  };
}

/** updateLine body. The catalog pick is not an argument, so it cannot be saved onto this row. */
export function rowEditPayload(edit: RowEdit): RowEditPayload {
  return {
    description: edit.description,
    qty: Number(edit.qty) || 0,
    unitCost: Number(edit.unitCost) || 0,
  };
}

export const CATALOG_SEARCH_KEY = "parts-search";

export function catalogSearchQueryKey(needle: string, list: CatalogList) {
  return [CATALOG_SEARCH_KEY, needle, list] as const;
}

export type CatalogPickerState = {
  list: CatalogList;
  needle: string;
  open: boolean;
};

/**
 * Chip change. The other list opens empty and the list we left is dropped.
 * The chip that is already on, clicked while results are showing, closes them.
 * Closing does not change the needle, so the row behind the list stays as it is.
 */
export function switchCatalogList(
  state: CatalogPickerState,
  next: CatalogList,
): { state: CatalogPickerState; dropList: CatalogList | null } {
  if (state.list === next) {
    return { state: { ...state, open: !state.open }, dropList: null };
  }
  return {
    state: { list: next, needle: "", open: true },
    dropList: state.list,
  };
}

/** True when this event is outside the picker, so the results can close without a pick. */
export function pickerEventOutside(root: { contains(node: Node | null): boolean } | null, target: Node | null): boolean {
  if (!root || !target) return true;
  return !root.contains(target);
}

export function isCatalogSearchForList(queryKey: readonly unknown[], list: CatalogList): boolean {
  return queryKey[0] === CATALOG_SEARCH_KEY && queryKey[2] === list;
}

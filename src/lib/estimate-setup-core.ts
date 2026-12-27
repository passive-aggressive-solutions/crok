/**
 * Shop estimating defaults (markup, lists, terms, letterhead).
 * Pure rules: no database. The shop id is the same id estimates use.
 */

export const ESTIMATE_SETUP_READ_ONLY =
  "Only an owner or an estimate admin can change these shop defaults.";

export function canEditEstimateSetup(me: {
  isOwner: boolean;
  isDeveloper: boolean;
  role: string;
  access?: Record<string, string> | null;
}): boolean {
  if (me.isOwner || me.isDeveloper) return true;
  if (me.role === "owner" || me.role === "developer") return true;
  return (me.access?.estimate ?? "none") === "admin";
}

/** One person's saved rows, used to choose which copy becomes the shop copy. */
export type SetupCandidate = {
  userId: string;
  /** Shop id itself, or the owner role. */
  owner: boolean;
  /** When the rows were last saved. Null when that table never stored a time. */
  updatedAt: string | null;
  /** Highest row id in the set. 0 when the table has no id. */
  rowId: number;
  /** Highest employee id for this person in the shop. Tie-break only. */
  employeeId: number;
};

/**
 * Prefer the owner. Otherwise the most recently updated set.
 * A missing time sorts last. Then the highest row id, then the later employee.
 */
export function pickSetupSource<T extends SetupCandidate>(rows: T[]): T | null {
  if (!rows.length) return null;
  return [...rows].sort((a, b) => {
    if (a.owner !== b.owner) return a.owner ? -1 : 1;
    const at = a.updatedAt ?? "";
    const bt = b.updatedAt ?? "";
    if (at !== bt) {
      if (!at) return 1;
      if (!bt) return -1;
      return at < bt ? 1 : -1;
    }
    if (a.rowId !== b.rowId) return b.rowId - a.rowId;
    if (a.employeeId !== b.employeeId) return b.employeeId - a.employeeId;
    if (a.userId === b.userId) return 0;
    return a.userId < b.userId ? 1 : -1;
  })[0];
}

/** Print fields an estimate stores for itself. Open and print read these, not the shop row. */
export type StoredEstimatePrint = {
  printShowParts: boolean;
  printShowNotes: boolean;
  printShowSigs: boolean;
  printValidDays: number;
  termsId: number | null;
  printLogoId: number | null;
};

/** Shop Settings copied onto a new estimate, or onto one estimate when someone asks. */
export type ShopEstimateDefaults = StoredEstimatePrint & {
  overheadPct: number;
  profitPct: number;
  taxPct: number;
  taxExempt: boolean;
  businessPct: number;
  businessTabs: string[];
  overheadMode?: "rate" | "fixed";
  overheadAmount?: number;
  profitMode?: "rate" | "fixed";
  profitAmount?: number;
  businessMode?: "rate" | "fixed";
  businessAmount?: number;
  taxMaterial?: boolean;
  taxLabor?: boolean;
  laborBasis?: "percent" | "hours";
  laborProfitPct?: number | null;
  materialProfitPct?: number | null;
  /** Shop miscellaneous allowance copied onto a new estimate. 0 adds nothing. */
  miscPct?: number;
};

/**
 * What an existing estimate shows on screen and on the printout.
 * Shop Settings are not consulted. A later save of Settings cannot change this.
 */
export function shownEstimatePrint(stored: StoredEstimatePrint): StoredEstimatePrint {
  return {
    printShowParts: stored.printShowParts,
    printShowNotes: stored.printShowNotes,
    printShowSigs: stored.printShowSigs,
    printValidDays: stored.printValidDays,
    termsId: stored.termsId,
    printLogoId: stored.printLogoId,
  };
}

/**
 * Terms printed on an existing estimate.
 * An empty choice stays empty. The shop's default terms are not used.
 */
export function termsShownOnEstimate<T extends { id: number }>(
  termsId: number | null | undefined,
  loaded: T | null,
): T | null {
  if (termsId == null || !loaded || loaded.id !== termsId) return null;
  return loaded;
}

/**
 * Letterhead printed on an existing estimate.
 * An empty choice stays empty. The shop's default logo is not used.
 */
export function logoShownOnEstimate<T extends { id: number }>(
  printLogoId: number | null | undefined,
  logos: readonly T[],
): T | null {
  if (printLogoId == null) return null;
  return logos.find((logo) => logo.id === printLogoId) ?? null;
}

/** Defaults copied onto a new estimate. An open estimate keeps the terms, days, and logo already stored on it. */
export function copyShopEstimateDefaults(prefs: ShopEstimateDefaults): ShopEstimateDefaults {
  const days = Math.round(Number(prefs.printValidDays));
  return {
    overheadPct: prefs.overheadPct,
    profitPct: prefs.profitPct,
    taxPct: prefs.taxPct,
    taxExempt: prefs.taxExempt,
    businessPct: prefs.businessPct || 0,
    businessTabs: [...prefs.businessTabs],
    overheadMode: prefs.overheadMode === "fixed" ? "fixed" : "rate",
    overheadAmount: prefs.overheadAmount || 0,
    profitMode: prefs.profitMode === "fixed" ? "fixed" : "rate",
    profitAmount: prefs.profitAmount || 0,
    businessMode: prefs.businessMode === "fixed" ? "fixed" : "rate",
    businessAmount: prefs.businessAmount || 0,
    taxMaterial: prefs.taxMaterial !== false,
    taxLabor: prefs.taxLabor === true,
    laborBasis: prefs.laborBasis === "hours" ? "hours" : "percent",
    laborProfitPct: prefs.laborProfitPct ?? null,
    materialProfitPct: prefs.materialProfitPct ?? null,
    miscPct: Number(prefs.miscPct) || 0,
    printShowParts: prefs.printShowParts,
    printShowNotes: prefs.printShowNotes,
    printShowSigs: prefs.printShowSigs,
    printValidDays: Math.max(1, Number.isFinite(days) && days > 0 ? days : 30),
    termsId: prefs.termsId,
    printLogoId: prefs.printLogoId,
  };
}

export function printSettingsNote(
  openEstimate: { number: string; name?: string } | null,
  canEdit: boolean,
): string {
  if (!canEdit) return ESTIMATE_SETUP_READ_ONLY;
  void openEstimate;
  return "Saving updates the shop defaults. Draft estimates pick up overhead, profit, tax, and MISC. A submitted estimate, an accepted estimate, a job, and letterhead already on an estimate stay as they are.";
}

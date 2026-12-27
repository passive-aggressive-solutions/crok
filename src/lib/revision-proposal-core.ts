/**
 * A published revision is a snapshot taken at publish time. The print preview
 * of that revision is built only from the snapshot. It is never written back.
 * Hours and the eight hour rates travel with the snapshot. An older snapshot
 * that does not have them still parses, and the print does not borrow the
 * live lines' hours or the live Lists rates.
 */
import { emptyCostBlocks, pricedCostBlocksFromUnknown, type PricedCostBlocks } from "./cost-blocks-core.ts";
import type { EstimateSection } from "./estimate-sections-core.ts";
import { fullHourAdjustments, fullHourRates } from "./hour-labor-core.ts";
import { LINE_HOUR_COLUMNS, type LineHourKey } from "./line-hours-core.ts";
import {
  ZERO_MANAGEMENT_RATES,
  managementMethodOf,
  type ManagementMethod,
  type ManagementRates,
} from "./management-core.ts";
import type { HourAdjustments, HourRates } from "./parts-labor.ts";
import { computeTotals } from "./totals.ts";
import type { Job, LineItem } from "./types.ts";

export type RevisionSnapshotItem = {
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  partListId: number | null;
  estimateSectionId: number | null;
  estimateSectionName: string | null;
  /** Present when this revision was published with line hours. Absent on an older snapshot. */
  engHours?: number;
  engOtHours?: number;
  shopHours?: number;
  suDbHours?: number;
  suDbOtHours?: number;
  sbHours?: number;
  sbOtHours?: number;
  shopWireHours?: number;
  /** Present when this revision stored the miscellaneous allowance flag. Absent stays off. */
  miscApplies?: boolean;
  /** Per-unit MISC base when it is not the line price. Absent uses the line price. */
  miscBase?: number | null;
  /** Line note printed with the line. Absent on a snapshot taken before notes were stored. */
  notes?: string;
};

export type RevisionSnapshotSection = {
  id: number;
  name: string;
  description: string;
  sortOrder: number;
  /** Section hours at publish. Absent on an older snapshot, which prices management at $0. */
  inhouseHours?: number;
  fieldHours?: number;
  /** Present when this snapshot stored the section multiplier. Older snapshots leave it off. */
  businessStored?: boolean;
  businessPct?: number;
  businessMaterial?: boolean;
  businessLabor?: boolean;
  businessRest?: boolean;
  /** Itemized lead notes. Absent or false keeps the schedule unchanged. */
  proposalNotes?: boolean;
  /** Section image pages. Absent or false keeps the schedule unchanged. */
  printImages?: boolean;
};

/**
 * One section image frozen at publish. The bytes stay in shop_images.
 * The print builds the page URL from imageId. A later attach is not used.
 */
export type RevisionSnapshotImage = {
  sectionId: number;
  id: number;
  imageId: number;
  width: number;
  height: number;
  sortOrder: number;
};

export type SnapshotManagementLeg = {
  method: ManagementMethod;
  pct: number;
  rate: number;
};

export type SnapshotManagement = {
  inhouse: SnapshotManagementLeg;
  field: SnapshotManagementLeg;
};

export type RevisionSnapshot = {
  items: RevisionSnapshotItem[];
  overheadPct: number;
  profitPct: number;
  taxPct: number;
  taxExempt: boolean;
  businessPct: number;
  businessTabs: string[];
  printShowParts: boolean;
  printShowNotes: boolean;
  printShowSigs: boolean;
  printValidDays: number;
  termsId: number | null;
  /** Estimate sections at publish. Absent on a snapshot taken before the blurb was stored. */
  sections: RevisionSnapshotSection[];
  /**
   * Section images at publish. Absent on a snapshot taken before the list
   * was stored. An empty list means this revision had none. The print uses
   * this list and does not borrow an image attached later.
   */
  sectionImages?: RevisionSnapshotImage[];
  /**
   * Eight hour rates at publish. Absent on a snapshot taken before rates were stored.
   * The print uses these and never the live Lists links.
   */
  hourRates?: HourRates;
  /** Hour-type adjustments at publish. Absent on an older snapshot. */
  hourAdjustments?: HourAdjustments;
  /** Profit basis at publish. Absent on an older snapshot, which keeps the job's basis. */
  laborBasis?: "percent" | "hours";
  /**
   * Labor and material margins at publish. Absent on an older snapshot, which
   * keeps the margins already on the job. A new snapshot uses these and not a
   * later edit.
   */
  profitMargins?: { labor: number | null; material: number | null };
  /**
   * Miscellaneous allowance at publish. Absent on an older snapshot, which
   * prices the allowance at $0 and does not borrow a later rate.
   */
  miscPct?: number;
  /**
   * Inhouse and Field management at publish. Absent on an older snapshot.
   * The print then prices management at $0 and does not borrow live settings.
   */
  management?: SnapshotManagement;
  /**
   * Project costs and Field costs at publish. Absent on an older snapshot.
   * The print then prices those blocks at $0 and does not borrow the live rows.
   */
  costBlocks?: PricedCostBlocks;
  /** Present when this snapshot stored the section multiplier switch. */
  businessFromSections?: boolean;
  businessMode?: "rate" | "fixed";
  businessAmount?: number;
};

export type RevisionPrintSearch = { rev?: number };

const MAX_REV = 100000;

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** Shown when Accept, the publish that Accept writes, or opening a job has nothing to price. */
export const NO_PRICED_LINES =
  "This revision has no priced lines. Add material or labor before opening a job.";

/** A line that adds cost or hours. An empty section and a $0 line with no hours do not. */
export function isPricedSnapshotItem(item: Partial<RevisionSnapshotItem> | null | undefined): boolean {
  if (!item) return false;
  const qty = num(item.qty);
  const cost = num(item.unitCost);
  if (qty !== 0 && cost !== 0) return true;
  for (const column of LINE_HOUR_COLUMNS) {
    if (num(item[column.key]) !== 0) return true;
  }
  return false;
}

export function pricedSnapshotCount(items: readonly (Partial<RevisionSnapshotItem> | null | undefined)[] | null | undefined): number {
  if (!items) return 0;
  let n = 0;
  for (const item of items) if (isPricedSnapshotItem(item)) n += 1;
  return n;
}

/** True when the stored snapshot parsed and its item list has nothing priced. */
export function snapshotHadNoPricedLines(raw: unknown): boolean {
  const snap = parseRevisionSnapshot(raw);
  if (!snap) return false;
  return pricedSnapshotCount(snap.items) === 0;
}

function tabsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((tab) => String(tab));
}

function termsIdOf(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function optionalId(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Search on /print/$ref. A revision number opens that snapshot. A print flag does not. */
export function revisionPrintSearch(raw: Record<string, unknown>): RevisionPrintSearch {
  const rev = Number(raw.rev);
  if (!Number.isInteger(rev) || rev < 1 || rev > MAX_REV) return {};
  return { rev };
}

/** Where a revision row opens its saved snapshot in the existing proposal layout. */
export function revisionPrintTarget(ref: string, rev: number): {
  to: "/print/$ref";
  params: { ref: string };
  search: RevisionPrintSearch;
} {
  return {
    to: "/print/$ref",
    params: { ref },
    search: { rev },
  };
}

/**
 * Record whose published revisions this page should list and print.
 * An estimate, draft or held, keeps its own revisions.
 * A job copied from an estimate keeps those revisions on the estimate.
 * The estimate number is the ref readRevisionProposal already opens.
 */
export function revisionHistoryRef(record: {
  number: string;
  status?: string | null;
  estimateNumber?: string | null;
}): string {
  const estimate = String(record.estimateNumber ?? "").trim();
  const ownEstimate = (record.status ?? "estimate") === "estimate";
  if (!ownEstimate && estimate && estimate !== record.number) return estimate;
  return record.number;
}

/** Stored snapshot text. Null when it is not a revision snapshot, so the caller does not print the live estimate. */
export function parseRevisionSnapshot(raw: unknown): RevisionSnapshot | null {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return null;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const body = parsed as Record<string, unknown>;
  if (!Array.isArray(body.items)) return null;
  const days = Math.floor(num(body.printValidDays));
  return {
    items: body.items.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      const name = typeof row.estimateSectionName === "string" ? row.estimateSectionName : null;
      return [{
        section: String(row.section ?? ""),
        partNumber: String(row.partNumber ?? ""),
        description: String(row.description ?? ""),
        qty: num(row.qty),
        unit: String(row.unit ?? "ea") || "ea",
        unitCost: num(row.unitCost),
        partListId: optionalId(row.partListId),
        estimateSectionId: optionalId(row.estimateSectionId),
        estimateSectionName: name,
        ...storedHours(row),
        ...(row.miscApplies === true ? { miscApplies: true } : {}),
        ...(typeof row.miscBase === "number" && Number.isFinite(row.miscBase) ? { miscBase: row.miscBase } : {}),
        ...(typeof row.notes === "string" && row.notes.trim() ? { notes: row.notes } : {}),
      }];
    }),
    overheadPct: num(body.overheadPct),
    profitPct: num(body.profitPct),
    taxPct: num(body.taxPct),
    taxExempt: Boolean(body.taxExempt),
    businessPct: num(body.businessPct),
    businessTabs: tabsOf(body.businessTabs),
    printShowParts: body.printShowParts !== false,
    printShowNotes: body.printShowNotes !== false,
    printShowSigs: body.printShowSigs !== false,
    printValidDays: Math.max(1, days || 30),
    termsId: termsIdOf(body.termsId),
    sections: sectionsOf(body.sections),
    ...storedSectionImages(body),
    ...storedHourPricing(body),
    ...storedManagement(body),
    ...storedCostBlocks(body),
  };
}

function storedCostBlocks(body: Record<string, unknown>): Pick<RevisionSnapshot, "costBlocks"> {
  const blocks = pricedCostBlocksFromUnknown(body.costBlocks);
  return blocks ? { costBlocks: blocks } : {};
}

function storedHours(row: Record<string, unknown>): Partial<Record<LineHourKey, number>> {
  const out: Partial<Record<LineHourKey, number>> = {};
  for (const column of LINE_HOUR_COLUMNS) {
    if (!Object.prototype.hasOwnProperty.call(row, column.key)) continue;
    out[column.key] = num(row[column.key]);
  }
  return out;
}

function storedHourPricing(
  body: Record<string, unknown>,
): Pick<RevisionSnapshot, "hourRates" | "hourAdjustments" | "laborBasis" | "profitMargins" | "miscPct"> {
  const out: Pick<RevisionSnapshot, "hourRates" | "hourAdjustments" | "laborBasis" | "profitMargins" | "miscPct"> = {};
  if (body.hourRates && typeof body.hourRates === "object" && !Array.isArray(body.hourRates)) {
    out.hourRates = fullHourRates(body.hourRates as HourRates);
  }
  if (body.hourAdjustments && typeof body.hourAdjustments === "object" && !Array.isArray(body.hourAdjustments)) {
    out.hourAdjustments = fullHourAdjustments(body.hourAdjustments as HourAdjustments);
  }
  if (body.laborBasis === "hours" || body.laborBasis === "percent") out.laborBasis = body.laborBasis;
  if (Object.prototype.hasOwnProperty.call(body, "miscPct")) out.miscPct = num(body.miscPct);
  if (body.profitMargins && typeof body.profitMargins === "object" && !Array.isArray(body.profitMargins)) {
    const row = body.profitMargins as Record<string, unknown>;
    out.profitMargins = {
      labor: row.labor == null ? null : num(row.labor),
      material: row.material == null ? null : num(row.material),
    };
  }
  return out;
}

function storedLeg(raw: unknown): SnapshotManagementLeg {
  const row = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const pct = num(row.pct);
  const rate = num(row.rate);
  return {
    method: managementMethodOf(row.method),
    pct: pct > 0 ? pct : 0,
    rate: rate > 0 ? rate : 0,
  };
}

function storedManagement(
  body: Record<string, unknown>,
): Pick<RevisionSnapshot, "management" | "businessFromSections" | "businessMode" | "businessAmount"> {
  const out: Pick<RevisionSnapshot, "management" | "businessFromSections" | "businessMode" | "businessAmount"> = {};
  if (body.management && typeof body.management === "object" && !Array.isArray(body.management)) {
    const row = body.management as Record<string, unknown>;
    out.management = { inhouse: storedLeg(row.inhouse), field: storedLeg(row.field) };
  }
  if (typeof body.businessFromSections === "boolean") out.businessFromSections = body.businessFromSections;
  if (body.businessMode === "fixed" || body.businessMode === "rate") out.businessMode = body.businessMode;
  if (Object.prototype.hasOwnProperty.call(body, "businessAmount")) out.businessAmount = num(body.businessAmount);
  return out;
}

function imageOf(raw: unknown): RevisionSnapshotImage | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const sectionId = optionalId(row.sectionId);
  const id = optionalId(row.id);
  const imageId = optionalId(row.imageId);
  if (sectionId == null || id == null || imageId == null) return null;
  return {
    sectionId,
    id,
    imageId,
    width: Math.max(0, num(row.width)),
    height: Math.max(0, num(row.height)),
    sortOrder: num(row.sortOrder),
  };
}

function storedSectionImages(body: Record<string, unknown>): Pick<RevisionSnapshot, "sectionImages"> {
  if (!Object.prototype.hasOwnProperty.call(body, "sectionImages")) return {};
  const raw = body.sectionImages;
  if (!Array.isArray(raw)) return { sectionImages: [] };
  return { sectionImages: raw.flatMap((item) => {
    const image = imageOf(item);
    return image ? [image] : [];
  }) };
}

function storedSnapshotImages(
  rows: readonly RevisionSnapshotImage[] | undefined,
): Pick<RevisionSnapshot, "sectionImages"> {
  if (!rows) return {};
  return { sectionImages: rows.flatMap((row) => {
    const image = imageOf(row);
    return image ? [image] : [];
  }) };
}

function sectionsOf(raw: unknown): RevisionSnapshotSection[] {
  if (!Array.isArray(raw)) return [];
  const out: RevisionSnapshotSection[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const name = typeof row.name === "string" ? row.name.trim() : "";
    const id = optionalId(row.id);
    if (!name || id == null) continue;
    const stored: RevisionSnapshotSection = {
      id,
      name,
      description: typeof row.description === "string" ? row.description : "",
      sortOrder: num(row.sortOrder),
    };
    if (Object.prototype.hasOwnProperty.call(row, "inhouseHours")) stored.inhouseHours = num(row.inhouseHours);
    if (Object.prototype.hasOwnProperty.call(row, "fieldHours")) stored.fieldHours = num(row.fieldHours);
    if (row.businessStored === true) {
      stored.businessStored = true;
      stored.businessPct = num(row.businessPct);
      stored.businessMaterial = row.businessMaterial === true;
      stored.businessLabor = row.businessLabor === true;
      stored.businessRest = row.businessRest === true;
    }
    if (row.proposalNotes === true) stored.proposalNotes = true;
    if (row.printImages === true) stored.printImages = true;
    out.push(stored);
  }
  return out;
}

/** Fields Publish reads when it stores a revision. */
export type RevisionSnapshotSource = Pick<
  Job,
  | "items"
  | "sections"
  | "overheadPct"
  | "profitPct"
  | "taxPct"
  | "taxExempt"
  | "businessPct"
  | "businessTabs"
  | "printShowParts"
  | "printShowNotes"
  | "printShowSigs"
  | "printValidDays"
  | "termsId"
  | "hourRates"
  | "hourAdjustments"
  | "laborBasis"
  | "laborProfitPct"
  | "materialProfitPct"
  | "miscPct"
  | "inhouseMethod"
  | "inhousePct"
  | "fieldMethod"
  | "fieldPct"
  | "managementRates"
  | "businessFromSections"
  | "businessMode"
  | "businessAmount"
  | "costBlocks"
> & {
  /** Pass an array, including an empty one, so the snapshot stores the list. */
  sectionImages?: readonly RevisionSnapshotImage[];
};

/**
 * The snapshot written at publish. Section names and blurbs travel with it
 * so a later print does not fall back to the Labor and Material cost tabs.
 */
export function revisionSnapshotOf(job: RevisionSnapshotSource): RevisionSnapshot {
  return {
    items: job.items.map((item) => ({
      section: item.section,
      partNumber: item.partNumber,
      description: item.description,
      qty: item.qty,
      unit: item.unit,
      unitCost: item.unitCost,
      partListId: item.partListId ?? null,
      estimateSectionId: item.estimateSectionId ?? null,
      estimateSectionName: item.estimateSectionName ?? null,
      engHours: num(item.engHours),
      engOtHours: num(item.engOtHours),
      shopHours: num(item.shopHours),
      suDbHours: num(item.suDbHours),
      suDbOtHours: num(item.suDbOtHours),
      sbHours: num(item.sbHours),
      sbOtHours: num(item.sbOtHours),
      shopWireHours: num(item.shopWireHours),
      miscApplies: item.miscApplies === true,
      ...(item.miscBase != null && Number.isFinite(Number(item.miscBase)) ? { miscBase: Number(item.miscBase) } : {}),
      ...(item.notes?.trim() ? { notes: item.notes.trim() } : {}),
    })),
    sections: (job.sections ?? []).flatMap((section) => {
      const name = section.name.trim();
      if (!name || !(section.id > 0)) return [];
      return [{
        id: section.id,
        name,
        description: (section.description || "").trim(),
        sortOrder: section.sortOrder,
        inhouseHours: num(section.inhouseHours),
        fieldHours: num(section.fieldHours),
        businessStored: true,
        businessPct: Number(section.businessPct) || 0,
        businessMaterial: section.businessMaterial === true,
        businessLabor: section.businessLabor === true,
        businessRest: section.businessRest === true,
        ...(section.proposalNotes === true ? { proposalNotes: true } : {}),
        ...(section.printImages === true ? { printImages: true } : {}),
      }];
    }),
    overheadPct: job.overheadPct,
    profitPct: job.profitPct,
    taxPct: job.taxPct,
    taxExempt: job.taxExempt,
    businessPct: job.businessPct,
    businessTabs: [...job.businessTabs],
    printShowParts: job.printShowParts,
    printShowNotes: job.printShowNotes,
    printShowSigs: job.printShowSigs,
    printValidDays: job.printValidDays,
    termsId: job.termsId,
    hourRates: fullHourRates(job.hourRates),
    hourAdjustments: fullHourAdjustments(job.hourAdjustments),
    laborBasis: job.laborBasis === "hours" ? "hours" : "percent",
    profitMargins: {
      labor: job.laborProfitPct ?? null,
      material: job.materialProfitPct ?? null,
    },
    miscPct: Number(job.miscPct) || 0,
    management: {
      inhouse: {
        method: managementMethodOf(job.inhouseMethod),
        pct: Number(job.inhousePct) > 0 ? Number(job.inhousePct) : 0,
        rate: Number(job.managementRates?.inhouse) > 0 ? Number(job.managementRates?.inhouse) : 0,
      },
      field: {
        method: managementMethodOf(job.fieldMethod),
        pct: Number(job.fieldPct) > 0 ? Number(job.fieldPct) : 0,
        rate: Number(job.managementRates?.field) > 0 ? Number(job.managementRates?.field) : 0,
      },
    },
    businessFromSections: job.businessFromSections === true,
    businessMode: job.businessMode === "fixed" ? "fixed" : "rate",
    businessAmount: Number(job.businessAmount) || 0,
    ...(job.costBlocks ? { costBlocks: job.costBlocks } : {}),
    ...storedSnapshotImages(job.sectionImages),
  };
}

/**
 * Images a published or accepted print uses.
 * A snapshot that stored the list uses that list, including when it is empty.
 * An older snapshot stored the print switch and not the list. The images
 * still linked on that estimate are used for sections whose switch was on.
 */
export function sectionImagesForPrint(
  snap: RevisionSnapshot,
  linked: readonly RevisionSnapshotImage[] = [],
): RevisionSnapshotImage[] {
  const rows = snap.sectionImages ?? linked.filter((image) => {
    const section = snap.sections.find((row) => row.id === image.sectionId);
    return section?.printImages === true;
  });
  return rows
    .filter((image) => image.sectionId > 0 && image.id > 0 && image.imageId > 0)
    .slice()
    .sort((a, b) => a.sectionId - b.sectionId || a.sortOrder - b.sortOrder || a.id - b.id);
}

/**
 * Sections for a published print. The snapshot's own sections win.
 * When an older snapshot stored the name on each line and not on a section
 * list, the names on the lines are the groups. A snapshot with neither
 * does not invent Labor or Material groups.
 */
export function sectionsForSnapshotPrint(snap: RevisionSnapshot): EstimateSection[] {
  if (snap.sections.length) {
    return snap.sections.map((section) => ({
      id: section.id,
      projectId: 0,
      name: section.name,
      sortOrder: section.sortOrder,
      isDefault: false,
      description: section.description.trim(),
      proposalNotes: section.proposalNotes === true,
      printImages: section.printImages === true,
      inhouseHours: snap.management ? num(section.inhouseHours) : 0,
      fieldHours: snap.management ? num(section.fieldHours) : 0,
      ...(section.businessStored
        ? {
            businessPct: num(section.businessPct),
            businessMaterial: section.businessMaterial === true,
            businessLabor: section.businessLabor === true,
            businessRest: section.businessRest === true,
          }
        : {}),
    }));
  }
  const out: EstimateSection[] = [];
  const seen = new Set<string>();
  for (const item of snap.items) {
    const name = (item.estimateSectionName || "").trim();
    if (!name) continue;
    const id = item.estimateSectionId;
    const key = id != null ? `id:${id}` : `name:${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: id ?? -(out.length + 1),
      projectId: 0,
      name,
      sortOrder: out.length,
      isDefault: false,
      description: "",
    });
  }
  return out;
}

/**
 * Proposal for one published revision. Lines, markups, tax, print flags, and
 * terms come from the snapshot. Name, client, and scope stay on the job
 * because the snapshot does not store them. The result is a new object.
 */
export function proposalFromSnapshot(job: Job, snap: RevisionSnapshot): Job {
  const items: LineItem[] = snap.items.map((item, i) => ({
    id: i + 1,
    projectId: job.id,
    section: item.section || "Material",
    partNumber: item.partNumber,
    description: item.description,
    qty: item.qty,
    unit: item.unit || "ea",
    unitCost: item.unitCost,
    sortOrder: i,
    partListId: item.partListId,
    notes: item.notes ?? "",
    estimateSectionId: item.estimateSectionId,
    estimateSectionName: item.estimateSectionName,
    // Hours that were not stored stay zero. The live estimate's hours are not copied on.
    engHours: item.engHours ?? 0,
    engOtHours: item.engOtHours ?? 0,
    shopHours: item.shopHours ?? 0,
    suDbHours: item.suDbHours ?? 0,
    suDbOtHours: item.suDbOtHours ?? 0,
    sbHours: item.sbHours ?? 0,
    sbOtHours: item.sbOtHours ?? 0,
    shopWireHours: item.shopWireHours ?? 0,
    miscApplies: item.miscApplies === true,
    miscBase: item.miscBase != null && Number.isFinite(Number(item.miscBase)) ? Number(item.miscBase) : null,
  }));
  const freezeSections = Boolean(snap.management) || snap.sections.some((section) => section.businessStored);
  const snapSections = sectionsForSnapshotPrint(snap);
  const totalsSections = freezeSections
    ? snapSections
    : (job.sections ?? []).map((section) => ({ ...section, inhouseHours: 0, fieldHours: 0 }));
  const managementRates: ManagementRates = snap.management
    ? { inhouse: snap.management.inhouse.rate, field: snap.management.field.rate }
    : { ...ZERO_MANAGEMENT_RATES };
  const next: Job = {
    ...job,
    // An older snapshot has no rates. Zero them so the print cannot pick up the live links.
    hourRates: snap.hourRates ? fullHourRates(snap.hourRates) : fullHourRates(null),
    hourAdjustments: snap.hourAdjustments ? fullHourAdjustments(snap.hourAdjustments) : job.hourAdjustments,
    laborBasis: snap.laborBasis === "hours" || snap.laborBasis === "percent" ? snap.laborBasis : job.laborBasis,
    laborProfitPct: snap.profitMargins ? snap.profitMargins.labor : job.laborProfitPct,
    materialProfitPct: snap.profitMargins ? snap.profitMargins.material : job.materialProfitPct,
    miscPct: snap.miscPct ?? 0,
    // An older snapshot has no management. Price it at $0. Do not borrow live hours, rates, or percentages.
    inhouseMethod: snap.management ? snap.management.inhouse.method : "hour",
    inhousePct: snap.management ? snap.management.inhouse.pct : 0,
    fieldMethod: snap.management ? snap.management.field.method : "hour",
    fieldPct: snap.management ? snap.management.field.pct : 0,
    managementRates,
    costBlocks: snap.costBlocks ?? emptyCostBlocks(),
    costRateChoices: [],
    businessFromSections: snap.businessFromSections !== undefined ? snap.businessFromSections : job.businessFromSections,
    businessMode: snap.businessMode ?? job.businessMode,
    businessAmount: snap.businessAmount !== undefined ? snap.businessAmount : job.businessAmount,
    overheadPct: snap.overheadPct,
    profitPct: snap.profitPct,
    taxPct: snap.taxPct,
    taxExempt: snap.taxExempt,
    businessPct: snap.businessPct,
    businessTabs: [...snap.businessTabs],
    printShowParts: snap.printShowParts,
    printShowNotes: snap.printShowNotes,
    printShowSigs: snap.printShowSigs,
    printValidDays: snap.printValidDays,
    termsId: snap.termsId,
    items,
    changes: [],
    schedule: [],
    attachments: [],
    partLists: [],
    sections: totalsSections,
    totals: job.totals,
  };
  const totals = computeTotals(next, items, []);
  const printed = snapSections;
  return {
    ...next,
    totals,
    sections: printed.length ? printed : next.sections,
  };
}

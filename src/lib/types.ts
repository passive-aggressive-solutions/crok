import type { CostRateChoice, PricedCostBlocks } from "./cost-blocks-core";
import type { EstimateSection } from "./estimate-sections-core";
import type { ChangeStatus, JobStatus } from "./sections";

export type CatalogPart = {
  id: number;
  partNumber: string;
  description: string;
  partType: string;
  manufacturer: string;
  mfgPart: string;
  vendor: string;
  uom: string;
  unitCost: number;
  listPrice: number;
  /** Install hours per unit (parts.labor_hours). Shop Hours on the template feed this for an assembly on import. */
  laborHours?: number;
  /** Engineering hours per unit (part_hours for code eng, or the named list). Shown even when zero. */
  engHours?: number;
  engOtHours?: number;
  /**
   * Shop hours for a new line. part_hours shop when that row exists, otherwise
   * laborHours. A named list with row hours uses that list instead.
   */
  shopHours?: number;
  suDbHours?: number;
  suDbOtHours?: number;
  sbHours?: number;
  sbOtHours?: number;
  shopWireHours?: number;
  notes: string;
  active: boolean;
  isAssembly: boolean;
  /** Vendor and catalog parts start on. An in-house assembly starts off. */
  miscApplies?: boolean;
  isLocked: boolean;
  catalogs: string[];
  section: string;
  unit: string;
  /** One-level qty × cost. A kit's estimate price is estimateCost, which nests. */
  memberCost?: number;
  /** Nested sub-parts total. Not written onto the catalog price. */
  rollupCost?: number;
  /** Sub-parts total an estimate copies for a new line. Absent when the item has no sub-parts. */
  estimateCost?: number;
  estimateList?: number;
  /** Unpriced sub-parts or a loop. Shown on a new line. Empty when the rollup is complete. */
  priceFlag?: string;
  memberCount?: number;
  /** Qty × sub-part install hours. Not the price or the engineering hours. */
  memberHours?: number;
  /** Picker source. "Part price" is the stored part price. A catalog name is that list's price. */
  priceList?: string;
  /** True when this row is a read-only share from another company. */
  shared?: boolean;
  sourceShopId?: string;
  sourceShopName?: string;
};

export type AssemblyBlockRef = {
  id: number;
  name: string;
  mode: "shop" | "zero" | "rate";
  locked: boolean;
  manual: boolean;
};

export type AssemblyBlockTypeRef = {
  name: string;
  mode: "shop" | "zero";
};

export type AssemblyMember = {
  id: number;
  assemblyId: number;
  componentId: number;
  qty: number;
  partNumber: string;
  description: string;
  uom: string;
  unitCost: number;
  partType: string;
  customerSupplied?: boolean;
  miscApplies?: boolean;
  blockId?: number | null;
  blockName?: string;
  blockMode?: "shop" | "zero" | "rate" | null;
  blockLocked?: boolean;
  manual?: boolean;
  sortOrder?: number;
};

export type AssemblyDetail = CatalogPart & {
  components: AssemblyMember[];
  rollCost: number;
  componentCount: number;
  preview?: string[];
  blocks: AssemblyBlockRef[];
  blockTypes: AssemblyBlockTypeRef[];
};

export type TabItem = {
  id: number;
  section: string;
  code: string;
  name: string;
  description: string;
  uom: string;
  unitCost: number;
  sortOrder: number;
  active: boolean;
  locked?: boolean;
};

export type LineItem = {
  id: number;
  projectId: number;
  section: string;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
  unitCost: number;
  /** Engineering hours per unit on this estimate line. Not printed. */
  engHours?: number;
  engOtHours?: number;
  /** Shop hours per unit on this estimate line. Not printed. */
  shopHours?: number;
  suDbHours?: number;
  suDbOtHours?: number;
  sbHours?: number;
  sbOtHours?: number;
  shopWireHours?: number;
  sortOrder: number;
  /** Set when the line belongs to a named part list. */
  partListId?: number | null;
  notes?: string;
  /** Purchasing marked it bought: locked against edit and delete. */
  purchased?: boolean;
  /** Price list the material line was taken from. Null when the line predates that record. */
  priceList?: string | null;
  /** Miscellaneous allowance on this line. Absent or false adds nothing. */
  miscApplies?: boolean;
  /**
   * Per-unit dollars the allowance uses instead of the line price.
   * An assembly with no blocks stores the misc-applies share of the unit price.
   * An assembly with blocks stores the shop-mode children's cost, before the shop rate.
   * Null uses the line price.
   */
  miscBase?: number | null;
  /** True when blocks decided the base. The shop rate is still applied in the total. */
  miscResolved?: boolean;
  /** Named estimate section. Absent on rows saved before sections existed. */
  estimateSectionId?: number | null;
  estimateSectionName?: string | null;
  purchasedAt?: string | null;
  purchasedBy?: string | null;
};

export type PartList = {
  id: number;
  projectId: number;
  /** 1-10 letters/digits, stored uppercase. */
  name: string;
  sortOrder: number;
  createdBy: string;
  createdAt: string;
};

export type PartListEvent = {
  id: number;
  partListId: number | null;
  lineId: number | null;
  action: string;
  detail: string;
  byUser: string;
  at: string;
};

export type ChangeOrder = {
  id: number;
  projectId: number;
  number: string;
  title: string;
  amount: number;
  status: ChangeStatus;
  notes: string;
  createdAt: string;
  /** Hidden test-data flag (shown as a small TEST badge). */
  isTest: boolean;
};

export type ScheduleRow = {
  id: number;
  projectId: number;
  name: string;
  startOn: string | null;
  finishOn: string | null;
  pct: number;
  notes: string;
  /** Estimate section this task belongs to. Null is a general row. */
  estimateSectionId: number | null;
};

export type JobTotals = {
  direct: number;
  business: number;
  overhead: number;
  profit: number;
  tax: number;
  baseline: number;
  changes: number;
  revised: number;
  byGroup: Record<string, number>;
  /** Subtotal plus EN, SH, and SU/DB hours at the shop rates. Shown beside the markup totals. */
  partsLabor: number;
  /** Inhouse management and Field management, before the multiplier and before tax. */
  management?: number;
  /** Miscellaneous allowance on material cost. Added once, after profit, in every profit mode. */
  misc?: number;
  /** Project costs included in the total. 0 when Use is off. */
  projectCosts?: number;
  /** Field costs included in the total. 0 when Use is off. */
  fieldCosts?: number;
  projectCostsUsed?: boolean;
  fieldCostsUsed?: boolean;
  /** True when those dollars are inside section totals instead of their own line. */
  projectCostsSpread?: boolean;
  fieldCostsSpread?: boolean;
  /** Spread dollars by estimate section. The shares add back to the spread blocks. */
  costSpreadBySection?: { id: number; amount: number }[];
};

export type JobSummary = {
  number: string;
  name: string;
  client: string;
  status: JobStatus;
  year: number;
  pmOwner: string;
  /** Hidden test-data flag (shown as a small TEST badge). */
  isTest: boolean;
  /** The estimate number this job was given when it was marked won. */
  estimateNumber?: string | null;
  /** When the estimate was created. The list sorts by this. */
  createdAt?: string | null;
  /** Draft, submitted, or accepted. Jobs stay draft here: the bid lives on the estimate. */
  bidState?: "draft" | "published" | "accepted";
};

export type AttachmentMeta = {
  id: number;
  filename: string;
  contentType: string;
  size: number;
  isText: boolean;
  createdAt: string;
  /** True when the bytes live on the shelf, not the old attachment pile. */
  shelf?: boolean;
  docClass?: string;
  status?: string;
  rev?: number;
};

export type Job = {
  id: number;
  /** Hidden test-data flag (shown as a small TEST badge). */
  isTest: boolean;
  year: number;
  seq: number;
  number: string;
  /** Original estimate number, kept after the job number is assigned. */
  estimateNumber?: string | null;
  name: string;
  /** Display name: the CRM account when this estimate is linked, otherwise the stored text. */
  client: string;
  /** Free-text client kept on the row. Not replaced when a CRM account is linked. */
  clientText?: string;
  /** CRM account in this estimate's shop. Null while the name is still free text. */
  crmAccountId?: string | null;
  description: string;
  /** This estimate due date. Empty on estimates created before the field existed. */
  bidDue?: string | null;
  overheadPct: number;
  profitPct: number;
  taxPct: number;
  taxExempt: boolean;
  businessPct: number;
  businessTabs: string[];
  /** rate uses the percent. fixed uses the dollar amount. Absent is rate. */
  overheadMode?: "rate" | "fixed";
  overheadAmount?: number;
  profitMode?: "rate" | "fixed";
  profitAmount?: number;
  businessMode?: "rate" | "fixed";
  businessAmount?: number;
  /** Per-section multiplier. Absent keeps the older job-level tabs. */
  businessFromSections?: boolean;
  /** subtotal is the older tax on the whole marked-up total. lines uses the checkboxes. */
  taxScope?: "subtotal" | "lines";
  taxMaterial?: boolean;
  taxLabor?: boolean;
  /** percent keeps profit percentages. hours prices labor from price-list hours. Absent is percent. */
  laborBasis?: "percent" | "hours";
  /** Null uses profitPct, so an older row keeps the single Profit percentage. */
  laborProfitPct?: number | null;
  materialProfitPct?: number | null;
  /** Miscellaneous allowance on material cost. 0.045 is 4.5%. Absent or 0 adds nothing. */
  miscPct?: number;
  /**
   * How Inhouse management is sold. hour is section hours times the Lists rate.
   * A percentage uses each section's cost before profit. Absent is hour, which
   * adds $0 until hours are entered.
   */
  inhouseMethod?: "hour" | "material" | "labor" | "both";
  /** 0.10 is 10%. Used when inhouseMethod is a percentage. */
  inhousePct?: number;
  /** How Field management is sold. This is not the SU/DB hour type. */
  fieldMethod?: "hour" | "material" | "labor" | "both";
  /** 0.10 is 10%. Used when fieldMethod is a percentage. */
  fieldPct?: number;
  /** Linked Lists rates for the two management rows. A missing link is $0. */
  managementRates?: { inhouse: number; field: number };
  /** Project costs and Field costs. Absent means both blocks are off and add $0. */
  costBlocks?: PricedCostBlocks;
  /** Added PM percents for draft auto hours. 0.10 is 10%. Absent uses 10% and 15%. */
  pmHourDefaults?: { inhousePct: number; fieldPct: number };
  /** Labor rates an hours row can use. A printed snapshot does not need this list. */
  costRateChoices?: CostRateChoice[];
  /** Hourly rates for the eight part-hour columns. EN, SH, and SU/DB may still be the imported estimating rates. */
  hourRates?: {
    eng: number;
    shop: number;
    field: number;
    engOt?: number;
    suDbOt?: number;
    sb?: number;
    sbOt?: number;
    wire?: number;
  };
  /** Hour-type adjustments. 0.10 is 10% off the stored hours. */
  hourAdjustments?: {
    eng: number;
    shop: number;
    field: number;
    engOt?: number;
    suDbOt?: number;
    sb?: number;
    sbOt?: number;
    wire?: number;
  };
  printShowParts: boolean;
  printShowNotes: boolean;
  printShowSigs: boolean;
  printValidDays: number;
  termsId: number | null;
  printLogoId: number | null;
  createdAt: string;
  status: JobStatus;
  /** Job industry when one is already stored. The Won picker uses it as the starting choice. */
  industry?: string;
  jobStart: string | null;
  jobFinish: string | null;
  pmOwner: string;
  pmNotes: string;
  /** draft until publish, published after submit, accepted after Accept. */
  bidState?: "draft" | "published" | "accepted";
  /** Set on the job row. Points at the estimate it was copied from. */
  sourceEstimateId?: number | null;
  /** Estimate number this open revision was copied from, when it was created from an accepted bid. */
  revisedFrom?: string | null;
  items: LineItem[];
  partLists?: PartList[];
  changes: ChangeOrder[];
  schedule: ScheduleRow[];
  /** Named sections on this estimate. The cost tabs still hold the lines. */
  sections?: EstimateSection[];
  /** How the proposal prints. Itemized matches the schedule this shop already sends. */
  proposalShow?: "lump" | "section" | "itemized";
  /** Owning field office, when this job is tied to one. Dates stay civil dates. */
  officeName?: string;
  officeTimeZone?: string;
  attachments: AttachmentMeta[];
  totals: JobTotals;
};

export type DeskStats = {
  estimates: number;
  won: number;
  active: number;
  closed: number;
  activeRevised: number;
  outstandingChanges: number;
};

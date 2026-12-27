/**
 * What a proposal printout shows. This is a device choice for the printed
 * page. It is not stored on the estimate, and it is not part of a revision
 * snapshot. The totals math is unchanged: a hidden line is omitted from the
 * page, and Proposal total stays the stored baseline.
 */

export type ProposalPrintView = {
  /** Drop qty, unit price, amount, section subtotals, and the totals block. */
  hideAllCosts: boolean;
  showOverhead: boolean;
  showProfit: boolean;
  showTax: boolean;
};

export const PROPOSAL_PRINT_DEFAULTS: ProposalPrintView = {
  hideAllCosts: false,
  showOverhead: true,
  showProfit: true,
  showTax: true,
};

/** Device key. One choice for every proposal printed from this browser. */
export const PROPOSAL_PRINT_VIEW_KEY = "crok.proposal-print-view.v1";

export type ProposalColumn = "part" | "description" | "qty" | "unit" | "unitPrice" | "amount";

export const PROPOSAL_COLUMN_LABEL: Record<ProposalColumn, string> = {
  part: "Part",
  description: "Description",
  qty: "Qty",
  unit: "Unit",
  unitPrice: "Unit price",
  amount: "Amount",
};

export type ProposalTotalsLine =
  | "subtotal"
  | "business"
  | "overhead"
  | "profit"
  | "management"
  | "misc"
  | "projectCosts"
  | "fieldCosts"
  | "tax"
  | "total";

const NUMERIC_COLUMNS = new Set<ProposalColumn>(["qty", "unitPrice", "amount"]);

export function proposalColumnIsNumeric(col: ProposalColumn): boolean {
  return NUMERIC_COLUMNS.has(col);
}

export function normalizeProposalPrintView(
  raw: Partial<ProposalPrintView> | null | undefined,
): ProposalPrintView {
  return {
    hideAllCosts: raw?.hideAllCosts === true,
    showOverhead: raw?.showOverhead !== false,
    showProfit: raw?.showProfit !== false,
    showTax: raw?.showTax !== false,
  };
}

/** Qty, unit price, and amount. Part numbers stay on Show part numbers. */
export function proposalCostColumnsVisible(view: ProposalPrintView): boolean {
  return !normalizeProposalPrintView(view).hideAllCosts;
}

export function proposalSectionSubtotalsVisible(view: ProposalPrintView): boolean {
  return proposalCostColumnsVisible(view);
}

/**
 * Columns on the schedule. Show part numbers still owns the Part column.
 * Hide all costs removes qty, unit price, and amount. Unit stays.
 */
export function proposalColumns(view: ProposalPrintView, showPart: boolean): ProposalColumn[] {
  const costs = proposalCostColumnsVisible(view);
  const cols: ProposalColumn[] = [];
  if (showPart) cols.push("part");
  cols.push("description");
  if (costs) cols.push("qty");
  cols.push("unit");
  if (costs) cols.push("unitPrice", "amount");
  return cols;
}

/**
 * Lines in the totals block, in print order.
 * Subtotal and Proposal total always print unless Hide all costs is on.
 * Overhead, profit, and tax follow their own boxes. Hide all costs drops
 * the whole block, including those three and the two that otherwise stay.
 */
export function proposalTotalsLines(
  view: ProposalPrintView,
  opts: { showBusiness: boolean },
): ProposalTotalsLine[] {
  const v = normalizeProposalPrintView(view);
  if (v.hideAllCosts) return [];
  const lines: ProposalTotalsLine[] = ["subtotal"];
  if (opts.showBusiness) lines.push("business");
  if (v.showOverhead) lines.push("overhead");
  if (v.showProfit) lines.push("profit");
  if (v.showTax) lines.push("tax");
  lines.push("total");
  return lines;
}

/**
 * The figure printed on Proposal total. Hidden overhead, profit, or tax
 * does not change it. Callers pass the stored baseline.
 */
export function printedProposalTotal(baseline: number): number {
  return baseline;
}

export function parseProposalPrintView(raw: string | null | undefined): ProposalPrintView {
  if (!raw) return { ...PROPOSAL_PRINT_DEFAULTS };
  try {
    const body = JSON.parse(raw) as unknown;
    if (!body || typeof body !== "object" || Array.isArray(body)) return { ...PROPOSAL_PRINT_DEFAULTS };
    const row = body as Record<string, unknown>;
    return normalizeProposalPrintView({
      hideAllCosts: row.hideAllCosts === true,
      showOverhead: row.showOverhead !== false,
      showProfit: row.showProfit !== false,
      showTax: row.showTax !== false,
    });
  } catch {
    return { ...PROPOSAL_PRINT_DEFAULTS };
  }
}

export function serializeProposalPrintView(view: ProposalPrintView): string {
  return JSON.stringify(normalizeProposalPrintView(view));
}

export function readProposalPrintView(
  storage: { getItem(key: string): string | null } | null | undefined,
): ProposalPrintView {
  if (!storage) return { ...PROPOSAL_PRINT_DEFAULTS };
  try {
    return parseProposalPrintView(storage.getItem(PROPOSAL_PRINT_VIEW_KEY));
  } catch {
    return { ...PROPOSAL_PRINT_DEFAULTS };
  }
}

export function writeProposalPrintView(
  storage: { setItem(key: string, value: string): void } | null | undefined,
  view: ProposalPrintView,
): void {
  if (!storage) return;
  try {
    storage.setItem(PROPOSAL_PRINT_VIEW_KEY, serializeProposalPrintView(view));
  } catch {
    /* private mode: this visit still uses the choice */
  }
}

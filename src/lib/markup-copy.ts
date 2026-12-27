import { formatMoney } from "./money.ts";

/** Shop-facing name for the businessPct multiplier. Storage keys stay business_*. */
export const BUSINESS_MULTIPLIER_LABEL = "Business Multiplier";
export const BUSINESS_MULTIPLIER_APPLIES = "Business Multiplier applies to";
export const BUSINESS_MULTIPLIER_HINT =
  "Rates as decimals \u2014 0.10 is 10%. Business Multiplier starts at 0.";

type RollupMode = "rate" | "fixed";

/** One line for the rolled-up Markup block. Rates stay decimals. A fixed amount is dollars. */
export function markupRollupLine(input: {
  overheadMode?: RollupMode;
  overheadPct: number;
  overheadAmount?: number;
  profitMode?: RollupMode;
  profitPct: number;
  profitAmount?: number;
  businessMode?: RollupMode;
  businessAmount?: number;
  taxPct: number;
  taxExempt: boolean;
  laborBasis?: "percent" | "hours";
  laborProfitPct?: number | null;
  materialProfitPct?: number | null;
  miscPct?: number;
}): string {
  const overhead = input.overheadMode === "fixed"
    ? `Overhead ${formatMoney(input.overheadAmount ?? 0)}`
    : `Overhead ${input.overheadPct}`;
  const split =
    input.laborBasis !== "hours" &&
    input.profitMode !== "fixed" &&
    input.laborProfitPct != null &&
    input.materialProfitPct != null &&
    input.laborProfitPct !== input.materialProfitPct;
  const profit = input.laborBasis === "hours"
    ? "Profit from price-list hours"
    : input.profitMode === "fixed"
      ? `Profit ${formatMoney(input.profitAmount ?? 0)}`
      : split
        ? `Labor profit ${input.laborProfitPct} · Material profit ${input.materialProfitPct}`
        : `Profit ${input.profitPct}`;
  const business = input.businessMode === "fixed"
    ? `${BUSINESS_MULTIPLIER_LABEL} ${formatMoney(input.businessAmount ?? 0)}`
    : `${BUSINESS_MULTIPLIER_LABEL} per section`;
  const tax = input.taxExempt ? "Tax exempt" : `Tax ${input.taxPct}`;
  const misc = Number(input.miscPct) ? ` · MISC ${input.miscPct}` : "";
  return `${overhead} · ${profit} · ${business} · ${tax}${misc}`;
}

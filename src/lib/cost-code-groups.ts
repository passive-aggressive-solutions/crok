/**
 * Roll job material and purchase-request lines up by cost code.
 * A purchase request row has no cost code of its own. Each line carries one
 * (or none). Grouping is display only: approval still sees the whole request.
 */

export const NO_COST_CODE_KEY = "__none__";
export const NO_COST_CODE_LABEL = "No cost code";

/** Per job, in this browser. Value is the collapsed group ids. */
export const COST_CODE_GROUP_STORAGE_PREFIX = "crok.job-cost-groups.v1";

export function costCodeGroupStorageKey(fieldJobId: number): string {
  return `${COST_CODE_GROUP_STORAGE_PREFIX}:${fieldJobId}`;
}

export type CostCodeLine = {
  costCode?: string | null;
  costCodeId?: number | null;
  costCodeDescription?: string | null;
  qty?: number | null;
  unit?: string | null;
  unitCost?: number | null;
};

export type CostCodeHint = {
  id?: number | null;
  code: string;
  description?: string | null;
};

export type CostCodeGroup<T> = {
  key: string;
  /** Blank when the lines have no cost code. */
  code: string;
  description: string;
  lines: T[];
  lineCount: number;
  /** Sum of quantities that are real numbers. Null when none are. */
  qty: number | null;
  /** The unit when every counted line shares it. Null when they differ or it is blank. */
  unit: string | null;
  /** Sum of qty × unit cost where both are real numbers. Null when none are. */
  cost: number | null;
};

export type PurchaseCostCodeFacts = {
  /** Distinct codes, same order as the groups. */
  codes: string[];
  missing: number;
  /** More than one code, or a code together with lines that have none. */
  mixed: boolean;
  /** Every line lacks a cost code. */
  none: boolean;
};

type Resolved = { key: string; code: string; description: string };

function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

function clean(raw: string | null | undefined): string {
  return (raw ?? "").trim();
}

function moneyRound(n: number): number {
  return Math.round(n * 100) / 100;
}

function qtyRound(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function compareCodes(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });
}

function hintIndexes(hints: readonly CostCodeHint[] | undefined) {
  const byCode = new Map<string, string>();
  const byId = new Map<number, CostCodeHint>();
  for (const hint of hints ?? []) {
    const code = clean(hint.code);
    const key = code.toUpperCase();
    const description = clean(hint.description);
    if (key && description && !byCode.has(key)) byCode.set(key, description);
    if (hint.id != null && Number.isFinite(hint.id) && !byId.has(hint.id)) byId.set(hint.id, hint);
  }
  return { byCode, byId };
}

function resolve(line: CostCodeLine, hints: ReturnType<typeof hintIndexes>): Resolved {
  const own = clean(line.costCode);
  const fromId = line.costCodeId != null ? hints.byId.get(line.costCodeId) : undefined;
  const code = own || clean(fromId?.code);
  if (!code) return { key: NO_COST_CODE_KEY, code: "", description: "" };
  const key = code.toUpperCase();
  const description =
    clean(line.costCodeDescription) || hints.byCode.get(key) || clean(fromId?.description);
  return { key, code, description };
}

/** Group lines by cost code. Codes sort alphabetically with numbers in order. Lines with no code are last. */
export function groupByCostCode<T extends CostCodeLine>(
  lines: readonly T[],
  hints?: readonly CostCodeHint[],
): CostCodeGroup<T>[] {
  const index = hintIndexes(hints);
  const order: string[] = [];
  const buckets = new Map<string, { code: string; description: string; lines: T[] }>();
  for (const line of lines) {
    const resolved = resolve(line, index);
    let bucket = buckets.get(resolved.key);
    if (!bucket) {
      bucket = { code: resolved.code, description: resolved.description, lines: [] };
      buckets.set(resolved.key, bucket);
      order.push(resolved.key);
    } else if (!bucket.description && resolved.description) {
      bucket.description = resolved.description;
    }
    bucket.lines.push(line);
  }
  order.sort((a, b) => {
    if (a === NO_COST_CODE_KEY) return 1;
    if (b === NO_COST_CODE_KEY) return -1;
    const left = buckets.get(a)!;
    const right = buckets.get(b)!;
    return compareCodes(left.code, right.code) || compareCodes(a, b);
  });
  return order.map((key) => {
    const bucket = buckets.get(key)!;
    let qtySum = 0;
    let qtySeen = false;
    let unit: string | undefined;
    let unitMixed = false;
    let costSum = 0;
    let costSeen = false;
    for (const line of bucket.lines) {
      if (!finite(line.qty)) continue;
      qtySeen = true;
      qtySum += line.qty;
      const u = clean(line.unit);
      if (unit === undefined) unit = u;
      else if (unit !== u) unitMixed = true;
      if (finite(line.unitCost)) {
        costSeen = true;
        costSum += line.qty * line.unitCost;
      }
    }
    return {
      key,
      code: bucket.code,
      description: key === NO_COST_CODE_KEY ? "" : bucket.description,
      lines: bucket.lines,
      lineCount: bucket.lines.length,
      qty: qtySeen ? qtyRound(qtySum) : null,
      unit: qtySeen && !unitMixed && unit ? unit : null,
      cost: costSeen ? moneyRound(costSum) : null,
    };
  });
}

/** What one purchase request's lines say about cost codes. Does not decide approval. */
export function purchaseCostCodeFacts(
  lines: readonly CostCodeLine[],
  hints?: readonly CostCodeHint[],
): PurchaseCostCodeFacts {
  const groups = groupByCostCode(lines, hints);
  const codes = groups.filter((g) => g.key !== NO_COST_CODE_KEY).map((g) => g.code);
  const missing = groups.find((g) => g.key === NO_COST_CODE_KEY)?.lineCount ?? 0;
  return {
    codes,
    missing,
    mixed: codes.length > 1 || (codes.length === 1 && missing > 0),
    none: lines.length > 0 && codes.length === 0,
  };
}

/** Header totals: line count, then qty and cost only when those numbers exist. */
export function costCodeGroupSummary(
  group: Pick<CostCodeGroup<unknown>, "lineCount" | "qty" | "unit" | "cost">,
): string {
  const parts = [`${group.lineCount} line${group.lineCount === 1 ? "" : "s"}`];
  if (group.qty != null) {
    parts.push(group.unit ? `qty ${group.qty} ${group.unit}` : `qty ${group.qty}`);
  }
  if (group.cost != null) {
    parts.push(group.cost.toLocaleString("en-US", { style: "currency", currency: "USD" }));
  }
  return parts.join(" · ");
}

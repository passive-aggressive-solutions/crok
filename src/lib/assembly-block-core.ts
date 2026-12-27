/**
 * Assembly MISC follows the block, not the catalog part.
 * A member with no block keeps the share of the line price times the shop rate
 * when that part's own flag is on. Customer-supplied members are left out.
 */
import { assemblyMiscPerUnit } from "./misc-flag-core.ts";

export const BLOCK_MODES = ["shop", "zero", "rate"] as const;
export type BlockMode = (typeof BLOCK_MODES)[number];

/**
 * Match a sheet section to a block type.
 * Case, "&" and "and", and a trailing "SECTION" do not matter.
 * "FIELD MATERIAL SECTION" and "Field Material" are the same type.
 */
export function blockTypeKey(name: string): string {
  const folded = name
    .replace(/\u00a0/g, " ")
    .replace(/&/g, " and ")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  return folded.replace(/ section$/, "");
}

/** "MIMIC MATERIAL SECTION" and "CONTROL PANEL EQUIPMENT SECTION" keep the type name. */
function typeKeys(name: string): string[] {
  const key = blockTypeKey(name);
  if (!key) return [];
  const peeled = key.replace(/ (material|equipment)$/, "");
  if (!peeled || peeled === key) return [key];
  return [key, peeled];
}

function keyHitsType(key: string, typeKey: string): boolean {
  return key === typeKey || key.startsWith(`${typeKey} `) || key.endsWith(` ${typeKey}`) || key.includes(` ${typeKey} `);
}

function blockTypeHits(name: string): { name: string; mode: BlockMode }[] {
  const keys = typeKeys(name);
  if (!keys.length) return [];
  const hits = BLOCK_TYPE_SEED.filter((row) => {
    const typeKey = blockTypeKey(row.name);
    return keys.some((key) => keyHitsType(key, typeKey));
  });
  hits.sort((a, b) => blockTypeKey(b.name).length - blockTypeKey(a.name).length);
  return hits;
}

/** Seed name for a sheet title. "MIMIC", "Mimic Panel", and "Mimic Bus" are Mimic. */
export function blockTypeName(name: string): string | null {
  return blockTypeHits(name)[0]?.name ?? null;
}

export function blockTypeMode(name: string): BlockMode | null {
  return blockTypeHits(name)[0]?.mode ?? null;
}

export const BLOCK_TYPE_SEED: readonly { name: string; mode: "shop" | "zero" }[] = [
  { name: "Control Panel", mode: "shop" },
  { name: "Mimic", mode: "shop" },
  { name: "PB Station", mode: "shop" },
  { name: "Modular J-Box", mode: "shop" },
  { name: "Field Material", mode: "zero" },
  { name: "Tees & Drops", mode: "zero" },
  { name: "Motor Cables", mode: "zero" },
  { name: "Trunk Cables", mode: "zero" },
];

export type BlockChild = {
  qty: number;
  unitCost: number;
  supplied?: boolean;
  miscApplies: boolean;
  /** Null until a block is assigned. */
  blockKey: string | null;
};

export type BlockRate = {
  key: string;
  mode: BlockMode;
  pct: number | null;
};

export type PricedBlock = {
  key: string;
  rate: number;
  misc: number;
};

export type AssemblyBlockPrice = {
  /** True when at least one counted member has a block. */
  resolved: boolean;
  applies: boolean;
  /** Line MISC dollars, before the cent round. */
  misc: number;
  /**
   * Per one assembly, before the shop rate.
   * Shop-mode children add qty times unit cost. Zero blocks add nothing.
   * A custom rate is scaled so this base times the shop rate is that percent of the child cost.
   */
  perUnit: number;
  blocks: PricedBlock[];
};

function finite(value: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function blockRate(mode: BlockMode, pct: number | null, shopPct: number): number {
  if (mode === "zero") return 0;
  if (mode === "rate") return Math.max(0, finite(pct ?? 0));
  return Math.max(0, finite(shopPct));
}

/**
 * How much of a child's cost belongs in the pre-rate base.
 * Shop mode is the whole child cost. Zero is nothing.
 * A custom percent is scaled so this weight times the shop rate is that percent.
 */
function baseWeight(mode: BlockMode, pct: number | null, shopPct: number): number {
  if (mode === "zero") return 0;
  if (mode === "rate") {
    if (!(shopPct > 0)) return 0;
    return Math.max(0, finite(pct ?? 0)) / shopPct;
  }
  return 1;
}

/**
 * MISC for one assembly line.
 * The base is the shop-mode children's cost (qty times unit cost).
 * A zero block adds nothing. A custom percent uses that percent.
 * Customer-supplied children are left out.
 * A member with no block keeps its own flag.
 * The line price is not the base.
 */
export function priceAssemblyBlocks(input: {
  unitCost: number;
  qty: number;
  shopPct: number;
  children: readonly BlockChild[];
  blocks: readonly BlockRate[];
}): AssemblyBlockPrice {
  const unit = Math.max(0, finite(input.unitCost));
  const qty = finite(input.qty);
  const shopPct = Math.max(0, finite(input.shopPct));
  const counted = input.children.filter((child) => !child.supplied && finite(child.qty) > 0);
  const anyBlock = counted.some((child) => child.blockKey);
  if (!anyBlock) {
    const decision = assemblyMiscPerUnit(
      unit,
      counted.map((child) => ({
        qty: finite(child.qty),
        unitCost: finite(child.unitCost),
        miscApplies: child.miscApplies === true,
      })),
    );
    const perUnit = decision.base;
    return {
      resolved: false,
      applies: decision.applies,
      misc: qty * perUnit * shopPct,
      perUnit,
      blocks: [],
    };
  }
  const weights = new Map(input.blocks.map((block) => [block.key, baseWeight(block.mode, block.pct, shopPct)]));
  const rates = new Map(input.blocks.map((block) => [block.key, blockRate(block.mode, block.pct, shopPct)]));
  const dollars = new Map<string, number>();
  let misc = 0;
  let base = 0;
  for (const child of counted) {
    const ext = finite(child.qty) * Math.max(0, finite(child.unitCost));
    const key = child.blockKey;
    const weight = key == null ? (child.miscApplies === true ? 1 : 0) : (weights.get(key) ?? 0);
    const partBase = ext * weight;
    const part = partBase * shopPct * qty;
    base += partBase;
    misc += part;
    if (key != null) dollars.set(key, (dollars.get(key) ?? 0) + part);
  }
  const blocks: PricedBlock[] = [];
  for (const [key, amount] of dollars) {
    blocks.push({ key, rate: rates.get(key) ?? 0, misc: amount });
  }
  return {
    resolved: true,
    applies: base > 0,
    misc,
    perUnit: base,
    blocks,
  };
}

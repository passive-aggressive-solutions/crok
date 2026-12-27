/**
 * CROKpoints and module badges. Pure: no database and no message text.
 * A point is a finished contribution. A click, a print by itself, and a
 * reverted edit add nothing.
 */
import { MODULE_REGISTRY, normalizeModuleId } from "./modules.ts";
import { SCREENS } from "./screens.ts";

export const DEFAULT_BADGE_THRESHOLDS = { bronze: 1, silver: 5, gold: 15 } as const;
export const ESTIMATE_ACCEPT_POINTS = 1;
export const WIKI_EDIT_POINTS = 1;

/** Olympic medal metals. The ribbon and the letters stay per module. */
export const MEDAL_COLOR = {
  bronze: "#CD7F32",
  silver: "#C0C0C0",
  gold: "#FFD700",
} as const;

export type BadgeTier = "bronze" | "silver" | "gold";
export type Thresholds = { bronze: number; silver: number; gold: number };

export type BadgeFace = { mark: string; ribbon: string };

/** One face per company module. Marks and ribbons are unique. */
export const BADGE_FACE: Record<string, BadgeFace> = {
  me: { mark: "ME", ribbon: "#2f5d50" },
  estimate: { mark: "ES", ribbon: "#1f4e79" },
  job: { mark: "JB", ribbon: "#6b3a2a" },
  time: { mark: "TM", ribbon: "#245c48" },
  labor: { mark: "LB", ribbon: "#1e4d6b" },
  recruit: { mark: "RC", ribbon: "#6a3048" },
  account: { mark: "AC", ribbon: "#1f5c45" },
  report: { mark: "RP", ribbon: "#3d4f2f" },
  expense: { mark: "EX", ribbon: "#6b4a20" },
  material: { mark: "PU", ribbon: "#5a3d73" },
  manufacture: { mark: "MF", ribbon: "#4a3b2a" },
  receiving: { mark: "RV", ribbon: "#35524a" },
  shipping: { mark: "SH", ribbon: "#3d4e62" },
  storage: { mark: "SB", ribbon: "#3a4654" },
  apps: { mark: "AP", ribbon: "#2a3f66" },
  chat: { mark: "CH", ribbon: "#1f5f6b" },
  mail: { mark: "ML", ribbon: "#6b2f3a" },
  crm: { mark: "CR", ribbon: "#4a3d6b" },
  surveys: { mark: "SV", ribbon: "#7a3d5c" },
  banners: { mark: "BN", ribbon: "#2e5a3a" },
  crok: { mark: "CK", ribbon: "#3a322b" },
  approvals: { mark: "OK", ribbon: "#2f4a3a" },
  feedback: { mark: "FB", ribbon: "#6b5344" },
  "local-ai": { mark: "AI", ribbon: "#243056" },
  diagnostics: { mark: "DG", ribbon: "#4a5560" },
  infrastructure: { mark: "IN", ribbon: "#2c4a44" },
  windows: { mark: "WN", ribbon: "#3d5a80" },
  engineering: { mark: "EG", ribbon: "#5c4a32" },
  software: { mark: "SW", ribbon: "#3f5c4a" },
  "company-map": { mark: "MP", ribbon: "#2b5560" },
};

export function badgeFace(moduleId: string): BadgeFace {
  return BADGE_FACE[moduleId] ?? { mark: moduleId.slice(0, 2).toUpperCase() || "•", ribbon: "#3a4654" };
}

/** Stable id for one question on one screen. The text itself is not in the id. */
export function answerKey(screenId: string, question: string): string {
  const screen = screenId.replace(/[^a-z0-9:-]/gi, "").slice(0, 40);
  const norm = question.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 500);
  const raw = `${screen}\n${norm}`;
  let a = 2166136261;
  let b = 2166136261 ^ raw.length;
  for (let i = 0; i < raw.length; i++) {
    a ^= raw.charCodeAt(i);
    a = Math.imul(a, 16777619);
    b ^= raw.charCodeAt(raw.length - 1 - i);
    b = Math.imul(b, 16777619);
  }
  return `${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}

export function moduleForScreen(screenId: string): string {
  const raw = SCREENS.find((screen) => screen.id === screenId)?.module ?? "";
  const id = normalizeModuleId(raw);
  return MODULE_REGISTRY.some((mod) => mod.id === id) ? id : "local-ai";
}

export function thresholdError(row: Thresholds): string | null {
  const { bronze, silver, gold } = row;
  if (!Number.isInteger(bronze) || !Number.isInteger(silver) || !Number.isInteger(gold)) return "Use whole numbers.";
  if (bronze < 1 || silver <= bronze || gold <= silver || gold > 100000) {
    return "Bronze, then silver, then gold, each higher than the last.";
  }
  return null;
}

export function badgeTier(points: number, row: Thresholds = DEFAULT_BADGE_THRESHOLDS): BadgeTier | "none" {
  if (points >= row.gold) return "gold";
  if (points >= row.silver) return "silver";
  if (points >= row.bronze) return "bronze";
  return "none";
}

/** Points for a proposal that this person created, printed, and that was just accepted. */
export function estimateAward(input: {
  creatorId: string;
  printedBy: readonly string[];
  fresh: boolean;
}): { userId: string; points: number } | null {
  if (!input.fresh) return null;
  const creator = input.creatorId.trim();
  if (!creator || !input.printedBy.includes(creator)) return null;
  return { userId: creator, points: ESTIMATE_ACCEPT_POINTS };
}

export function estimateCreator(row: { user_id: string; created_by?: string | null }): string {
  const created = String(row.created_by ?? "").trim();
  return created || row.user_id;
}

/** A wiki save earns a point only when the text changed. A revert earns nothing. */
export function wikiAward(changed: boolean): number {
  return changed ? WIKI_EDIT_POINTS : 0;
}

export function countedPoints(events: readonly { points: number; undone: boolean }[]): number {
  return events.reduce((sum, event) => sum + (event.undone ? 0 : event.points), 0);
}

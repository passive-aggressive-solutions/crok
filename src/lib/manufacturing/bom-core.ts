/**
 * Kit rules. No database. A won or accepted estimate opens real work orders.
 * Any other estimate opens planning work orders. Shortages use quantity that
 * already exists. Bins are not in this pass.
 */

export type HandoffKind = "job" | "planning";

export function handoffKind(estimate: { status?: string | null; bidState?: string | null }): HandoffKind {
  const status = String(estimate.status ?? "").trim().toLowerCase();
  const bid = String(estimate.bidState ?? "").trim().toLowerCase();
  if (status === "won" || status === "accepted" || bid === "accepted") return "job";
  return "planning";
}

export function handoffOutcome(kind: HandoffKind): "work_order" | "planning" {
  return kind === "job" ? "work_order" : "planning";
}

export function handoffStatus(kind: HandoffKind): "draft" | "planning" {
  return kind === "job" ? "draft" : "planning";
}

/** Stable key so a second send reuses the work order for that shell and discipline. */
export function handoffKey(projectId: number, shellId: number | null, discipline: string, kind: HandoffKind): string {
  return `send:${projectId}:${shellId ?? 0}:${discipline}:${kind}`;
}

const DISCIPLINE_WORDS: { code: string; words: string[] }[] = [
  { code: "environmental", words: ["environmental", "hvac", "exhaust", "dust"] },
  { code: "controls", words: ["controls", "control", "plc", "hmi", "sensor"] },
  { code: "electrical", words: ["electrical", "electric", "wire", "breaker", "panel"] },
  { code: "mechanical", words: ["mechanical", "conveyor", "motor", "bearing", "gearbox", "gear"] },
];

function hasWord(hay: string, word: string): boolean {
  return new RegExp(`(?:^|[^a-z0-9])${word}(?:$|[^a-z0-9])`, "i").test(hay);
}

/** First matching discipline in the line text. Otherwise other. */
export function disciplineForKitText(text: string): string {
  const hay = text.toLowerCase();
  for (const row of DISCIPLINE_WORDS) {
    if (row.words.some((word) => hasWord(hay, word))) return row.code;
  }
  return "other";
}

export type KitDraft = {
  source: "job" | "estimate" | "shell";
  sourceKey: string;
  shellId: number | null;
  shellName: string;
  text: string;
  materialId: number | null;
  partId: number | null;
  partNumber: string;
  description: string;
  qty: number;
  unit: string;
};

export type KitGroup = {
  shellId: number | null;
  shellName: string;
  discipline: string;
  lines: KitDraft[];
};

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** One group per shell and discipline. Empty and zero quantities are left out. */
export function groupKitDrafts(lines: readonly KitDraft[]): KitGroup[] {
  const groups = new Map<string, KitGroup>();
  for (const line of lines) {
    const qty = round3(Number(line.qty));
    if (!(qty > 0)) continue;
    const description = line.description.trim().slice(0, 300) || line.partNumber.trim().slice(0, 300);
    if (!description) continue;
    const discipline = disciplineForKitText(`${line.text} ${description}`);
    const key = `${line.shellId ?? 0}:${discipline}`;
    const group = groups.get(key) ?? {
      shellId: line.shellId,
      shellName: line.shellName.trim().slice(0, 120),
      discipline,
      lines: [],
    };
    group.lines.push({
      ...line,
      description,
      qty,
      unit: line.unit.trim().slice(0, 20) || "ea",
      partNumber: line.partNumber.trim().slice(0, 80),
    });
    groups.set(key, group);
  }
  return [...groups.values()];
}

export type ShortageInput = {
  id: number;
  qty: number;
  materialId: number | null;
};

export type Shortage = {
  onHand: number;
  shortQty: number;
  tone: "ok" | "warn" | "danger";
};

/**
 * Spread received quantity across lines that share a purchasing id, lowest id
 * first. A line with no purchasing id has nothing on hand.
 */
export function kitShortages(lines: readonly ShortageInput[], received: ReadonlyMap<number, number>): Map<number, Shortage> {
  const left = new Map<number, number>();
  for (const [id, qty] of received) left.set(id, Math.max(0, Number(qty) || 0));
  const out = new Map<number, Shortage>();
  for (const line of [...lines].sort((a, b) => a.id - b.id)) {
    const pool = line.materialId == null ? 0 : left.get(line.materialId) ?? 0;
    const onHand = Math.min(Math.max(0, line.qty), pool);
    if (line.materialId != null) left.set(line.materialId, Math.max(0, pool - onHand));
    const shortQty = round3(Math.max(0, line.qty - onHand));
    const tone = shortQty === 0 ? "ok" : onHand > 0 ? "warn" : "danger";
    out.set(line.id, { onHand: round3(onHand), shortQty, tone });
  }
  return out;
}

export function pickAllowed(qty: number, picked: number, add: number): string | null {
  const take = round3(Number(add));
  if (!(take > 0)) return "Enter a quantity to pick.";
  const next = round3(Number(picked) + take);
  if (next - Number(qty) > 0.0005) return "That pick is more than the line still needs.";
  return null;
}

export function bomWriteAllowed(level: "none" | "view" | "edit" | "admin"): boolean {
  return level === "edit" || level === "admin";
}

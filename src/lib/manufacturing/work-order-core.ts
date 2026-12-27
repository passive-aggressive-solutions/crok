/**
 * Work order rules. Status moves, number pools, and whether release waits
 * on approval. No database.
 */

export const WO_STATUSES = ["draft", "planning", "released", "in_progress", "qc", "complete", "shipped", "closed", "hold"] as const;
export type WoStatus = (typeof WO_STATUSES)[number];

export const WO_TYPES = ["ul", "general"] as const;
export type WoType = (typeof WO_TYPES)[number];

export const WO_KINDS = ["job", "stock", "planning"] as const;
export type WoKind = (typeof WO_KINDS)[number];

export const DEFAULT_DISCIPLINES = [
  { code: "mechanical", label: "Mechanical", sort: 1 },
  { code: "electrical", label: "Electrical", sort: 2 },
  { code: "environmental", label: "Environmental", sort: 3 },
  { code: "controls", label: "Controls", sort: 4 },
  { code: "other", label: "Other", sort: 5 },
] as const;

/** Default number-pool prefixes. Shops can change them. */
export const DEFAULT_POOL_PREFIX = { ul: "UL", general: "WO" } as const;

export function cleanPoolPrefix(raw: string, fallback: string): string {
  const tag = String(raw ?? "").replace(/[^A-Za-z0-9]+/g, "").slice(0, 8);
  return tag || fallback;
}

export type WoAction = "release" | "start" | "qc" | "complete" | "close" | "hold" | "resume" | "set-type";

const FEASIBLE = new Set(["as_is", "with_changes"]);

export function isWoStatus(value: string): value is WoStatus {
  return (WO_STATUSES as readonly string[]).includes(value);
}

export function isWoType(value: string): value is WoType {
  return value === "ul" || value === "general";
}

/** UL-000001 or WO-000001 by default. The prefix comes from the shop's pool. */
export function formatWorkOrderNumber(prefix: string, seq: number): string {
  const tag = cleanPoolPrefix(prefix, DEFAULT_POOL_PREFIX.general);
  const n = Math.max(1, Math.floor(seq));
  return `${tag}-${String(n).padStart(6, "0")}`;
}

const DISCIPLINE_ALIAS = new Map(
  DEFAULT_DISCIPLINES.flatMap((row) => [
    [row.code, row.code],
    [row.label.toLowerCase(), row.code],
  ]),
);

function addPlanningDiscipline(found: string[], value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) addPlanningDiscipline(found, item);
    return;
  }
  const text = String(value ?? "").trim();
  if (!text) return;
  const exact = DISCIPLINE_ALIAS.get(text.toLowerCase());
  if (exact) {
    if (!found.includes(exact)) found.push(exact);
    return;
  }
  for (const [alias, code] of DISCIPLINE_ALIAS) {
    const pattern = new RegExp(`(?:^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^a-z0-9])`, "i");
    if (pattern.test(text) && !found.includes(code)) found.push(code);
  }
}

/** Disciplines the review's Manufacturing resources actually use. Falls back to other. */
export function planningDisciplinesFromReview(
  answers: { shop?: { choice?: string | null; comment?: string; disciplines?: unknown } } | null | undefined,
  hinted: readonly string[] = [],
): string[] {
  const found: string[] = [];
  addPlanningDiscipline(found, answers?.shop?.disciplines);
  addPlanningDiscipline(found, answers?.shop?.comment);
  for (const hint of hinted) addPlanningDiscipline(found, hint);
  return found.length ? found : ["other"];
}

export type ReleaseSettings = {
  releaseApproval: boolean;
  /** Null means every release waits, once approval is on. */
  releaseThreshold: number | null;
};

/** Off by default. A threshold waits only at or above that amount. */
export function needsReleaseApproval(settings: ReleaseSettings, amount: number | null): boolean {
  if (!settings.releaseApproval) return false;
  if (settings.releaseThreshold == null) return true;
  return (Number(amount) || 0) >= settings.releaseThreshold;
}

export function reviewWantsPlanning(answers: { shop?: { choice?: string | null }; shop_schedule?: { choice?: string | null } } | null | undefined): boolean {
  const resources = answers?.shop?.choice ?? "";
  const schedule = answers?.shop_schedule?.choice ?? "";
  return FEASIBLE.has(resources) || FEASIBLE.has(schedule);
}

export type WoGate = {
  kind: WoKind;
  status: WoStatus;
  fieldJobId: number | null;
  approvalStatus: string;
  typeLocked: boolean;
};

/** A planning or job order cannot release until a job is on it. Stock can. */
export function releaseBlock(order: WoGate): string | null {
  if (order.status !== "draft" && order.status !== "planning") return "Only a draft or a planning order can be released.";
  if (order.approvalStatus === "pending") return "Release is waiting on approval.";
  if (order.kind !== "stock" && order.fieldJobId == null) return "The job has to exist before this work order can be released.";
  return null;
}

export function nextWorkOrderStatus(order: WoGate, action: WoAction): WoStatus | null {
  if (action === "release") return releaseBlock(order) ? null : "released";
  if (action === "start" && order.status === "released") return "in_progress";
  if (action === "qc" && order.status === "in_progress") return "qc";
  if (action === "complete" && order.status === "qc") return "complete";
  if (action === "close" && order.status === "complete") return "closed";
  if (action === "hold" && order.status !== "hold" && order.status !== "closed" && order.status !== "shipped") return "hold";
  if (action === "resume" && order.status === "hold") return null;
  if (action === "set-type" && !order.typeLocked && (order.status === "draft" || order.status === "planning")) return order.status;
  return null;
}

export type WoTreeOrder = {
  id: number;
  title: string;
  number: string | null;
  woType: WoType;
  kind: WoKind;
  status: WoStatus;
  fieldJobId: number | null;
  jobLabel: string;
  shellKey: string;
  shellLabel: string;
};

export type WoTreeFolder = { id: string; parentId: string | null; name: string };

/** UL and General roots. Job orders sit under the job, then the shell. */
export function workOrderFolders(orders: readonly WoTreeOrder[]): { folders: WoTreeFolder[]; folderId: (order: WoTreeOrder) => string } {
  const folders: WoTreeFolder[] = [
    { id: "ul", parentId: null, name: "UL" },
    { id: "general", parentId: null, name: "General" },
  ];
  const seen = new Set(folders.map((folder) => folder.id));
  const add = (folder: WoTreeFolder) => {
    if (seen.has(folder.id)) return;
    seen.add(folder.id);
    folders.push(folder);
  };
  for (const order of orders) {
    const root = order.woType === "ul" ? "ul" : "general";
    if (order.kind === "stock" || (order.kind === "job" && order.fieldJobId == null)) {
      add({ id: `${root}:stock`, parentId: root, name: "Stock" });
      continue;
    }
    if (order.fieldJobId == null) {
      add({ id: `${root}:planning`, parentId: root, name: "Planning" });
      continue;
    }
    const jobId = `${root}:job:${order.fieldJobId}`;
    add({ id: jobId, parentId: root, name: order.jobLabel || "Job" });
    add({ id: `${jobId}:shell:${order.shellKey || "none"}`, parentId: jobId, name: order.shellLabel || "No shell" });
  }
  return {
    folders,
    folderId: (order) => {
      const root = order.woType === "ul" ? "ul" : "general";
      if (order.kind === "stock" || (order.kind === "job" && order.fieldJobId == null)) return `${root}:stock`;
      if (order.fieldJobId == null) return `${root}:planning`;
      return `${root}:job:${order.fieldJobId}:shell:${order.shellKey || "none"}`;
    },
  };
}

const WO_STATUS_WORD: Record<string, string> = {
  draft: "Draft",
  planning: "Planning",
  released: "Released",
  in_progress: "In progress",
  qc: "QC",
  complete: "Complete",
  shipped: "Shipped",
  closed: "Closed",
  hold: "Hold",
};

export function workOrderStatusLabel(status: string): string {
  return WO_STATUS_WORD[status] ?? status.replaceAll("_", " ");
}

export function workOrderStatusMark(status: string): { tone: "ok" | "warn" | "info" | "muted"; label: string } {
  const label = workOrderStatusLabel(status);
  if (status === "complete" || status === "shipped" || status === "closed") return { tone: "ok", label };
  if (status === "hold" || status === "qc") return { tone: "warn", label };
  if (status === "released" || status === "in_progress") return { tone: "info", label };
  return { tone: "muted", label };
}

export function resumeStatus(holdStatus: string | null | undefined): WoStatus {
  if (holdStatus && isWoStatus(holdStatus) && holdStatus !== "hold") return holdStatus;
  return "draft";
}

export type WoMenuTarget = "folder" | "order";

export function workOrderActionAllowed(level: "none" | "view" | "edit" | "admin", action: WoAction | "new" | "open" | "settings"): boolean {
  if (level === "none") return false;
  if (action === "open") return true;
  if (action === "close" || action === "settings") return level === "admin";
  if (
    action === "new" ||
    action === "release" ||
    action === "start" ||
    action === "qc" ||
    action === "complete" ||
    action === "hold" ||
    action === "resume" ||
    action === "set-type"
  ) {
    return level === "edit" || level === "admin";
  }
  return level === "admin";
}

/** Pure helpers for CORE Diagnostics. No I/O, no add-on imports, so node --test can import it. */
import { MODULE_REGISTRY, effectiveStatus, type ModuleStatusOverrides } from "./modules.ts";

export const INFRASTRUCTURE_MODULE_ID = "infrastructure";

/** An add-on is visible unless the company hid it in CROKPIT > Company Modules. */
export function addonVisible(id: string, overrides: ModuleStatusOverrides | null | undefined): boolean {
  const m = MODULE_REGISTRY.find((x) => x.id === id);
  return Boolean(m) && effectiveStatus(m!, overrides) !== "hidden";
}

export type CoreHealth = {
  at: string;
  disk: { dir: string; available: boolean; totalBytes: number; freeBytes: number; usedPct: number; tone: "ok" | "warn" | "fault" | undefined };
  backups: { configured: boolean; dir: string; newestAt: string | null; ageHours: number | null; tone: "ok" | "warn" | "fault" | undefined; detail: string };
  services: { id: string; label: string; ok: boolean; detail: string }[];
  /**
   * Recent office opens in this process. Present only for the software owner.
   * Marks are milliseconds from the click. No file names.
   */
  officeOpens?: {
    at: string;
    kind: "cell" | "word" | "slide" | "pdf";
    waitedMs: number;
    marks: { click: number; ticket: number; session: number; editor: number; appReady: number; documentReady: number };
  }[];
  /** This process's Ollama queue. crok-worker has its own queue; the advisory lock is the shared cap. */
  ai: { inFlight: number; queued: number; maxConcurrent: number; maxQueue: number };
  jobs: {
    installed: boolean;
    pending: number;
    running: number;
    failed: number;
    recentErrors: { task: string; error: string; at: string }[];
  };
  /** Rows written when the legacy developer path grants someone who has no stored flag. */
  legacyDeveloperGrants: { total: number; recent: number };
  /** This request's office or remote class, the gate mode, and the owner/admin would-refuse count. */
  remoteGate: {
    place: "office" | "remote";
    ingress: "lan" | "tunnel" | "unknown";
    mode: "off" | "report" | "enforce";
    wouldRefuse24h: number | null;
    recent: { userId: string; email: string; ingress: string; reason: string; trustedIp: string; hits: number; at: string }[];
  };
};

export function diskState(f: { totalBytes: number; freeBytes: number } | null, dir: string): CoreHealth["disk"] {
  if (!f || f.totalBytes <= 0) return { dir, available: false, totalBytes: 0, freeBytes: 0, usedPct: 0, tone: undefined };
  const usedPct = Math.round(((f.totalBytes - f.freeBytes) / f.totalBytes) * 1000) / 10;
  return { dir, available: true, totalBytes: f.totalBytes, freeBytes: f.freeBytes, usedPct, tone: usedPct >= 95 ? "fault" : usedPct >= 85 ? "warn" : "ok" };
}

export function backupState(dir: string, newestMs: number | null, now: number): CoreHealth["backups"] {
  if (!dir) return { configured: false, dir, newestAt: null, ageHours: null, tone: undefined, detail: "Not set up yet (CROK_BACKUP_DIR). Nightly backups arrive with the installer." };
  if (newestMs == null) return { configured: true, dir, newestAt: null, ageHours: null, tone: "fault", detail: "No backup found." };
  const ageHours = Math.round(((now - newestMs) / 3_600_000) * 10) / 10;
  return {
    configured: true, dir, newestAt: new Date(newestMs).toISOString(), ageHours,
    tone: ageHours > 48 ? "fault" : ageHours > 26 ? "warn" : "ok",
    detail: `Newest ${ageHours} h ago`,
  };
}

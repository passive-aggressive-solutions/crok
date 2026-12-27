/**
 * CROK assistant help modes (pure, no server imports so tests can load it).
 *
 * Off    : no helper, only a small glyph to turn it back on.
 * Noob   : the crok kettle greets on a first visit, walks "click here next" with
 *          highlighting, plain field hints, and a "what is this screen for" line.
 * Novice : short tips for the less obvious parts; the walkthrough on demand only.
 * Expert : shortcuts, power tips and what's new; quiet by default.
 */
import { screenForPath } from "../screens.ts";

export const HELP_MODES = ["off", "noob", "novice", "expert"] as const;
export type HelpMode = (typeof HELP_MODES)[number];

export const DEFAULT_HELP_MODE: HelpMode = "noob";

/** Global default row in assistant_prefs. */
export const GLOBAL_HELP_MODULE = "*";

export const HELP_MODE_LABEL: Record<HelpMode, string> = {
  off: "Off",
  noob: "Noob",
  novice: "Novice",
  expert: "Expert",
};

export const HELP_MODE_HINT: Record<HelpMode, string> = {
  off: "No helper",
  noob: "Show me everything",
  novice: "Just tips",
  expert: "Stay quiet",
};

export function isHelpMode(v: unknown): v is HelpMode {
  return typeof v === "string" && (HELP_MODES as readonly string[]).includes(v);
}

/**
 * Old 0-10 level to mode. A higher old number meant MORE help (1 = Quiet,
 * 10 = Verbose, and 10 was the default), so the top of the scale is Noob.
 */
export function levelToMode(level: number | null | undefined): HelpMode {
  if (level == null || !Number.isFinite(level)) return DEFAULT_HELP_MODE;
  if (level <= 0) return "off";
  if (level <= 3) return "expert";
  if (level <= 7) return "novice";
  return "noob";
}

/** Written to the legacy level column so an older build keeps working. */
export function modeToLevel(mode: HelpMode): number {
  return { off: 0, expert: 2, novice: 5, noob: 10 }[mode];
}

/** Old path-derived assistant keys that now fold into a screens.ts module. Material and Manufacture are modules of their own now. */
const LEGACY_MODULE: Record<string, string> = {
  diagnostics: "estimate",
  boss: "crok",
};

export function helpModuleId(id: string): string {
  return LEGACY_MODULE[id] ?? id;
}

/**
 * The module whose help level applies on a URL: the screen's own module from
 * screens.ts. This replaces moduleFromPath for levels, which sent /me, /field,
 * /apps, /reports and / to "estimate".
 */
export function helpModuleFor(pathname: string, search = ""): string {
  return screenForPath(pathname, search)?.module ?? "home";
}

/** Resolve a user's mode for a module from their stored rows. */
export function resolveHelpMode(rows: Record<string, HelpMode>, moduleId: string): HelpMode {
  return rows[helpModuleId(moduleId)] ?? rows[GLOBAL_HELP_MODULE] ?? DEFAULT_HELP_MODE;
}

/** Modules that get their own row in My settings, with display names. */
export const HELP_MODULES: { id: string; label: string }[] = [
  { id: "home", label: "Shop desk" },
  { id: "me", label: "ME" },
  { id: "estimate", label: "Estimate" },
  { id: "job", label: "Job" },
  { id: "time", label: "Time" },
  { id: "expense", label: "Expense" },
  { id: "storage", label: "Sandbox" },
  { id: "apps", label: "Apps" },
  { id: "chat", label: "Chat" },
  { id: "report", label: "Report" },
  { id: "account", label: "Account" },
  { id: "crok", label: "CROKPIT" },
  { id: "material", label: "Material" },
  { id: "crm", label: "CRM" },
  { id: "labor", label: "Labor" },
  { id: "software", label: "Software" },
  { id: "company-map", label: "Company Map" },
  { id: "engineering", label: "CROK Vault" },
  { id: "manufacture", label: "Manufacture" },
  { id: "receiving", label: "Receiving" },
  { id: "shipping", label: "Shipping" },
  { id: "surveys", label: "Surveys" },
  { id: "banners", label: "Banners" },
];

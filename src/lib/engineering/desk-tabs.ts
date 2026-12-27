import { parseVaultIdList, vaultId } from "./vault-library-nav.ts";

/**
 * CROK Vault header tabs: Library, Compare, and Settings.
 * Library was Drawings. Checked out was its own tab (id "checkout", and before
 * that Browse). Old ?tab=checkout, ?tab=browse, and /engineering/checkout links
 * still work: they open Library with Checkout = Checked out.
 * Keep, Holds, Purge, Import, Structure, and Title block live under Settings.
 * A saved Engineering level still decides which of those six show.
 */

export type EngineeringTop = "library" | "compare" | "settings";
type HeaderTop = "library" | "compare";
export type VaultCheckoutFilter = "out" | "mine";

/** New tab ids and the old ones from before the CROK Vault rename. */
const TOP_ALIAS: Record<string, HeaderTop> = {
  library: "library",
  drawings: "library",
  compare: "compare",
};

const CHECKOUT_ALIAS = new Set(["checkout", "browse", "checked-out", "checked_out", "checked out"]);

export type EngineeringSection = "keep" | "holds" | "purge" | "import" | "structure" | "title";

export type EngineeringSearch = {
  tab?: EngineeringTop;
  section?: EngineeringSection;
  checkout?: VaultCheckoutFilter;
  compareA?: string;
  compareB?: string;
  compareARev?: string;
  compareBRev?: string;
  /** Root-to-leaf folder ids, comma-separated. */
  folder?: string;
  /** Expanded tree nodes, comma-separated. */
  expand?: string;
  /** Drawing opened from the library. */
  file?: string;
  /** Preview of `file`. Absent opens the file record. */
  view?: "preview";
};

export type EngineeringTabFlags = {
  canView: boolean;
  canSettings: boolean;
  canIssue: boolean;
};

const SECTION_ALIAS: Record<string, EngineeringSection> = {
  keep: "keep",
  holds: "holds",
  hold: "holds",
  purge: "purge",
  import: "import",
  structure: "structure",
  title: "title",
  "title-block": "title",
  titleblock: "title",
  title_block: "title",
};

export const ENGINEERING_SETTINGS_KEY = "crok.engineering.settings";

const SECTIONS: { id: EngineeringSection; label: string; gate: "settings" | "issue" }[] = [
  { id: "keep", label: "Keep", gate: "settings" },
  { id: "holds", label: "Holds", gate: "settings" },
  { id: "purge", label: "Purge", gate: "settings" },
  { id: "import", label: "Import", gate: "issue" },
  { id: "structure", label: "Structure", gate: "issue" },
  { id: "title", label: "Title block", gate: "settings" },
];

function keyOf(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().toLowerCase().replace(/\s+/g, "-");
}

export function engineeringTop(raw: unknown): HeaderTop | null {
  if (typeof raw !== "string") return null;
  return TOP_ALIAS[keyOf(raw)] ?? null;
}

export function engineeringSection(raw: unknown): EngineeringSection | null {
  if (typeof raw !== "string") return null;
  return SECTION_ALIAS[keyOf(raw)] ?? null;
}

export function vaultCheckoutFilter(raw: unknown): VaultCheckoutFilter | undefined {
  const key = keyOf(raw);
  if (key === "out" || key === "checked-out" || key === "checked_out") return "out";
  if (key === "mine" || key === "me") return "mine";
  return undefined;
}

function isCheckoutLink(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  return CHECKOUT_ALIAS.has(raw.trim().toLowerCase()) || CHECKOUT_ALIAS.has(keyOf(raw));
}

function compareId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  return value && value.length <= 80 ? value : undefined;
}

function compareFields(raw: Record<string, unknown>): Pick<EngineeringSearch, "compareA" | "compareB" | "compareARev" | "compareBRev"> {
  const compareA = compareId(raw.compareA ?? raw.a);
  const compareB = compareId(raw.compareB ?? raw.b);
  const compareARev = compareId(raw.compareARev ?? raw.aRev);
  const compareBRev = compareId(raw.compareBRev ?? raw.bRev);
  return {
    ...(compareA ? { compareA } : {}),
    ...(compareB ? { compareB } : {}),
    ...(compareARev ? { compareARev } : {}),
    ...(compareBRev ? { compareBRev } : {}),
  };
}

function libraryPlace(raw: Record<string, unknown>): Pick<EngineeringSearch, "folder" | "expand" | "file" | "view"> {
  const path = parseVaultIdList(raw.folder);
  const expand = parseVaultIdList(raw.expand);
  const file = vaultId(raw.file);
  const view = raw.view === "preview" ? "preview" : undefined;
  return {
    ...(path.length ? { folder: path.join(",") } : {}),
    ...(expand.length ? { expand: expand.join(",") } : {}),
    ...(file ? { file } : {}),
    ...(file && view ? { view } : {}),
  };
}

function librarySearch(raw: Record<string, unknown>, tab?: "library"): EngineeringSearch {
  const checkout = vaultCheckoutFilter(raw.checkout) ?? (isCheckoutLink(raw.tab) ? "out" : undefined);
  return {
    ...(tab ? { tab } : {}),
    ...(checkout ? { checkout } : {}),
    ...libraryPlace(raw),
  };
}

/** Search on /engineering. An old tab id opens Settings on that sub-tab. */
export function engineeringSearch(raw: Record<string, unknown>): EngineeringSearch {
  const legacy = engineeringSection(raw.tab);
  if (legacy) return { tab: "settings", section: legacy };
  if (raw.tab === "settings") {
    const section = engineeringSection(raw.section);
    return section ? { tab: "settings", section } : { tab: "settings" };
  }
  if (isCheckoutLink(raw.tab)) return { tab: "library", checkout: "out", ...libraryPlace(raw) };
  const top = engineeringTop(raw.tab);
  if (top === "compare") return { tab: "compare", ...compareFields(raw) };
  if (top === "library") return librarySearch(raw, "library");
  const checkout = vaultCheckoutFilter(raw.checkout);
  if (checkout) return { checkout, ...libraryPlace(raw) };
  const section = engineeringSection(raw.section);
  if (section) return { tab: "settings", section };
  const place = libraryPlace(raw);
  if (place.folder || place.expand || place.file) return place;
  return {};
}

/** /engineering/keep and the other old paths. Unknown tails still land on the desk. */
export function engineeringPathSearch(splat: string): EngineeringSearch {
  const parts = splat.split("/").filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  const head = parts[0] ?? "";
  if (isCheckoutLink(head)) return { tab: "library", checkout: "out" };
  const top = engineeringTop(head);
  if (top === "compare") return { tab: "compare" };
  if (top === "library") return { tab: "library" };
  if (head === "settings" || head === "setting") {
    const section = engineeringSection(parts[1]);
    return section ? { tab: "settings", section } : { tab: "settings" };
  }
  const section = engineeringSection(head);
  if (section) return { tab: "settings", section };
  return {};
}

export function engineeringTabs(flags: EngineeringTabFlags): {
  top: { id: EngineeringTop; label: string }[];
  settings: { id: EngineeringSection; label: string }[];
} {
  const settings = SECTIONS.filter((row) => (row.gate === "issue" ? flags.canIssue : flags.canSettings)).map(
    ({ id, label }) => ({ id, label }),
  );
  const top: { id: EngineeringTop; label: string }[] = [];
  if (flags.canView) top.push({ id: "library", label: "Library" }, { id: "compare", label: "Compare" });
  if (settings.length) top.push({ id: "settings", label: "Settings" });
  return { top, settings };
}

export function pickTop(
  tabs: readonly { id: EngineeringTop }[],
  requested: EngineeringTop | undefined,
): EngineeringTop | null {
  if (!tabs.length) return null;
  if (requested && tabs.some((row) => row.id === requested)) return requested;
  return tabs[0]!.id;
}

/** Explicit section, then the last one this browser used, then the first one this person can see. */
export function pickSection(
  tabs: readonly { id: EngineeringSection }[],
  requested: EngineeringSection | undefined,
  remembered: EngineeringSection | null,
): EngineeringSection | null {
  if (!tabs.length) return null;
  if (requested && tabs.some((row) => row.id === requested)) return requested;
  if (remembered && tabs.some((row) => row.id === remembered)) return remembered;
  return tabs[0]!.id;
}

type TabStore = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
};

export function readSettingsSection(storage: TabStore | null): EngineeringSection | null {
  try {
    return engineeringSection(storage?.getItem(ENGINEERING_SETTINGS_KEY));
  } catch {
    return null;
  }
}

export function writeSettingsSection(storage: TabStore | null, section: EngineeringSection) {
  try {
    storage?.setItem(ENGINEERING_SETTINGS_KEY, section);
  } catch {
    /* private mode */
  }
}

/**
 * Open tab: heavier type and an underline. Closed tab: neither.
 * Fill and ink stay, and they are not the only difference.
 */
export function deskTabClass(selected: boolean): string {
  const mark = selected ? "font-semibold underline decoration-2 underline-offset-4" : "font-medium no-underline";
  const ink = selected ? "border-border bg-surface text-fg" : "border-transparent text-muted";
  return `h-8 rounded-t-sm border border-b-0 px-3 text-xs ${mark} ${ink}`;
}

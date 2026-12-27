import {
  PALETTE_SAFE_BASE,
  bootExtras,
  extraVars,
  paletteSafe,
  presentTheme,
} from "./theme-cvd.ts";

export type Palette = {
  bg: string;
  surface: string;
  raised: string;
  fg: string;
  muted: string;
  subtle: string;
  primary: string;
  primaryFg: string;
  border: string;
  borderStrong: string;
  ok: string;
  warn: string;
  danger: string;
  assist: string;
};

export const THEME_SLOTS = ["1", "2", "3", "4", "5", "custom", "safe"] as const;
export type ThemeSlot = (typeof THEME_SLOTS)[number];

export const THEME_VARS: { key: keyof Palette; css: string; label: string }[] = [
  { key: "bg", css: "--color-bg", label: "Page" },
  { key: "surface", css: "--color-surface", label: "Panels" },
  { key: "raised", css: "--color-raised", label: "Raised" },
  { key: "fg", css: "--color-fg", label: "Text" },
  { key: "muted", css: "--color-muted", label: "Muted text" },
  { key: "subtle", css: "--color-subtle", label: "Subtle text" },
  { key: "primary", css: "--color-primary", label: "Buttons" },
  { key: "primaryFg", css: "--color-primary-fg", label: "Button text" },
  { key: "border", css: "--color-border", label: "Lines" },
  { key: "borderStrong", css: "--color-border-strong", label: "Strong lines" },
  { key: "ok", css: "--color-ok", label: "OK" },
  { key: "warn", css: "--color-warn", label: "Warn" },
  { key: "danger", css: "--color-danger", label: "Danger" },
  { key: "assist", css: "--color-assist", label: "Helper" },
];

/** Current shop graphite — always the safety default. */
export const PALETTE_1: Palette = {
  bg: "#0c0e11",
  surface: "#15181d",
  raised: "#1c2128",
  fg: "#ececea",
  muted: "#8b9198",
  subtle: "#6a7178",
  primary: "#c8ccd4",
  primaryFg: "#0c0e11",
  border: "#2a3038",
  borderStrong: "#3a424c",
  ok: "#7d9b84",
  warn: "#c4b08a",
  danger: "#c17a72",
  assist: "#b7c0c8",
};

export const PALETTES: Record<Exclude<ThemeSlot, "custom">, Palette> = {
  "1": PALETTE_1,
  "2": {
    bg: "#f3f1ec",
    surface: "#fffcf7",
    raised: "#e7e1d4",
    fg: "#1b1914",
    muted: "#534e45",
    subtle: "#6e685e",
    primary: "#1b1914",
    primaryFg: "#f3f1ec",
    border: "#ddd4c6",
    borderStrong: "#c4bbaa",
    ok: "#1f6b3a",
    warn: "#8a5a10",
    danger: "#8d3a34",
    assist: "#3d5560",
  },
  "3": {
    bg: "#0b1220",
    surface: "#121a2b",
    raised: "#1a2438",
    fg: "#e8eef8",
    muted: "#8b9bb0",
    subtle: "#6b7c92",
    primary: "#7aa2e8",
    primaryFg: "#0b1220",
    border: "#243044",
    borderStrong: "#354660",
    ok: "#7d9b84",
    warn: "#c4b08a",
    danger: "#c17a72",
    assist: "#8fb0d8",
  },
  "4": {
    bg: "#10140f",
    surface: "#171c16",
    raised: "#1e251d",
    fg: "#e6eee4",
    muted: "#8a9686",
    subtle: "#6d7869",
    primary: "#9cba8c",
    primaryFg: "#10140f",
    border: "#2a3328",
    borderStrong: "#3c4738",
    ok: "#8fbf7a",
    warn: "#c4b08a",
    danger: "#c17a72",
    assist: "#a8c09c",
  },
  "5": {
    bg: "#16110e",
    surface: "#1e1814",
    raised: "#271f1a",
    fg: "#f0e6da",
    muted: "#a09080",
    subtle: "#7d6e60",
    primary: "#d4a574",
    primaryFg: "#16110e",
    border: "#3a3028",
    borderStrong: "#4e4238",
    ok: "#7d9b84",
    warn: "#d4b07a",
    danger: "#c17a72",
    assist: "#c4b09a",
  },
  get safe() {
    return paletteSafe();
  },
};

export const PALETTE_LABELS: Record<ThemeSlot, string> = {
  "1": "Graphite",
  "2": "Paper",
  "3": "Navy",
  "4": "Shop green",
  "5": "Umber",
  custom: "Custom",
  safe: "Color-blind safe",
};

export function normalizeHex(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  const m = /^#?([0-9a-f]{6})$/.exec(s) || /^#?([0-9a-f]{3})$/.exec(s);
  if (!m) return null;
  if (m[1].length === 3) {
    const [a, b, c] = m[1];
    return `#${a}${a}${b}${b}${c}${c}`;
  }
  return `#${m[1]}`;
}

function rgb(hex: string): [number, number, number] | null {
  const n = normalizeHex(hex);
  if (!n) return null;
  return [
    Number.parseInt(n.slice(1, 3), 16),
    Number.parseInt(n.slice(3, 5), 16),
    Number.parseInt(n.slice(5, 7), 16),
  ];
}

function lin(c: number) {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function contrastRatio(a: string, b: string): number {
  const A = rgb(a);
  const B = rgb(b);
  if (!A || !B) return 1;
  const L1 = 0.2126 * lin(A[0]) + 0.7152 * lin(A[1]) + 0.0722 * lin(A[2]);
  const L2 = 0.2126 * lin(B[0]) + 0.7152 * lin(B[1]) + 0.0722 * lin(B[2]);
  const hi = Math.max(L1, L2);
  const lo = Math.min(L1, L2);
  return (hi + 0.05) / (lo + 0.05);
}

export type ContrastHit = { pair: string; ratio: number; exact: boolean; warn: boolean };

const PAIRS: { a: keyof Palette; b: keyof Palette; label: string; min: number }[] = [
  { a: "fg", b: "bg", label: "Text on page", min: 4.5 },
  { a: "fg", b: "surface", label: "Text on panels", min: 4.5 },
  { a: "fg", b: "raised", label: "Text on raised", min: 3 },
  { a: "muted", b: "bg", label: "Muted on page", min: 3 },
  { a: "primaryFg", b: "primary", label: "Button text", min: 4.5 },
];

export function contrastReport(p: Palette): ContrastHit[] {
  return PAIRS.map((x) => {
    const left = normalizeHex(p[x.a]) || "";
    const right = normalizeHex(p[x.b]) || "";
    const exact = Boolean(left && right && left === right);
    const ratio = contrastRatio(p[x.a], p[x.b]);
    return { pair: x.label, ratio, exact, warn: exact || ratio < x.min };
  });
}

export function blocksSave(hits: ContrastHit[]) {
  return hits.some((h) => h.exact);
}

export function parsePalette(raw: unknown): Palette {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = { ...PALETTE_1 };
  for (const k of Object.keys(out) as (keyof Palette)[]) {
    const n = typeof obj[k] === "string" ? normalizeHex(obj[k]) : null;
    if (n) out[k] = n;
  }
  return out;
}

/** Light paper versus the dark shop palettes. Used for native form controls. */
export function colorSchemeFor(bg: string): "light" | "dark" {
  const parts = rgb(bg);
  if (!parts) return "dark";
  const L = (0.2126 * parts[0] + 0.7152 * parts[1] + 0.0722 * parts[2]) / 255;
  return L > 0.62 ? "light" : "dark";
}

export function paletteFor(slot: ThemeSlot, custom?: Palette | null): Palette {
  if (slot === "custom") return custom ?? PALETTE_1;
  // The safe tile paints from the base so the overlay runs once.
  if (slot === "safe") return PALETTE_SAFE_BASE;
  return PALETTES[slot];
}

export const THEME_STORE = "crok.theme.v1";
/** Previous browser key. Read once and copied onto THEME_STORE. */
export const LEGACY_THEME_STORE = "boss.theme.v1";

/**
 * Paint the saved desk colors before the app loads.
 * The CROK key wins. When it is absent, the previous key is copied forward
 * so an existing preference still paints, then later saves stay on the new key.
 * The marketing page keeps its own theme and is left alone.
 */
export function themeBootScript(): string {
  const key = JSON.stringify(THEME_STORE);
  const legacy = JSON.stringify(LEGACY_THEME_STORE);
  const map = JSON.stringify(Object.fromEntries(THEME_VARS.map((v) => [v.key, v.css])));
  const extra = JSON.stringify({
    info: "--color-info",
    umber: "--color-umber",
    diffAdd: "--color-diff-add",
    diffRemove: "--color-diff-remove",
    diffSame: "--color-diff-same",
    diffInk: "--color-diff-ink",
    pto: "--color-pto",
    ptoInk: "--color-pto-ink",
    stageOk: "--color-stage-ok",
    stageOkInk: "--color-stage-ok-ink",
    stageFailed: "--color-stage-failed",
    stageFailedInk: "--color-stage-failed-ink",
    stageRunning: "--color-stage-running",
    stageRunningInk: "--color-stage-running-ink",
    stageSkipped: "--color-stage-skipped",
    stageSkippedInk: "--color-stage-skipped-ink",
    stageUnknown: "--color-stage-unknown",
    stageUnknownInk: "--color-stage-unknown-ink",
  });
  return `(function(){try{if(location.pathname==="/")return;var key=${key};var raw=localStorage.getItem(key);if(raw===null){var old=localStorage.getItem(${legacy});if(old!==null){raw=old;try{localStorage.setItem(key,old)}catch(e){}}}var p=JSON.parse(raw||"");if(!p||!p.bg)return;var el=document.documentElement;var s=el.style;var m=${map};for(var name in m)if(p[name])s.setProperty(m[name],p[name]);var extra=${extra};for(var k in extra)if(typeof p[k]==="string")s.setProperty(extra[k],p[k]);if(Array.isArray(p.chart))for(var i=0;i<p.chart.length;i++)s.setProperty("--color-chart-"+(i+1),p.chart[i]);if(Array.isArray(p.schedule))for(var j=0;j<p.schedule.length;j++)s.setProperty("--color-schedule-"+(j+1),p.schedule[j]);if(p.colorBlind)el.setAttribute("data-cvd","on");else el.removeAttribute("data-cvd");s.backgroundColor=p.bg;s.color=p.fg||"";var hex=String(p.bg).replace("#","");if(hex.length===6){var r=parseInt(hex.slice(0,2),16),g=parseInt(hex.slice(2,4),16),b=parseInt(hex.slice(4,6),16);var L=(0.2126*r+0.7152*g+0.0722*b)/255;s.setProperty("color-scheme",L>0.62?"light":"dark")}}catch(e){}})();`;
}

export function applyPalette(p: Palette, persist = true, colorBlind = false) {
  if (typeof document === "undefined") return;
  const painted = presentTheme(p, colorBlind);
  const root = document.documentElement;
  for (const v of THEME_VARS) root.style.setProperty(v.css, painted.palette[v.key]);
  for (const [name, value] of Object.entries(extraVars(painted.extras))) root.style.setProperty(name, value);
  if (colorBlind) root.setAttribute("data-cvd", "on");
  else root.removeAttribute("data-cvd");
  root.style.setProperty("color-scheme", colorSchemeFor(painted.palette.bg));
  try {
    window.dispatchEvent(new Event("crok-theme"));
  } catch {
    /* no window in a stub */
  }
  if (!persist) return;
  try {
    localStorage.setItem(
      THEME_STORE,
      JSON.stringify({ ...painted.palette, colorBlind, ...bootExtras(painted.extras) }),
    );
  } catch {
    /* private mode */
  }
}

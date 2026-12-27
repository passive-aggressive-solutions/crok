/**
 * Color-blind safe overlay. Okabe–Ito hues, tuned per palette so text stays
 * at 4.5:1 and lines at 3:1. The switch sits on any palette. Graphite stays
 * the restore default.
 */
import { contrastRatio, normalizeHex, type Palette } from "./theme.ts";

export const OKABE = {
  blue: "#0072B2",
  sky: "#56B4E9",
  orange: "#E69F00",
  vermillion: "#D55E00",
  yellow: "#F0E442",
  purple: "#CC79A7",
} as const;

/** Drawing sheet the compare canvas paints on. Strokes are tuned against this, not the desk. */
export const DIFF_PAPER = "#f4f1ea";

const INK_DARK = "#0c0e11";
const INK_LIGHT = "#f7f5f0";

export type ThemeExtras = {
  info: string;
  umber: string;
  diffAdd: string;
  diffRemove: string;
  diffSame: string;
  diffInk: string;
  pto: string;
  ptoInk: string;
  stageOk: string;
  stageOkInk: string;
  stageFailed: string;
  stageFailedInk: string;
  stageRunning: string;
  stageRunningInk: string;
  stageSkipped: string;
  stageSkippedInk: string;
  stageUnknown: string;
  stageUnknownInk: string;
  chart: string[];
  schedule: string[];
  scheduleInk: string[];
};

type Lab = [number, number, number];

function rgbOf(hex: string): [number, number, number] | null {
  const n = normalizeHex(hex);
  if (!n) return null;
  return [
    Number.parseInt(n.slice(1, 3), 16),
    Number.parseInt(n.slice(3, 5), 16),
    Number.parseInt(n.slice(5, 7), 16),
  ];
}

function hexOf(r: number, g: number, b: number): string {
  const c = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

function srgbToLinear(c: number) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c: number) {
  const x = Math.max(0, Math.min(1, c));
  const s = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
  return Math.round(s * 255);
}

function labOf(hex: string): Lab {
  const rgb = rgbOf(hex) ?? [0, 0, 0];
  const R = srgbToLinear(rgb[0]);
  const G = srgbToLinear(rgb[1]);
  const B = srgbToLinear(rgb[2]);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function linearOf(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function inGamut(channels: [number, number, number]) {
  return channels.every((c) => c >= -0.001 && c <= 1.001);
}

/** Keep the OKLab hue. Pull chroma in until the color fits sRGB. */
export function labToHex(L: number, a: number, b: number): string {
  let scale = 1;
  let channels = linearOf(L, a, b);
  for (let i = 0; i < 18 && !inGamut(channels); i += 1) {
    scale *= 0.82;
    channels = linearOf(L, a * scale, b * scale);
  }
  return hexOf(linearToSrgb(channels[0]), linearToSrgb(channels[1]), linearToSrgb(channels[2]));
}

export function inkFor(fill: string): string {
  return contrastRatio(INK_DARK, fill) >= contrastRatio(INK_LIGHT, fill) ? INK_DARK : INK_LIGHT;
}

function minContrast(hex: string, backgrounds: string[]) {
  let min = Number.POSITIVE_INFINITY;
  for (const bg of backgrounds) min = Math.min(min, contrastRatio(hex, bg));
  return min;
}

type TuneOpts = {
  backgrounds: string[];
  min: number;
  ink?: string;
  inkMin?: number;
  neutralize?: boolean;
};

/**
 * Move lightness, keeping hue, until the color clears `min` on every
 * background and the ink clears `inkMin` on the color. The closest passing
 * lightness wins. If none pass, the best effort still favors the text pair.
 */
export function tune(seed: string, opts: TuneOpts): string {
  const [L0, a0, b0] = labOf(seed);
  const a = opts.neutralize ? 0 : a0;
  const b = opts.neutralize ? 0 : b0;
  const inkMin = opts.inkMin ?? opts.min;
  let best = labToHex(L0, a, b);
  let bestScore = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i <= 80; i += 1) {
    const L = 0.02 + (0.97 - 0.02) * (i / 80);
    const hex = labToHex(L, a, b);
    const text = minContrast(hex, opts.backgrounds);
    const ink = opts.ink ? contrastRatio(hex, opts.ink) : inkMin;
    const pass = text + 1e-6 >= opts.min && ink + 1e-6 >= inkMin;
    const score = Math.min(text / opts.min, ink / inkMin);
    const dist = Math.abs(L - L0);
    if (pass) {
      if (!bestScore || bestScore < 1 || dist < bestDist) {
        best = hex;
        bestScore = Math.max(score, 1);
        bestDist = dist;
      }
    } else if (bestScore < 1 && (score > bestScore + 1e-6 || (Math.abs(score - bestScore) < 1e-6 && dist < bestDist))) {
      best = hex;
      bestScore = score;
      bestDist = dist;
    }
  }
  return best;
}

function passes(hex: string, opts: TuneOpts) {
  const inkMin = opts.inkMin ?? opts.min;
  return minContrast(hex, opts.backgrounds) + 1e-6 >= opts.min && (!opts.ink || contrastRatio(hex, opts.ink) + 1e-6 >= inkMin);
}

/** Try the strict pair, then relax raised and the ink before giving up. */
function tuneStatus(seed: string, palette: Palette): string {
  const surfaces = [palette.bg, palette.surface];
  const raised = [...surfaces, palette.raised];
  const attempts: TuneOpts[] = [
    { backgrounds: raised, min: 4.5, ink: palette.primaryFg, inkMin: 4.5 },
    { backgrounds: surfaces, min: 4.5, ink: palette.primaryFg, inkMin: 4.5 },
    { backgrounds: raised, min: 3, ink: palette.primaryFg, inkMin: 4.5 },
    { backgrounds: surfaces, min: 4.5, ink: palette.primaryFg, inkMin: 3 },
    { backgrounds: surfaces, min: 4.5 },
  ];
  for (const opts of attempts) {
    const hex = tune(seed, opts);
    if (passes(hex, opts)) return hex;
  }
  return tune(seed, attempts[4]!);
}

export function hueChroma(hex: string): { hue: number; chroma: number; L: number } {
  const [L, a, b] = labOf(hex);
  return { L, chroma: Math.hypot(a, b), hue: (Math.atan2(b, a) * 180) / Math.PI };
}

/** Green, or a brown/tan that disappears into black. Neutrals are left alone. */
export function unsafeAccent(hex: string): boolean {
  const { hue, chroma, L } = hueChroma(hex);
  if (chroma < 0.035) return false;
  const deg = (hue + 360) % 360;
  // OKLab: +b is yellow, -b is blue, +a is red, -a is green.
  // Green sits near 180°. A muddy tan is low-chroma and warm. Vivid orange stays.
  const green = deg > 115 && deg < 200;
  const brown = deg > 45 && deg < 110 && L < 0.85 && chroma < 0.11;
  return green || brown;
}

function tuneLine(seed: string, backgrounds: string[], min: number): string {
  return tune(seed, { backgrounds, min, neutralize: true });
}

function strongerLine(line: string, backgrounds: string[], min: number): string {
  const lifted = tuneLine(line, backgrounds, min);
  const base = minContrast(lifted, backgrounds);
  const [L0] = labOf(lifted);
  const lighter = backgrounds.every((bg) => labOf(bg)[0] < 0.55);
  let best = lifted;
  let bestMin = base;
  for (let i = 1; i <= 24; i += 1) {
    const L = lighter ? Math.min(0.92, L0 + i * 0.015) : Math.max(0.08, L0 - i * 0.015);
    const hex = labToHex(L, 0, 0);
    const score = minContrast(hex, backgrounds);
    if (score + 1e-6 >= min && score > bestMin) {
      best = hex;
      bestMin = score;
    }
  }
  return best;
}

const CHART_SEEDS = [OKABE.blue, OKABE.orange, OKABE.vermillion, OKABE.purple, OKABE.sky, OKABE.yellow, "#332288", "#117733"];
const SCHEDULE_SEEDS = [OKABE.blue, OKABE.vermillion, OKABE.purple, OKABE.orange, OKABE.sky, "#332288"];

const BOTH_GROUNDS = ["#0c0e11", "#15181d", "#f3f1ec", "#fffcf7"];

function scheduleSet(): { fills: string[]; inks: string[]; pto: string; ptoInk: string } {
  const fills = SCHEDULE_SEEDS.map((seed) =>
    tune(seed, { backgrounds: BOTH_GROUNDS, min: 3, ink: INK_LIGHT, inkMin: 3 }),
  );
  // Prefer an ink that clears 4.5. Retune lightly if the first pass only hit 3:1.
  const tuned = fills.map((fill, i) => {
    const ink = inkFor(fill);
    if (contrastRatio(ink, fill) >= 4.5 && minContrast(fill, BOTH_GROUNDS) >= 3) return fill;
    return tune(SCHEDULE_SEEDS[i]!, { backgrounds: BOTH_GROUNDS, min: 3, ink, inkMin: 4.5 });
  });
  const inks = tuned.map((fill) => inkFor(fill));
  const pto = tune(OKABE.yellow, { backgrounds: BOTH_GROUNDS, min: 3, ink: INK_DARK, inkMin: 4.5 });
  return { fills: tuned, inks, pto, ptoInk: inkFor(pto) };
}

let scheduleMemo: ReturnType<typeof scheduleSet> | null = null;
function schedules() {
  scheduleMemo ??= scheduleSet();
  return scheduleMemo;
}

export function cvdScheduleColor(id: number): string {
  const fills = schedules().fills;
  const index = Math.abs(Math.trunc(id)) % fills.length;
  return fills[index] ?? fills[0]!;
}

export function cvdScheduleInk(id: number): string {
  const inks = schedules().inks;
  const index = Math.abs(Math.trunc(id)) % inks.length;
  return inks[index] ?? INK_LIGHT;
}

export function cvdPtoColor(): string {
  return schedules().pto;
}

export function cvdPtoInk(): string {
  return schedules().ptoInk;
}

const CHART_DEFAULT = ["#8ea6c4", "#7d9b84", "#c4b08a", "#c17a72", "#b39ddb", "#4ec8d4", "#d7c4a3", "#9aa3ad"];

function stagePair(fill: string): { fill: string; ink: string } {
  return { fill, ink: inkFor(fill) };
}

export function defaultExtras(): ThemeExtras {
  const ok = stagePair("#7d9b84");
  const failed = stagePair("#c17a72");
  const running = stagePair("#c4b08a");
  const skipped = stagePair("#6a7178");
  const unknown = stagePair("#8b9198");
  return {
    info: "#8aa0b8",
    umber: "#c4b08a",
    diffAdd: "#067647",
    diffRemove: "#b42318",
    diffSame: "#98a2b3",
    diffInk: "#243038",
    pto: "#000000",
    ptoInk: "#ffffff",
    stageOk: ok.fill,
    stageOkInk: ok.ink,
    stageFailed: failed.fill,
    stageFailedInk: failed.ink,
    stageRunning: running.fill,
    stageRunningInk: running.ink,
    stageSkipped: skipped.fill,
    stageSkippedInk: skipped.ink,
    stageUnknown: unknown.fill,
    stageUnknownInk: unknown.ink,
    chart: [...CHART_DEFAULT],
    schedule: [],
    scheduleInk: [],
  };
}

function chartColors(palette: Palette): string[] {
  const grounds = [palette.bg, palette.surface];
  return CHART_SEEDS.map((seed) => tune(seed, { backgrounds: grounds, min: 3 }));
}

/** High-contrast dark desk, Graphite's structure with the safe status set baked in. */
export const PALETTE_SAFE_BASE: Palette = {
  bg: "#07090d",
  surface: "#121820",
  raised: "#1e2936",
  fg: "#f5f8fc",
  muted: "#c5d0dc",
  subtle: "#9aabbd",
  primary: "#8fd4f8",
  primaryFg: "#071018",
  border: "#4d6278",
  borderStrong: "#7d94ab",
  ok: OKABE.blue,
  warn: OKABE.orange,
  danger: OKABE.vermillion,
  assist: OKABE.purple,
};

export function presentTheme(base: Palette, colorBlind: boolean): { palette: Palette; extras: ThemeExtras } {
  if (!colorBlind) return { palette: { ...base }, extras: defaultExtras() };
  const grounds = [base.bg, base.surface];
  const lines = [base.bg, base.surface, base.raised];
  const palette: Palette = { ...base };
  palette.ok = tuneStatus(OKABE.blue, base);
  palette.warn = tuneStatus(OKABE.orange, base);
  palette.danger = tuneStatus(OKABE.purple, base);
  palette.assist = tuneStatus(OKABE.yellow, base);
  palette.muted = tune(base.muted, { backgrounds: grounds, min: 4.5 });
  palette.subtle = tune(base.subtle, { backgrounds: grounds, min: 4.5 });
  palette.border = tuneLine(base.border, lines, 3);
  palette.borderStrong = strongerLine(palette.border, lines, 3);
  if (
    unsafeAccent(base.primary) ||
    contrastRatio(base.primaryFg, base.primary) < 4.5 ||
    minContrast(base.primary, grounds) < 4.5
  ) {
    palette.primary = tuneStatus(OKABE.sky, { ...base, primary: base.primary });
  }
  const info = tune(OKABE.sky, { backgrounds: lines, min: 3 });
  const umberSeed = labOf(base.bg)[0] > 0.6 ? OKABE.sky : OKABE.yellow;
  const umber = tuneStatus(umberSeed, base);
  const diffAdd = tune(OKABE.blue, { backgrounds: [DIFF_PAPER], min: 4.5 });
  const diffRemove = tune(OKABE.vermillion, { backgrounds: [DIFF_PAPER], min: 4.5 });
  const diffSame = tune("#98a2b3", { backgrounds: [DIFF_PAPER], min: 3, neutralize: true });
  const stageOk = tuneStatus(OKABE.blue, base);
  const stageFailed = tuneStatus(OKABE.purple, base);
  const stageRunning = tuneStatus(OKABE.orange, base);
  const stageSkipped = tune(base.subtle, { backgrounds: grounds, min: 3, neutralize: true });
  const stageUnknown = tune(base.muted, { backgrounds: grounds, min: 3, neutralize: true });
  const sched = schedules();
  return {
    palette,
    extras: {
      info,
      umber,
      diffAdd,
      diffRemove,
      diffSame,
      diffInk: inkFor(DIFF_PAPER) === INK_DARK ? "#243038" : INK_LIGHT,
      pto: sched.pto,
      ptoInk: sched.ptoInk,
      stageOk,
      stageOkInk: inkFor(stageOk),
      stageFailed,
      stageFailedInk: inkFor(stageFailed),
      stageRunning,
      stageRunningInk: inkFor(stageRunning),
      stageSkipped,
      stageSkippedInk: inkFor(stageSkipped),
      stageUnknown,
      stageUnknownInk: inkFor(stageUnknown),
      chart: chartColors(base),
      schedule: sched.fills,
      scheduleInk: sched.inks,
    },
  };
}

export const EXTRA_CSS: Record<keyof Omit<ThemeExtras, "chart" | "schedule" | "scheduleInk">, string> = {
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
};

/** CSS variables for one paint, including chart and schedule series. */
export function extraVars(extras: ThemeExtras): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const key of Object.keys(EXTRA_CSS) as (keyof typeof EXTRA_CSS)[]) {
    vars[EXTRA_CSS[key]] = extras[key];
  }
  extras.chart.forEach((color, i) => {
    vars[`--color-chart-${i + 1}`] = color;
  });
  extras.schedule.forEach((color, i) => {
    vars[`--color-schedule-${i + 1}`] = color;
  });
  extras.scheduleInk.forEach((color, i) => {
    vars[`--color-schedule-ink-${i + 1}`] = color;
  });
  return vars;
}

/** What the boot script stores next to the painted palette. */
export function bootExtras(extras: ThemeExtras): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(EXTRA_CSS) as (keyof typeof EXTRA_CSS)[]) out[key] = extras[key];
  out.chart = extras.chart;
  out.schedule = extras.schedule;
  out.scheduleInk = extras.scheduleInk;
  return out;
}

let safeMemo: Palette | null = null;
export function paletteSafe(): Palette {
  safeMemo ??= presentTheme(PALETTE_SAFE_BASE, true).palette;
  return safeMemo;
}

/**
 * Machado 2009 full-severity matrices (sRGB linear). Used to prove a pair
 * still separates under protanopia and deuteranopia.
 */
export const CVD_MATRIX = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
} as const;

export type CvdKind = keyof typeof CVD_MATRIX;

export function simulateCvd(hex: string, kind: CvdKind): string {
  const rgb = rgbOf(hex) ?? [0, 0, 0];
  const lin = rgb.map((c) => srgbToLinear(c));
  const m = CVD_MATRIX[kind];
  const out = [0, 1, 2].map((row) => m[row]![0]! * lin[0]! + m[row]![1]! * lin[1]! + m[row]![2]! * lin[2]!);
  return hexOf(linearToSrgb(out[0]!), linearToSrgb(out[1]!), linearToSrgb(out[2]!));
}

/** Euclidean distance in OKLab. About 0.02 is a just-noticeable step. */
export function deltaE(a: string, b: string): number {
  const A = labOf(a);
  const B = labOf(b);
  return Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
}

/** Menu chrome when Color-blind safe is on. Cool grays, not umber on black. */
export const RAIL_CVD = {
  bg: "#12161c",
  ink: "#f4f7fb",
  inkDim: "#d5deea",
  muted: "#c5d2e2",
  faint: "#b7c6d8",
  accent: "#f0c14d",
  accentInk: "#1a1404",
  alert: "#56b4e9",
  panel: "#f4f7fb",
  panelInk: "#12161c",
  panelMuted: "#3a4c60",
  panelLine: "#8aa0b8",
} as const;

export function readColorBlind(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  return (raw as { colorBlind?: unknown }).colorBlind === true;
}

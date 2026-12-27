/**
 * Pure PID math for the CROKPIT company-output cockpit.
 *
 * No aliases, no database, no React: `node --test` imports this directly, the server
 * steps the controller with it, and the browser runs the same math for the what-if preview.
 *
 * The plant is a business metaphor. Company output (PV, 0 to 100) is 50 plus the weighted
 * pull of the plant drivers. People scores are shown but carry no weight in the output yet.
 */

export type PidDriver = {
  id: string;
  group: string;
  label: string;
  note: string;
  polarity: 1 | -1;
  fixed: boolean;
  weight: number;
  magnitude: number;
};

export type PidTuning = {
  sp: number;
  kp: number;
  ki: number;
  kd: number;
  /** Largest size of the integral term (I) in output units. Anti-windup clamp. */
  iMax: number;
  /** Largest size of the controller output. */
  outMax: number;
};

export type TuningKey = keyof PidTuning;

export type PidState = { integral: number; error: number | null };

export type PidStep = {
  pv: number;
  sp: number;
  error: number;
  p: number;
  i: number;
  d: number;
  output: number;
  /** True when the output hit outMax and the integral was held. */
  saturated: boolean;
  state: PidState;
};

/** One controller step per hour. The cron calls once per step. */
export const STEP_HOURS = 1;

export const DEFAULT_TUNING: PidTuning = { sp: 72, kp: 1.1, ki: 0.15, kd: 0.4, iMax: 6, outMax: 100 };

export const TUNING_BOUNDS: Record<TuningKey, { min: number; max: number; step: number; label: string; help: string }> = {
  sp: { min: 0, max: 100, step: 1, label: "Setpoint", help: "Company output you are aiming for." },
  kp: { min: 0, max: 3, step: 0.05, label: "Kp", help: "Push now, in proportion to the gap." },
  ki: { min: 0, max: 1, step: 0.01, label: "Ki", help: "Push from a gap that keeps lasting." },
  kd: { min: 0, max: 2, step: 0.05, label: "Kd", help: "Push against how fast the gap is changing." },
  iMax: { min: 0, max: 50, step: 1, label: "I limit", help: "Cap on the lasting-gap push. Stops windup." },
  outMax: { min: 10, max: 100, step: 5, label: "Output limit", help: "Cap on the total push." },
};

export const TUNING_KEYS = Object.keys(TUNING_BOUNDS) as TuningKey[];

export const DRIVERS: Omit<PidDriver, "magnitude">[] = [
  { id: "labor-shortage", group: "Company", label: "Labor shortage", note: "Open calls with nobody to send.", polarity: -1, fixed: false, weight: 14 },
  { id: "retention", group: "Company", label: "Employee retention", note: "People who stay.", polarity: 1, fixed: false, weight: 12 },
  { id: "overtime", group: "Company", label: "Overtime", note: "Hours past 40. Buys output and spends people.", polarity: -1, fixed: false, weight: 8 },
  { id: "hours", group: "Company", label: "Hours worked per week", note: "More hours raise throughput until overtime takes over.", polarity: 1, fixed: false, weight: 7 },
  { id: "recruiters", group: "Company", label: "Recruiter funding", note: "Money aimed at the labor shortage.", polarity: 1, fixed: false, weight: 9 },
  { id: "training", group: "Company", label: "Apprentice bench", note: "People in training. Slow now, capacity later.", polarity: 1, fixed: false, weight: 5 },
  { id: "safety", group: "Environmental", label: "Safety incidents", note: "A bad week stops work.", polarity: -1, fixed: false, weight: 16 },
  { id: "weather", group: "Environmental", label: "Weather days", note: "Lost days. The sky is not a knob.", polarity: -1, fixed: true, weight: 6 },
  { id: "material-cost", group: "Financial", label: "Material cost", note: "Fixed until the price file changes.", polarity: -1, fixed: true, weight: 10 },
  { id: "cash", group: "Financial", label: "Cash on hand", note: "Payroll and material without borrowing.", polarity: 1, fixed: true, weight: 11 },
  { id: "win-rate", group: "Financial", label: "Win rate", note: "Accepted estimates. The inlet to the job plant.", polarity: 1, fixed: false, weight: 9 },
  { id: "backlog", group: "Financial", label: "Backlog", note: "Sold work not yet done.", polarity: 1, fixed: false, weight: 6 },
  { id: "change-orders", group: "Financial", label: "Unpriced changes", note: "Work accounting has not accepted.", polarity: -1, fixed: false, weight: 8 },
  { id: "vendors", group: "Supply Side", label: "Vendor lead time", note: "Fixed by the vendor, not by a slider.", polarity: -1, fixed: true, weight: 7 },
  { id: "freight", group: "Supply Side", label: "Freight reliability", note: "Adjust by paying for a better lane.", polarity: 1, fixed: false, weight: 4 },
];

export const DEFAULT_MAG: Record<string, number> = {
  "labor-shortage": 6, retention: 7, overtime: 3, hours: 5, recruiters: 4, training: 5, safety: 1, weather: 2,
  "material-cost": 5, cash: 6, "win-rate": 5, backlog: 6, "change-orders": 3, vendors: 4, freight: 6,
};

export function clamp(n: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, n));
}

function round(n: number, places = 4) {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

export function driversWith(magnitudes: Map<string, number> | Record<string, number>): PidDriver[] {
  const get = (id: string) => (magnitudes instanceof Map ? magnitudes.get(id) : magnitudes[id]);
  return DRIVERS.map((d) => ({ ...d, magnitude: clamp(get(d.id) ?? DEFAULT_MAG[d.id] ?? 5, 0, 10) }));
}

/** Signed pull of one driver on company output. */
export function contribution(d: Pick<PidDriver, "polarity" | "magnitude" | "weight">) {
  return d.polarity * (d.magnitude / 10) * d.weight;
}

/** Company output (PV), 0 to 100. Person rows (id "person:...") never count. */
export function processValue(drivers: PidDriver[]) {
  const pull = drivers.filter((d) => !d.id.startsWith("person:")).reduce((s, d) => s + contribution(d), 0);
  return clamp(50 + pull, 0, 100);
}

/**
 * One fixed-timestep controller step.
 * - Integral is clamped so |Ki * integral| <= iMax.
 * - Conditional integration: when the output is saturated and the error would push it
 *   further the same way, the integral is held (anti-windup).
 */
export function stepPid(prev: PidState, pv: number, t: PidTuning, dt = STEP_HOURS): PidStep {
  const error = t.sp - pv;
  const p = t.kp * error;
  const d = prev.error == null || dt <= 0 ? 0 : t.kd * ((error - prev.error) / dt);
  const limitI = (integral: number) => (t.ki > 0 ? clamp(integral, -t.iMax / t.ki, t.iMax / t.ki) : 0);
  let integral = limitI(prev.integral + error * dt);
  let raw = p + t.ki * integral + d;
  let saturated = Math.abs(raw) > t.outMax;
  if (saturated && Math.sign(raw) === Math.sign(error)) {
    integral = limitI(prev.integral);
    raw = p + t.ki * integral + d;
    saturated = Math.abs(raw) > t.outMax;
  }
  const i = t.ki * integral;
  const output = clamp(raw, -t.outMax, t.outMax);
  return {
    pv: round(pv), sp: t.sp, error: round(error), p: round(p), i: round(i), d: round(d),
    output: round(output), saturated, state: { integral: round(integral, 6), error: round(error) },
  };
}

/**
 * Illustrative plant response for the what-if preview: each step, company output relaxes
 * toward the driver baseline and moves by `gain` points per 100 of controller output.
 * This is a model, not a forecast. The UI says so.
 */
export const PLANT_MODEL = { relax: 0.15, gain: 4 };

export function simulate(start: PidState, pv0: number, baseline: number, t: PidTuning, steps = 48, model = PLANT_MODEL) {
  const out: PidStep[] = [];
  let state = start;
  let pv = pv0;
  for (let k = 0; k < steps; k++) {
    const s = stepPid(state, pv, t);
    out.push(s);
    state = s.state;
    pv = clamp(pv + model.relax * (baseline - pv) + (model.gain * s.output) / 100, 0, 100);
  }
  return out;
}

export type TuningCheck = { ok: true; tuning: PidTuning } | { ok: false; errors: string[] };

/** Bounds check for a proposed tuning. Never clamps silently. */
export function checkTuning(input: Partial<Record<TuningKey, unknown>>): TuningCheck {
  const errors: string[] = [];
  const tuning = {} as PidTuning;
  for (const k of TUNING_KEYS) {
    const v = input[k];
    const b = TUNING_BOUNDS[k];
    if (typeof v !== "number" || !Number.isFinite(v)) errors.push(`${b.label} must be a number`);
    else if (v < b.min || v > b.max) errors.push(`${b.label} must be between ${b.min} and ${b.max}`);
    else tuning[k] = v;
  }
  return errors.length ? { ok: false, errors } : { ok: true, tuning };
}

export type AuditRow = { kind: "tuning" | "driver"; field: string; old_value: number | null; new_value: number; note: string };

/** One audit row per tuning value that actually changed. */
export function tuningAudit(prev: PidTuning, next: PidTuning, note: string): AuditRow[] {
  return TUNING_KEYS.filter((k) => prev[k] !== next[k]).map((k) => ({
    kind: "tuning", field: k, old_value: prev[k], new_value: next[k], note,
  }));
}

export function driverAudit(id: string, old: number | null, next: number, note = ""): AuditRow[] {
  return old === next ? [] : [{ kind: "driver", field: id, old_value: old, new_value: next, note }];
}

export type Verdict = { headline: string; action: "add" | "ease" | "hold"; reasons: string[] };

/** Plain-English read of a step plus the drivers that explain it. */
export function verdict(step: Pick<PidStep, "pv" | "sp" | "output" | "saturated">, drivers: PidDriver[]): Verdict {
  const action = step.output > 8 ? "add" : step.output < -8 ? "ease" : "hold";
  const gap = step.sp - step.pv;
  const what = action === "add" ? "Add capacity" : action === "ease" ? "Ease off" : "Hold steady";
  const headline = `${what}. Company output is ${step.pv.toFixed(1)}, ${Math.abs(gap).toFixed(1)} ${gap >= 0 ? "below" : "above"} the ${step.sp} target.`;
  const ranked = drivers
    .filter((d) => !d.id.startsWith("person:"))
    .map((d) => ({ d, c: contribution(d) }))
    .sort((a, b) => (gap >= 0 ? a.c - b.c : b.c - a.c));
  const reasons = ranked
    .slice(0, 2)
    .filter((r) => (gap >= 0 ? r.c < 0 : r.c > 0))
    .map((r) => `${r.d.label} ${r.c >= 0 ? "lifts" : "drags"} ${r.c >= 0 ? "+" : ""}${r.c.toFixed(1)}${r.d.fixed ? " (fixed)" : ""}`);
  const lever = ranked.find((r) => !r.d.fixed && (gap >= 0 ? r.c < 0 : r.c > 0));
  if (lever) reasons.push(`Biggest lever you can move: ${lever.d.label}`);
  if (step.saturated) reasons.push("Output is at its limit, so the lasting-gap push is held");
  return { headline, action, reasons };
}

export const RANGES = { "7d": 7, "30d": 30, "90d": 90, "1y": 365 } as const;
export type PidRange = keyof typeof RANGES;

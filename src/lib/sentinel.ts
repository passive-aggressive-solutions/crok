export type SentinelMetric = {
  key: string;
  label: string;
  short?: string;
  group?: string;
  unit?: string;
  description?: string;
  warn?: number | null;
  critical?: number | null;
};

export type SentinelRail = {
  label?: string;
  key?: string;
  watts?: number | null;
  samples?: number;
  errors?: number;
};

export type SentinelSnap = {
  health?: Record<string, unknown>;
  metrics?: SentinelMetric[];
  latest?: { timestamp?: string; values?: Record<string, number | null> };
  power?: {
    profile?: string;
    current?: number;
    average?: number;
    peak?: number;
    last_error?: string | null;
    rails?: SentinelRail[];
  };
  processes?: Array<{
    pid?: number;
    name?: string;
    cpu_pct?: number;
    rss_mb?: number;
    cpu_core?: number;
  }>;
};

export function parseSentinel(stats?: Record<string, string | number>): SentinelSnap | null {
  const raw = stats?.sentinelJson;
  if (typeof raw !== "string" || raw.length < 8) return null;
  try {
    const v = JSON.parse(raw) as SentinelSnap;
    if (!v || typeof v !== "object") return null;
    return v;
  } catch {
    return null;
  }
}

export function metricTone(val: number, m: SentinelMetric): "ok" | "warn" | "danger" | "fg" {
  const unit = (m.unit || "").toLowerCase();
  if (unit === "c" || unit === "°c" || unit === "celsius") {
    if (val >= 85) return "danger";
    if (val >= 70) return "warn";
    if (val >= 45) return "ok";
    return "ok";
  }
  if (m.critical != null && Number.isFinite(m.critical) && val >= m.critical) return "danger";
  if (m.warn != null && Number.isFinite(m.warn) && val >= m.warn) return "warn";
  return "fg";
}

export function formatMetric(val: number, unit?: string) {
  const u = (unit || "").trim();
  const abs = Math.abs(val);
  const n =
    abs >= 100 ? val.toFixed(0) : abs >= 10 ? val.toFixed(1) : abs >= 1 ? val.toFixed(2) : val.toFixed(3);
  return u ? `${n} ${u}` : n;
}

export function groupedMetrics(snap: SentinelSnap) {
  const values = snap.latest?.values ?? {};
  const defs = snap.metrics ?? [];
  const byKey = new Map(defs.map((m) => [m.key, m]));
  const groups = new Map<string, Array<{ m: SentinelMetric; val: number }>>();
  const keys = defs.length ? defs.map((m) => m.key) : Object.keys(values);
  for (const key of keys) {
    const raw = values[key];
    if (typeof raw !== "number" || !Number.isFinite(raw)) continue;
    const m = byKey.get(key) ?? { key, label: key, group: "other" };
    const g = (m.group || "other").trim() || "other";
    const cur = groups.get(g) ?? [];
    cur.push({ m, val: raw });
    groups.set(g, cur);
  }
  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

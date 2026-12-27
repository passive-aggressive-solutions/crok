/**
 * Live tracked devices on the company map: pure rules. No database, no process.env, no network.
 *
 * The tracking server (Traccar) is read on the server only. Whatever devices it lists are shown by
 * their own name; nothing is named in code. Only the safe fields below ever leave the server.
 */

export type TrackedDevice = {
  id: number;
  name: string;
  /** "online", "offline", "unknown", as the tracking server reports it. */
  status: string;
  /** When the tracking server last heard from the device (ISO), or null. */
  lastUpdate: string | null;
  lat: number | null;
  lng: number | null;
  /** When the plotted position was fixed (ISO), or null. */
  fixTime: string | null;
  /** Meters, when reported. */
  accuracy: number | null;
  /** Knots, as the tracking server reports it. */
  speed: number | null;
  /** Degrees, when reported. */
  course: number | null;
  /** Percent 0-100, when the position reports a number. */
  batteryLevel: number | null;
};

export type TrackedDevicesResult =
  | { enabled: false; devices: [] }
  | { enabled: true; configured: false; devices: [] }
  | { enabled: true; configured: true; devices: TrackedDevice[]; error?: string };

/** Answer for anyone who is not the software owner. Says nothing about whether tracking is set up. */
export const TRACKED_NOT_ALLOWED: TrackedDevicesResult = { enabled: false, devices: [] };

export const TRACKED_CACHE_MS = 15_000;
export const TRACKED_STALE_MS = 30 * 60_000;

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null;
}

function intId(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function iso(v: unknown): string | null {
  if (typeof v !== "string" || !v.trim()) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** A usable map point, or null. Rejects out-of-range values and the 0,0 "no fix" point. */
export function validTrackedPoint(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  const a = num(lat);
  const o = num(lng);
  if (a == null || o == null) return null;
  if (a < -90 || a > 90 || o < -180 || o > 180) return null;
  if (a === 0 && o === 0) return null;
  return { lat: a, lng: o };
}

function batteryOf(position: Rec | null): number | null {
  const attrs = position ? rec(position.attributes) : null;
  if (!attrs) return null;
  const b = attrs.batteryLevel;
  // Only a real number counts. Strings, objects, and tokens are ignored.
  if (typeof b !== "number" || !Number.isFinite(b) || b < 0 || b > 100) return null;
  return Math.round(b);
}

function cleanName(v: unknown, id: number): string {
  const s = typeof v === "string" ? v.replace(/[^\p{L}\p{N}\p{P}\p{S}\p{Zs}]/gu, "").trim().slice(0, 120) : "";
  return s || `Device ${id}`;
}

function cleanStatus(v: unknown): string {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  return s === "online" || s === "offline" ? s : "unknown";
}

/**
 * Join the tracking server's device list with its latest positions. Each device keeps its own name.
 * Raw attribute objects (push tokens and the like) are never copied: the result holds only the
 * fields of TrackedDevice. Devices are returned even without a usable position (lat/lng null).
 */
export function mergeTrackedDevices(devicesRaw: unknown, positionsRaw: unknown): TrackedDevice[] {
  const devices = Array.isArray(devicesRaw) ? devicesRaw : [];
  const positions = Array.isArray(positionsRaw) ? positionsRaw : [];
  const byId = new Map<number, Rec>();
  const byDevice = new Map<number, Rec>();
  for (const p of positions) {
    const r = rec(p);
    if (!r) continue;
    const pid = intId(r.id);
    const did = intId(r.deviceId);
    if (pid != null) byId.set(pid, r);
    if (did != null) byDevice.set(did, r);
  }
  const out: TrackedDevice[] = [];
  const seen = new Set<number>();
  for (const d of devices) {
    const r = rec(d);
    if (!r) continue;
    const id = intId(r.id);
    if (id == null || seen.has(id)) continue;
    seen.add(id);
    const linked = intId(r.positionId);
    let pos = linked != null ? byId.get(linked) ?? null : null;
    if (pos && intId(pos.deviceId) != null && intId(pos.deviceId) !== id) pos = null;
    if (!pos) pos = byDevice.get(id) ?? null;
    const point = pos && pos.valid !== false ? validTrackedPoint(pos.latitude, pos.longitude) : null;
    out.push({
      id,
      name: cleanName(r.name, id),
      status: cleanStatus(r.status),
      lastUpdate: iso(r.lastUpdate) ?? (pos ? iso(pos.serverTime) : null),
      lat: point ? point.lat : null,
      lng: point ? point.lng : null,
      fixTime: point && pos ? iso(pos.fixTime) ?? iso(pos.deviceTime) : null,
      accuracy: point && pos ? num(pos.accuracy) : null,
      speed: point && pos ? num(pos.speed) : null,
      course: point && pos ? num(pos.course) : null,
      batteryLevel: batteryOf(pos),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

/** Offline, or not heard from for a while. Used to dim the marker; the status word is shown too. */
export function trackedDeviceStale(d: Pick<TrackedDevice, "status" | "lastUpdate" | "fixTime">, now = Date.now()): boolean {
  if (d.status !== "online") return true;
  const t = Date.parse(d.lastUpdate ?? d.fixTime ?? "");
  return Number.isFinite(t) ? now - t > TRACKED_STALE_MS : false;
}

/** "online" / "offline" / "unknown" as a short word for the list and tooltip. */
export function trackedStatusWord(d: Pick<TrackedDevice, "status" | "lastUpdate" | "fixTime">, now = Date.now()): string {
  if (d.status === "offline") return "Offline";
  if (d.status !== "online") return "Unknown";
  return trackedDeviceStale(d, now) ? "Online, not recent" : "Online";
}

/** Last seen in Eastern time, e.g. "Dec 18, 3:24 PM ET". */
export function trackedLastSeenText(d: Pick<TrackedDevice, "lastUpdate" | "fixTime">): string {
  const raw = d.lastUpdate ?? d.fixTime;
  const t = raw ? Date.parse(raw) : NaN;
  if (!Number.isFinite(t)) return "Never reported";
  const text = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(t));
  return `${text} ET`;
}

/** Tooltip / list detail line: status, last seen, battery when known. */
export function trackedDeviceDetail(d: TrackedDevice, now = Date.now()): string {
  const parts = [trackedStatusWord(d, now), `Last seen ${trackedLastSeenText(d)}`];
  if (d.batteryLevel != null) parts.push(`Battery ${d.batteryLevel}%`);
  if (d.lat == null || d.lng == null) parts.push("No position");
  return parts.join(" · ");
}

/** Devices that have a usable position and can be drawn. */
export function plottedDevices(devices: TrackedDevice[] | undefined): TrackedDevice[] {
  return (devices ?? []).filter((d) => d.lat != null && d.lng != null);
}

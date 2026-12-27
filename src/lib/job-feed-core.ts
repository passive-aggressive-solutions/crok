/**
 * Public job-feed rules. Pure: no database, no network, no aliases.
 * `node --test` imports this file directly.
 *
 * Phase 1 reads official ATS board APIs (Greenhouse, Lever, Ashby) and the
 * USAJOBS Search API. schema.org page crawls and NLx are adapter slots only.
 * Aggregator boards (Indeed, LinkedIn, ZipRecruiter, Glassdoor, and the rest
 * of the block list) are refused. Listings keep a short plain summary and
 * link out to apply. Full descriptions are not stored.
 *
 * The public list and detail pages are an intentional exception to the
 * signed-in rule, the same way the careers landing page is. Admin stays
 * behind Owner/Admin.
 */
import { US_STATE_CODES, US_STATES } from "./recruit-core.ts";

export const FEED_SOURCES = ["greenhouse", "lever", "ashby", "usajobs", "jsonld", "schema_org", "nlx"] as const;
export type FeedSource = (typeof FEED_SOURCES)[number];

export const FETCH_SOURCES = ["greenhouse", "lever", "ashby", "usajobs"] as const;
export type FetchSource = (typeof FETCH_SOURCES)[number];

export const WORKPLACES = ["onsite", "hybrid", "remote"] as const;
export type Workplace = (typeof WORKPLACES)[number];

export const PAY_UNITS = ["", "hour", "week", "month", "year"] as const;
export type PayUnit = (typeof PAY_UNITS)[number];

export const SUMMARY_MAX = 480;
export const FEED_PAGE_SIZE = 25;
export const FEED_MAX_PAGE = 400;
/** Saved jobs shown for one board on Recruit → Job feed. */
export const BOARD_JOBS_PAGE_SIZE = 25;

/** Identifies CROK on every outbound request. Contact URL, not an email address. */
export function feedUserAgent(contactUrl?: string | null): string {
  const raw = (contactUrl ?? "").trim() || "https://careers.crok.us.com/jobs";
  const url = raw.replace(/[\r\n\s]/g, "").slice(0, 200);
  return `CROK-Recruit/1.0 (+${url})`;
}

const AGGREGATORS = [
  "indeed.com",
  "linkedin.com",
  "ziprecruiter.com",
  "glassdoor.com",
  "simplyhired.com",
  "monster.com",
  "careerbuilder.com",
  "dice.com",
  "simplyhired.co.uk",
];

/** True for an aggregator host or any subdomain of one. */
export function hostBlocked(hostname: string | null | undefined): boolean {
  const host = (hostname ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (!host) return false;
  return AGGREGATORS.some((name) => host === name || host.endsWith(`.${name}`));
}

export function backoffMs(attempt: number): number {
  const n = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  return Math.min(8000, 1000 * 2 ** n);
}

/** Per-host gap. Tests pass a clock and a sleep. */
export class HostGate {
  private next = new Map<string, number>();
  private minMs: number;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  constructor(minMs: number, now: () => number, sleep: (ms: number) => Promise<void>) {
    this.minMs = minMs;
    this.now = now;
    this.sleep = sleep;
  }

  async wait(host: string): Promise<void> {
    const key = host.toLowerCase();
    const t = this.now();
    const at = this.next.get(key) ?? t;
    const delay = Math.max(0, at - t);
    this.next.set(key, Math.max(at, t) + this.minMs);
    if (delay > 0) await this.sleep(delay);
  }
}

/**
 * robots.txt allow test for a future careers-page crawl.
 * Official JSON APIs do not use this. A group for our agent wins over `*`.
 * Longest matching path wins. Empty Disallow means allow. Default is allow.
 */
export function robotsAllows(body: string, path: string, agent = "CROK-Recruit"): boolean {
  const groups = parseRobots(body);
  const specific = groups.filter((g) => g.agents.some((a) => a !== "*" && agent.toLowerCase().includes(a)));
  const star = groups.filter((g) => g.agents.includes("*"));
  const rules = (specific.length ? specific : star).flatMap((g) => g.rules);
  const target = path.startsWith("/") ? path : `/${path}`;
  let best: { len: number; allow: boolean } | null = null;
  for (const rule of rules) {
    if (rule.path === "") continue;
    const prefix = rule.path.endsWith("$") ? rule.path.slice(0, -1) : rule.path;
    const exact = rule.path.endsWith("$");
    const hit = exact ? target === prefix : target.startsWith(prefix);
    if (!hit) continue;
    if (!best || prefix.length > best.len) best = { len: prefix.length, allow: rule.allow };
  }
  return best ? best.allow : true;
}

type RobotRule = { allow: boolean; path: string };
function parseRobots(body: string): { agents: string[]; rules: RobotRule[] }[] {
  const groups: { agents: string[]; rules: RobotRule[] }[] = [];
  let agents: string[] = [];
  let rules: RobotRule[] = [];
  const flush = () => {
    if (agents.length) groups.push({ agents, rules });
    agents = [];
    rules = [];
  };
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) {
      flush();
      continue;
    }
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      if (rules.length) flush();
      agents.push(value.toLowerCase());
    } else if (key === "allow" || key === "disallow") {
      rules.push({ allow: key === "allow", path: value });
    }
  }
  flush();
  return groups;
}

/* ---------- text ---------- */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "-",
  ndash: "-",
};

export function decodeEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (_all, body: string) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const n = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(n) || n <= 0 || n > 0x10ffff) return "";
      if (n < 32 && n !== 9 && n !== 10) return "";
      try {
        return String.fromCodePoint(n);
      } catch {
        return "";
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? "";
  });
}

/** Strip tags and scripts. Two passes so `&lt;p&gt;` cannot survive as text. */
export function plainText(input: string, max = SUMMARY_MAX): string {
  let s = String(input ?? "").replace(/\u0000/g, "");
  for (let i = 0; i < 2; i++) {
    s = decodeEntities(s);
    s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ");
    s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
    s = s.replace(/<!--[\s\S]*?-->/g, " ");
    s = s.replace(/<[^>]*>/g, " ");
  }
  s = s.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const space = cut.lastIndexOf(" ");
  const base = (space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd();
  return `${base}…`;
}

export function esc(s: string | number | null | undefined): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function jsonForScript(v: unknown): string {
  return JSON.stringify(v)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/* ---------- place ---------- */

const FOREIGN = new Set([
  "canada", "united kingdom", "uk", "great britain", "england", "scotland", "wales", "ireland",
  "germany", "france", "india", "australia", "singapore", "japan", "brazil", "mexico",
  "netherlands", "spain", "italy", "sweden", "poland", "europe", "european union", "emea",
  "apac", "latam", "china", "korea", "south korea", "israel", "uae", "united arab emirates",
  "new zealand", "portugal", "belgium", "austria", "switzerland", "norway", "denmark", "finland",
  "london", "berlin", "paris", "sydney", "toronto", "amsterdam", "tokyo", "munich", "singapore",
  "bangalore", "bengaluru",
]);

/** Unambiguous KY/TN cities. A bare "Nashville" on a board still lands in Tennessee. */
const HOME_CITY_STATE: Record<string, string> = {
  nashville: "TN", knoxville: "TN", memphis: "TN", chattanooga: "TN", murfreesboro: "TN",
  clarksville: "TN", kingsport: "TN", cookeville: "TN", "oak ridge": "TN", "johnson city": "TN",
  louisville: "KY", owensboro: "KY", paducah: "KY", frankfort: "KY", hopkinsville: "KY", elizabethtown: "KY",
};

/** "Franklin TN" or "Burlington Kentucky" with no comma. */
function cityStateToken(token: string): { city: string; state: string } | null {
  const parts = token.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const last = parts[parts.length - 1] ?? "";
  if (/^[A-Za-z]{2}$/.test(last)) {
    const state = stateFromToken(last);
    const city = plainText(parts.slice(0, -1).join(" "), 80);
    if (state && city.length >= 2 && !stateFromToken(city)) return { city, state };
  }
  const nameWords = Math.min(3, parts.length - 1);
  for (let n = nameWords; n >= 1; n--) {
    const state = stateFromToken(parts.slice(parts.length - n).join(" "));
    const city = plainText(parts.slice(0, parts.length - n).join(" "), 80);
    if (state && city.length >= 2 && !stateFromToken(city)) return { city, state };
  }
  return null;
}

function stateFromToken(token: string): string {
  const t = token.trim().replace(/\./g, "");
  if (!t) return "";
  const lead = /^([A-Za-z]{2})\b/.exec(t);
  if (lead && (US_STATE_CODES as readonly string[]).includes(lead[1]!.toUpperCase())) return lead[1]!.toUpperCase();
  const up = t.toUpperCase();
  if ((US_STATE_CODES as readonly string[]).includes(up)) return up;
  if (/^district of columbia$/i.test(t) || /^washington dc$/i.test(t)) return "DC";
  const hit = US_STATES.find(([, name]) => name.toLowerCase() === t.toLowerCase());
  return hit ? hit[0] : "";
}

function isUsCountry(token: string): boolean {
  return /^(us|usa|u s|u s a|united states|united states of america)$/i.test(token.trim().replace(/\./g, ""));
}

function isForeignToken(token: string): boolean {
  const t = token.trim().toLowerCase().replace(/\./g, "");
  return FOREIGN.has(t);
}

const REMOTE_ONLY = /^(remote|anywhere|work from home|wfh|distributed|telecommute)$/i;

export type Place = {
  city: string;
  state: string;
  remote: boolean;
  workplace: Workplace;
  /** False means the listing is outside the US and must not be stored. */
  us: boolean;
};

export function parsePlace(input: {
  location?: string | null;
  city?: string | null;
  region?: string | null;
  country?: string | null;
  remote?: boolean | null;
  workplace?: string | null;
}): Place {
  const rawLocation = String(input.location ?? "").trim();
  const lead = /^(remote|hybrid|on[\s-]?site)\s*[-–—:]+\s*/i.exec(rawLocation);
  const leadWord = (lead?.[1] ?? "").toLowerCase().replace(/[\s-]/g, "");
  const workplaceHint: Workplace | "" = leadWord.startsWith("hybrid") ? "hybrid" : leadWord.startsWith("remote") ? "remote" : leadWord.startsWith("on") ? "onsite" : "";
  const body = lead ? rawLocation.slice(lead[0].length).trim() : rawLocation;
  const cityRaw = String(input.city ?? "").trim();
  // "Richmond, KY (CSUSA-KY)" arrives as one locality. Split it instead of storing the whole string as the city.
  const cityLooksPacked = /[,/|;]/.test(cityRaw) || Boolean(cityStateToken(cityRaw));
  const cityGiven = cityLooksPacked ? "" : plainText(cityRaw, 80);
  const scan = body || (cityLooksPacked ? cityRaw : "") || rawLocation;
  const parts = scan
    .split(/[,/|;]/)
    .map((p) => p.trim())
    .filter(Boolean);
  let remoteHint = input.remote === true || workplaceHint === "remote";
  let foreign = false;
  let explicitUs = false;
  let state = stateFromToken(input.region ?? "");
  const kept: string[] = [];
  for (const part of parts) {
    if (REMOTE_ONLY.test(part) || /\bremote\b/i.test(part)) remoteHint = true;
    if (isUsCountry(part)) {
      explicitUs = true;
      continue;
    }
    if (isForeignToken(part)) {
      foreign = true;
      continue;
    }
    kept.push(part);
  }
  // The rightmost state token is the state. An earlier "New York" stays the city.
  // "Franklin TN" and "Burlington Kentucky" are one token with no comma.
  let stateAt = -1;
  let cityBeside = "";
  for (let i = kept.length - 1; i >= 0; i--) {
    if (stateFromToken(kept[i] ?? "")) {
      stateAt = i;
      break;
    }
    const packed = cityStateToken(kept[i] ?? "");
    if (packed) {
      state = state || packed.state;
      cityBeside = packed.city;
      kept[i] = packed.city;
      break;
    }
  }
  if (!state && stateAt >= 0) state = stateFromToken(kept[stateAt] ?? "");
  if (stateAt > 0) cityBeside = cityBeside || kept[stateAt - 1] || "";
  if (state && stateAt >= 0 && stateFromToken(kept[stateAt] ?? "") === state) kept.splice(stateAt, 1);
  if (!state) {
    const cityKey = plainText(cityGiven || cityBeside || kept[0] || "", 80).toLowerCase();
    const mapped = HOME_CITY_STATE[cityKey];
    if (mapped) state = mapped;
  }
  if (input.country) {
    if (isUsCountry(input.country)) explicitUs = true;
    else if (isForeignToken(input.country) || /^(GB|IE|DE|FR|IN|CA|AU|SG|JP|BR|MX|NL|ES|IT)$/i.test(input.country.trim())) foreign = true;
  }
  const workplace = workplaceOf(input.workplace || workplaceHint, remoteHint);
  const city = (cityGiven || plainText(cityBeside || kept[0] || "", 80)).slice(0, 80);
  const us = Boolean(state || explicitUs || ((workplace === "remote" || workplace === "hybrid") && !foreign && !isForeignToken(city)));
  const outside = foreign && !state && !explicitUs;
  return {
    city: outside ? "" : city,
    state: outside ? "" : state,
    remote: workplace === "remote",
    workplace,
    us: us && !outside,
  };
}

function workplaceOf(raw: string | null | undefined, remoteHint: boolean): Workplace {
  const t = (raw ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (t === "remote" || t === "telecommute") return "remote";
  if (t === "hybrid") return "hybrid";
  if (t === "onsite" || t === "on-site" || t === "on-site-only") return "onsite";
  return remoteHint ? "remote" : "onsite";
}

/* ---------- pay, dates, keys ---------- */

export function parsePay(text: string | null | undefined): { min: number | null; max: number | null; unit: PayUnit } | null {
  if (!text) return null;
  const nums = [...String(text).matchAll(/(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/g)]
    .map((m) => Number(m[1]!.replace(/,/g, "")))
    .filter((n) => Number.isFinite(n) && n > 0 && n < 10_000_000);
  if (!nums.length) return null;
  const min = nums[0] ?? null;
  const max = nums[1] ?? null;
  return { min, max, unit: payUnitFromText(text, min, max) };
}

export function payUnitFromText(text: string, min: number | null, max: number | null): PayUnit {
  if (/hour|\bph\b|\/hr/i.test(text)) return "hour";
  if (/week|\/wk/i.test(text)) return "week";
  if (/month|\/mo/i.test(text)) return "month";
  if (/year|annual|\/yr|per annum/i.test(text)) return "year";
  const top = Math.max(min ?? 0, max ?? 0);
  if (top <= 0) return "";
  return top <= 500 ? "hour" : "year";
}

export function payUnitFromInterval(interval: string | null | undefined): PayUnit {
  const t = (interval ?? "").toUpperCase();
  if (t.includes("HOUR")) return "hour";
  if (t.includes("WEEK")) return "week";
  if (t.includes("MONTH")) return "month";
  if (t.includes("YEAR")) return "year";
  return "";
}

export function feedPayText(min: number | null, max: number | null, unit: string): string {
  if (min == null && max == null) return "";
  const f = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: min != null && min < 1000 ? 2 : 0 })}`;
  const suffix = unit === "hour" ? "/hr" : unit === "week" ? "/wk" : unit === "month" ? "/mo" : unit === "year" ? "/yr" : "";
  if (min != null && max != null) return min === max ? `${f(min)}${suffix}` : `${f(min)} – ${f(max)}${suffix}`;
  return min != null ? `From ${f(min)}${suffix}` : `Up to ${f(max!)}${suffix}`;
}

/** Calendar date from the source timestamp. No zone name, so the label is never "UTC". */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function postedOnLabel(iso: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  if (!m) return "";
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return "";
  return `${month} ${Number(m[3])}, ${m[1]}`;
}

export function validIso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 10_000_000_000 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  }
  if (typeof value !== "string" || !value.trim()) return null;
  const d = new Date(value.trim());
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

export function foldKey(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function dedupeKey(row: { title: string; employer: string; city: string; state: string; workplace: Workplace }): string {
  return [foldKey(row.title), foldKey(row.employer), foldKey(row.city), row.state.toLowerCase(), row.workplace].join("|").slice(0, 400);
}

export function pastMaxAge(postedAt: string | null, firstSeenAt: string, now: Date, maxAgeDays: number): boolean {
  const basis = postedAt || firstSeenAt;
  const t = Date.parse(basis);
  if (!Number.isFinite(t)) return false;
  return now.getTime() - t > maxAgeDays * 86_400_000;
}

export type DedupeRow = { id: number; key: string; firstSeenAt: string; expired: boolean };

/** The oldest non-expired row for each key stays public. Others are duplicates. */
export function canonicalIds(rows: readonly DedupeRow[]): Set<number> {
  const best = new Map<string, DedupeRow>();
  for (const row of rows) {
    if (row.expired) continue;
    const cur = best.get(row.key);
    if (!cur || row.firstSeenAt < cur.firstSeenAt || (row.firstSeenAt === cur.firstSeenAt && row.id < cur.id)) {
      best.set(row.key, row);
    }
  }
  return new Set([...best.values()].map((row) => row.id));
}

export function disappeared(existing: readonly string[], incoming: readonly string[]): string[] {
  const seen = new Set(incoming);
  return existing.filter((id) => !seen.has(id));
}

/* ---------- listings ---------- */

export type RawListing = {
  externalId: string;
  title: string;
  employer: string;
  locationText: string;
  city: string;
  region: string;
  country: string;
  remote: boolean | null;
  workplace: string;
  postedAt: string | null;
  summary: string;
  category: string;
  payMin: number | null;
  payMax: number | null;
  payUnit: PayUnit;
  applyUrl: string;
  showPay: boolean;
};

export type NormalizedListing = {
  externalId: string;
  title: string;
  employer: string;
  city: string;
  state: string;
  remote: boolean;
  workplace: Workplace;
  postedAt: string | null;
  summary: string;
  category: string;
  payMin: number | null;
  payMax: number | null;
  payUnit: PayUnit;
  applyUrl: string;
  dedupeKey: string;
};

const EXT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

export function httpsUrl(raw: string): string | null {
  const t = raw.trim();
  if (!t || t.length > 500 || /[\r\n\s]/.test(t)) return null;
  let url: URL;
  try {
    url = new URL(t);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (hostBlocked(url.hostname)) return null;
  return url.toString();
}

export function normalizeRaw(raw: RawListing, boardEmployer: string): NormalizedListing | null {
  const externalId = String(raw.externalId ?? "").trim();
  if (!EXT_ID.test(externalId)) return null;
  const title = plainText(raw.title, 160);
  if (title.length < 2) return null;
  const applyUrl = httpsUrl(raw.applyUrl);
  if (!applyUrl) return null;
  const place = parsePlace({
    location: raw.locationText,
    city: raw.city,
    region: raw.region,
    country: raw.country,
    remote: raw.remote,
    workplace: raw.workplace,
  });
  if (!place.us) return null;
  const employer = plainText(raw.employer || boardEmployer, 160);
  if (employer.length < 2) return null;
  const payMin = raw.showPay ? finitePay(raw.payMin) : null;
  const payMax = raw.showPay ? finitePay(raw.payMax) : null;
  const row: NormalizedListing = {
    externalId,
    title,
    employer,
    city: place.city,
    state: place.state,
    remote: place.remote,
    workplace: place.workplace,
    postedAt: validIso(raw.postedAt),
    summary: plainText(raw.summary, SUMMARY_MAX),
    category: plainText(raw.category, 80),
    payMin,
    payMax: payMax != null && payMin != null && payMax < payMin ? payMin : payMax,
    payUnit: raw.showPay && (PAY_UNITS as readonly string[]).includes(raw.payUnit) ? raw.payUnit : "",
    applyUrl,
    dedupeKey: "",
  };
  row.dedupeKey = dedupeKey(row);
  return row;
}

function finitePay(n: number | null): number | null {
  if (n == null || !Number.isFinite(n) || n <= 0 || n >= 10_000_000) return null;
  return Math.round(n * 100) / 100;
}

/* ---------- adapters ---------- */

export type AdapterContext = { employerName: string; boardToken: string };

export type SourceAdapter = {
  kind: FeedSource;
  /** Official API URL, or null when this phase does not fetch that source. */
  requestUrl(boardToken: string, page?: number): string | null;
  /** HTML crawls must honor robots.txt. Official JSON APIs do not. */
  respectRobots: boolean;
  parse(body: string, ctx: AdapterContext): RawListing[];
};

export function emptyRaw(partial: Partial<RawListing> & Pick<RawListing, "externalId" | "title" | "applyUrl">): RawListing {
  return {
    employer: "",
    locationText: "",
    city: "",
    region: "",
    country: "",
    remote: null,
    workplace: "",
    postedAt: null,
    summary: "",
    category: "",
    payMin: null,
    payMax: null,
    payUnit: "",
    showPay: false,
    ...partial,
  };
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asString(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "";
}

export const greenhouseAdapter: SourceAdapter = {
  kind: "greenhouse",
  respectRobots: false,
  requestUrl(token: string) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(token)) return null;
    return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(token)}/jobs?content=true`;
  },
  parse(body, ctx) {
    const root = asRecord(JSON.parse(body));
    const jobs = Array.isArray(root?.jobs) ? root.jobs : [];
    const out: RawListing[] = [];
    for (const item of jobs) {
      const job = asRecord(item);
      if (!job) continue;
      const loc = asRecord(job.location);
      const departments = Array.isArray(job.departments) ? job.departments : [];
      const dept = asRecord(departments[0]);
      const meta = Array.isArray(job.metadata) ? job.metadata : [];
      const payMeta = meta.map(asRecord).find((m) => m && /pay|salary|compensation/i.test(asString(m.name)));
      const pay = parsePay(payMeta ? asString(payMeta.value) : "");
      out.push(emptyRaw({
        externalId: asString(job.id),
        title: asString(job.title),
        employer: asString(job.company_name) || ctx.employerName,
        locationText: loc ? asString(loc.name) : "",
        postedAt: asString(job.first_published) || asString(job.updated_at) || null,
        summary: asString(job.content),
        category: dept ? asString(dept.name) : "",
        applyUrl: asString(job.absolute_url),
        payMin: pay?.min ?? null,
        payMax: pay?.max ?? null,
        payUnit: pay?.unit ?? "",
        showPay: Boolean(pay),
      }));
    }
    return out;
  },
};

export const leverAdapter: SourceAdapter = {
  kind: "lever",
  respectRobots: false,
  requestUrl(token: string) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(token)) return null;
    return `https://api.lever.co/v0/postings/${encodeURIComponent(token)}?mode=json`;
  },
  parse(body, ctx) {
    const jobs = JSON.parse(body);
    if (!Array.isArray(jobs)) return [];
    const out: RawListing[] = [];
    for (const item of jobs) {
      const job = asRecord(item);
      if (!job) continue;
      const categories = asRecord(job.categories);
      out.push(emptyRaw({
        externalId: asString(job.id),
        title: asString(job.text),
        employer: ctx.employerName,
        locationText: categories ? asString(categories.location) : "",
        country: asString(job.country),
        workplace: asString(job.workplaceType),
        postedAt: validIso(job.createdAt),
        summary: asString(job.descriptionPlain) || asString(job.description),
        category: categories ? asString(categories.department) || asString(categories.team) : "",
        applyUrl: asString(job.hostedUrl) || asString(job.applyUrl),
      }));
    }
    return out;
  },
};

export const ashbyAdapter: SourceAdapter = {
  kind: "ashby",
  respectRobots: false,
  requestUrl(token: string) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(token)) return null;
    return `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(token)}?includeCompensation=true`;
  },
  parse(body, ctx) {
    const root = asRecord(JSON.parse(body));
    const jobs = Array.isArray(root?.jobs) ? root.jobs : [];
    const out: RawListing[] = [];
    for (const item of jobs) {
      const job = asRecord(item);
      if (!job || job.isListed === false) continue;
      const address = asRecord(asRecord(job.address)?.postalAddress);
      const comp = asRecord(job.compensation);
      const tiers = Array.isArray(comp?.compensationTiers) ? comp.compensationTiers : [];
      const tier = asRecord(tiers[0]);
      const show = job.shouldDisplayCompensationOnJobPostings === true;
      const unit = payUnitFromInterval(tier ? asString(tier.interval) : "");
      out.push(emptyRaw({
        externalId: asString(job.id),
        title: asString(job.title),
        employer: ctx.employerName,
        locationText: asString(job.location),
        city: address ? asString(address.addressLocality) : "",
        region: address ? asString(address.addressRegion) : "",
        country: address ? asString(address.addressCountry) : "",
        remote: job.isRemote === true,
        workplace: asString(job.workplaceType),
        postedAt: asString(job.publishedAt) || null,
        summary: asString(job.descriptionPlain) || asString(job.descriptionHtml),
        category: asString(job.department) || asString(job.team),
        applyUrl: asString(job.jobUrl) || asString(job.applyUrl),
        payMin: show && tier ? finitePay(typeof tier.minValue === "number" ? tier.minValue : null) : null,
        payMax: show && tier ? finitePay(typeof tier.maxValue === "number" ? tier.maxValue : null) : null,
        payUnit: show ? unit : "",
        showPay: show && Boolean(tier),
      }));
    }
    return out;
  },
};

export type UsaJobsPage = { listings: RawListing[]; total: number };

export function parseUsaJobsBody(body: string, ctx: AdapterContext): UsaJobsPage {
  const root = asRecord(JSON.parse(body));
  const search = asRecord(root?.SearchResult);
  const items = Array.isArray(search?.SearchResultItems) ? search.SearchResultItems : [];
  const total = typeof search?.SearchResultCountAll === "number" ? search.SearchResultCountAll : items.length;
  const listings: RawListing[] = [];
  for (const item of items) {
    const row = asRecord(item);
    const job = asRecord(row?.MatchedObjectDescriptor);
    if (!job) continue;
    const locs = Array.isArray(job.PositionLocation) ? job.PositionLocation : [];
    const loc = asRecord(locs[0]);
    const payRows = Array.isArray(job.PositionRemuneration) ? job.PositionRemuneration : [];
    const pay = asRecord(payRows[0]);
    const details = asRecord(asRecord(job.UserArea)?.Details);
    const cats = Array.isArray(job.JobCategory) ? job.JobCategory : [];
    const cat = asRecord(cats[0]);
    const apply = Array.isArray(job.ApplyURI) ? asString(job.ApplyURI[0]) : "";
    const unitCode = pay ? asString(pay.RateIntervalCode).toUpperCase() : "";
    const unit: PayUnit = unitCode === "PH" || unitCode === "H" ? "hour" : unitCode === "PA" || unitCode === "Y" ? "year" : unitCode === "PM" ? "month" : unitCode === "PW" ? "week" : "";
    listings.push(emptyRaw({
      externalId: asString(row?.MatchedObjectId) || asString(job.PositionID),
      title: asString(job.PositionTitle),
      employer: asString(job.OrganizationName) || asString(job.DepartmentName) || ctx.employerName,
      locationText: loc ? asString(loc.LocationName) : "",
      city: loc ? asString(loc.CityName) : "",
      region: loc ? asString(loc.CountrySubDivisionCode) : "",
      country: loc ? asString(loc.CountryCode) : "",
      postedAt: asString(job.PublicationStartDate) || null,
      summary: details ? asString(details.JobSummary) : "",
      category: cat ? asString(cat.Name) : "",
      applyUrl: asString(job.PositionURI) || apply,
      payMin: pay ? finitePay(Number(pay.MinimumRange)) : null,
      payMax: pay ? finitePay(Number(pay.MaximumRange)) : null,
      payUnit: unit,
      showPay: Boolean(pay),
    }));
  }
  return { listings, total };
}

/** Document types for a careers page. Workday answers 406 to Accept: application/json. */
export const JSONLD_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

export const USAJOBS_PAGE_SIZE = 500;
export const USAJOBS_MAX_PAGES = 10;

/** DatePosted is an integer from 0 through 60. Stay inside the feed max age, and never send 0. */
export function usajobsDatePostedDays(maxAgeDays: number): number {
  if (!Number.isFinite(maxAgeDays)) return 45;
  return Math.min(60, Math.max(1, Math.floor(maxAgeDays)));
}

export function feedStateNames(codes: readonly string[]): string[] {
  const names: string[] = [];
  for (const code of codes) {
    const name = US_STATES.find(([c]) => c === code)?.[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names.length ? names : ["Kentucky", "Tennessee"];
}

/** One USAJOBS search. LocationName is one state. DatePosted is the max-age window. */
export function usajobsSearchUrl(input: {
  keyword?: string;
  page?: number;
  locationName?: string;
  datePostedDays?: number;
}): string | null {
  const keyword = (input.keyword ?? "").trim();
  if (keyword && !/^[A-Za-z0-9][A-Za-z0-9 _+-]{0,60}$/.test(keyword)) return null;
  const page = Number.isFinite(input.page) ? Math.max(1, Math.floor(input.page ?? 1)) : 1;
  const q = new URLSearchParams({ ResultsPerPage: String(USAJOBS_PAGE_SIZE), Page: String(page) });
  const location = (input.locationName ?? "").trim();
  if (location) q.set("LocationName", location);
  if (input.datePostedDays != null) q.set("DatePosted", String(usajobsDatePostedDays(input.datePostedDays)));
  if (keyword) q.set("Keyword", keyword);
  return `https://data.usajobs.gov/api/Search?${q.toString()}`;
}

export const usajobsAdapter: SourceAdapter = {
  kind: "usajobs",
  respectRobots: false,
  requestUrl(token: string, page = 1) {
    return usajobsSearchUrl({ keyword: token, page });
  },
  parse(body, ctx) {
    return parseUsaJobsBody(body, ctx).listings;
  },
};

export const jsonldAdapter: SourceAdapter = {
  kind: "jsonld",
  respectRobots: true,
  requestUrl(token: string) {
    return httpsUrl(token);
  },
  parse() {
    throw new Error("jsonld pages are read by the crawler");
  },
};

export const schemaOrgAdapter: SourceAdapter = {
  kind: "schema_org",
  respectRobots: true,
  requestUrl() {
    return null;
  },
  parse() {
    throw new Error("schema.org crawling is not part of this phase.");
  },
};

export const nlxAdapter: SourceAdapter = {
  kind: "nlx",
  respectRobots: true,
  requestUrl() {
    return null;
  },
  parse() {
    throw new Error("NLx is not part of this phase.");
  },
};

export const ADAPTERS: Record<FeedSource, SourceAdapter> = {
  greenhouse: greenhouseAdapter,
  lever: leverAdapter,
  ashby: ashbyAdapter,
  usajobs: usajobsAdapter,
  jsonld: jsonldAdapter,
  schema_org: schemaOrgAdapter,
  nlx: nlxAdapter,
};

export function adapterFor(source: string): SourceAdapter | null {
  return (FEED_SOURCES as readonly string[]).includes(source) ? ADAPTERS[source as FeedSource] : null;
}

const USAJOBS_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** USAJOBS is off until both the free key and an email User-Agent are set. */
export function usajobsReady(env: Record<string, string | undefined>): { key: string; userAgent: string } | null {
  const key = (env.USAJOBS_API_KEY ?? "").trim();
  const userAgent = (env.USAJOBS_USER_AGENT ?? "").trim();
  if (!key || !USAJOBS_EMAIL.test(userAgent)) return null;
  return { key, userAgent };
}

/* ---------- settings, csv, guards, filters ---------- */

export function feedMaxAgeDays(raw: string | undefined): number {
  return clampInt(raw, 45, 7, 180);
}

export function feedMinIntervalHours(raw: string | undefined): number {
  return clampInt(raw, 20, 1, 168);
}

export function feedRateMs(raw: string | undefined): number {
  return clampInt(raw, 1100, 200, 10_000);
}

/** Whole-request deadline, including the body. Large Lever and Greenhouse boards need more than 25s. */
export function feedTimeoutMs(raw: string | undefined): number {
  return clampInt(raw, 90_000, 10_000, 180_000);
}

/** Largest JSON body we will read. Greenhouse and Ashby boards with full HTML run past 8 MB. */
export function feedMaxBytes(raw: string | undefined): number {
  return clampInt(raw, 32 * 1024 * 1024, 1_000_000, 48 * 1024 * 1024);
}

/** Job-detail pages fetched from one jsonld sitemap or careers URL. */
export function feedJsonLdPages(raw: string | undefined): number {
  return clampInt(raw, 50, 5, 80);
}

export const DEFAULT_PRIORITY_STATES = ["KY", "TN"] as const;

/** Comma-separated state codes. Blank falls back to Kentucky and Tennessee. */
export function parsePriorityStates(raw: string | null | undefined): string[] {
  const out: string[] = [];
  for (const part of String(raw ?? "").split(/[^A-Za-z]+/)) {
    const code = part.trim().toUpperCase();
    if ((US_STATE_CODES as readonly string[]).includes(code) && !out.includes(code)) out.push(code);
  }
  return out.length ? out : [...DEFAULT_PRIORITY_STATES];
}

export const FEED_REASONS = ["http_403", "http_404", "http_406", "http_410", "http_429", "http_4xx", "http_5xx", "timeout", "robots", "blocked_host", "parse", "too_large"] as const;
export type FeedReasonCode = (typeof FEED_REASONS)[number];

const NAMED_STATUS = new Set([403, 404, 406, 410, 429]);

/** A 4xx the owner can act on keeps its status. Other 4xx stay http_4xx. */
export function httpReason(status: number): FeedReasonCode {
  if (NAMED_STATUS.has(status)) return `http_${status}` as FeedReasonCode;
  if (status >= 500) return "http_5xx";
  if (status >= 400) return "http_4xx";
  return "http_5xx";
}

export class FeedFetchError extends Error {
  code: FeedReasonCode;
  constructor(code: FeedReasonCode, message: string) {
    super(message);
    this.name = "FeedFetchError";
    this.code = code;
  }
}

/** A short reason for the log and the admin screen. No URL, title, or token. */
export function feedReason(err: unknown): FeedReasonCode {
  if (err instanceof FeedFetchError) return err.code;
  const name = err instanceof Error ? err.name : "";
  const msg = err instanceof Error ? err.message : "";
  if (name === "TimeoutError" || name === "AbortError" || /timeout|aborted due to timeout/i.test(msg)) return "timeout";
  const http = /^HTTP (\d{3})\b/.exec(msg);
  if (http) return httpReason(Number(http[1]));
  if (/robots\.txt/i.test(msg)) return "robots";
  if (/aggregator|blocked host/i.test(msg)) return "blocked_host";
  if (/too large/i.test(msg)) return "too_large";
  return "parse";
}

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** graphile-worker crontab line, or "" when the schedule is off or not 5 fields. */
export function workerCrontab(raw: string | undefined): string {
  const spec = (raw ?? "").trim() || "15 8 * * *";
  if (spec.toLowerCase() === "off") return "";
  if (!/^(\S+\s+){4}\S+$/.test(spec)) return "";
  return `${spec} fetch_job_feed`;
}

export function parseFeedJob(raw: unknown): { force: boolean } {
  if (raw == null) return { force: false };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Job payload is empty.");
  const o = raw as Record<string, unknown>;
  for (const key of Object.keys(o)) {
    if (["password", "secret", "authorization", "apikey", "api_key", "token"].includes(key.toLowerCase())) {
      throw new Error("Job payload must not carry a secret.");
    }
  }
  return { force: o.force === true };
}

export function safeError(err: unknown): string {
  const msg = err instanceof Error ? err.message : "fetch failed";
  return msg
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/(key|authorization|token|secret)\s*[:=]\s*\S+/gi, "$1=[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

export function validateBoard(input: { source: string; token: string; employer: string }): string | null {
  if (!(FEED_SOURCES as readonly string[]).includes(input.source)) return "Pick a source from the list.";
  const token = input.token.trim();
  const source = input.source as FeedSource;
  if (source === "usajobs") {
    if (token && !/^[A-Za-z0-9][A-Za-z0-9 _+-]{0,60}$/.test(token)) return "USAJOBS keyword has letters, numbers, and spaces only.";
  } else if (source === "jsonld") {
    if (!httpsUrl(token)) return "Use an https careers page or sitemap. Aggregator sites are not a source.";
  } else if (source === "schema_org" || source === "nlx") {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,160}$/.test(token)) return "That board token is not valid.";
    if (/indeed|linkedin|ziprecruiter|glassdoor/i.test(token)) return "Aggregator job boards are not a source.";
  } else if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(token)) {
    return "Board token uses letters, numbers, and dashes only.";
  }
  const employer = plainText(input.employer, 160);
  if (employer.length < 2) return "Employer name is required.";
  if (/[\r\n]/.test(input.employer)) return "Employer name is one line.";
  return null;
}

export type CsvBoard = { source: FeedSource; token: string; employer: string; enabled: boolean };

export function parseBoardCsv(text: string): { rows: CsvBoard[]; errors: string[] } {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { rows: [], errors: ["The file is empty."] };
  if (lines.length > 501) return { rows: [], errors: ["Keep the file to 500 boards."] };
  const header = splitCsvLine(lines[0]!.toLowerCase());
  const sourceAt = header.indexOf("source");
  const tokenAt = header.indexOf("token");
  const employerAt = header.findIndex((h) => h === "employer" || h === "employer_name" || h === "name");
  if (sourceAt < 0 || tokenAt < 0 || employerAt < 0) {
    return { rows: [], errors: ["The header must include source, token, and employer."] };
  }
  const enabledAt = header.indexOf("enabled");
  const rows: CsvBoard[] = [];
  const errors: string[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitCsvLine(lines[i]!);
    const source = (cols[sourceAt] ?? "").trim().toLowerCase();
    const token = (cols[tokenAt] ?? "").trim();
    const employer = (cols[employerAt] ?? "").trim();
    const enabledRaw = enabledAt >= 0 ? (cols[enabledAt] ?? "").trim().toLowerCase() : "true";
    const enabled = enabledRaw === "" || enabledRaw === "true" || enabledRaw === "1" || enabledRaw === "yes";
    const problem = validateBoard({ source, token, employer });
    if (problem) errors.push(`Row ${i + 1}: ${problem}`);
    else rows.push({ source: source as FeedSource, token, employer: plainText(employer, 160), enabled });
  }
  return { rows, errors };
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

export type FeedAudience = "public" | "admin";

/**
 * Public list, state, and detail pages do not require a session.
 * Admin (the board screen and /api/job-feed) is 401 signed out and 403
 * without the Owner/Admin role.
 */
export function feedRouteAccess(
  audience: FeedAudience,
  actor: { signedIn: boolean; ownerOrAdmin: boolean },
): { ok: true } | { ok: false; status: 401 | 403 } {
  if (audience === "public") return { ok: true };
  if (!actor.signedIn) return { ok: false, status: 401 };
  if (!actor.ownerOrAdmin) return { ok: false, status: 403 };
  return { ok: true };
}

export type FeedRateRule = { bucket: string; windowMinutes: number; max: number };

export function feedListRateRules(ipHash: string): FeedRateRule[] {
  return [{ bucket: `fl:${ipHash}`, windowMinutes: 1, max: 60 }];
}

export function feedDetailRateRules(ipHash: string): FeedRateRule[] {
  return [{ bucket: `fd:${ipHash}`, windowMinutes: 1, max: 90 }];
}

export type FeedQuery = {
  state: string;
  city: string;
  category: string;
  remote: "" | Workplace;
  q: string;
  withinDays: number | null;
  /** Limit to the admin priority states (Kentucky and Tennessee unless changed). */
  home: boolean;
  page: number;
};

const WITHIN = new Set([1, 7, 14, 30, 45]);

export type BoardJobQuery = { q: string; page: number };

/**
 * Text filter and page for one board's saved jobs.
 * `%`, `_`, and `\` are removed so the filter is a plain substring.
 */
export function boardJobQuery(raw: { q?: string | null; page?: number | null }): BoardJobQuery {
  const q = plainText(raw.q ?? "", 80).replace(/[%_\\]/g, "");
  const pageNum = typeof raw.page === "number" ? raw.page : Number(raw.page ?? 1);
  const page = Number.isFinite(pageNum) ? Math.min(FEED_MAX_PAGE, Math.max(1, Math.floor(pageNum))) : 1;
  return { q, page };
}

export function parseFeedQuery(params: URLSearchParams, lockedState = ""): FeedQuery {
  const stateRaw = (lockedState || params.get("state") || "").trim().toUpperCase();
  const state = (US_STATE_CODES as readonly string[]).includes(stateRaw) ? stateRaw : "";
  const remoteRaw = (params.get("remote") || "").trim().toLowerCase();
  const remote = (WORKPLACES as readonly string[]).includes(remoteRaw) ? (remoteRaw as Workplace) : "";
  const within = Number(params.get("within") || "");
  const page = Number(params.get("page") || "1");
  return {
    state,
    city: plainText(params.get("city") || "", 80),
    category: plainText(params.get("category") || "", 80),
    remote,
    q: plainText(params.get("q") || "", 80).replace(/[%_\\]/g, ""),
    withinDays: WITHIN.has(within) ? within : null,
    home: !lockedState && params.get("home") === "1",
    page: Number.isFinite(page) ? Math.min(FEED_MAX_PAGE, Math.max(1, Math.floor(page))) : 1,
  };
}

export function feedQueryActive(q: FeedQuery, lockedState = ""): boolean {
  return Boolean(q.home || q.city || q.category || q.remote || q.q || q.withinDays || (q.state && q.state !== lockedState) || q.page > 1);
}

export type PublicFeedCard = {
  id: number;
  title: string;
  employer: string;
  city: string;
  state: string;
  remote: boolean;
  workplace: Workplace;
  postedAt: string | null;
  summary: string;
  category: string;
  payMin: number | null;
  payMax: number | null;
  payUnit: string;
  applyUrl: string;
};

export function placeLabel(card: Pick<PublicFeedCard, "city" | "state" | "workplace">): string {
  const where = [card.city, card.state].filter(Boolean).join(", ");
  if (card.workplace === "remote") return where ? `Remote · ${where}` : "Remote";
  if (card.workplace === "hybrid") return where ? `${where} · Hybrid` : "Hybrid";
  return where || "Location on the employer site";
}

/** schema.org JobPosting for a listing we stored. directApply is false: apply on the employer site. */
export function feedJobPostingJsonLd(card: PublicFeedCard, pageUrl: string, validThrough: string | null): Record<string, unknown> {
  const out: Record<string, unknown> = {
    "@context": "https://schema.org/",
    "@type": "JobPosting",
    title: card.title,
    description: `<p>${esc(card.summary || card.title)}</p>`,
    identifier: { "@type": "PropertyValue", name: card.employer, value: String(card.id) },
    datePosted: (card.postedAt ?? "").slice(0, 10) || undefined,
    validThrough: validThrough || undefined,
    hiringOrganization: { "@type": "Organization", name: card.employer },
    directApply: false,
    url: pageUrl,
    employmentType: "FULL_TIME",
  };
  if (card.city || card.state) {
    out.jobLocation = {
      "@type": "Place",
      address: {
        "@type": "PostalAddress",
        ...(card.city ? { addressLocality: card.city } : {}),
        ...(card.state ? { addressRegion: card.state } : {}),
        addressCountry: "US",
      },
    };
  }
  if (card.workplace === "remote") {
    out.jobLocationType = "TELECOMMUTE";
    out.applicantLocationRequirements = { "@type": "Country", name: "USA" };
  }
  if (card.payMin != null || card.payMax != null) {
    out.baseSalary = {
      "@type": "MonetaryAmount",
      currency: "USD",
      value: {
        "@type": "QuantitativeValue",
        ...(card.payMin != null ? { minValue: card.payMin } : {}),
        ...(card.payMax != null ? { maxValue: card.payMax } : {}),
        ...(card.payUnit ? { unitText: card.payUnit === "hour" ? "HOUR" : card.payUnit === "week" ? "WEEK" : card.payUnit === "month" ? "MONTH" : "YEAR" } : {}),
      },
    };
  }
  for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key];
  return out;
}

export function validThroughFrom(postedAt: string | null, maxAgeDays: number): string | null {
  if (!postedAt) return null;
  const t = Date.parse(postedAt);
  if (!Number.isFinite(t)) return null;
  return new Date(t + maxAgeDays * 86_400_000).toISOString().slice(0, 10);
}

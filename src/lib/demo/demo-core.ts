/**
 * CROK demo instance: pure rules (no I/O), shared by the app, the self-host scripts and tests.
 *
 * Demo mode is on only when CROK_DEMO_MODE=1. It is refused outright unless the database is a
 * local/private Postgres: never a Neon host, never a host listed in CROK_PROD_DB_HOSTS.
 */

import { trustedClientIp } from "../client-ip.ts";

type Env = Record<string, string | undefined>;

/** Fake shop that owns all demo sample data. */
export const DEMO_SHOP_ID = "demo-shop-owner";
export const DEMO_OWNER_EMAIL = "owner@demo.crok.invalid";
/** Role given to every magic-link visitor: not owner, not admin, no CROKPIT. */
export const DEMO_ROLE = "demo";
export const DEMO_ROLE_LABEL = "Demo visitor";
export const DEMO_ACCESS: Record<string, "none" | "view" | "edit" | "admin"> = {
  estimate: "edit",
  job: "edit",
  time: "edit",
  recruit: "edit",
  account: "view",
  report: "view",
  expense: "edit",
  material: "view",
  manufacture: "view",
  storage: "view",
  chat: "edit",
  mail: "none",
  crok: "none",
};

/** How long a demo visitor's sign-in link (visitation pass) stays valid. Change it here only. */
export const MAGIC_LINK_TTL_MIN = 30;
export const MAGIC_LINK_TTL_SEC = MAGIC_LINK_TTL_MIN * 60;
export const DISABLED_IN_DEMO = "Disabled in demo";

export class DemoDisabledError extends Error {
  readonly status = 503;
  constructor(what: string) {
    super(`${what}: ${DISABLED_IN_DEMO.toLowerCase()}.`);
    this.name = "DemoDisabledError";
  }
}

export function isDemoMode(env: Env = process.env): boolean {
  return (env.CROK_DEMO_MODE ?? "").trim() === "1";
}

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h.endsWith(".localhost")) return true;
  if (h === "" || h.startsWith("/")) return true; // unix socket
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Why demo mode must refuse this environment, or null when it is safe. */
export function demoRefusal(env: Env = process.env): string | null {
  if (!isDemoMode(env)) return null;
  const url = (env.DATABASE_URL ?? "").trim();
  if (!url) return "CROK_DEMO_MODE needs DATABASE_URL pointing at the demo's local Postgres.";
  let host = "";
  try {
    const u = new URL(url);
    if (!/^postgres(ql)?:$/.test(u.protocol)) return "DATABASE_URL must be a postgres:// URL.";
    host = decodeURIComponent(u.hostname);
    const qsHost = u.searchParams.get("host");
    if (!host && qsHost) host = qsHost;
  } catch {
    return "DATABASE_URL is not a valid URL.";
  }
  if (/neon/i.test(url) || /\.neon\.tech$/i.test(host)) return "Refusing demo mode: DATABASE_URL points at Neon (production).";
  const prod = (env.CROK_PROD_DB_HOSTS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (prod.includes(host.toLowerCase())) return `Refusing demo mode: ${host} is a production database host.`;
  if (!isPrivateHost(host)) return `Refusing demo mode: database host ${host} is not local/private.`;
  const base = (env.BETTER_AUTH_URL ?? "").trim();
  if (base) {
    try {
      const h = new URL(base).hostname.toLowerCase();
      if (h === "crok.us.com" || h === "estimate.crok.us.com") {
        return `Refusing demo mode: BETTER_AUTH_URL is the production site (${h}).`;
      }
    } catch {
      return "BETTER_AUTH_URL is not a valid URL.";
    }
  }
  return null;
}

export function assertDemoSafe(env: Env = process.env): void {
  const why = demoRefusal(env);
  if (why) throw new Error(`[crok-demo] ${why}`);
}

/** Server routes that talk to real services or run cron work. Answered 503 in demo. */
const BLOCKED_PREFIXES = [
  "/api/pid-step",
  "/api/price-cutover",
  "/api/ingest",
  "/api/ups",
  "/api/gpu",
  "/api/gpu-queue",
  "/api/edgekit-queue",
  "/api/mail-oauth",
  "/api/recruit-scan",
  "/api/job-feed",
  "/api/knox-sweep",
];

export function demoBlockedPath(pathname: string): boolean {
  const p = pathname.toLowerCase();
  return BLOCKED_PREFIXES.some((b) => p === b || p.startsWith(`${b}/`) || p.startsWith(`${b}.`));
}

/** Outbound HTTP is allowed only to loopback and explicitly allowed hosts. */
export function outboundAllowed(url: string, allowHosts: string[] = []): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true; // relative URL: same app
  }
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "127.0.0.1" || h === "::1") return true;
  return allowHosts.map((s) => s.trim().toLowerCase()).filter(Boolean).includes(h);
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Why this address may not get a demo link, or null when it may. */
export function demoEmailRefusal(email: string, protectedEmails: readonly string[]): string | null {
  const e = email.trim().toLowerCase();
  if (!EMAIL_RE.test(e) || e.length > 254) return "Enter a valid email address.";
  if (protectedEmails.map((p) => p.toLowerCase()).includes(e)) return "This address cannot use the demo.";
  if (e.endsWith("@demo.crok.invalid")) return "This address cannot use the demo.";
  return null;
}

/** Fixed-window limiter: at most `max` hits per key per `windowMs`. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;
  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }
  take(key: string, now = Date.now()): boolean {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (!v.some((t) => now - t < this.windowMs)) this.hits.delete(k);
    }
    return true;
  }
}

export function clientIp(headers: Headers | undefined | null, socketAddress?: string | null): string {
  return trustedClientIp(headers, socketAddress ?? "");
}

/**
 * Recruit sample for each demo visitor. Visitors are Hiring Managers (recruit "edit"), who only
 * see jobs they own, so every visitor gets their own copy of these jobs and candidates.
 * Stage names match the default stages. All fake: names end "(demo)", emails are .invalid.
 */
export type DemoRecruitCandidate = {
  name: string; email: string; source: string; stage: string; reason?: string; note?: string;
  scorecard?: { by: string; rating: number; recommendation: "strong_no" | "no" | "yes" | "strong_yes"; notes: string };
};
export const DEMO_RECRUIT_SAMPLE: { title: string; department: string; employmentType: string; payMin: number; payMax: number; description: string; candidates: DemoRecruitCandidate[] }[] = [
  {
    title: "Service Technician (demo)", department: "Field", employmentType: "full_time", payMin: 28, payMax: 36,
    description: "Troubleshoot and repair commercial HVAC and electrical equipment. Fake listing.",
    candidates: [
      { name: "Avery Brooks (demo)", email: "avery@demo.crok.invalid", source: "indeed", stage: "Applied" },
      { name: "Riley Chen (demo)", email: "riley@demo.crok.invalid", source: "referral", stage: "Screen", note: "Referred by Casey. Holds an EPA 608 card." },
      { name: "Morgan Diaz (demo)", email: "morgan@demo.crok.invalid", source: "linkedin", stage: "Interview",
        scorecard: { by: "casey@demo.crok.invalid", rating: 3, recommendation: "yes", notes: "Solid on controls, light on rooftop units." } },
      { name: "Jamie Ellis (demo)", email: "jamie@demo.crok.invalid", source: "careers", stage: "Rejected", reason: "No driver's license" },
    ],
  },
  {
    title: "Office Coordinator (demo)", department: "Office", employmentType: "full_time", payMin: 45000, payMax: 55000,
    description: "Scheduling, permits and customer calls. Fake listing.",
    candidates: [
      { name: "Taylor Fox (demo)", email: "taylor@demo.crok.invalid", source: "walk_in", stage: "Applied" },
      { name: "Quinn Garcia (demo)", email: "quinn@demo.crok.invalid", source: "indeed", stage: "Offer", note: "Can start in two weeks." },
    ],
  },
];

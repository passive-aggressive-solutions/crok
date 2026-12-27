/**
 * Recruit phase 3: the public careers site (careers.crok.us.com). Pure rules, no I/O, no aliases,
 * so `node --test` can import it directly.
 *
 * The careers host is a deliberately tiny, separate surface. On that host only the paths in
 * `careersRoute` answer; everything else (the internal app, its API, sign-in) is a plain 404.
 * The internal host never serves careers pages. Nothing here reads or sets a session; job-seeker
 * accounts (/account/*, /api/seeker/auth/*) live in `seeker/` with their own auth pool and cookie.
 */
import { trustedClientIp } from "./client-ip.ts";
import { isSampleShopId } from "./shop-seat.ts";
import { validateResume, type ResumeKind } from "./recruit-ats-core.ts";
import { uploadMaxBytes, uploadMaxLabel } from "./upload-limit.ts";
import { REMOTE_KINDS, REMOTE_LABEL, US_STATE_CODES, stateName, type RemoteKind } from "./recruit-core.ts";
import { postResumeControl } from "./seeker-resume-core.ts";

type Env = Record<string, string | undefined>;

export const DEFAULT_CAREERS_HOST = "careers.crok.us.com";

/** Hostnames that are the careers site. CAREERS_HOST may list several, comma separated. */
export function careersHosts(env: Env): string[] {
  const raw = env.CAREERS_HOST?.trim() || DEFAULT_CAREERS_HOST;
  return raw.split(",").map((h) => normalizeHost(h)).filter(Boolean);
}

export function normalizeHost(h: string | null | undefined): string {
  return (h ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
}

/**
 * Is this request for the careers site? True when the Host OR X-Forwarded-Host is a careers host.
 * Either header can only switch a request INTO the smaller careers surface, never out of it.
 */
export function isCareersRequest(hosts: (string | null | undefined)[], env: Env): boolean {
  const allowed = careersHosts(env);
  return hosts.some((h) => {
    const n = normalizeHost(h);
    return n !== "" && allowed.includes(n);
  });
}

export type CareersRoute =
  | { kind: "home" }
  | { kind: "jobs" }
  | { kind: "feed_state"; state: string }
  | { kind: "feed_listing"; id: number }
  | { kind: "terms" }
  | { kind: "company"; slug: string }
  | { kind: "job"; slug: string; jobId: number }
  | { kind: "confirm" }
  | { kind: "interview" }
  | { kind: "sitemap" }
  | { kind: "robots" }
  | { kind: "privacy" }
  | { kind: "not_found" };

const SLUG = /^[a-z0-9][a-z0-9-]{1,40}$/;
export function validSlug(s: string): boolean {
  return SLUG.test(s);
}

/** The ONLY paths the careers host answers. */
export function careersRoute(pathname: string): CareersRoute {
  const p = pathname.replace(/\/+$/, "") || "/";
  if (p === "/") return { kind: "home" };
  if (p === "/confirm") return { kind: "confirm" };
  if (p === "/interview") return { kind: "interview" };
  if (p === "/sitemap.xml") return { kind: "sitemap" };
  if (p === "/robots.txt") return { kind: "robots" };
  if (p === "/privacy") return { kind: "privacy" };
  if (p === "/jobs") return { kind: "jobs" };
  if (p === "/terms") return { kind: "terms" };
  let state = /^\/jobs\/state\/([a-z]{2})$/i.exec(p);
  if (state && US_STATE_CODES.includes(state[1]!.toUpperCase())) return { kind: "feed_state", state: state[1]!.toUpperCase() };
  const listing = /^\/jobs\/listing\/(\d{1,9})$/.exec(p);
  if (listing) return { kind: "feed_listing", id: Number(listing[1]) };
  let m = /^\/c\/([a-z0-9-]+)$/.exec(p);
  if (m && validSlug(m[1]!)) return { kind: "company", slug: m[1]! };
  m = /^\/c\/([a-z0-9-]+)\/jobs\/(\d{1,9})$/.exec(p);
  if (m && validSlug(m[1]!)) return { kind: "job", slug: m[1]!, jobId: Number(m[2]) };
  return { kind: "not_found" };
}

/** Methods allowed per route. Everything else is 405. */
export function methodAllowed(route: CareersRoute, method: string): boolean {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD") return route.kind !== "not_found";
  if (m === "POST") return route.kind === "job" || route.kind === "confirm" || route.kind === "interview";
  return false;
}

/* ---------- Output escaping ---------- */

export function esc(s: string | number | null | undefined): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** JSON safe to drop inside <script type="application/ld+json">. */
export function jsonForScript(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

/** Plain-text description to safe HTML paragraphs. */
export function textToHtml(s: string): string {
  return s
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) => `<p>${esc(para).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

/* ---------- Public job shape and Google for Jobs ---------- */

export type PublicJob = {
  id: number;
  slug: string;
  companyName: string;
  website: string;
  title: string;
  department: string;
  location: string;
  /** Two-letter US state / DC code, or "". */
  state: string;
  remote: RemoteKind;
  employmentType: string;
  description: string;
  postedAt: string | null;
  closesAt: string | null;
  showPay: boolean;
  payMin: number | null;
  payMax: number | null;
};

const GOOGLE_EMPLOYMENT: Record<string, string> = {
  full_time: "FULL_TIME",
  part_time: "PART_TIME",
  contract: "CONTRACTOR",
  temporary: "TEMPORARY",
  internship: "INTERN",
};
export const EMPLOYMENT_LABEL: Record<string, string> = {
  full_time: "Full time",
  part_time: "Part time",
  contract: "Contract",
  temporary: "Temporary",
  internship: "Internship",
};

/** Pay is public only when the job opts in AND has a number. */
export function publicPay(j: Pick<PublicJob, "showPay" | "payMin" | "payMax">): { min: number | null; max: number | null } | null {
  if (!j.showPay) return null;
  if (j.payMin == null && j.payMax == null) return null;
  return { min: j.payMin, max: j.payMax };
}

export function payText(j: Pick<PublicJob, "showPay" | "payMin" | "payMax">): string {
  const p = publicPay(j);
  if (!p) return "";
  const f = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  if (p.min != null && p.max != null) return p.min === p.max ? f(p.min) : `${f(p.min)} – ${f(p.max)}`;
  return p.min != null ? `From ${f(p.min)}` : `Up to ${f(p.max!)}`;
}

/** Pay at or under 500 reads as hourly; above as yearly. */
function payUnit(p: { min: number | null; max: number | null }): "HOUR" | "YEAR" {
  return Math.max(p.min ?? 0, p.max ?? 0) <= 500 ? "HOUR" : "YEAR";
}

/** schema.org JobPosting for Google for Jobs. https://developers.google.com/search/docs/appearance/structured-data/job-posting */
export function jobPostingJsonLd(j: PublicJob, jobUrl: string, directApply = true): Record<string, unknown> {
  const out: Record<string, unknown> = {
    "@context": "https://schema.org/",
    "@type": "JobPosting",
    title: j.title,
    description: textToHtml(j.description) || `<p>${esc(j.title)}</p>`,
    identifier: { "@type": "PropertyValue", name: j.companyName, value: `${j.slug}-${j.id}` },
    datePosted: (j.postedAt ?? "").slice(0, 10) || undefined,
    validThrough: j.closesAt ? `${j.closesAt}T23:59:59` : undefined,
    employmentType: GOOGLE_EMPLOYMENT[j.employmentType] ?? "FULL_TIME",
    hiringOrganization: { "@type": "Organization", name: j.companyName, ...(j.website ? { sameAs: j.website } : {}) },
    directApply,
    url: jobUrl,
  };
  const state = j.state ?? "";
  if (j.location.trim() || state) {
    out.jobLocation = {
      "@type": "Place",
      address: {
        "@type": "PostalAddress",
        ...(j.location.trim() ? { addressLocality: j.location.trim() } : {}),
        ...(state ? { addressRegion: state } : {}),
        addressCountry: "US",
      },
    };
  }
  if (j.remote === "remote" || (!j.location.trim() && !state)) {
    out.jobLocationType = "TELECOMMUTE";
    out.applicantLocationRequirements = { "@type": "Country", name: "USA" };
  }
  const p = publicPay(j);
  if (p) {
    out.baseSalary = {
      "@type": "MonetaryAmount",
      currency: "USD",
      value: { "@type": "QuantitativeValue", ...(p.min != null ? { minValue: p.min } : {}), ...(p.max != null ? { maxValue: p.max } : {}), unitText: payUnit(p) },
    };
  }
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

/** Jobs that may appear publicly: open, not past their close date. */
export function jobIsListed(status: string, closesAt: string | null, today: string): boolean {
  if (status !== "open") return false;
  return !closesAt || closesAt >= today;
}

/**
 * Shop ids the sample seed owns, plus debugging-era `dindustri*` tenants.
 * These are never a person's active shop. A real company's shop id is never
 * one of the named sample ids. Public listings stay off until the shop's
 * careers setting turns them on.
 */
export const SAMPLE_SHOP_IDS = ["sample-owner", "sample-lexington"] as const;
/** created_by written by crok seed-sample. */
export const SAMPLE_CREATED_BY = "seed-sample";

export function isSampleShop(shopId: string): boolean {
  return isSampleShopId(shopId);
}

/**
 * Sample-company posts stay off the public board unless that shop's careers
 * setting turns them on. Drafts and closed posts stay hidden either way.
 * A real company's posts are not affected.
 */
export function samplePostPublic(row: {
  shopId: string;
  createdBy?: string | null;
  showSample: boolean;
  status: string;
}): boolean {
  if (row.status !== "open") return false;
  const sample = isSampleShop(row.shopId) || (row.createdBy ?? "") === SAMPLE_CREATED_BY;
  if (sample && !row.showSample) return false;
  return true;
}

/** The company page itself stays off the public board for a sample shop until the same setting is on. */
export function sampleCompanyPublic(shopId: string, showSample: boolean): boolean {
  if (!isSampleShop(shopId)) return true;
  return showSample;
}

/* ---------- Apply form ---------- */

export const HONEYPOT_FIELD = "website";
export const MIN_FILL_MS = 3000;
export const CONFIRM_TTL_HOURS = 48;
export const MAX_BODY_BYTES = uploadMaxBytes() + 256 * 1024;
export const RESUME_LIMIT_LABEL = uploadMaxLabel();

export type ApplyInput = {
  name: string;
  email: string;
  phone: string;
  consent: boolean;
  honeypot: string;
  startedAt: number | null;
  filename: string;
  size: number;
  head: Uint8Array;
};

export type ApplyCheck =
  | { ok: true; kind: ResumeKind; name: string; email: string; phone: string }
  | { ok: false; bot: true }
  | { ok: false; bot: false; error: string };

const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

export function checkApplication(a: ApplyInput, now: number): ApplyCheck {
  // Bots: filled the hidden field, or submitted faster than a person can. Treated as success
  // silently by the caller so they learn nothing.
  if (a.honeypot.trim() !== "") return { ok: false, bot: true };
  if (a.startedAt != null && now - a.startedAt < MIN_FILL_MS) return { ok: false, bot: true };
  const name = a.name.trim().replace(/\s+/g, " ");
  const email = a.email.trim().toLowerCase();
  const phone = a.phone.trim();
  if (name.length < 2 || name.length > 120) return { ok: false, bot: false, error: "Please enter your full name." };
  if (!EMAIL.test(email) || email.length > 200) return { ok: false, bot: false, error: "Please enter a valid email address." };
  if (phone.length > 40 || (phone && !/^[0-9+().\-\s x]{7,40}$/i.test(phone))) return { ok: false, bot: false, error: "Please enter a valid phone number." };
  if (!a.consent) return { ok: false, bot: false, error: "Please agree to how we use your information." };
  const r = validateResume(a.filename, a.size, a.head);
  if ("error" in r) return { ok: false, bot: false, error: r.error };
  return { ok: true, kind: r.kind, name, email, phone };
}

/* ---------- Rate limits ---------- */

export type RateRule = { bucket: string; windowMinutes: number; max: number };

/** Apply attempts: 5 an hour per IP, 3 a day per email, 30 an hour per job. */
export function applyRateRules(ipHash: string, emailHash: string | null, jobId: number): RateRule[] {
  const rules: RateRule[] = [
    { bucket: `ip:${ipHash}`, windowMinutes: 60, max: 5 },
    { bucket: `job:${jobId}`, windowMinutes: 60, max: 30 },
  ];
  if (emailHash) rules.push({ bucket: `em:${emailHash}`, windowMinutes: 1440, max: 3 });
  return rules;
}
/** Confirm attempts: 20 an hour per IP. */
export function confirmRateRules(ipHash: string): RateRule[] {
  return [{ bucket: `cf:${ipHash}`, windowMinutes: 60, max: 20 }];
}

export function overLimit(rule: RateRule, countInWindow: number): boolean {
  return countInWindow >= rule.max;
}

/**
 * Address for a careers rate-limit bucket.
 * cf-connecting-ip only when the socket is the local tunnel or proxy.
 * Otherwise the socket address. Forwarding headers are ignored.
 */
export function clientIp(headers: Headers | null | undefined, socketAddress: string | null | undefined): string {
  return trustedClientIp(headers, socketAddress);
}

/* ---------- Confirmation link ---------- */

export function confirmTokenOk(t: string | null): t is string {
  return typeof t === "string" && /^[A-Za-z0-9_-]{43}$/.test(t);
}

/* ---------- Virus scan hook ---------- */

export type ScanResult = "clean" | "infected" | "error";

/**
 * Read a scanner's answer. Works with:
 *  - ajilaag/clamav-rest v2: HTTP 200 `[{ Status: "OK", Description, FileName }]` = clean,
 *    HTTP 406 with `Status: "FOUND"` = infected. Any other status, an empty array, or a
 *    status other than OK/FOUND is an error, so the file is not accepted.
 *  - older `/scan` object `{ Status: "OK"|"FOUND"|"ERROR" }` (same meanings; clean only on 200)
 *  - JSON `{ infected: boolean }`, `{ status: "clean"|"infected" }`, `{ data: { result: [{ is_infected }] } }`
 *  - plain text "Everything ok : true|false" or "OK" / "FOUND"
 *  - HTTP 406 with an empty or non-JSON body = infected
 */
export function parseScanResponse(status: number, body: string): ScanResult {
  const t = body.trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      const parsed = JSON.parse(t) as unknown;
      if (Array.isArray(parsed)) return parseV2Scan(parsed, status);
      if (parsed && typeof parsed === "object") return parseScanObject(parsed as Record<string, unknown>, status);
    } catch {
      /* not JSON */
    }
  }
  if (status === 406) return "infected";
  if (status < 200 || status >= 300) return "error";
  const m = /everything ok\s*:\s*(true|false)/i.exec(t);
  if (m) return m[1]!.toLowerCase() === "true" ? "clean" : "infected";
  if (/\bFOUND\b/.test(t)) return "infected";
  if (/^(stream: )?OK$/i.test(t)) return "clean";
  return "error";
}

function scanStatusName(item: Record<string, unknown>): string | undefined {
  return typeof item.Status === "string" ? item.Status.trim().toUpperCase() : undefined;
}

/** /v2/scan is always a JSON array. Clean is only HTTP 200 with every item Status OK. */
function parseV2Scan(items: unknown[], status: number): ScanResult {
  if (items.length === 0) return "error";
  let infected = false;
  let ok = 0;
  for (const item of items) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return "error";
    const name = scanStatusName(item as Record<string, unknown>);
    if (name === "FOUND") infected = true;
    else if (name === "OK") ok += 1;
    else return "error";
  }
  if (infected) return "infected";
  if (ok === items.length && status === 200) return "clean";
  return "error";
}

function parseScanObject(j: Record<string, unknown>, status: number): ScanResult {
  const name = scanStatusName(j);
  if (name === "FOUND") return "infected";
  if (name === "OK") return status === 200 ? "clean" : "error";
  if (name !== undefined) return "error";
  if (status === 406) return "infected";
  if (status < 200 || status >= 300) return "error";
  if (typeof j.infected === "boolean") return j.infected ? "infected" : "clean";
  if (j.status === "clean" || j.status === "infected") return j.status;
  const res = (j.data as { result?: { is_infected?: boolean }[] } | undefined)?.result;
  if (Array.isArray(res) && res.length > 0) return res.some((r) => r.is_infected) ? "infected" : "clean";
  return "error";
}

function loopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/** Shown by doctor and by a refused scan. Does not include the URL. */
export const CLAMAV_PLAIN_HTTP_REFUSAL =
  "CLAMAV_URL is plain http to a host that is not loopback. The scanner is not off. Use https. Plain http is allowed only for loopback, and files stay closed until a scan is clean.";

/** Non-loopback plain http is a configured scanner that must fail, not an unset one. */
export function scanUrlRefusal(url: string | undefined): string | null {
  if (!url?.trim()) return null;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== "http:") return null;
    if (loopbackHost(u.hostname)) return null;
    return CLAMAV_PLAIN_HTTP_REFUSAL;
  } catch {
    return null;
  }
}

/** True when a remote scan should run. A refused http URL still counts, so the scan errors. */
export function remoteScannerEngaged(url: string | undefined, token?: string): boolean {
  if (scanUrlRefusal(url)) return true;
  return scanUrlAllowed(url, { token });
}

/**
 * HTTPS is required. Plain http is allowed only for loopback, and never when a bearer
 * token is set (the LAN scanner is https://192.0.2.81:9443 and checks CLAMAV_TOKEN).
 */
export function scanUrlAllowed(url: string | undefined, opts?: { token?: string }): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.protocol === "http:") {
      if ((opts?.token ?? "").trim()) return false;
      return loopbackHost(u.hostname);
    }
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

/** ajilaag/clamav-rest logs POST /scan as deprecated. Call /v2/scan instead. */
export function clamavScanUrl(url: string): string {
  const u = new URL(url);
  const path = u.pathname.replace(/\/+$/, "") || "/";
  if (path === "/" || path === "/scan" || path === "/v2/scan") u.pathname = "/v2/scan";
  return u.toString();
}

/* ---------- Nationwide board filters ---------- */

export type BoardFilter = { state: string; remote: "" | RemoteKind; q: string };

/** Read ?state=XX&remote=remote&q=words. Anything unknown is ignored (never an error). */
export function parseBoardFilter(params: URLSearchParams): BoardFilter {
  const st = (params.get("state") ?? "").trim().toUpperCase();
  const rm = (params.get("remote") ?? "").trim().toLowerCase();
  const q = (params.get("q") ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
  return {
    state: US_STATE_CODES.includes(st) ? st : "",
    remote: (REMOTE_KINDS as readonly string[]).includes(rm) ? (rm as RemoteKind) : "",
    q,
  };
}

export function boardFilterActive(f: BoardFilter): boolean {
  return Boolean(f.state || f.remote || f.q);
}

/** Every keyword must appear in the title, company, department, location or description. */
export function filterJobs<T extends PublicJob>(jobs: T[], f: BoardFilter): T[] {
  const words = f.q.toLowerCase().split(" ").filter(Boolean).slice(0, 10);
  return jobs.filter((j) => {
    if (f.state && j.state !== f.state) return false;
    if (f.remote && j.remote !== f.remote) return false;
    if (words.length) {
      const hay = [j.title, j.companyName, j.department, j.location, stateName(j.state), j.description].join(" ").toLowerCase();
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });
}

/** "Austin, Texas · Hybrid", "Remote", or the city alone. */
export function placeText(j: Pick<PublicJob, "location" | "state" | "remote">): string {
  const where = [(j.location ?? "").trim(), stateName(j.state ?? "")].filter(Boolean).join(", ");
  if (j.remote === "remote") return where ? `Remote (${where})` : "Remote";
  if (j.remote === "hybrid") return where ? `${where} · Hybrid` : "Hybrid";
  return where;
}

export { REMOTE_LABEL };

/* ---------- Captcha (Cloudflare Turnstile) ---------- */

export const TURNSTILE_FIELD = "cf-turnstile-response";
export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_ORIGIN = "https://challenges.cloudflare.com";

/** On only when BOTH CAREERS_TURNSTILE_SITE_KEY and CAREERS_TURNSTILE_SECRET_KEY are set. */
export function turnstileConfig(env: Env): { siteKey: string; secret: string } | null {
  const siteKey = env.CAREERS_TURNSTILE_SITE_KEY?.trim();
  const secret = env.CAREERS_TURNSTILE_SECRET_KEY?.trim();
  return siteKey && secret ? { siteKey, secret } : null;
}

/** Cloudflare siteverify answer: success must be true, and the hostname must be ours when given. */
export function turnstileVerified(body: unknown, expectedHosts: string[]): boolean {
  if (!body || typeof body !== "object") return false;
  const b = body as { success?: unknown; hostname?: unknown };
  if (b.success !== true) return false;
  if (typeof b.hostname === "string" && b.hostname && expectedHosts.length) return expectedHosts.includes(normalizeHost(b.hostname));
  return true;
}

export function turnstileTokenOk(t: string): boolean {
  return t.length > 0 && t.length <= 2048;
}

/* ---------- Consent and privacy ---------- */

/** Bump when the consent wording changes; each application logs the version it saw. */
export const CONSENT_VERSION = "2026-10-15.2";
export const RETENTION_YEARS = 2;
/** Version of /terms and the seeker sections of /privacy. */
export const SITE_TERMS_VERSION = "2026-10-15.2";

export function consentText(companyName: string): string {
  return `I agree that ${companyName} may store my application and resume to consider me for jobs, and keep it for up to ${RETENTION_YEARS} years. I have read the privacy notice, and I can ask for my information to be deleted at any time.`;
}

/** Public job board at /jobs. On unless CAREERS_JOBS_PUBLIC is "false". Company and job pages stay reachable by link. */
export function jobsPublic(env: Env): boolean {
  return env.CAREERS_JOBS_PUBLIC?.trim().toLowerCase() !== "false";
}

/** Resume-first landing body for /. The signup link is live only when intake is on and seeker auth is configured. */
export function homeHtml(opts: { seekers: boolean; jobs: boolean; jobCount: number; acceptResumes?: boolean }): string {
  const live = opts.acceptResumes === true && opts.seekers;
  const post = `<p>${postResumeControl(live)}${opts.seekers ? ` &nbsp; <a href="/account/signin">Sign in</a>` : ""}</p>`;
  const lead = live
    ? `<p>Post your resume once. Hiring teams search for skills, trade and state, then contact you through this site. Your name, email and phone stay hidden until you say yes.</p>`
    : `<p>Hiring teams search for skills, trade and state, then contact you through this site. Resume posting is not open yet. Your name, email and phone stay hidden until you say yes.</p>`;
  const jobs = opts.jobs
    ? `<div class="card"><h2>Looking for open jobs?</h2><p>${opts.jobCount} open job${opts.jobCount === 1 ? "" : "s"} across the US. <a href="/jobs">Browse jobs</a></p></div>`
    : "";
  return `<h1>Let employers find you</h1>
${lead}
${post}
<div class="card"><h2>How it works</h2>
<p><strong>1. Make a profile.</strong> Add your trade, skills, certifications, state and a resume. Profiles start anonymous.</p>
<p><strong>2. Get contacted.</strong> Employers send a request with the job and pay range. You accept or decline.</p>
<p><strong>3. You stay in control.</strong> Hide, export or delete your profile any time. It is free for job seekers.</p></div>
${jobs}`;
}

/** Body of /terms. */
export function termsHtml(env: Env): string {
  const mail = privacyContact(env);
  return `<h1>Careers site terms</h1>
<p class="meta">Version ${esc(SITE_TERMS_VERSION)}. These terms apply to job seekers and employers using this careers site.</p>
<div class="card">
<h2>The service</h2><p>This site lets job seekers post a profile and resume, lets employers that use CROK search those profiles and send contact requests, and lists open jobs. It is free for job seekers.</p>
<h2>Your account</h2><p>Your seeker account is separate from any employer's staff system. Keep your password and second-factor code private. You must be at least 16 and tell the truth in your profile.</p>
<h2>What you may not post</h2><p>No one else's information, no false credentials, no Social Security numbers, birth dates, photos, salary history or criminal history, and no spam, malware or unlawful content. We may hide or remove profiles and accounts that break these rules.</p>
<h2>Employers</h2><p>Employers may only use profiles to recruit for real jobs, must not copy or resell them, and must follow equal-opportunity and privacy law. Searches and views are logged.</p>
<h2>No guarantee</h2><p>We do not promise interviews or hires and are not a party to any job offer. The site is provided as is.</p>
<h2>Ending</h2><p>You can delete your account at any time from My account. Profiles idle for 12 months expire.</p>
<h2>Changes and contact</h2><p>If these terms change we show the new version and ask you to agree again.${mail ? ` Questions: <a href="mailto:${esc(mail)}">${esc(mail)}</a>.` : ""}</p>
</div>`;
}

/** Contact line for privacy requests. CAREERS_PRIVACY_EMAIL when set. */
export function privacyContact(env: Env): string {
  const e = env.CAREERS_PRIVACY_EMAIL?.trim();
  return e && EMAIL.test(e) ? e : "";
}

/** Body of /privacy. Plain notice at collection, written to the strictest common US state standard. */
export function privacyHtml(env: Env): string {
  const mail = privacyContact(env);
  const how = mail
    ? `Email <a href="mailto:${esc(mail)}">${esc(mail)}</a> from the address you applied with, or reply to any email we sent you about your application.`
    : `Reply to any email we sent you about your application, or contact the company you applied to directly.`;
  return `<h1>Privacy notice for job seekers and applicants</h1>
<p class="meta">Version ${esc(CONSENT_VERSION)}. This notice applies to everyone who uses this careers site, in every US state.</p>
<div class="card">
<h2>Who is responsible</h2>
<p>Each job is posted by the company named on it. That company decides how to use your application and is responsible for it. CROK hosts these pages for them.</p>
<h2>What we collect</h2>
<p>Only what you type into the form: your name, email, phone number (optional) and the resume you upload, plus the job you applied for, when you applied, and the version of the consent you agreed to. To stop abuse we keep a one-way scrambled form of your IP address and email for up to 2 days. We do not set cookies on the job pages and do not use advertising or tracking tools.</p>
<p>If you make a job seeker account we also keep your sign-in email, password (scrambled), second-factor setup, your profile (trade, skills, certifications, state, availability), your resume, and a sign-in cookie used only to keep you signed in.</p>
<p>We never ask for your Social Security number, date of birth, photo, salary history or criminal history on this site.</p>
<h2>Why we use it</h2>
<p>Only to consider you for jobs at the company you applied to and to contact you about your application. Resumes are encrypted, checked for viruses, and never made public.</p>
<h2>Resume bank</h2>
<p>Seeker profiles start anonymous: employers searching see your trade, skills, state and years of experience, not your name, email, phone or resume file. Your contact details go to an employer only after you accept their contact request; messages are relayed through this site until then. Every search, view and contact is logged, and views are rate-limited and watermarked.</p>
<h2>Sharing and sale</h2>
<p>We do not sell or share your personal information, and we do not use it for targeted advertising. It is seen only by the hiring team at the company you applied to and by the service providers that run this site for them (hosting, email delivery and virus scanning), under contract.</p>
<h2>How long we keep it</h2>
<p>Applications: up to ${RETENTION_YEARS} years from your application, then it is deleted, unless the law requires the company to keep it longer. If you never click the confirmation link we email you, nothing is kept beyond 48 hours. Seeker profiles: until you delete them, or 12 months after your last sign-in.</p>
<h2>Your rights</h2>
<p>Seekers can export or delete everything from My account. Anyone can ask to know what we hold about you, get a copy, correct it, or have it deleted. You can also withdraw your consent at any time. California residents have these rights under the CCPA as amended by the CPRA, and residents of other states with privacy laws have similar rights; we give them to everyone. We will not treat you differently for using them. We answer within 45 days.</p>
<h2>How to ask</h2>
<p>${how} We may ask you to confirm the request from the email address you applied with so nobody else can get or delete your information. You can also use an authorized agent.</p>
</div>`;
}

/**
 * Public careers site request handler (careers.crok.us.com). Called only by
 * server/middleware/crok-careers.ts for requests on the careers host.
 *
 * What it can do: read OPEN jobs of companies that switched their careers page on, take an
 * application into a holding table, email a confirm link, and (on confirm) put the candidate on
 * the hiring board. It never reads a session, never sets a cookie, and never calls internal APIs.
 */
import { createHash, randomBytes } from "node:crypto";
import { PUBLIC_LISTING_CACHE } from "@/lib/cache-policy";
import { resolveMail } from "@/lib/system-mail-core";
import { sendSystemMail } from "@/lib/system-mail.server";
import {
  CONFIRM_TTL_HOURS,
  CONSENT_VERSION,
  EMPLOYMENT_LABEL,
  TURNSTILE_FIELD,
  TURNSTILE_ORIGIN,
  TURNSTILE_VERIFY_URL,
  careersHosts,
  consentText,
  filterJobs,
  placeText,
  privacyHtml,
  turnstileConfig,
  turnstileTokenOk,
  turnstileVerified,
  HONEYPOT_FIELD,
  MAX_BODY_BYTES,
  RESUME_LIMIT_LABEL,
  applyRateRules,
  careersRoute,
  homeHtml,
  jobsPublic,
  termsHtml,
  checkApplication,
  clientIp,
  confirmRateRules,
  confirmTokenOk,
  esc,
  SAMPLE_CREATED_BY,
  SAMPLE_SHOP_IDS,
  jobIsListed,
  sampleCompanyPublic,
  samplePostPublic,
  jobPostingJsonLd,
  jsonForScript,
  methodAllowed,
  overLimit,
  payText,
  textToHtml,
  type PublicJob,
  type RateRule,
} from "@/lib/careers-core";
import { getSql } from "@/lib/db";
import { putModuleFile } from "@/lib/module-volume";
import { seekerAuthConfig, seekerRoute, type SeekerRoute } from "@/lib/seeker/seeker-core";
import { isDemoMode } from "@/lib/demo/demo-core";
import { DEFAULT_STAGES, REMOTE_KINDS, US_STATE_CODES, stateName, type RemoteKind } from "@/lib/recruit-core";
import {
  FEED_PAGE_SIZE,
  WORKPLACES,
  feedDetailRateRules,
  feedListRateRules,
  feedMaxAgeDays,
  feedQueryActive,
  parseFeedQuery,
  type PublicFeedCard,
  type Workplace,
} from "@/lib/job-feed-core";
import { companyJobsHtml, feedCardsHtml, feedDetailBody, feedFiltersHtml, feedPagerHtml, feedPath, homeStatesHtml, resumeCta, stateIndexHtml } from "@/lib/job-feed-html";
import { feedTableReady, readFeedCategories, readFeedOne, readFeedPage, readFeedStates, readPriorityStates, type PublicListingRow } from "@/lib/job-feed-sync";
import { RESUME_TYPES, safeFilename } from "@/lib/recruit-ats-core";
import { resumeStorageReady, seal } from "@/lib/recruit-file-crypto";
import { requireCleanUpload } from "@/lib/file-scan";
import { scanStoredFile, scannerConfigured } from "@/lib/recruit-scan.server";
import {
  RESUME_SCAN_REQUIRED,
  comingSoonControl,
  footerResume,
  publicApplyDecision,
  readAcceptSeekerResumes,
  resumeIntakeBound,
  resumesAccepted,
  runWithResumeIntake,
  seekerIntakeStatus,
} from "@/lib/seeker-resume-core";
import { seekerPasswordCsp } from "@/lib/seeker/password-toggle";
import { chosenSlot, pickTokenOk, slotLabel } from "@/lib/recruit-mail-core";
import { recruitTimeZone, sendInterviewConfirmed, tokenHash } from "@/lib/recruit-mail.server";

const env = (k: string) => process.env[k]?.trim() || undefined;
type Sql = Awaited<ReturnType<typeof getSql>>;

function baseUrl(): string {
  return (env("CAREERS_PUBLIC_URL") ?? "https://careers.crok.us.com").replace(/\/+$/, "");
}

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

/** The job page also loads the Turnstile widget when a captcha is configured. */
const TURNSTILE_CSP =
  `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src ${TURNSTILE_ORIGIN}; frame-src ${TURNSTILE_ORIGIN}; connect-src ${TURNSTILE_ORIGIN}; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

function respond(body: string, status = 200, type = "text/html; charset=utf-8", cache = "no-store", csp?: string): Response {
  const headers: Record<string, string> = { ...SECURITY_HEADERS, "content-type": type, "cache-control": cache };
  if (csp) headers["content-security-policy"] = csp;
  return new Response(body, { status, headers });
}

function page(title: string, body: string, opts: { head?: string; status?: number; cache?: string; noindex?: boolean; csp?: string } = {}): Response {
  const raw = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>${opts.noindex ? '<meta name="robots" content="noindex">' : ""}
<style>
body{font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;color:#1b1f24;background:#f6f7f9}
main{max-width:760px;margin:0 auto;padding:24px 16px 64px}
a{color:#0b57d0}h1{font-size:1.6rem;margin:.2em 0 .4em}h2{font-size:1.15rem}
.card{background:#fff;border:1px solid #dde1e6;border-radius:12px;padding:16px;margin:12px 0}
.meta{color:#5b6470;font-size:.92rem}
label{display:block;margin:12px 0 4px;font-weight:600}
input[type=text],input[type=search],input[type=email],input[type=tel],input[type=file],select{width:100%;box-sizing:border-box;padding:10px;border:1px solid #c4c9d0;border-radius:8px;font:inherit;background:#fff}
.check{display:flex;gap:8px;align-items:flex-start;font-weight:400}
button{margin-top:16px;padding:10px 18px;border:0;border-radius:8px;background:#0b57d0;color:#fff;font:inherit;font-weight:600;cursor:pointer}
button.btn-soon,button.btn-soon:disabled{margin-top:0;background:#e4e7eb;color:#1b1f24;-webkit-text-fill-color:#1b1f24;border:1px solid #5c6570;cursor:not-allowed;opacity:1;pointer-events:none}
.soon-label{font-weight:700}
.err{color:#b3261e;font-weight:600}.hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
footer{color:#5b6470;font-size:.85rem;margin-top:32px}
.filters{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));align-items:end}
.cta{border-color:#0b57d0}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid #0f5f68;outline-offset:2px}
.acct{max-width:28rem;margin:0 auto}
.brand-kicker{margin:0;font-size:.72rem;font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:#0f5f68}
body:has(.acct){background:#f3f1ec;color:#1b1914}
.brand-word{margin:.35rem 0 0;font-size:1.7rem;font-weight:600;letter-spacing:-.04em;line-height:1;color:#1b1914}
.acct h1{font-size:1.35rem;letter-spacing:-.03em;margin:.7rem 0 .35rem}
.acct .card{border:1px solid #ddd4c6;border-radius:20px;background:#fffcf7;box-shadow:0 18px 40px rgba(27,25,20,.08)}
.acct label{color:#534e45;font-size:.9rem}
.acct input[type=text],.acct input[type=email],.acct input[type=tel],.acct input[type=number],.acct input[type=password],.acct select,.acct textarea,.pw input{width:100%;box-sizing:border-box;min-height:2.75rem;padding:10px 12px;border:1px solid #c4bbaa;border-radius:12px;background:#fff;color:#1b1914;font:inherit}
.pw{position:relative}
.pw input{padding-right:4.4rem}
.pw-eye{position:absolute;right:.35rem;top:50%;transform:translateY(-50%);width:3.4rem;height:2rem;margin:0;padding:0;border:0;border-radius:8px;background:transparent;color:#534e45;font:600 .78rem/1 system-ui,sans-serif;cursor:pointer}
.pw-eye:hover,.pw-eye:focus-visible{color:#1b1914}
.acct button,.acct .btn{min-height:2.75rem;border:0;border-radius:999px;background:#1b1914;color:#f3f1ec}
.acct button.pw-eye{min-height:2rem;border-radius:8px;background:transparent;color:#534e45}
.acct a.btn{display:inline-flex;align-items:center}
.acct .err{color:#8d3a34}
@media (max-width:390px){main{padding:16px 12px 40px}.acct h1{font-size:1.2rem}.brand-word{font-size:1.4rem}.acct .card{padding:12px}}
@media (prefers-reduced-motion:no-preference){.acct .card{animation:acct-in .5s ease}}
@media (prefers-reduced-motion:reduce){.acct .card,.pw-eye{animation:none}}
@keyframes acct-in{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
.btn{display:inline-block;padding:10px 18px;border-radius:8px;background:#0b57d0;color:#fff;font-weight:600;text-decoration:none}
.filters label{margin:0 0 4px}.filters button{margin:0}
@media (max-width:640px){.filters{grid-template-columns:1fr}}
</style>${opts.head ?? ""}</head>
<body><main>${body}<footer>${footerResume(resumesAccepted())} · <a href="/jobs">Jobs</a> · <a href="/privacy">Privacy notice</a> · <a href="/terms">Terms</a> · <a href="https://www.eeoc.gov/poster" rel="noopener">EEO is the Law</a> · Careers pages powered by CROK.</footer></main></body></html>`;
  const base = opts.csp ?? SECURITY_HEADERS["content-security-policy"];
  const policy = raw.includes('id="pw-eye"') ? seekerPasswordCsp(base) : opts.csp;
  return respond(raw, opts.status ?? 200, "text/html; charset=utf-8", opts.cache ?? "no-store", policy);
}

function notFound(): Response {
  return page("Not found", `<h1>Page not found</h1><p><a href="/jobs">See open jobs</a></p>`, { status: 404, noindex: true });
}

async function tablesReady(sql: Sql): Promise<boolean> {
  const r = await sql.query<{ a: string | null; b: string | null; c: string | null; d: string | null }>(
    `select to_regclass('recruit_careers_site')::text as a, to_regclass('recruit_careers_pending')::text as b, to_regclass('recruit_careers_hit')::text as c,
            to_regclass('recruit_careers_consent')::text as d`,
  );
  return Boolean(r[0]?.a && r[0]?.b && r[0]?.c && r[0]?.d);
}

type JobRow = {
  id: number; shop_id: string; slug: string; company_name: string; website: string; title: string; department: string;
  location: string; state: string; remote: string; employment_type: string; description: string; posted_at: string | null; closes_at: string | null;
  status: string; show_pay: boolean; pay_min: string | null; pay_max: string | null;
  created_by: string; show_sample: boolean;
};

async function readPublicJobs(sql: Sql, filter: { slug?: string; jobId?: number }): Promise<(PublicJob & { shopId: string })[]> {
  const rows = await sql.query<JobRow>(
    `select j.id, j.shop_id, s.slug, s.company_name, s.website, j.title, j.department, j.location, j.state, j.remote, j.employment_type,
            j.description, j.posted_at::text, j.closes_at::text, j.status, j.show_pay, j.pay_min::text, j.pay_max::text,
            j.created_by, coalesce(s.show_sample, false) as show_sample
       from recruit_job j join recruit_careers_site s on s.shop_id = j.shop_id and s.enabled = true
      where j.status = 'open' and j.is_demo = $1
        and ($2::text is null or s.slug = $2) and ($3::int is null or j.id = $3)
        and (
          coalesce(s.show_sample, false)
          or (not (j.shop_id = any($4::text[])) and coalesce(j.created_by, '') <> $5)
        )
      order by s.company_name, j.posted_at desc nulls last, j.id desc
      limit 500`,
    [isDemoMode(), filter.slug ?? null, filter.jobId ?? null, [...SAMPLE_SHOP_IDS], SAMPLE_CREATED_BY],
  );
  const today = new Date().toISOString().slice(0, 10);
  return rows
    .filter((r) => jobIsListed(r.status, r.closes_at, today) && samplePostPublic({
      shopId: r.shop_id,
      createdBy: r.created_by,
      showSample: Boolean(r.show_sample),
      status: r.status,
    }))
    .map((r) => ({
      id: r.id, shopId: r.shop_id, slug: r.slug, companyName: r.company_name || r.slug, website: r.website, title: r.title,
      department: r.department, location: r.location,
      state: US_STATE_CODES.includes(r.state) ? r.state : "",
      remote: ((REMOTE_KINDS as readonly string[]).includes(r.remote) ? r.remote : "onsite") as RemoteKind,
      employmentType: r.employment_type, description: r.description,
      postedAt: r.posted_at, closesAt: r.closes_at, showPay: r.show_pay,
      payMin: r.pay_min == null ? null : Number(r.pay_min), payMax: r.pay_max == null ? null : Number(r.pay_max),
    }));
}

function jobUrl(j: Pick<PublicJob, "slug" | "id">): string {
  return `${baseUrl()}/c/${j.slug}/jobs/${j.id}`;
}

function jobMeta(j: PublicJob): string {
  return [j.department, placeText(j) || "Remote", EMPLOYMENT_LABEL[j.employmentType] ?? "", payText(j)].filter(Boolean).map(esc).join(" · ");
}

function jobList(jobs: PublicJob[], showCompany: boolean): string {
  if (jobs.length === 0) return `<p>No open jobs right now. Check back soon.</p>`;
  return jobs
    .map((j) => `<div class="card"><h2><a href="/c/${esc(j.slug)}/jobs/${j.id}">${esc(j.title)}</a></h2><div class="meta">${showCompany ? `${esc(j.companyName)} · ` : ""}${jobMeta(j)}</div></div>`)
    .join("\n");
}

function cardFromRow(row: PublicListingRow): PublicFeedCard {
  const workplace = (WORKPLACES as readonly string[]).includes(row.workplace) ? (row.workplace as Workplace) : "onsite";
  return {
    id: row.id,
    title: row.title,
    employer: row.employer,
    city: row.city,
    state: row.state,
    remote: row.remote,
    workplace,
    postedAt: row.posted_at,
    summary: row.summary,
    category: row.category,
    payMin: row.pay_min == null ? null : Number(row.pay_min),
    payMax: row.pay_max == null ? null : Number(row.pay_max),
    payUnit: row.pay_unit,
    applyUrl: row.apply_url,
  };
}

async function feedLimited(req: Request, sql: Sql, kind: "list" | "detail", socketAddress: string): Promise<Response | null> {
  const ip = clientIp(req.headers, socketAddress);
  const rules = kind === "list" ? feedListRateRules(hashKey("ip", ip)) : feedDetailRateRules(hashKey("ip", ip));
  if (await limited(sql, rules)) {
    return page("Slow down", `<h1>Too many requests</h1><p>Please try again in a minute.</p>`, { status: 429, noindex: true });
  }
  return null;
}

/** Public feed. No session. Company jobs posted on this site stay on the same page. */
async function renderFeedList(req: Request, sql: Sql, url: URL, lockedState: string, socketAddress: string): Promise<Response> {
  const blocked = await feedLimited(req, sql, "list", socketAddress);
  if (blocked) return blocked;
  const query = parseFeedQuery(url.searchParams, lockedState);
  if (lockedState) query.state = lockedState;
  const path = feedPath(lockedState);
  const title = lockedState ? `Jobs in ${stateName(lockedState)}` : "Jobs across the US";
  const noindex = feedQueryActive(query, lockedState);
  if (!(await feedTableReady(sql))) {
    const shown = filterJobs(await readPublicJobs(sql, {}), { q: query.q, state: query.state, remote: query.remote });
    return page(title, `<h1>${esc(title)}</h1>${resumeCta(resumesAccepted())}${jobList(shown, true)}`, { cache: PUBLIC_LISTING_CACHE, noindex });
  }
  const priority = await readPriorityStates(sql);
  const { rows, total } = await readFeedPage(sql, query, FEED_PAGE_SIZE, priority);
  const categories = await readFeedCategories(sql, query.state);
  let company = "";
  if (query.page === 1 && !query.city && !query.category && query.withinDays == null) {
    const jobs = filterJobs(await readPublicJobs(sql, {}), { q: query.q, state: query.state, remote: query.remote })
      .filter((job) => !query.home || priority.includes(job.state));
    company = companyJobsHtml(jobs.slice(0, 20).map((j) => ({
      href: `/c/${j.slug}/jobs/${j.id}`,
      title: j.title,
      company: j.companyName,
      meta: [j.department, placeText(j), payText(j)].filter(Boolean).join(" · "),
    })));
  }
  const states = lockedState ? [] : await readFeedStates(sql);
  const home = lockedState ? "" : homeStatesHtml(priority, query.home);
  const body = `<h1>${esc(title)}</h1>${resumeCta(resumesAccepted())}${home}${feedFiltersHtml(query, path, categories, total)}${lockedState ? "" : stateIndexHtml(states)}${feedCardsHtml(rows.map(cardFromRow))}${feedPagerHtml(path, query, total)}${company}`;
  return page(title, body, {
    cache: noindex ? "no-store" : PUBLIC_LISTING_CACHE,
    noindex,
    head: noindex ? "" : `<link rel="canonical" href="${esc(baseUrl() + path)}">`,
  });
}

async function renderFeedDetail(req: Request, sql: Sql, id: number, socketAddress: string): Promise<Response> {
  const blocked = await feedLimited(req, sql, "detail", socketAddress);
  if (blocked) return blocked;
  if (!(await feedTableReady(sql))) return notFound();
  const row = await readFeedOne(sql, id);
  if (!row) return notFound();
  const card = cardFromRow(row);
  const pageUrl = `${baseUrl()}/jobs/listing/${card.id}`;
  const view = feedDetailBody(card, pageUrl, feedMaxAgeDays(process.env.JOB_FEED_MAX_AGE_DAYS), resumesAccepted());
  return page(`${card.title} – ${card.employer}`, view.body, { head: view.head, cache: PUBLIC_LISTING_CACHE });
}

function applyForm(j: PublicJob, error = "", values: Record<string, string> = {}): string {
  const ts = turnstileConfig(process.env);
  return `<h2 id="apply">Apply</h2>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/c/${esc(j.slug)}/jobs/${j.id}#apply" enctype="multipart/form-data" class="card">
<input type="hidden" name="ts" value="${Date.now()}">
<input type="hidden" name="src" value="${esc(values.src ?? "")}">
<div class="hp" aria-hidden="true"><label>Website<input type="text" name="${HONEYPOT_FIELD}" tabindex="-1" autocomplete="off"></label></div>
<label for="name">Full name</label><input type="text" id="name" name="name" required maxlength="120" autocomplete="name" value="${esc(values.name ?? "")}">
<label for="email">Email</label><input type="email" id="email" name="email" required maxlength="200" autocomplete="email" value="${esc(values.email ?? "")}">
<label for="phone">Phone</label><input type="tel" id="phone" name="phone" maxlength="40" autocomplete="tel" value="${esc(values.phone ?? "")}">
<label for="resume">Resume (PDF or Word .docx, up to ${RESUME_LIMIT_LABEL})</label><input type="file" id="resume" name="resume" required accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document">
<label class="check"><input type="checkbox" name="consent" value="1" required> <span>${esc(consentText(j.companyName))} <a href="/privacy" target="_blank" rel="noopener">Privacy notice</a></span></label>
<input type="hidden" name="consent_version" value="${esc(CONSENT_VERSION)}">
${ts ? `<div class="cf-turnstile" data-sitekey="${esc(ts.siteKey)}" style="margin-top:12px"></div>` : ""}
<button type="submit">Send application</button>
<p class="meta">We'll email you a link to confirm. Your application is sent only after you click it.</p>
</form>`;
}

function applyClosedHtml(): string {
  return `<h2 id="apply">Apply</h2><div class="card"><p>${comingSoonControl("Send application")}</p><p class="meta">This site is not taking resumes right now. The job listing stays up.</p></div>`;
}

function jobPage(j: PublicJob, error = "", values: Record<string, string> = {}, status = 200): Response {
  const decision = publicApplyDecision({ accept: resumesAccepted(), scanReady: scannerConfigured() });
  const ts = decision.ok ? turnstileConfig(process.env) : null;
  const ld = `<script type="application/ld+json">${jsonForScript(jobPostingJsonLd(j, jobUrl(j), decision.ok))}</script><link rel="canonical" href="${esc(jobUrl(j))}">` +
    (ts ? `<script src="${TURNSTILE_ORIGIN}/turnstile/v0/api.js" async defer></script>` : "");
  const apply = decision.ok
    ? applyForm(j, error, values)
    : decision.status === 403
      ? applyClosedHtml()
      : `<h2 id="apply">Apply</h2><div class="card"><p>${esc(RESUME_SCAN_REQUIRED)}</p></div>`;
  return page(
    `${j.title} – ${j.companyName}`,
    `<p class="meta"><a href="/c/${esc(j.slug)}">${esc(j.companyName)} jobs</a></p><h1>${esc(j.title)}</h1><p class="meta">${jobMeta(j)}</p>
<div class="card">${textToHtml(j.description) || "<p>Details coming soon.</p>"}</div>
${apply}`,
    { head: ld, status, cache: status === 200 && !error ? PUBLIC_LISTING_CACHE : "no-store", csp: ts ? TURNSTILE_CSP : undefined },
  );
}

function intakeClosed(status: 403 | 404): Response {
  return page(
    "Coming soon",
    `<h1>Coming soon</h1><p>Posting a resume is not open on this site right now.</p><p><a href="/jobs">See open jobs</a></p>`,
    { status, noindex: true },
  );
}

/* ---------- Rate limiting ---------- */

function hashKey(kind: string, v: string): string {
  const salt = env("CAREERS_HASH_SALT") ?? env("RECRUIT_FILE_KEY") ?? env("BETTER_AUTH_SECRET") ?? "crok-careers";
  return createHash("sha256").update(`${kind}:${salt}:${v}`).digest("hex").slice(0, 32);
}

async function limited(sql: Sql, rules: RateRule[]): Promise<boolean> {
  for (const rule of rules) {
    const r = await sql.query<{ n: number }>(
      `select count(*)::int as n from recruit_careers_hit where bucket = $1 and created_at > now() - make_interval(mins => $2)`,
      [rule.bucket, rule.windowMinutes],
    );
    if (overLimit(rule, r[0]?.n ?? 0)) return true;
  }
  for (const rule of rules) await sql.query(`insert into recruit_careers_hit (bucket) values ($1)`, [rule.bucket]);
  return false;
}

async function housekeeping(sql: Sql): Promise<void> {
  if (Math.random() > 0.05) return;
  await sql.query(`delete from recruit_careers_hit where created_at < now() - interval '2 days'`);
  await sql.query(`delete from recruit_careers_pending where confirmed_at is null and expires_at < now()`);
}

/* ---------- Mail ---------- */

export function careersMailReady(): boolean {
  // Unchanged rule: only CAREERS_MAIL_TRANSPORT=smtp with CAREERS_SMTP_* (or console off production).
  return resolveMail("careers", process.env).mode !== "off";
}

async function sendConfirm(to: string, name: string, job: PublicJob, link: string, shopId: string): Promise<void> {
  const text =
    `Hi ${name},\n\nThanks for applying for ${job.title} at ${job.companyName}. Please confirm your application by opening this link:\n\n${link}\n\n` +
    `The link works once and expires in ${CONFIRM_TTL_HOURS} hours. If you didn't apply, ignore this email and nothing is kept.`;
  if (resolveMail("careers", process.env).mode !== "smtp") {
    console.log(`[crok-careers] confirm link for ${to}: ${link}`);
    return;
  }
  await sendSystemMail("careers", { to, subject: `Confirm your application: ${job.title}`, text }, { shopId });
}

/* ---------- Captcha ---------- */

/** True when no captcha is configured, or Cloudflare says the token is good. Fails closed. */
async function captchaPassed(token: string, ip: string): Promise<boolean> {
  const cfg = turnstileConfig(process.env);
  if (!cfg) return true;
  if (!turnstileTokenOk(token)) return false;
  try {
    const body = new URLSearchParams({ secret: cfg.secret, response: token });
    if (ip && ip !== "unknown") body.set("remoteip", ip);
    const r = await fetch(TURNSTILE_VERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return false;
    return turnstileVerified(await r.json(), careersHosts(process.env));
  } catch (err) {
    console.error("[crok-careers] captcha check failed:", (err as Error).message);
    return false;
  }
}

/* ---------- Apply ---------- */

async function handleApply(req: Request, sql: Sql, j: PublicJob & { shopId: string }, socketAddress: string): Promise<Response> {
  const decision = publicApplyDecision({ accept: resumesAccepted(), scanReady: scannerConfigured() });
  if (!decision.ok) {
    if (decision.status === 403) return intakeClosed(403);
    return page("Coming soon", `<h1>Coming soon</h1><p>${esc(RESUME_SCAN_REQUIRED)}</p><p><a href="/c/${esc(j.slug)}/jobs/${j.id}">Back to the job</a></p>`, { status: 503, noindex: true });
  }
  const len = Number(req.headers.get("content-length") ?? "0");
  if (!len || len > MAX_BODY_BYTES) return jobPage(j, `Resumes can be ${RESUME_LIMIT_LABEL} at most.`, {}, 413);
  if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) return jobPage(j, "Please use the form below.", {}, 400);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return jobPage(j, "We couldn't read that form. Please try again.", {}, 400);
  }
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : "";
  };
  const file = form.get("resume");
  const values = { name: str("name").slice(0, 120), email: str("email").slice(0, 200), phone: str("phone").slice(0, 40), src: str("src").slice(0, 40) };
  const bytes = file && typeof file !== "string" ? Buffer.from(await file.arrayBuffer()) : Buffer.alloc(0);
  const ts = Number(str("ts"));
  const check = checkApplication(
    {
      name: values.name, email: values.email, phone: values.phone, consent: str("consent") === "1",
      honeypot: str(HONEYPOT_FIELD), startedAt: Number.isFinite(ts) && ts > 0 ? ts : null,
      filename: file && typeof file !== "string" ? file.name : "", size: bytes.length, head: bytes.subarray(0, 8),
    },
    Date.now(),
  );
  const sent = page("Check your email", `<h1>Check your email</h1><p>We sent a confirmation link to the address you gave. Open it to finish your application for <strong>${esc(j.title)}</strong>.</p><p><a href="/c/${esc(j.slug)}">Back to ${esc(j.companyName)} jobs</a></p>`, { noindex: true });
  if (!check.ok && check.bot) return sent;
  const ip = clientIp(req.headers, socketAddress);
  const emailHash = check.ok ? hashKey("em", check.email) : null;
  if (await limited(sql, applyRateRules(hashKey("ip", ip), emailHash, j.id))) {
    return jobPage(j, "Too many applications from here. Please try again later.", values, 429);
  }
  if (!check.ok) return jobPage(j, check.error, values, 400);
  if (!(await captchaPassed(str(TURNSTILE_FIELD), ip))) return jobPage(j, "Please complete the check that you're not a robot, then send again.", values, 400);
  if (!careersMailReady() || !resumeStorageReady()) return jobPage(j, "Online applications aren't open yet. Please try again soon.", values, 503);

  const token = randomBytes(32).toString("base64url");
  const sha = createHash("sha256").update(bytes).digest("hex");
  let volumeKey: string;
  try {
    await requireCleanUpload(bytes);
    const sealed = await seal(bytes);
    const put = await putModuleFile(sql, { moduleId: "recruit", shopId: j.shopId, bytes: Buffer.from(sealed, "utf8"), scan: false });
    volumeKey = put.id;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Resume storage is not ready.";
    return jobPage(j, message, values, 409);
  }
  const pending = await sql.query<{ id: number }>(
    `insert into recruit_careers_pending (shop_id, job_id, name, email, phone, source, consent_at, token_hash, expires_at, filename, mime, size, sha256, data_enc, volume_key)
     values ($1,$2,$3,$4,$5,$6,now(),$7, now() + make_interval(hours => $8), $9,$10,$11,$12,null,$13) returning id`,
    [j.shopId, j.id, check.name, check.email, check.phone, `careers${values.src ? `:${values.src.replace(/[^a-z0-9_-]/gi, "")}` : ""}`,
      hashKey("tok", token), CONFIRM_TTL_HOURS, safeFilename(file && typeof file !== "string" ? file.name : "resume"), RESUME_TYPES[check.kind], bytes.length, sha, volumeKey],
  );
  const consentWording = consentText(j.companyName);
  await sql.query(
    `insert into recruit_careers_consent (shop_id, job_id, pending_id, email_hash, consent_version, consent_text_sha256, purpose)
     values ($1,$2,$3,$4,$5,$6,'application')`,
    [j.shopId, j.id, pending[0]!.id, emailHash, CONSENT_VERSION, createHash("sha256").update(consentWording).digest("hex")],
  );
  try {
    await sendConfirm(check.email, check.name, j, `${baseUrl()}/confirm?t=${token}`, j.shopId);
  } catch (err) {
    console.error("[crok-careers] confirm mail failed:", (err as Error).message);
    await sql.query(`delete from recruit_careers_consent where pending_id = $1 and confirmed_at is null`, [pending[0]!.id]);
    await sql.query(`delete from recruit_careers_pending where token_hash = $1`, [hashKey("tok", token)]);
    return jobPage(j, "We couldn't send the confirmation email. Please try again later.", values, 502);
  }
  return sent;
}

/* ---------- Confirm ---------- */

async function firstStage(sql: Sql, shopId: string): Promise<number | null> {
  const n = await sql.query<{ n: number }>(`select count(*)::int as n from recruit_stage where shop_id = $1`, [shopId]);
  if ((n[0]?.n ?? 0) === 0) {
    for (const [i, s] of DEFAULT_STAGES.entries()) {
      await sql.query(`insert into recruit_stage (shop_id, name, sort_order, kind) values ($1,$2,$3,$4) on conflict (shop_id, name) do nothing`, [shopId, s.name, i, s.kind]);
    }
  }
  const r = await sql.query<{ id: number }>(`select id from recruit_stage where shop_id = $1 and kind = 'active' order by sort_order, id limit 1`, [shopId]);
  return r[0]?.id ?? null;
}

const CONFIRM_DONE = () =>
  page("Application received", `<h1>Thank you</h1><p>Your application is confirmed and the hiring team will review it. You don't need to do anything else.</p>`, { noindex: true });
const CONFIRM_BAD = () =>
  page("Link expired", `<h1>This link has expired or was already used</h1><p>Confirmation links work once, for ${CONFIRM_TTL_HOURS} hours. If you still want to apply, please send the form again.</p><p><a href="/jobs">See open jobs</a></p>`, { status: 410, noindex: true });

async function handleConfirm(req: Request, url: URL, sql: Sql, socketAddress: string): Promise<Response> {
  if (!resumesAccepted()) return intakeClosed(req.method.toUpperCase() === "POST" ? 403 : 404);
  if (req.method.toUpperCase() !== "POST") {
    // GET only shows a button, so mail link-scanners that prefetch links don't confirm.
    const t = url.searchParams.get("t");
    if (!confirmTokenOk(t)) return CONFIRM_BAD();
    return page("Confirm your application", `<h1>Confirm your application</h1><form method="post" action="/confirm"><input type="hidden" name="t" value="${esc(t)}"><button type="submit">Yes, send my application</button></form>`, { noindex: true });
  }
  const ip = clientIp(req.headers, socketAddress);
  if (await limited(sql, confirmRateRules(hashKey("ip", ip)))) return page("Slow down", `<h1>Too many tries</h1><p>Please try again later.</p>`, { status: 429, noindex: true });
  const body = await req.text().catch(() => "");
  if (body.length > 2000) return CONFIRM_BAD();
  const t = new URLSearchParams(body).get("t");
  if (!confirmTokenOk(t)) return CONFIRM_BAD();
  // Claim the row atomically so a double click can't create two candidates.
  const claimed = await sql.query<{
    id: number; shop_id: string; job_id: number; name: string; email: string; phone: string; source: string; consent_at: string;
    filename: string; mime: string; size: number; sha256: string; data_enc: string | null; volume_key: string | null;
  }>(
    `update recruit_careers_pending set confirmed_at = now()
      where token_hash = $1 and confirmed_at is null and expires_at > now()
      returning id, shop_id, job_id, name, email, phone, source, consent_at::text, filename, mime, size, sha256, data_enc, volume_key`,
    [hashKey("tok", t)],
  );
  const p = claimed[0];
  if (!p) return CONFIRM_BAD();
  const job = await sql.query<{ status: string }>(`select status from recruit_job where id = $1 and shop_id = $2`, [p.job_id, p.shop_id]);
  if (job[0]?.status !== "open") {
    await sql.query(`update recruit_careers_pending set data_enc = null where id = $1`, [p.id]);
    return page("Job closed", `<h1>This job just closed</h1><p>Sorry, it stopped taking applications before you confirmed.</p><p><a href="/jobs">See open jobs</a></p>`, { noindex: true });
  }
  const existing = await sql.query<{ id: number }>(
    `select id from recruit_candidate where shop_id = $1 and lower(email) = $2 and is_demo = false order by id limit 1`,
    [p.shop_id, p.email],
  );
  let candidateId = existing[0]?.id;
  if (candidateId) {
    await sql.query(`update recruit_candidate set consent_at = $2, purge_after = null, phone = case when $3 = '' then phone else $3 end where id = $1`, [candidateId, p.consent_at, p.phone]);
  } else {
    const c = await sql.query<{ id: number }>(
      `insert into recruit_candidate (shop_id, name, email, phone, source, consent_at, created_by) values ($1,$2,$3,$4,$5,$6,'careers') returning id`,
      [p.shop_id, p.name, p.email, p.phone, p.source, p.consent_at],
    );
    candidateId = c[0]!.id;
  }
  const stageId = await firstStage(sql, p.shop_id);
  const app = await sql.query<{ id: number }>(
    `insert into recruit_application (shop_id, job_id, candidate_id, stage_id) values ($1,$2,$3,$4)
     on conflict (job_id, candidate_id) do update set updated_at = now() returning id`,
    [p.shop_id, p.job_id, candidateId, stageId],
  );
  const applicationId = app[0]!.id;
  let fileId: number | null = null;
  if (p.volume_key || p.data_enc) {
    const f = await sql.query<{ id: number }>(
      `insert into recruit_file (shop_id, application_id, filename, mime, size, sha256, scan_status, storage, data_enc, volume_key, uploaded_by)
       values ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9,'careers') returning id`,
      [p.shop_id, applicationId, p.filename, p.mime, p.size, p.sha256, p.volume_key ? "volume" : "db", p.volume_key ? null : p.data_enc, p.volume_key],
    );
    fileId = f[0]!.id;
  }
  await sql.query(`update recruit_careers_pending set data_enc = null, volume_key = null, application_id = $2 where id = $1`, [p.id, applicationId]);
  await sql.query(`update recruit_careers_consent set confirmed_at = now(), application_id = $2 where pending_id = $1`, [p.id, applicationId]);
  await sql.query(
    `insert into recruit_event (shop_id, application_id, candidate_id, actor_user_id, actor_name, action, detail) values ($1,$2,$3,'','Careers site','applied_online',$4)`,
    [p.shop_id, applicationId, candidateId, p.source],
  );
  if (fileId) {
    try {
      await scanStoredFile(fileId);
    } catch (err) {
      console.error("[crok-careers] scan failed, left as not scanned yet:", (err as Error).message);
    }
  }
  return CONFIRM_DONE();
}

/* ---------- Entry ---------- */

export async function handleCareersRequest(req: Request, socketAddress = ""): Promise<Response> {
  if (resumeIntakeBound()) return dispatchCareers(req, socketAddress);
  let accept = false;
  try {
    accept = await readAcceptSeekerResumes(await getSql());
  } catch {
    accept = false;
  }
  return runWithResumeIntake(accept, () => dispatchCareers(req, socketAddress));
}

async function dispatchCareers(req: Request, socketAddress: string): Promise<Response> {
  const url = new URL(req.url);
  const seeker = seekerRoute(url.pathname);
  if (seeker) return handleSeeker(req, url, seeker, socketAddress);
  const route = careersRoute(url.pathname);
  if (route.kind === "not_found") return notFound();
  if (!methodAllowed(route, req.method)) return respond("Method not allowed", 405, "text/plain; charset=utf-8");
  if (route.kind === "privacy") return page("Privacy notice", privacyHtml(process.env), { cache: "public, max-age=3600" });
  if (route.kind === "terms") return page("Careers site terms", termsHtml(process.env), { cache: "public, max-age=3600" });
  if ((route.kind === "jobs" || route.kind === "feed_state" || route.kind === "feed_listing") && !jobsPublic(process.env)) return notFound();
  if (route.kind === "robots") {
    return respond(`User-agent: *\nAllow: /\nDisallow: /jobs?\nDisallow: /confirm\nDisallow: /interview\nDisallow: /account\nDisallow: /api/\nSitemap: ${baseUrl()}/sitemap.xml\n`, 200, "text/plain; charset=utf-8", "public, max-age=3600");
  }
  const sql = await getSql();
  if (!(await tablesReady(sql))) return page("Careers", `<h1>Careers</h1><p>Coming soon.</p>`, { status: 503, noindex: true });
  await housekeeping(sql).catch(() => {});

  if (route.kind === "sitemap") {
    const jobs = await readPublicJobs(sql, {});
    const slugs = [...new Set(jobs.map((j) => j.slug))];
    const feedOn = jobsPublic(process.env) && await feedTableReady(sql);
    const feedStates = feedOn ? await readFeedStates(sql) : [];
    const feedIds = feedOn
      ? await sql.query<{ id: number }>(`select id from recruit_feed_listing where listed = true and expired_at is null order by posted_at desc nulls last, id desc limit 5000`)
      : [];
    const urls = [
      `${baseUrl()}/`,
      ...(jobsPublic(process.env) ? [`${baseUrl()}/jobs`] : []),
      ...feedStates.map((code) => `${baseUrl()}/jobs/state/${code.toLowerCase()}`),
      ...feedIds.map((row) => `${baseUrl()}/jobs/listing/${row.id}`),
      `${baseUrl()}/privacy`,
      `${baseUrl()}/terms`,
      ...slugs.map((s) => `${baseUrl()}/c/${s}`),
      ...jobs.map(jobUrl),
    ];
    return respond(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${esc(u)}</loc></url>`).join("\n")}\n</urlset>\n`,
      200, "application/xml; charset=utf-8", "public, max-age=900",
    );
  }
  if (route.kind === "home") {
    const pub = jobsPublic(process.env);
    const companyCount = pub ? (await readPublicJobs(sql, {})).length : 0;
    const feedCount = pub && await feedTableReady(sql)
      ? (await sql.query<{ n: number }>(`select count(*)::int as n from recruit_feed_listing where listed = true and expired_at is null`))[0]?.n ?? 0
      : 0;
    const count = companyCount + feedCount;
    const seekersOn = seekerAuthConfig(process.env) !== null;
    const accept = resumesAccepted();
    const title = accept && seekersOn ? "Post your resume, get found by employers" : "Careers";
    return page(title, homeHtml({ seekers: seekersOn, jobs: pub, jobCount: count, acceptResumes: accept }), { cache: PUBLIC_LISTING_CACHE });
  }
  if (route.kind === "jobs" || route.kind === "feed_state") {
    return renderFeedList(req, sql, url, route.kind === "feed_state" ? route.state : "", socketAddress);
  }
  if (route.kind === "feed_listing") {
    return renderFeedDetail(req, sql, route.id, socketAddress);
  }
  if (route.kind === "company") {
    const site = await sql.query<{ company_name: string; shop_id: string; show_sample: boolean }>(
      `select shop_id, company_name, coalesce(show_sample, false) as show_sample from recruit_careers_site where slug = $1 and enabled = true`,
      [route.slug],
    );
    if (!site[0] || !sampleCompanyPublic(site[0].shop_id, Boolean(site[0].show_sample))) return notFound();
    const jobs = await readPublicJobs(sql, { slug: route.slug });
    const name = site[0].company_name || route.slug;
    return page(`Jobs at ${name}`, `<h1>Jobs at ${esc(name)}</h1>${jobList(jobs, false)}`, { cache: PUBLIC_LISTING_CACHE });
  }
  if (route.kind === "job") {
    const [j] = await readPublicJobs(sql, { slug: route.slug, jobId: route.jobId });
    if (!j) return notFound();
    if (req.method.toUpperCase() === "POST") return handleApply(req, sql, j, socketAddress);
    return jobPage(j, "", { src: (url.searchParams.get("src") ?? "").slice(0, 40) });
  }
  if (route.kind === "interview") return handleInterviewPick(req, url, sql, socketAddress);
  return handleConfirm(req, url, sql, socketAddress);
}

/* ---------- Seeker accounts (resume bank MVP step 1) ---------- */

async function handleSeeker(req: Request, url: URL, route: SeekerRoute, socketAddress: string): Promise<Response> {
  const closed = seekerIntakeStatus({ accept: resumesAccepted(), kind: route.kind, method: req.method, caller: "signed_out" });
  if (closed) return intakeClosed(closed);
  if (url.pathname.startsWith("/api/seeker/") && route.kind !== "auth_api") return notFound();
  const sql = await getSql();
  const ready = await sql.query<{ a: string | null; b: string | null }>(
    `select to_regclass('seeker_user')::text as a, to_regclass('recruit_careers_hit')::text as b`,
  );
  if (!ready[0]?.a || !ready[0]?.b) return page("Accounts coming soon", `<h1>Job seeker accounts are coming soon</h1><p><a href="/jobs">See open jobs</a></p>`, { status: 503, noindex: true });
  const { handleSeekerRequest } = await import("@/lib/seeker/pages.server");
  return handleSeekerRequest(req, url, route, socketAddress, {
    page,
    limited: (rules) => limited(sql, rules),
    hashKey,
    captchaPassed,
    turnstileCsp: TURNSTILE_CSP,
    query: (text, params = []) => sql.query(text, params),
    acceptResumes: resumesAccepted(),
  });
}

/* ---------- Interview time pick (Recruit phase 4) ---------- */

const PICK_BAD = () =>
  page("Link expired", `<h1>This link has expired or was already used</h1><p>Please reply to the email from the hiring team and they'll sort out a time with you.</p>`, { status: 410, noindex: true });

/**
 * Single-use, token-gated page. Shows only the job title, company and offered times; never the
 * candidate's name or email. GET shows choices (so link scanners can't pick); POST books one.
 */
async function handleInterviewPick(req: Request, url: URL, sql: Sql, socketAddress: string): Promise<Response> {
  const ready = await sql.query<{ a: string | null }>(`select to_regclass('recruit_interview')::text as a`);
  if (!ready[0]?.a) return notFound();
  const post = req.method.toUpperCase() === "POST";
  let t: string | null = url.searchParams.get("t");
  let picked = "";
  if (post) {
    const ip = clientIp(req.headers, socketAddress);
    if (await limited(sql, confirmRateRules(hashKey("ip", ip)))) return page("Slow down", `<h1>Too many tries</h1><p>Please try again later.</p>`, { status: 429, noindex: true });
    const body = await req.text().catch(() => "");
    if (body.length > 2000) return PICK_BAD();
    const f = new URLSearchParams(body);
    t = f.get("t");
    picked = f.get("slot") ?? "";
  }
  if (!pickTokenOk(t)) return PICK_BAD();
  const rows = await sql.query<{ id: number; slots: string[]; job_title: string; company_name: string | null }>(
    `select i.id, i.slots, j.title as job_title, s.company_name
       from recruit_interview i
       join recruit_application a on a.id = i.application_id
       join recruit_job j on j.id = a.job_id
       left join recruit_careers_site s on s.shop_id = i.shop_id
      where i.token_hash = $1 and i.status = 'proposed' and i.token_expires_at > now()`,
    [tokenHash(t)],
  );
  const iv = rows[0];
  if (!iv) return PICK_BAD();
  const tz = recruitTimeZone();
  const company = iv.company_name || "the hiring team";
  const future = iv.slots.filter((s) => Date.parse(s) > Date.now());
  if (!post) {
    if (future.length === 0) return page("No times left", `<h1>These times have passed</h1><p>Please reply to the hiring team's email to set a new time.</p>`, { noindex: true });
    const opts = future.map((s, n) => `<p><label><input type="radio" name="slot" value="${esc(s)}"${n === 0 ? " checked" : ""}> ${esc(slotLabel(s, tz))}</label></p>`).join("");
    return page("Pick an interview time", `<h1>Pick an interview time</h1><p>${esc(iv.job_title)} at ${esc(company)}</p><form method="post" action="/interview"><input type="hidden" name="t" value="${esc(t)}">${opts}<button type="submit">Book this time</button></form>`, { noindex: true });
  }
  const slot = chosenSlot(future, picked);
  if (!slot) return PICK_BAD();
  // Claim atomically: the token is cleared, so the link works exactly once.
  const claimed = await sql.query<{ id: number; shop_id: string; application_id: number }>(
    `update recruit_interview set status = 'scheduled', starts_at = $2, token_hash = null, updated_at = now()
      where id = $1 and status = 'proposed' and token_hash = $3 returning id, shop_id, application_id`,
    [iv.id, slot, tokenHash(t)],
  );
  const c = claimed[0];
  if (!c) return PICK_BAD();
  await sql.query(
    `insert into recruit_event (shop_id, application_id, candidate_id, actor_user_id, actor_name, action, detail)
     select $1, a.id, a.candidate_id, '', 'Candidate', 'interview_picked', $3 from recruit_application a where a.id = $2`,
    [c.shop_id, c.application_id, slot],
  );
  try {
    await sendInterviewConfirmed(sql, c.id, { actorUserId: "", actorName: "Candidate" });
  } catch (err) {
    console.error("[crok-careers] interview confirm mail failed:", (err as Error).message);
  }
  return page("Interview booked", `<h1>You're booked</h1><p>${esc(iv.job_title)} at ${esc(company)}: <strong>${esc(slotLabel(slot, tz))}</strong>.</p><p>We've emailed you a calendar invite.</p>`, { noindex: true });
}

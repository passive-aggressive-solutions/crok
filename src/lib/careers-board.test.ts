import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CONSENT_VERSION, careersRoute, consentText, filterJobs, jobPostingJsonLd, methodAllowed, parseBoardFilter, placeText,
  privacyHtml, turnstileConfig, turnstileVerified, type PublicJob,
} from "./careers-core.ts";
import { US_STATES, US_STATE_CODES, validateJob } from "./recruit-core.ts";

const base: PublicJob = {
  id: 1, slug: "acme", companyName: "Acme", website: "", title: "Electrician", department: "Field", location: "Austin",
  state: "TX", remote: "onsite", employmentType: "full_time", description: "Commercial wiring and conduit.",
  postedAt: null, closesAt: null, showPay: false, payMin: null, payMax: null,
};
const jobs: PublicJob[] = [
  base,
  { ...base, id: 2, title: "Estimator", location: "Albany", state: "NY", remote: "hybrid", description: "Bids." },
  { ...base, id: 3, title: "Project Manager", location: "", state: "", remote: "remote", companyName: "Bolt Co", description: "Lead crews." },
];

test("all 50 states plus DC, no duplicates", () => {
  assert.equal(US_STATES.length, 51);
  assert.equal(new Set(US_STATE_CODES).size, 51);
  assert.ok(US_STATE_CODES.includes("DC"));
  assert.ok(US_STATE_CODES.includes("WY"));
});

test("board filter parsing ignores junk", () => {
  assert.deepEqual(parseBoardFilter(new URLSearchParams("state=tx&remote=REMOTE&q=  wiring   jobs ")), { state: "TX", remote: "remote", q: "wiring jobs" });
  assert.deepEqual(parseBoardFilter(new URLSearchParams("state=ZZ&remote=moon&q=")), { state: "", remote: "", q: "" });
  assert.equal(parseBoardFilter(new URLSearchParams(`q=${"a".repeat(500)}`)).q.length, 100);
});

test("state, remote and keyword filters", () => {
  const ids = (q: string) => filterJobs(jobs, parseBoardFilter(new URLSearchParams(q))).map((j) => j.id);
  assert.deepEqual(ids(""), [1, 2, 3]);
  assert.deepEqual(ids("state=NY"), [2]);
  assert.deepEqual(ids("remote=remote"), [3]);
  assert.deepEqual(ids("remote=hybrid&state=NY"), [2]);
  assert.deepEqual(ids("q=conduit"), [1]);
  assert.deepEqual(ids("q=bolt manager"), [3]);
  assert.deepEqual(ids("q=texas"), [1]);
  assert.deepEqual(ids("q=nothing-here"), []);
});

test("place text and JSON-LD carry state and remote", () => {
  assert.equal(placeText(base), "Austin, Texas");
  assert.equal(placeText(jobs[1]!), "Albany, New York · Hybrid");
  assert.equal(placeText(jobs[2]!), "Remote");
  assert.equal(placeText({ ...base, location: null as unknown as string, state: "TX" }), "Texas");
  const ld = jobPostingJsonLd(base, "u") as { jobLocation: { address: Record<string, string> }; jobLocationType?: string };
  assert.equal(ld.jobLocation.address.addressRegion, "TX");
  assert.equal(ld.jobLocationType, undefined);
  assert.equal(jobPostingJsonLd(jobs[2]!, "u").jobLocationType, "TELECOMMUTE");
  assert.equal(jobPostingJsonLd({ ...base, remote: "remote" }, "u").jobLocationType, "TELECOMMUTE");
});

test("job editor validates state and remote", () => {
  assert.equal(validateJob({ title: "x", state: "TX", remote: "hybrid" }), null);
  assert.equal(validateJob({ title: "x", state: "" }), null);
  assert.match(String(validateJob({ title: "x", state: "ZZ" })), /state/);
  assert.match(String(validateJob({ title: "x", remote: "moon" })), /remote/);
});

test("privacy page is public, GET only; nothing else new answers", () => {
  assert.deepEqual(careersRoute("/privacy"), { kind: "privacy" });
  assert.equal(methodAllowed({ kind: "privacy" }, "GET"), true);
  assert.equal(methodAllowed({ kind: "privacy" }, "POST"), false);
  for (const p of ["/privacy/x", "/search", "/api/careers", "/resume", "/seeker"]) assert.equal(careersRoute(p).kind, "not_found", p);
});

test("captcha is off unless both Turnstile keys are set", () => {
  assert.equal(turnstileConfig({}), null);
  assert.equal(turnstileConfig({ CAREERS_TURNSTILE_SITE_KEY: "a" }), null);
  assert.deepEqual(turnstileConfig({ CAREERS_TURNSTILE_SITE_KEY: "a", CAREERS_TURNSTILE_SECRET_KEY: "b" }), { siteKey: "a", secret: "b" });
  assert.equal(turnstileVerified({ success: true, hostname: "careers.crok.us.com" }, ["careers.crok.us.com"]), true);
  assert.equal(turnstileVerified({ success: true, hostname: "evil.example" }, ["careers.crok.us.com"]), false);
  assert.equal(turnstileVerified({ success: false }, ["careers.crok.us.com"]), false);
  assert.equal(turnstileVerified(null, []), false);
});

test("privacy notice covers rights, retention and deletion; consent is versioned", () => {
  const h = privacyHtml({});
  for (const want of [/CCPA/, /CPRA/, /2 years/, /delet/i, /45 days/, /do not sell/i, /correct/]) assert.match(h, want);
  assert.match(privacyHtml({ CAREERS_PRIVACY_EMAIL: "privacy@example.com" }), /mailto:privacy@example\.com/);
  assert.doesNotMatch(privacyHtml({ CAREERS_PRIVACY_EMAIL: "<script>" }), /<script>/);
  assert.match(CONSENT_VERSION, /^\d{4}-\d{2}-\d{2}\.\d+$/);
  assert.match(consentText("Acme"), /2 years/);
});

test("public careers pages ask no salary or criminal history and mention no fees", () => {
  const src = readFileSync(new URL("./careers.server.ts", import.meta.url), "utf8");
  const core = readFileSync(new URL("./careers-core.ts", import.meta.url), "utf8");
  for (const s of [src, privacyHtml({}), consentText("Acme")]) {
    assert.doesNotMatch(s, /\bfees?\b/i);
    assert.doesNotMatch(s, /name="[^"]*(salary|criminal|convict|ssn|birth)/i);
  }
  assert.doesNotMatch(core, /\bfees?\b/i);
});

test("careers home flip: /jobs route, terms, jobs flag", async () => {
  const m = await import("./careers-core.ts");
  assert.deepEqual(m.careersRoute("/jobs"), { kind: "jobs" });
  assert.deepEqual(m.careersRoute("/jobs/"), { kind: "jobs" });
  assert.deepEqual(m.careersRoute("/terms"), { kind: "terms" });
  assert.equal(m.methodAllowed({ kind: "jobs" }, "POST"), false);
  assert.equal(m.jobsPublic({}), true);
  assert.equal(m.jobsPublic({ CAREERS_JOBS_PUBLIC: "false" }), false);
  assert.equal(m.jobsPublic({ CAREERS_JOBS_PUBLIC: "true" }), true);
  const h = m.homeHtml({ seekers: true, jobs: true, jobCount: 3 });
  assert.match(h, /Post your resume/);
  assert.match(h, /Coming soon/);
  assert.match(h, /aria-disabled="true"/);
  assert.doesNotMatch(h, /href="\/account\/signup"/);
  assert.match(h, /href="\/account\/signin"/);
  assert.match(h, /href="\/jobs"/);
  assert.doesNotMatch(m.homeHtml({ seekers: false, jobs: false, jobCount: 0 }), /href="\/jobs"|signup/);
  assert.match(m.termsHtml({}), /Careers site terms/);
  assert.match(m.privacyHtml({}), /Resume bank/);
  assert.notEqual(m.CONSENT_VERSION, "2026-10-15.1");
});

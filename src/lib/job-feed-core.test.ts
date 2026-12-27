import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { US_STATE_CODES } from "./recruit-core.ts";
import { authorizeRoute } from "./route-guards.ts";
import { careersRoute } from "./careers-core.ts";
import { discoverUrls, jobPostingsFromHtml, jsonLdExternalId, rankJobUrls } from "./job-feed-jsonld.ts";
import { JOB_FEED_SEED } from "./job-feed-seed.ts";
import {
  ashbyAdapter,
  backoffMs,
  canonicalIds,
  disappeared,
  feedJobPostingJsonLd,
  feedJsonLdPages,
  feedStateNames,
  FeedFetchError,
  FEED_REASONS,
  feedMaxBytes,
  feedQueryActive,
  feedReason,
  feedRouteAccess,
  feedTimeoutMs,
  parseFeedQuery,
  parsePriorityStates,
  greenhouseAdapter,
  httpReason,
  hostBlocked,
  JSONLD_ACCEPT,
  HostGate,
  leverAdapter,
  normalizeRaw,
  parseBoardCsv,
  parseFeedJob,
  parsePlace,
  pastMaxAge,
  plainText,
  robotsAllows,
  usajobsAdapter,
  usajobsDatePostedDays,
  usajobsReady,
  usajobsSearchUrl,
  validateBoard,
  workerCrontab,
  type NormalizedListing,
} from "./job-feed-core.ts";

const root = new URL("../..", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const fixture = (name: string) => read(`src/lib/job-feed/fixtures/${name}.json`);

describe("adapters use recorded fixtures and never the network", () => {
  it("parses Greenhouse, drops non-US, strips HTML, and keeps pay", () => {
    const raw = greenhouseAdapter.parse(fixture("greenhouse"), { employerName: "Stripe", boardToken: "stripe" });
    const rows = raw.map((row) => normalizeRaw(row, "Stripe")).filter((row): row is NormalizedListing => row != null);
    assert.equal(rows.length, 2);
    const austin = rows.find((row) => row.externalId === "8172508");
    assert.ok(austin);
    assert.equal(austin.state, "TX");
    assert.equal(austin.city, "Austin");
    assert.equal(austin.payUnit, "hour");
    assert.equal(austin.payMin, 42);
    assert.equal(austin.summary.includes("<"), false);
    assert.equal(austin.summary.toLowerCase().includes("script"), false);
    assert.equal(austin.summary.includes("alert"), false);
    assert.match(austin.summary, /Run conduit/);
    assert.equal(rows.some((row) => row.title === "Support specialist"), false);
    const remote = rows.find((row) => row.externalId === "1003");
    assert.equal(remote?.remote, true);
    assert.equal(remote?.state, "");
  });

  it("parses Lever hybrid US and drops GB", () => {
    const rows = leverAdapter.parse(fixture("lever"), { employerName: "Spotify", boardToken: "spotify" })
      .map((row) => normalizeRaw(row, "Spotify"))
      .filter((row): row is NormalizedListing => row != null);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.state, "NY");
    assert.equal(rows[0]!.city, "New York");
    assert.equal(rows[0]!.workplace, "hybrid");
    assert.equal(rows[0]!.remote, false);
    assert.match(rows[0]!.applyUrl, /^https:\/\/jobs\.lever\.co\//);
  });

  it("parses Ashby pay only when the board displays it, and drops unlisted and foreign remote", () => {
    const rows = ashbyAdapter.parse(fixture("ashby"), { employerName: "Linear", boardToken: "linear" })
      .map((row) => normalizeRaw(row, "Linear"))
      .filter((row): row is NormalizedListing => row != null);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.state, "CO");
    assert.equal(rows[0]!.city, "Denver");
    assert.equal(rows[0]!.payMin, 140000);
    assert.equal(rows[0]!.payUnit, "year");
    assert.equal(rows[0]!.summary.includes("<"), false);
    assert.equal(rows[0]!.summary.includes("onerror"), false);
  });

  it("parses USAJOBS and builds a request only when a key is configured", () => {
    const rows = usajobsAdapter.parse(fixture("usajobs"), { employerName: "United States federal government", boardToken: "" })
      .map((row) => normalizeRaw(row, "United States federal government"))
      .filter((row): row is NormalizedListing => row != null);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.state, "TX");
    assert.equal(rows[0]!.city, "Austin");
    assert.equal(rows[0]!.payUnit, "hour");
    assert.equal(rows[0]!.category, "Trades");
    assert.match(rows[0]!.applyUrl, /^https:\/\/www\.usajobs\.gov\//);
    assert.equal(usajobsReady({}), null);
    assert.equal(usajobsReady({ USAJOBS_API_KEY: "k" }), null);
    assert.ok(usajobsReady({ USAJOBS_API_KEY: "k", USAJOBS_USER_AGENT: "jobs@crok.us.com" }));
    assert.match(usajobsAdapter.requestUrl("", 1) ?? "", /data\.usajobs\.gov/);
    const ky = usajobsSearchUrl({ locationName: "Kentucky", datePostedDays: 45, page: 2 })!;
    assert.match(ky, /LocationName=Kentucky/);
    assert.match(ky, /DatePosted=45/);
    assert.match(ky, /ResultsPerPage=500/);
    assert.match(ky, /Page=2/);
    assert.equal(usajobsSearchUrl({ locationName: "Tennessee" })!.includes("Radius="), false);
    assert.equal(usajobsDatePostedDays(90), 60);
    assert.equal(usajobsDatePostedDays(45), 45);
    assert.deepEqual(feedStateNames(["TN", "KY"]), ["Tennessee", "Kentucky"]);
  });
});

describe("normalization, dedupe, and expiry", () => {
  it("reads US places and refuses aggregator hosts", () => {
    assert.deepEqual(parsePlace({ location: "Austin, Texas, United States" }), {
      city: "Austin", state: "TX", remote: false, workplace: "onsite", us: true,
    });
    assert.equal(parsePlace({ location: "Remote - United States" }).remote, true);
    assert.equal(parsePlace({ location: "Remote - United States" }).us, true);
    const sf = parsePlace({ location: "Hybrid - San Francisco" });
    assert.equal(sf.workplace, "hybrid");
    assert.equal(sf.us, true);
    assert.equal(sf.city, "San Francisco");
    assert.equal(parsePlace({ location: "Hybrid - London" }).us, false);
    assert.equal(parsePlace({ location: "Nashville" }).state, "TN");
    assert.equal(parsePlace({ location: "Franklin TN" }).state, "TN");
    assert.equal(parsePlace({ location: "Franklin TN" }).city, "Franklin");
    assert.equal(parsePlace({ location: "Burlington Kentucky" }).state, "KY");
    assert.equal(parsePlace({ location: "KY (CSUSA-KY)" }).state, "KY");
    const richmond = parsePlace({ location: "Richmond, KY (CSUSA-KY)", city: "Richmond, KY (CSUSA-KY)", country: "United States of America" });
    assert.equal(richmond.state, "KY");
    assert.equal(richmond.city, "Richmond");
    const memphis = parsePlace({ location: "Southaven, MS; Memphis, TN" });
    assert.equal(memphis.state, "TN");
    assert.equal(memphis.city, "Memphis");
    assert.equal(parsePlace({ location: "New York, NY" }).city, "New York");
    assert.equal(parsePlace({ location: "New York, NY" }).state, "NY");
    assert.equal(parsePlace({ location: "Dublin" }).us, false);
    assert.equal(parsePlace({ location: "Berlin, Germany", workplace: "Remote" }).us, false);
    assert.equal(parsePlace({ location: "New Mexico" }).state, "NM");
    assert.equal(hostBlocked("jobs.indeed.com"), true);
    assert.equal(hostBlocked("www.linkedin.com"), true);
    assert.equal(hostBlocked("boards.greenhouse.io"), false);
    assert.equal(normalizeRaw({
      externalId: "1", title: "Welder", employer: "Acme", locationText: "", city: "", region: "", country: "",
      remote: null, workplace: "", postedAt: null, summary: "", category: "", payMin: null, payMax: null,
      payUnit: "", applyUrl: "https://www.indeed.com/viewjob?jk=1", showPay: false,
    }, "Acme"), null);
  });

  it("plain text survives entity-encoded tags and is truncated", () => {
    const text = plainText("&lt;p&gt;Hello &amp; welcome.&lt;/p&gt;<script>alert(1)</script>", 80);
    assert.equal(text.includes("<"), false);
    assert.match(text, /Hello & welcome/);
    assert.equal(text.includes("alert"), false);
    const long = plainText("word ".repeat(200), 40);
    assert.ok(long.endsWith("…"));
    assert.ok(long.length <= 41);
  });

  it("keeps the oldest row for a shared title, employer, and location", () => {
    const ids = canonicalIds([
      { id: 2, key: "a", firstSeenAt: "2026-10-02T00:00:00Z", expired: false },
      { id: 1, key: "a", firstSeenAt: "2026-10-01T00:00:00Z", expired: false },
      { id: 3, key: "a", firstSeenAt: "2026-09-01T00:00:00Z", expired: true },
      { id: 4, key: "b", firstSeenAt: "2026-10-03T00:00:00Z", expired: false },
    ]);
    assert.deepEqual([...ids].sort(), [1, 4]);
  });

  it("expires a listing that left the source or is past the max age", () => {
    assert.deepEqual(disappeared(["a", "b", "c"], ["b", "d"]), ["a", "c"]);
    const now = new Date("2026-10-28T00:00:00Z");
    assert.equal(pastMaxAge("2026-08-01T00:00:00Z", "2026-10-01T00:00:00Z", now, 45), true);
    assert.equal(pastMaxAge("2026-10-01T00:00:00Z", "2026-08-01T00:00:00Z", now, 45), false);
    assert.equal(pastMaxAge(null, "2026-08-01T00:00:00Z", now, 45), true);
    assert.equal(pastMaxAge(null, "2026-10-20T00:00:00Z", now, 45), false);
  });

  it("dedupes and expires in the database", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { applyBoardResult } = await import("./job-feed-sync.ts");
    const db = new PGlite();
    await db.exec(read("migrations/0153_recruit_job_feed.sql"));
    const sql = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    const boards = await sql.query<{ id: number; source: string }>(
      `select id, source from recruit_feed_board where board_token in ('stripe', 'spotify') order by source`,
    );
    const stripe = boards.find((b) => b.source === "greenhouse")!.id;
    const spotify = boards.find((b) => b.source === "lever")!.id;
    const now = new Date("2026-10-28T12:00:00Z");
    const base = (externalId: string, employer: string): NormalizedListing => ({
      externalId,
      title: "Electrician",
      employer,
      city: "Austin",
      state: "TX",
      remote: false,
      workplace: "onsite",
      postedAt: "2026-10-01T00:00:00Z",
      summary: "Run conduit.",
      category: "Trades",
      payMin: null,
      payMax: null,
      payUnit: "",
      applyUrl: `https://jobs.example.com/${externalId}`,
      dedupeKey: "electrician|acme electric|austin|tx|onsite",
    });
    await applyBoardResult(sql, stripe, [{ ...base("gh-1", "Acme Electric"), dedupeKey: "electrician|acme electric|austin|tx|onsite" }], now, 45);
    await applyBoardResult(sql, spotify, [{ ...base("lv-1", "Acme Electric"), dedupeKey: "electrician|acme electric|austin|tx|onsite" }], now, 45);
    const listed = await sql.query<{ source: string; listed: boolean; expire_reason: string }>(
      `select source, listed, expire_reason from recruit_feed_listing order by source`,
    );
    const shown = listed.filter((row) => row.listed);
    assert.equal(shown.length, 1);
    assert.equal(shown[0]!.source, "greenhouse");
    assert.equal(listed.find((row) => row.source === "lever")!.expire_reason, "duplicate");

    await applyBoardResult(sql, stripe, [], now, 45);
    const after = await sql.query<{ expire_reason: string; listed: boolean }>(
      `select expire_reason, listed from recruit_feed_listing where source = 'greenhouse'`,
    );
    assert.equal(after[0]!.expire_reason, "missing");
    assert.equal(after[0]!.listed, false);
    const promoted = await sql.query<{ listed: boolean }>(`select listed from recruit_feed_listing where source = 'lever'`);
    assert.equal(promoted[0]!.listed, true);

    const agedCounts = await applyBoardResult(sql, spotify, [{
      ...base("lv-1", "Acme Electric"),
      postedAt: "2026-01-01T00:00:00Z",
    }], now, 45);
    assert.equal(agedCounts.tooOld, 1);
    assert.equal(agedCounts.expiredAge, 1);
    assert.equal(agedCounts.upserted, 0);
    const neverStored = await applyBoardResult(sql, spotify, [{
      ...base("brand-new-old", "Other Electric"),
      dedupeKey: "electrician|other electric|austin|tx|onsite",
      postedAt: "2026-01-01T00:00:00Z",
    }], now, 45);
    assert.equal(neverStored.tooOld, 1);
    assert.equal(neverStored.expiredAge, 0);
    assert.equal(neverStored.expiredMissing, 0);
    assert.equal(neverStored.upserted, 0);
    const aged = await sql.query<{ expire_reason: string; listed: boolean }>(
      `select expire_reason, listed from recruit_feed_listing where external_id = 'lv-1'`,
    );
    assert.equal(aged[0]!.expire_reason, "age");
    assert.equal(aged[0]!.listed, false);
  });
});

describe("public route guards", () => {
  it("list and detail are public; admin is 401 signed out and 403 without the role", () => {
    assert.deepEqual(feedRouteAccess("public", { signedIn: false, ownerOrAdmin: false }), { ok: true });
    assert.deepEqual(feedRouteAccess("public", { signedIn: false, ownerOrAdmin: false }), { ok: true });
    assert.deepEqual(feedRouteAccess("admin", { signedIn: false, ownerOrAdmin: false }), { ok: false, status: 401 });
    assert.deepEqual(feedRouteAccess("admin", { signedIn: true, ownerOrAdmin: false }), { ok: false, status: 403 });
    assert.deepEqual(feedRouteAccess("admin", { signedIn: true, ownerOrAdmin: true }), { ok: true });
    assert.deepEqual(careersRoute("/jobs/state/tx"), { kind: "feed_state", state: "TX" });
    assert.deepEqual(careersRoute("/jobs/listing/12"), { kind: "feed_listing", id: 12 });
    assert.equal(careersRoute("/jobs/state/zz").kind, "not_found");
    assert.equal(careersRoute("/login").kind, "not_found");
  });

  it("the careers handler does not require a session; the admin route does", async () => {
    const careers = read("src/lib/careers.server.ts");
    const html = read("src/lib/job-feed-html.ts");
    const api = read("src/routes/api/job-feed.ts");
    assert.doesNotMatch(careers, /authorizeRoute/);
    assert.match(careers, /feed_listing/);
    assert.match(html, /rel="nofollow noopener noreferrer"/);
    assert.match(html, /Post your resume/);
    assert.match(api, /authorizeRoute\(/);
    assert.match(api, /installOps/);
    assert.match(api, /cronSecret: process\.env\.CRON_SECRET/);
    const signedOut = await authorizeRoute(new Request("https://crok.us.com/api/job-feed"), {
      cronSecret: "cron-secret",
      sessionUserId: async () => null,
      sessionAllowed: async () => false,
    });
    assert.deepEqual(signedOut, { ok: false, status: 401 });
    const forbidden = await authorizeRoute(new Request("https://crok.us.com/api/job-feed"), {
      cronSecret: "cron-secret",
      sessionUserId: async () => "estimator",
      sessionAllowed: async () => false,
    });
    assert.deepEqual(forbidden, { ok: false, status: 403 });
    const owner = await authorizeRoute(new Request("https://crok.us.com/api/job-feed"), {
      cronSecret: undefined,
      sessionUserId: async () => "doug",
      sessionAllowed: async (id) => id === "doug",
    });
    assert.equal(owner.ok, true);
  });

  it("JSON-LD is directApply false and does not include markup from the summary", () => {
    const ld = feedJobPostingJsonLd({
      id: 9, title: "Welder", employer: "Acme", city: "Austin", state: "TX", remote: false, workplace: "onsite",
      postedAt: "2026-10-01T00:00:00Z", summary: "Run conduit.", category: "Trades",
      payMin: null, payMax: null, payUnit: "", applyUrl: "https://jobs.example.com/9",
    }, "https://careers.crok.us.com/jobs/listing/9", "2026-11-15");
    assert.equal(ld.directApply, false);
    assert.equal(ld.url, "https://careers.crok.us.com/jobs/listing/9");
    assert.match(String(ld.description), /Run conduit/);
    assert.equal(String(ld.description).includes("<script"), false);
  });
});

describe("boards, robots, and the worker schedule", () => {
  it("imports CSV and rejects aggregator tokens", () => {
    const parsed = parseBoardCsv("source,token,employer,enabled\ngreenhouse,stripe,Stripe,true\nlever,spotify,Spotify,false\n");
    assert.equal(parsed.errors.length, 0);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[1]!.enabled, false);
    assert.equal(validateBoard({ source: "greenhouse", token: "stripe", employer: "Stripe" }), null);
    assert.equal(validateBoard({ source: "schema_org", token: "https://www.indeed.com/jobs", employer: "Nope" }), "Aggregator job boards are not a source.");
    assert.throws(() => parseFeedJob({ secret: "x" }), /secret/);
    assert.deepEqual(parseFeedJob({ force: true }), { force: true });
  });

  it("honors robots.txt for a later crawl and spaces hosts", async () => {
    const body = "User-agent: *\nDisallow: /private\n\nUser-agent: CROK-Recruit\nDisallow: /jobs\nAllow: /jobs/public\n";
    assert.equal(robotsAllows(body, "/jobs/public"), true);
    assert.equal(robotsAllows(body, "/jobs/secret"), false);
    assert.equal(robotsAllows(body, "/private", "OtherBot"), false);
    assert.equal(backoffMs(0), 1000);
    assert.equal(backoffMs(3), 8000);
    let now = 0;
    const slept: number[] = [];
    const gate = new HostGate(1000, () => now, async (ms) => {
      slept.push(ms);
      now += ms;
    });
    await gate.wait("boards-api.greenhouse.io");
    await gate.wait("boards-api.greenhouse.io");
    await gate.wait("api.lever.co");
    assert.deepEqual(slept, [1000]);
  });

  it("ships the reviewed seed and moves Vercel off the empty Ashby board", () => {
    const first = read("migrations/0153_recruit_job_feed.sql");
    const fix = read("migrations/0154_recruit_job_feed_counts.sql");
    assert.match(first, /0153/);
    assert.match(first, /\('ashby', 'vercel', 'Vercel', true\)/);
    assert.match(fix, /0154/);
    assert.match(fix, /source = 'ashby'/);
    assert.match(fix, /board_token = 'vercel'/);
    assert.match(fix, /\('greenhouse', 'vercel', 'Vercel', true\)/);
    assert.equal(JOB_FEED_SEED.some((board) => board.source === "ashby" && board.token === "vercel"), false);
    assert.ok(JOB_FEED_SEED.some((board) => board.source === "greenhouse" && board.token === "vercel"));
    assert.equal(workerCrontab(undefined), "15 8 * * * fetch_job_feed");
    assert.equal(workerCrontab("off"), "");
    assert.equal(feedTimeoutMs(undefined), 90_000);
    assert.equal(feedMaxBytes(undefined), 32 * 1024 * 1024);
    assert.equal(feedJsonLdPages(undefined), 50);
    assert.deepEqual(parsePriorityStates(""), ["KY", "TN"]);
    assert.deepEqual(parsePriorityStates("tn, ky, tn"), ["TN", "KY"]);
    assert.equal(parsePriorityStates(US_STATE_CODES.join(",")).length, US_STATE_CODES.length);
    assert.deepEqual(parsePriorityStates(US_STATE_CODES.join(",")).slice(0, 2), ["AL", "AK"]);
    assert.equal(parsePriorityStates(US_STATE_CODES.join(",")).includes("KY"), true);
    assert.equal(parsePriorityStates(US_STATE_CODES.join(",")).includes("TN"), true);
    assert.equal(parsePriorityStates(US_STATE_CODES.join(",")).includes("DC"), true);
    assert.match(fix, /'jsonld'/);
    assert.match(fix, /recruit_feed_settings/);
    assert.match(fix, /priority_states/);
    assert.match(fix, /loenbro/);
    assert.match(fix, /FTI_Electrician/);
    assert.equal(JOB_FEED_SEED.filter((board) => board.source === "jsonld").length >= 5, true);
    assert.ok(JOB_FEED_SEED.some((board) => board.source === "greenhouse" && board.token === "loenbro"));
    assert.equal(validateBoard({ source: "jsonld", token: "https://www.indeed.com/jobs", employer: "Nope" }), "Use an https careers page or sitemap. Aggregator sites are not a source.");
    assert.equal(validateBoard({ source: "jsonld", token: "https://faithtechnologies.wd1.myworkdayjobs.com/FTI_Electrician/siteMap.xml", employer: "Faith Technologies" }), null);
  });

  it("names fetch failures with a short code and does not log the URL", () => {
    assert.equal(feedReason(new FeedFetchError("http_404", "HTTP 404")), "http_404");
    assert.equal(feedReason(new FeedFetchError("too_large", "response too large")), "too_large");
    const timeout = new Error("The operation was aborted due to timeout");
    timeout.name = "TimeoutError";
    assert.equal(feedReason(timeout), "timeout");
    assert.equal(feedReason(new SyntaxError("Unexpected token")), "parse");
    assert.equal(feedReason(new Error("HTTP 503")), "http_5xx");
    assert.equal(feedReason(new Error("HTTP 404")), "http_404");
    assert.equal(feedReason(new Error("HTTP 406")), "http_406");
    assert.equal(httpReason(403), "http_403");
    assert.equal(httpReason(410), "http_410");
    assert.equal(httpReason(429), "http_429");
    assert.equal(httpReason(400), "http_4xx");
    const reasons = read("migrations/0155_recruit_job_feed_fetch.sql");
    for (const code of FEED_REASONS) assert.match(reasons, new RegExp(code));
    assert.match(reasons, /recruit_feed_run_open_idx/);
  });

  it("a mocked fetch records listings and does not call a live host", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { runJobFeed } = await import("./job-feed-sync.ts");
    const db = new PGlite();
    await db.exec(read("migrations/0153_recruit_job_feed.sql"));
    await db.exec(read("migrations/0154_recruit_job_feed_counts.sql"));
    await db.exec(`update recruit_feed_board set enabled = false`);
    await db.exec(`update recruit_feed_board set enabled = true where source = 'greenhouse' and board_token = 'stripe'`);
    const sql = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      assert.equal(new URL(url).hostname, "boards-api.greenhouse.io");
      return new Response(fixture("greenhouse"), { status: 200 });
    }) as typeof fetch;
    const stats = await runJobFeed(sql, {
      force: true,
      now: new Date("2026-10-15T00:00:00Z"),
      env: { JOB_FEED_RATE_MS: "200", JOB_FEED_CONTACT_URL: "https://careers.crok.us.com/jobs" },
      fetchImpl,
      sleep: async () => {},
      log: () => {},
    });
    assert.equal(calls.length, 1);
    assert.equal(stats.ok, 1);
    assert.equal(stats.fetched, 2);
    const titles = await sql.query<{ title: string; summary: string }>(
      `select title, summary from recruit_feed_listing where listed = true and expired_at is null order by title`,
    );
    assert.deepEqual(titles.map((row) => row.title), ["Electrician", "Remote designer"]);
    assert.equal(titles.some((row) => row.summary.includes("<")), false);
  });

  it("crawls schema.org JobPosting pages from a fixture and skips aggregators", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { runJobFeed } = await import("./job-feed-sync.ts");
    const sitemap = read("src/lib/job-feed/fixtures/jsonld-sitemap.xml");
    const jobHtml = read("src/lib/job-feed/fixtures/jsonld-job.html");
    const robots = read("src/lib/job-feed/fixtures/jsonld-robots.txt");
    const found = discoverUrls(sitemap, "https://jobs.example-electric.test/sitemap.xml");
    assert.equal(found.pages.some((url) => url.includes("indeed.com")), false);
    assert.equal(found.pages.some((url) => url.includes("other.example")), false);
    assert.ok(found.pages.some((url) => url.includes("Richmond-KY")));
    const ranked = rankJobUrls([...found.pages, "https://jobs.example-electric.test/job/Remote"], 1);
    assert.match(ranked[0]!, /Richmond-KY/);
    assert.equal(ranked.length, 1);
    assert.equal(robotsAllows(robots, "/CSUSAKY/job/Richmond-KY-CSUSA-KY/HVAC-Technician_JR107768"), true);
    assert.equal(robotsAllows(robots, "/secret"), false);
    assert.equal(robotsAllows(robots, "/refreshFacet/x"), false);
    const parsed = jobPostingsFromHtml(jobHtml, "https://jobs.example-electric.test/CSUSAKY/job/Richmond-KY-CSUSA-KY/HVAC-Technician_JR107768", "Comfort Systems USA Kentucky");
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.externalId.startsWith("j"), true);
    assert.equal(parsed[0]!.externalId.includes("JR107768"), false);
    assert.equal(jsonLdExternalId(parsed[0]!.applyUrl), parsed[0]!.externalId);
    const row = normalizeRaw(parsed[0]!, "Comfort Systems USA Kentucky");
    assert.equal(row?.state, "KY");
    assert.equal(row?.city, "Richmond");
    assert.equal(row?.summary.includes("<"), false);

    const db = new PGlite();
    await db.exec(read("migrations/0153_recruit_job_feed.sql"));
    await db.exec(read("migrations/0154_recruit_job_feed_counts.sql"));
    await db.exec(`update recruit_feed_board set enabled = false`);
    await db.exec(`insert into recruit_feed_board (source, board_token, employer_name, enabled) values ('jsonld', 'https://jobs.example-electric.test/sitemap.xml', 'Example Electric', true)`);
    const sql = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    const calls: string[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push(url);
      const host = new URL(url).hostname;
      assert.equal(host.includes("indeed"), false);
      assert.equal(host, "jobs.example-electric.test");
      if (url.endsWith("/robots.txt")) return new Response(robots, { status: 200 });
      const accept = new Headers(init?.headers).get("accept") ?? "";
      assert.equal(accept, JSONLD_ACCEPT);
      assert.equal(accept.includes("application/json"), false);
      if (url.endsWith("/sitemap.xml")) return new Response(sitemap, { status: 200 });
      return new Response(jobHtml, { status: 200 });
    }) as typeof fetch;
    const stats = await runJobFeed(sql, {
      force: true,
      now: new Date("2026-09-15T00:00:00Z"),
      env: { JOB_FEED_RATE_MS: "200", JOB_FEED_JSONLD_PAGES: "5", JOB_FEED_CONTACT_URL: "https://careers.crok.us.com/jobs" },
      fetchImpl,
      sleep: async () => {},
      log: () => {},
    });
    assert.equal(stats.ok, 1);
    assert.equal(stats.failed, 0);
    assert.ok(stats.fetched >= 1);
    const stored = await sql.query<{ state: string; city: string; title: string }>(
      `select state, city, title from recruit_feed_listing where listed = true and expired_at is null`,
    );
    assert.equal(stored.some((item) => item.state === "KY" && item.city === "Richmond" && item.title === "HVAC Technician"), true);
    assert.equal(calls.some((url) => url.includes("indeed")), false);
  });

  it("does not start a second fetch while one run is open", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { runJobFeed } = await import("./job-feed-sync.ts");
    const db = new PGlite();
    await db.exec(read("migrations/0153_recruit_job_feed.sql"));
    await db.exec(read("migrations/0154_recruit_job_feed_counts.sql"));
    await db.exec(read("migrations/0155_recruit_job_feed_fetch.sql"));
    await db.exec(`update recruit_feed_board set enabled = false`);
    await db.exec(`update recruit_feed_board set enabled = true where source = 'greenhouse' and board_token = 'stripe'`);
    const sql = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    let release: () => void = () => {};
    const hold = new Promise<void>((resolve) => { release = resolve; });
    let opened: () => void = () => {};
    const ready = new Promise<void>((resolve) => { opened = resolve; });
    const fetchImpl = (async () => {
      opened();
      await hold;
      return new Response(fixture("greenhouse"), { status: 200 });
    }) as typeof fetch;
    const lines: string[] = [];
    const opts = {
      force: true,
      now: new Date("2026-10-15T00:00:00Z"),
      env: { JOB_FEED_RATE_MS: "200", JOB_FEED_CONTACT_URL: "https://careers.crok.us.com/jobs" },
      sleep: async () => {},
      log: (line: string) => lines.push(line),
    };
    const first = runJobFeed(sql, { ...opts, fetchImpl });
    await ready;
    const second = await runJobFeed(sql, {
      ...opts,
      fetchImpl: (async () => {
        throw new Error("second fetch");
      }) as typeof fetch,
    });
    assert.equal(second.ran, false);
    assert.match(lines.join("\n"), /skipped=busy/);
    release();
    const done = await first;
    assert.equal(done.ran, true);
    assert.equal(done.ok, 1);
  });

  it("closes a fetch left open for more than three hours", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { runJobFeed } = await import("./job-feed-sync.ts");
    const db = new PGlite();
    await db.exec(read("migrations/0153_recruit_job_feed.sql"));
    await db.exec(read("migrations/0154_recruit_job_feed_counts.sql"));
    await db.exec(read("migrations/0155_recruit_job_feed_fetch.sql"));
    await db.exec(`update recruit_feed_board set enabled = false`);
    await db.exec(`insert into recruit_feed_run (started_at) values ('2026-10-01T00:00:00Z')`);
    const sql = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    const stats = await runJobFeed(sql, {
      force: true,
      now: new Date("2026-10-15T00:00:00Z"),
      env: { JOB_FEED_RATE_MS: "200" },
      fetchImpl: (async () => new Response("{}", { status: 200 })) as typeof fetch,
      sleep: async () => {},
      log: () => {},
    });
    assert.equal(stats.ran, true);
    const open = await sql.query<{ n: number }>(`select count(*)::int as n from recruit_feed_run where finished_at is null`);
    assert.equal(open[0]!.n, 0);
  });

  it("asks USAJOBS once per priority state inside the max-age window and reads the next page", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { runJobFeed } = await import("./job-feed-sync.ts");
    const db = new PGlite();
    await db.exec(read("migrations/0153_recruit_job_feed.sql"));
    await db.exec(read("migrations/0154_recruit_job_feed_counts.sql"));
    await db.exec(`update recruit_feed_board set enabled = false`);
    await db.exec(`update recruit_feed_board set enabled = true where source = 'usajobs'`);
    const sql = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    const page = (n: number, total: number, prefix: string) => JSON.stringify({
      SearchResult: {
        SearchResultCountAll: total,
        SearchResultItems: Array.from({ length: n }, (_, i) => ({
          MatchedObjectId: `${prefix}-${i}`,
          MatchedObjectDescriptor: {
            PositionID: `${prefix}-${i}`,
            PositionTitle: "Clerk",
            PositionURI: `https://www.usajobs.gov/job/${prefix}-${i}`,
            PositionLocation: [{ LocationName: "Fort Knox, Kentucky", CountryCode: "United States", CountrySubDivisionCode: "Kentucky", CityName: "Fort Knox" }],
            OrganizationName: "Department of Veterans Affairs",
            PublicationStartDate: "2026-10-01T00:00:00.0000",
            UserArea: { Details: { JobSummary: "File papers." } },
          },
        })),
      },
    });
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      const q = new URL(url).searchParams;
      assert.equal(q.get("DatePosted"), "45");
      assert.equal(q.get("ResultsPerPage"), "500");
      assert.equal(q.has("Radius"), false);
      const loc = q.get("LocationName");
      const n = q.get("Page");
      if (loc === "Kentucky" && n === "1") return new Response(page(500, 600, "ky"), { status: 200 });
      if (loc === "Kentucky" && n === "2") return new Response(page(1, 600, "ky2"), { status: 200 });
      if (loc === "Tennessee" && n === "1") return new Response(page(1, 1, "tn"), { status: 200 });
      throw new Error(`unexpected ${loc} page ${n}`);
    }) as typeof fetch;
    const stats = await runJobFeed(sql, {
      force: true,
      now: new Date("2026-10-15T00:00:00Z"),
      env: {
        JOB_FEED_RATE_MS: "200",
        JOB_FEED_MAX_AGE_DAYS: "45",
        USAJOBS_API_KEY: "test-key",
        USAJOBS_USER_AGENT: "jobs@crok.us.com",
      },
      fetchImpl,
      sleep: async () => {},
      log: () => {},
    });
    assert.equal(stats.ok, 1);
    assert.equal(stats.fetched, 502);
    assert.equal(calls.filter((url) => url.includes("LocationName=Kentucky")).length, 2);
    assert.equal(calls.filter((url) => url.includes("LocationName=Tennessee")).length, 1);
    assert.equal(calls.some((url) => url.includes("Page=3")), false);
  });
});

describe("home states", () => {
  it("keeps every state page and sorts priority states only when no state is chosen", () => {
    const home = parseFeedQuery(new URLSearchParams("home=1"));
    assert.equal(home.home, true);
    assert.equal(home.state, "");
    assert.equal(feedQueryActive(home), true);
    const locked = parseFeedQuery(new URLSearchParams("home=1"), "KY");
    assert.equal(locked.home, false);
    assert.equal(locked.state, "KY");
    assert.equal(feedQueryActive(locked, "KY"), false);
    const html = read("src/lib/job-feed-html.ts");
    assert.match(html, /home=1/);
    assert.match(html, /All states/);
    const server = read("src/lib/careers.server.ts");
    assert.match(server, /readPriorityStates/);
    assert.match(server, /homeStatesHtml/);
  });

  it("sorts priority states first and the home filter does not hide other state pages", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const { readFeedPage, readFeedStateCounts, readPriorityStates } = await import("./job-feed-sync.ts");
    const db = new PGlite();
    await db.exec(read("migrations/0153_recruit_job_feed.sql"));
    await db.exec(read("migrations/0154_recruit_job_feed_counts.sql"));
    const sql = {
      query: async <T>(text: string, params?: unknown[]) => (await db.query<T>(text, params)).rows,
    };
    const board = await sql.query<{ id: number }>(`select id from recruit_feed_board where board_token = 'stripe'`);
    const id = board[0]!.id;
    for (const [externalId, state] of [["ny", "NY"], ["ky", "KY"], ["tn", "TN"], ["ca", "CA"]] as const) {
      await sql.query(
        `insert into recruit_feed_listing (board_id, source, external_id, title, employer, city, state, posted_at, summary, apply_url, dedupe_key)
         values ($1, 'greenhouse', $2, $3, 'Acme', 'City', $4, '2026-10-01', 'Work.', 'https://jobs.example.com/' || $2, $2)`,
        [id, externalId, externalId, state],
      );
    }
    const priority = await readPriorityStates(sql);
    assert.deepEqual(priority, ["KY", "TN"]);
    const page = await readFeedPage(sql, { state: "", city: "", category: "", remote: "", q: "", withinDays: null, home: false, page: 1 }, 10, priority);
    assert.deepEqual(page.rows.map((row) => row.state).slice(0, 2).sort(), ["KY", "TN"]);
    assert.equal(page.total, 4);
    const home = await readFeedPage(sql, { state: "", city: "", category: "", remote: "", q: "", withinDays: null, home: true, page: 1 }, 10, priority);
    assert.deepEqual(home.rows.map((row) => row.state).sort(), ["KY", "TN"]);
    const ky = await readFeedPage(sql, { state: "KY", city: "", category: "", remote: "", q: "", withinDays: null, home: false, page: 1 }, 10, priority);
    assert.equal(ky.total, 1);
    const counts = await readFeedStateCounts(sql);
    assert.equal(counts.find((row) => row.state === "CA")?.n, 1);
    assert.equal(counts.find((row) => row.state === "AL"), undefined);
  });
});

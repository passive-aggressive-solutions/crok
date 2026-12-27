/**
 * Fetch enabled boards and upsert public listings.
 * The worker (scripts/job-tasks.mjs) and the cron route both call runJobFeed.
 * Pass a query function that returns row arrays. No secrets are logged.
 */
import { isDemoMode } from "./demo/demo-core.ts";
import { discoverUrls, jobPostingsFromHtml, rankJobUrls } from "./job-feed-jsonld.ts";
import {
  FEED_SOURCES,
  HostGate,
  BOARD_JOBS_PAGE_SIZE,
  boardJobQuery,
  httpsUrl,
  parsePriorityStates,
  type NormalizedListing,
  type SourceAdapter,
  adapterFor,
  backoffMs,
  disappeared,
  FeedFetchError,
  feedMaxAgeDays,
  feedMaxBytes,
  feedMinIntervalHours,
  feedRateMs,
  feedReason,
  feedJsonLdPages,
  feedTimeoutMs,
  feedStateNames,
  feedUserAgent,
  hostBlocked,
  httpReason,
  JSONLD_ACCEPT,
  normalizeRaw,
  parseUsaJobsBody,
  pastMaxAge,
  robotsAllows,
  safeError,
  USAJOBS_MAX_PAGES,
  USAJOBS_PAGE_SIZE,
  usajobsDatePostedDays,
  usajobsReady,
  usajobsSearchUrl,
} from "./job-feed-core.ts";

export type Queryable = {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
};

type Env = Record<string, string | undefined>;

export type FeedRunStats = {
  boards: number;
  ok: number;
  failed: number;
  skipped: number;
  fetched: number;
  upserted: number;
  tooOld: number;
  expiredMissing: number;
  expiredAge: number;
  ms: number;
  ran: boolean;
};

type BoardRow = {
  id: number;
  source: string;
  board_token: string;
  employer_name: string;
};

const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runJobFeed(
  sql: Queryable,
  opts: {
    force?: boolean;
    env?: Env;
    fetchImpl?: typeof fetch;
    now?: Date;
    sleep?: (ms: number) => Promise<void>;
    log?: (line: string) => void;
  } = {},
): Promise<FeedRunStats> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? new Date();
  const log = opts.log ?? ((line: string) => console.log(line));
  const started = Date.now();
  const empty: FeedRunStats = { boards: 0, ok: 0, failed: 0, skipped: 0, fetched: 0, upserted: 0, tooOld: 0, expiredMissing: 0, expiredAge: 0, ms: 0, ran: false };
  if (isDemoMode(env)) {
    log("[crok-job-feed] skipped=demo ms=0");
    return { ...empty, ms: Date.now() - started };
  }
  const ready = await sql.query<{ a: string | null }>(`select to_regclass('recruit_feed_board')::text as a`);
  if (!ready[0]?.a) {
    log("[crok-job-feed] skipped=schema ms=0");
    return { ...empty, ms: Date.now() - started };
  }
  if (!opts.force) {
    const recent = await sql.query<{ finished_at: string | null }>(
      `select finished_at::text as finished_at from recruit_feed_run where finished_at is not null order by id desc limit 1`,
    );
    const last = recent[0]?.finished_at ? Date.parse(recent[0].finished_at) : NaN;
    const gap = feedMinIntervalHours(env.JOB_FEED_MIN_INTERVAL_HOURS) * 3_600_000;
    if (Number.isFinite(last) && now.getTime() - last < gap) {
      log(`[crok-job-feed] skipped=recent ms=${Date.now() - started}`);
      return { ...empty, ms: Date.now() - started };
    }
  }
  const runId = await openFeedRun(sql, now);
  if (runId == null) {
    log(`[crok-job-feed] skipped=busy ms=${Date.now() - started}`);
    return { ...empty, ms: Date.now() - started };
  }
  const boards = await sql.query<BoardRow>(
    `select id, source, board_token, employer_name from recruit_feed_board where enabled = true order by id`,
  );
  const fetchImpl = opts.fetchImpl ?? fetch;
  const gate = new HostGate(feedRateMs(env.JOB_FEED_RATE_MS), () => Date.now(), opts.sleep ?? sleepMs);
  const maxAge = feedMaxAgeDays(env.JOB_FEED_MAX_AGE_DAYS);
  const timeoutMs = feedTimeoutMs(env.JOB_FEED_TIMEOUT_MS);
  const maxBytes = feedMaxBytes(env.JOB_FEED_MAX_BYTES);
  const ua = feedUserAgent(env.JOB_FEED_CONTACT_URL);
  const usa = usajobsReady(env);
  const priority = await readPriorityStates(sql);
  const robotsCache = new Map<string, string>();
  const stats: FeedRunStats = { boards: boards.length, ok: 0, failed: 0, skipped: 0, fetched: 0, upserted: 0, tooOld: 0, expiredMissing: 0, expiredAge: 0, ms: 0, ran: true };
  const limits = { timeoutMs, maxBytes };
  for (const board of boards) {
    const t0 = Date.now();
    try {
      const outcome = await fetchBoard(sql, board, { env, now, maxAge, ua, usa, priority, fetchImpl, gate, robotsCache, ...limits });
      if (outcome.status === "ok") stats.ok += 1;
      else stats.skipped += 1;
      addCounts(stats, outcome);
      const ms = Date.now() - t0;
      await markBoard(sql, board.id, outcome.status, "", outcome.error, outcome, ms);
      log(boardLine(board.id, outcome.status, "", outcome, ms));
    } catch (err) {
      stats.failed += 1;
      const reason = feedReason(err);
      const ms = Date.now() - t0;
      const counts = { fetched: 0, upserted: 0, tooOld: 0, expiredMissing: 0, expiredAge: 0 };
      await markBoard(sql, board.id, "error", reason, safeError(err), counts, ms);
      log(boardLine(board.id, "error", reason, counts, ms));
    }
  }
  stats.ms = Date.now() - started;
  log(`[crok-job-feed] boards=${stats.boards} ok=${stats.ok} failed=${stats.failed} skipped=${stats.skipped} fetched=${stats.fetched} upserted=${stats.upserted} too_old=${stats.tooOld} expired_missing=${stats.expiredMissing} expired_age=${stats.expiredAge} ms=${stats.ms}`);
  await sql.query(
    `update recruit_feed_run set finished_at = now(), boards = $2, ok = $3, failed = $4, skipped = $5, fetched = $6, upserted = $7,
            expired = $8, too_old = $9, expired_missing = $10, expired_age = $11, duration_ms = $12 where id = $1`,
    [runId, stats.boards, stats.ok, stats.failed, stats.skipped, stats.fetched, stats.upserted, stats.expiredMissing + stats.expiredAge, stats.tooOld, stats.expiredMissing, stats.expiredAge, stats.ms],
  );
  return stats;
}

type FeedCounts = { fetched: number; upserted: number; tooOld: number; expiredMissing: number; expiredAge: number };
type Outcome = FeedCounts & { status: "ok" | "skipped"; error: string };

const ZERO: FeedCounts = { fetched: 0, upserted: 0, tooOld: 0, expiredMissing: 0, expiredAge: 0 };

function addCounts(stats: FeedRunStats, counts: FeedCounts): void {
  stats.fetched += counts.fetched;
  stats.upserted += counts.upserted;
  stats.tooOld += counts.tooOld;
  stats.expiredMissing += counts.expiredMissing;
  stats.expiredAge += counts.expiredAge;
}

/** One open run. A second Fetch now, timer, or crontab exits until this one finishes. */
async function openFeedRun(sql: Queryable, now: Date): Promise<number | null> {
  const started = now.toISOString();
  await sql.query(
    `update recruit_feed_run set finished_at = now()
      where finished_at is null and started_at < $1::timestamptz - interval '3 hours'`,
    [started],
  );
  try {
    const run = await sql.query<{ id: number }>(
      `insert into recruit_feed_run (started_at) values ($1) returning id`,
      [started],
    );
    return run[0]?.id ?? 0;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return null;
    throw err;
  }
}

function boardLine(id: number, status: string, reason: string, counts: FeedCounts, ms: number): string {
  return `[crok-job-feed] board=${id} status=${status} reason=${reason} fetched=${counts.fetched} upserted=${counts.upserted} too_old=${counts.tooOld} expired_missing=${counts.expiredMissing} expired_age=${counts.expiredAge} ms=${ms}`;
}

async function fetchBoard(
  sql: Queryable,
  board: BoardRow,
  ctx: {
    env: Env;
    now: Date;
    maxAge: number;
    ua: string;
    usa: { key: string; userAgent: string } | null;
    priority: string[];
    fetchImpl: typeof fetch;
    gate: HostGate;
    robotsCache: Map<string, string>;
    timeoutMs: number;
    maxBytes: number;
  },
): Promise<Outcome> {
  if (!(FEED_SOURCES as readonly string[]).includes(board.source)) {
    return { status: "skipped", error: "unknown source", ...ZERO };
  }
  const adapter = adapterFor(board.source);
  if (!adapter || !adapter.requestUrl(board.board_token, 1)) {
    return { status: "skipped", error: "source is not fetched in this phase", ...ZERO };
  }
  if (board.source === "usajobs" && !ctx.usa) {
    return { status: "skipped", error: "USAJOBS API key is not set", ...ZERO };
  }
  const headers: Record<string, string> = {
    accept: board.source === "jsonld" ? JSONLD_ACCEPT : "application/json",
    "user-agent": ctx.ua,
  };
  if (board.source === "usajobs" && ctx.usa) {
    headers["user-agent"] = ctx.usa.userAgent;
    headers["authorization-key"] = ctx.usa.key;
  }
  if (board.source === "jsonld") {
    const crawled = await fetchJsonLd(adapter, board, headers, ctx);
    const applied = await applyBoardResult(sql, board.id, crawled.listings, ctx.now, ctx.maxAge, crawled.complete);
    return { status: "ok", error: "", fetched: crawled.listings.length, ...applied };
  }
  const listings = board.source === "usajobs"
    ? await fetchUsaJobs(board.board_token, headers, ctx, ctx.priority, ctx.maxAge)
    : parseListings(adapter, await fetchBody(adapter, adapter.requestUrl(board.board_token, 1)!, headers, ctx), board.employer_name, board.board_token);
  const applied = await applyBoardResult(sql, board.id, listings, ctx.now, ctx.maxAge);
  return { status: "ok", error: "", fetched: listings.length, ...applied };
}

async function fetchJsonLd(
  adapter: SourceAdapter,
  board: BoardRow,
  headers: Record<string, string>,
  ctx: {
    env: Env;
    fetchImpl: typeof fetch;
    gate: HostGate;
    robotsCache: Map<string, string>;
    timeoutMs: number;
    maxBytes: number;
  },
): Promise<{ listings: NormalizedListing[]; complete: boolean }> {
  const seed = adapter.requestUrl(board.board_token, 1);
  if (!seed) throw new FeedFetchError("blocked_host", "aggregator host is blocked");
  const cap = feedJsonLdPages(ctx.env.JOB_FEED_JSONLD_PAGES);
  const first = await fetchBody(adapter, seed, headers, ctx);
  const found = discoverUrls(first, seed);
  const raws = jobPostingsFromHtml(first, seed, board.employer_name);
  let pages = found.pages;
  const mapCap = 4;
  const maps = found.sitemaps.slice(0, mapCap);
  for (const mapUrl of maps) {
    const xml = await fetchBody(adapter, mapUrl, headers, ctx);
    const child = discoverUrls(xml, mapUrl);
    pages = pages.concat(child.pages);
  }
  const ranked = rankJobUrls(pages, cap);
  let complete = new Set(pages).size <= ranked.length && found.sitemaps.length <= mapCap;
  for (const pageUrl of ranked) {
    try {
      const html = await fetchBody(adapter, pageUrl, headers, ctx);
      raws.push(...jobPostingsFromHtml(html, pageUrl, board.employer_name));
    } catch (err) {
      const reason = feedReason(err);
      if (reason === "robots" || reason === "blocked_host") throw err;
      complete = false;
    }
  }
  return { listings: normalizeAll(raws, board.employer_name), complete };
}

function parseListings(adapter: SourceAdapter, body: string, employer: string, token: string): NormalizedListing[] {
  try {
    return normalizeAll(adapter.parse(body, { employerName: employer, boardToken: token }), employer);
  } catch (err) {
    if (err instanceof FeedFetchError) throw err;
    throw new FeedFetchError("parse", "response was not valid JSON");
  }
}

function normalizeAll(raws: ReturnType<SourceAdapter["parse"]>, employer: string): NormalizedListing[] {
  const out: NormalizedListing[] = [];
  const seen = new Set<string>();
  for (const raw of raws) {
    const row = normalizeRaw(raw, employer);
    if (!row || seen.has(row.externalId)) continue;
    seen.add(row.externalId);
    out.push(row);
  }
  return out;
}

async function fetchUsaJobs(
  token: string,
  headers: Record<string, string>,
  ctx: {
    fetchImpl: typeof fetch;
    gate: HostGate;
    robotsCache: Map<string, string>;
    ua: string;
    timeoutMs: number;
    maxBytes: number;
  },
  states: string[],
  maxAgeDays: number,
): Promise<NormalizedListing[]> {
  const adapter = adapterFor("usajobs");
  if (!adapter) return [];
  const all: NormalizedListing[] = [];
  const seen = new Set<string>();
  const datePostedDays = usajobsDatePostedDays(maxAgeDays);
  for (const locationName of feedStateNames(states)) {
    for (let page = 1; page <= USAJOBS_MAX_PAGES; page++) {
      const url = usajobsSearchUrl({ keyword: token, page, locationName, datePostedDays });
      if (!url) break;
      const body = await fetchBody(adapter, url, headers, ctx);
      let parsed;
      try {
        parsed = parseUsaJobsBody(body, { employerName: "United States federal government", boardToken: token });
      } catch {
        throw new FeedFetchError("parse", "response was not valid JSON");
      }
      for (const raw of parsed.listings) {
        const row = normalizeRaw(raw, "United States federal government");
        if (!row || seen.has(row.externalId)) continue;
        seen.add(row.externalId);
        all.push(row);
      }
      if (parsed.listings.length < USAJOBS_PAGE_SIZE || page * USAJOBS_PAGE_SIZE >= parsed.total) break;
    }
  }
  return all;
}

async function fetchBody(
  adapter: SourceAdapter,
  url: string,
  headers: Record<string, string>,
  ctx: { fetchImpl: typeof fetch; gate: HostGate; robotsCache: Map<string, string>; timeoutMs: number; maxBytes: number },
): Promise<string> {
  const target = new URL(url);
  if (hostBlocked(target.hostname)) throw new FeedFetchError("blocked_host", "aggregator host is blocked");
  if (adapter.respectRobots) {
    const allowed = await robotsPermit(target, ctx);
    if (!allowed) throw new FeedFetchError("robots", "robots.txt disallows this path");
  }
  let last = new FeedFetchError("http_5xx", "fetch failed");
  for (let attempt = 0; attempt < 4; attempt++) {
    await ctx.gate.wait(target.hostname);
    let res: Response;
    try {
      res = await ctx.fetchImpl(url, { headers, redirect: "follow", signal: AbortSignal.timeout(ctx.timeoutMs) });
    } catch (err) {
      if (feedReason(err) === "timeout") throw new FeedFetchError("timeout", "request timed out");
      throw err;
    }
    const finalHost = (() => {
      try {
        return new URL(res.url || url).hostname;
      } catch {
        return target.hostname;
      }
    })();
    if (hostBlocked(finalHost)) throw new FeedFetchError("blocked_host", "aggregator host is blocked");
    if (res.status === 429 || res.status === 502 || res.status === 503) {
      last = new FeedFetchError(httpReason(res.status), `HTTP ${res.status}`);
      await sleepMs(backoffMs(attempt));
      continue;
    }
    if (res.status >= 400 || !res.ok) throw new FeedFetchError(httpReason(res.status), `HTTP ${res.status}`);
    const advertised = Number(res.headers.get("content-length") || 0);
    if (advertised > ctx.maxBytes) throw new FeedFetchError("too_large", "response too large");
    const text = await res.text();
    if (text.length > ctx.maxBytes) throw new FeedFetchError("too_large", "response too large");
    return text;
  }
  throw last;
}

async function robotsPermit(
  target: URL,
  ctx: { fetchImpl: typeof fetch; gate: HostGate; robotsCache: Map<string, string>; timeoutMs: number },
): Promise<boolean> {
  const origin = target.origin;
  let body = ctx.robotsCache.get(origin);
  if (body == null) {
    await ctx.gate.wait(target.hostname);
    const res = await ctx.fetchImpl(`${origin}/robots.txt`, {
      headers: { "user-agent": feedUserAgent() },
      redirect: "follow",
      signal: AbortSignal.timeout(Math.min(ctx.timeoutMs, 20_000)),
    });
    body = res.ok ? await res.text() : "";
    ctx.robotsCache.set(origin, body);
  }
  if (!body.trim()) return true;
  return robotsAllows(body, target.pathname);
}

async function markBoard(
  sql: Queryable,
  id: number,
  status: "ok" | "error" | "skipped",
  reason: string,
  error: string,
  counts: FeedCounts,
  ms: number,
): Promise<void> {
  const expired = counts.expiredMissing + counts.expiredAge;
  await sql.query(
    `update recruit_feed_board set last_fetch_at = now(), last_status = $2, last_reason = $3, last_error = $4,
            last_fetched = $5, last_upserted = $6, last_expired = $7, last_too_old = $8, last_expired_missing = $9,
            last_expired_age = $10, last_duration_ms = $11, updated_at = now() where id = $1`,
    [id, status, reason, error.slice(0, 200), counts.fetched, counts.upserted, expired, counts.tooOld, counts.expiredMissing, counts.expiredAge, ms],
  );
}

/** Upsert one board's normalized listings, expire the ones that left or aged out, then pick one row per dedupe key. */
export async function applyBoardResult(
  sql: Queryable,
  boardId: number,
  incoming: readonly NormalizedListing[],
  now: Date,
  maxAgeDays: number,
  expireMissing = true,
): Promise<Omit<FeedCounts, "fetched">> {
  const nowIso = now.toISOString();
  const fresh = incoming.filter((row) => !pastMaxAge(row.postedAt, nowIso, now, maxAgeDays));
  const stale = incoming.filter((row) => pastMaxAge(row.postedAt, nowIso, now, maxAgeDays));
  const seen = incoming.map((row) => row.externalId);
  let upserted = 0;
  for (const row of fresh) {
    await sql.query(
      `insert into recruit_feed_listing (
         board_id, source, external_id, title, employer, city, state, remote, workplace, posted_at, summary, category,
         pay_min, pay_max, pay_unit, apply_url, dedupe_key, listed, expired_at, expire_reason, last_seen_at
       )
       select b.id, b.source, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, true, null, '', now()
         from recruit_feed_board b where b.id = $1
       on conflict (source, external_id) do update set
         board_id = excluded.board_id,
         title = excluded.title,
         employer = excluded.employer,
         city = excluded.city,
         state = excluded.state,
         remote = excluded.remote,
         workplace = excluded.workplace,
         posted_at = coalesce(excluded.posted_at, recruit_feed_listing.posted_at),
         summary = excluded.summary,
         category = excluded.category,
         pay_min = excluded.pay_min,
         pay_max = excluded.pay_max,
         pay_unit = excluded.pay_unit,
         apply_url = excluded.apply_url,
         dedupe_key = excluded.dedupe_key,
         expired_at = null,
         expire_reason = '',
         last_seen_at = now(),
         updated_at = now()`,
      [
        boardId, row.externalId, row.title, row.employer, row.city, row.state, row.remote, row.workplace,
        row.postedAt, row.summary, row.category, row.payMin, row.payMax, row.payUnit, row.applyUrl, row.dedupeKey,
      ],
    );
    upserted += 1;
  }
  let staleExpired = 0;
  if (stale.length) {
    const agedNow = await sql.query<{ id: number }>(
      `update recruit_feed_listing set expired_at = coalesce(expired_at, now()), listed = false,
              expire_reason = case when expired_at is null then 'age' else expire_reason end, updated_at = now()
        where board_id = $1 and external_id = any($2::text[]) and expired_at is null
        returning id`,
      [boardId, stale.map((row) => row.externalId)],
    );
    staleExpired = agedNow.length;
  }
  const missing = await sql.query<{ external_id: string }>(
    `select external_id from recruit_feed_listing where board_id = $1 and expired_at is null and not (external_id = any($2::text[]))`,
    [boardId, seen],
  );
  const gone = expireMissing ? disappeared(missing.map((row) => row.external_id), []) : [];
  if (gone.length) {
    await sql.query(
      `update recruit_feed_listing set expired_at = now(), listed = false, expire_reason = 'missing', updated_at = now()
        where board_id = $1 and expired_at is null and external_id = any($2::text[])`,
      [boardId, gone],
    );
  }
  const aged = await sql.query<{ id: number }>(
    `update recruit_feed_listing set expired_at = now(), listed = false, expire_reason = 'age', updated_at = now()
      where board_id = $1 and expired_at is null
        and (
          (posted_at is not null and posted_at < $2::timestamptz)
          or (posted_at is null and first_seen_at < $2::timestamptz)
        )
      returning id`,
    [boardId, new Date(now.getTime() - maxAgeDays * 86_400_000).toISOString()],
  );
  await sql.query(
    `with keys as (
       select distinct dedupe_key from recruit_feed_listing where board_id = $1
     ),
     ranked as (
       select id, row_number() over (partition by dedupe_key order by first_seen_at asc, id asc) as n
         from recruit_feed_listing
        where expired_at is null
          and dedupe_key in (select dedupe_key from keys)
     )
     update recruit_feed_listing u
        set listed = (r.n = 1),
            expire_reason = case when r.n = 1 then '' else 'duplicate' end,
            updated_at = now()
       from ranked r
      where u.id = r.id`,
    [boardId],
  );
  return { upserted, tooOld: stale.length, expiredMissing: gone.length, expiredAge: staleExpired + aged.length };
}

export type PublicListingRow = {
  id: number;
  title: string;
  employer: string;
  city: string;
  state: string;
  remote: boolean;
  workplace: string;
  posted_at: string | null;
  summary: string;
  category: string;
  pay_min: string | null;
  pay_max: string | null;
  pay_unit: string;
  apply_url: string;
};

export async function readFeedPage(
  sql: Queryable,
  filter: { state: string; city: string; category: string; remote: string; q: string; withinDays: number | null; home?: boolean; page: number },
  pageSize: number,
  priority: string[] = ["KY", "TN"],
): Promise<{ rows: PublicListingRow[]; total: number }> {
  const params: unknown[] = [filter.state, filter.city, filter.category, filter.remote, filter.q, filter.q ? `%${filter.q}%` : "", filter.withinDays];
  let homeSql = "true";
  if (filter.home && !filter.state && priority.length) {
    params.push(priority);
    homeSql = `state = any($${params.length}::text[])`;
  }
  const where = [
    "listed = true",
    "expired_at is null",
    "($1 = '' or state = $1)",
    "($2 = '' or lower(city) = lower($2))",
    "($3 = '' or lower(category) = lower($3))",
    "($4 = '' or workplace = $4)",
    "($5 = '' or title ilike $6 or employer ilike $6 or category ilike $6 or summary ilike $6)",
    "($7::int is null or coalesce(posted_at, first_seen_at) >= now() - make_interval(days => $7))",
    homeSql,
  ].join(" and ");
  let order = "posted_at desc nulls last, id desc";
  const filterParams = params.slice();
  if (!filter.state && !filter.home && priority.length) {
    params.push(priority);
    order = `case when state = any($${params.length}::text[]) then 0 else 1 end, posted_at desc nulls last, id desc`;
  }
  const count = await sql.query<{ n: number }>(`select count(*)::int as n from recruit_feed_listing where ${where}`, filterParams);
  const rows = await sql.query<PublicListingRow>(
    `select id, title, employer, city, state, remote, workplace, posted_at::text as posted_at, summary, category,
            pay_min::text as pay_min, pay_max::text as pay_max, pay_unit, apply_url
       from recruit_feed_listing
      where ${where}
      order by ${order}
      limit ${pageSize} offset ${(filter.page - 1) * pageSize}`,
    params,
  );
  return { rows, total: count[0]?.n ?? 0 };
}

export type BoardJobRow = {
  id: number;
  title: string;
  employer: string;
  city: string;
  state: string;
  postedAt: string | null;
  applyUrl: string;
};

export type BoardJobsPage = {
  boardId: number;
  employer: string;
  source: string;
  activeCount: number;
  total: number;
  page: number;
  pageSize: number;
  rows: BoardJobRow[];
};

const ACTIVE_LISTING = "listed = true and expired_at is null";

/** Currently saved jobs for one board. Linked by recruit_feed_listing.board_id. */
export async function readBoardJobs(
  sql: Queryable,
  input: { boardId: number; q?: string | null; page?: number | null },
  pageSize = BOARD_JOBS_PAGE_SIZE,
): Promise<BoardJobsPage | null> {
  const board = await sql.query<{ id: number; employer_name: string; source: string }>(
    `select id, employer_name, source from recruit_feed_board where id = $1`,
    [input.boardId],
  );
  const found = board[0];
  if (!found) return null;
  const { q, page } = boardJobQuery(input);
  const size = Math.min(100, Math.max(1, Math.floor(pageSize) || BOARD_JOBS_PAGE_SIZE));
  const pattern = q ? `%${q}%` : "";
  const text = "($2 = '' or title ilike $3 or employer ilike $3 or city ilike $3 or state ilike $3)";
  const counts = await sql.query<{ active_count: number; total: number }>(
    `select count(*) filter (where ${ACTIVE_LISTING})::int as active_count,
            count(*) filter (where ${ACTIVE_LISTING} and ${text})::int as total
       from recruit_feed_listing
      where board_id = $1`,
    [input.boardId, q, pattern],
  );
  const rows = await sql.query<{
    id: number;
    title: string;
    employer: string;
    city: string;
    state: string;
    posted_at: string | null;
    apply_url: string;
  }>(
    `select id, title, employer, city, state, posted_at::text as posted_at, apply_url
       from recruit_feed_listing
      where board_id = $1 and ${ACTIVE_LISTING} and ${text}
      order by posted_at desc nulls last, id desc
      limit ${size} offset ${(page - 1) * size}`,
    [input.boardId, q, pattern],
  );
  return {
    boardId: found.id,
    employer: found.employer_name,
    source: found.source,
    activeCount: counts[0]?.active_count ?? 0,
    total: counts[0]?.total ?? 0,
    page,
    pageSize: size,
    rows: rows.map((row) => ({
      id: row.id,
      title: row.title,
      employer: row.employer,
      city: row.city,
      state: row.state,
      postedAt: row.posted_at,
      applyUrl: httpsUrl(row.apply_url) ?? "",
    })),
  };
}

/** Active saved jobs per board. Same listing rule as readBoardJobs. */
export async function readActiveJobCounts(sql: Queryable): Promise<Map<number, number>> {
  const rows = await sql.query<{ board_id: number; n: number }>(
    `select board_id, count(*)::int as n
       from recruit_feed_listing
      where ${ACTIVE_LISTING}
      group by board_id`,
  );
  return new Map(rows.map((row) => [row.board_id, row.n]));
}

export async function readPriorityStates(sql: Queryable): Promise<string[]> {
  const ready = await sql.query<{ a: string | null }>(`select to_regclass('recruit_feed_settings')::text as a`);
  if (!ready[0]?.a) return ["KY", "TN"];
  const rows = await sql.query<{ priority_states: string }>(`select priority_states from recruit_feed_settings where id = 1`);
  return parsePriorityStates(rows[0]?.priority_states);
}

export async function readFeedStateCounts(sql: Queryable): Promise<{ state: string; n: number }[]> {
  const rows = await sql.query<{ state: string; n: number }>(
    `select state, count(*)::int as n from recruit_feed_listing
      where listed = true and expired_at is null and state <> ''
      group by state order by state`,
  );
  return rows;
}

export async function readFeedOne(sql: Queryable, id: number): Promise<PublicListingRow | null> {
  const rows = await sql.query<PublicListingRow>(
    `select id, title, employer, city, state, remote, workplace, posted_at::text as posted_at, summary, category,
            pay_min::text as pay_min, pay_max::text as pay_max, pay_unit, apply_url
       from recruit_feed_listing where id = $1 and listed = true and expired_at is null`,
    [id],
  );
  return rows[0] ?? null;
}

export async function readFeedCategories(sql: Queryable, state: string): Promise<string[]> {
  const rows = await sql.query<{ category: string }>(
    `select category from recruit_feed_listing
      where listed = true and expired_at is null and category <> '' and ($1 = '' or state = $1)
      group by category order by count(*) desc, category limit 40`,
    [state],
  );
  return rows.map((row) => row.category);
}

export async function readFeedStates(sql: Queryable): Promise<string[]> {
  const rows = await sql.query<{ state: string }>(
    `select distinct state from recruit_feed_listing
      where listed = true and expired_at is null and state <> '' order by state`,
  );
  return rows.map((row) => row.state);
}

export async function feedTableReady(sql: Queryable): Promise<boolean> {
  const rows = await sql.query<{ a: string | null }>(`select to_regclass('recruit_feed_listing')::text as a`);
  return Boolean(rows[0]?.a);
}

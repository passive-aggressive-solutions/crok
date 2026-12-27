# Public job feed (CROK Recruit)

The careers site (`careers.crok.us.com`) is a resume bank. Active job listings are what bring people to it. This feed stores a large set of public US jobs from employer ATS boards, shows a short summary, and sends the seeker to the original posting to apply. Every listing asks them to create an account and post a resume.

The pages live on the existing careers host. They are an intentional public exception, the same as the careers landing page: list, state, and detail do not require a session. Admin screens and `/api/job-feed` stay behind an install Owner or Admin (or the cron secret).

## Sources

| Source | Request | Token |
| --- | --- | --- |
| Greenhouse | `https://boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true` | board token |
| Lever | `https://api.lever.co/v0/postings/{token}?mode=json` | company slug |
| Ashby | `https://api.ashbyhq.com/posting-api/job-board/{token}?includeCompensation=true` | job board name |
| USAJOBS | `https://data.usajobs.gov/api/Search` | optional keyword. Off until `USAJOBS_API_KEY` and `USAJOBS_USER_AGENT` are set |
| jsonld | an https careers page or sitemap on the employer's own site | full URL. The request asks for HTML and XML. `Accept: application/json` is for the JSON APIs only. Workday answers that header with 406. |

`jsonld` reads schema.org `JobPosting` JSON-LD. It fetches robots.txt first, skips a path robots.txt disallows, and never requests Indeed, LinkedIn, ZipRecruiter, Glassdoor, SimplyHired, Monster, CareerBuilder, or Dice. It follows one sitemap (and up to four child sitemaps), prefers URLs that look like Kentucky or Tennessee, and reads at most `JOB_FEED_JSONLD_PAGES` job pages (default 50). A crawl that stops at that cap does not expire listings it did not see. One dead job page does not fail the board. The external id is a hash of the job URL, so the same req number on two career sites does not collide.

`schema_org` and `nlx` stay in the table and are not fetched. Use `jsonld` for an employer careers page.

Each request sends `User-Agent: CROK-Recruit/1.0 (+https://careers.crok.us.com/jobs)` (or `JOB_FEED_CONTACT_URL`). USAJOBS requires that header to be an email, so it uses `USAJOBS_USER_AGENT` instead. Calls to one host are spaced by `JOB_FEED_RATE_MS` (default 1100). HTTP 429, 502, and 503 back off and retry. A timeout is not retried. A failed board does not expire its listings.

A board response larger than `JOB_FEED_MAX_BYTES` (default 32 MB) is `too_large`. Each request, including the body, waits up to `JOB_FEED_TIMEOUT_MS` (default 90 seconds).

The board log line is counts and a reason code only:

`[crok-job-feed] board=ID status=ok|error|skipped reason= fetched= upserted= too_old= expired_missing= expired_age= ms=`

`reason` is empty on success. On failure it is one of `http_403`, `http_404`, `http_406`, `http_410`, `http_429`, `http_4xx`, `http_5xx`, `timeout`, `robots`, `blocked_host`, `parse`, `too_large`. 403, 404, 406, 410, and 429 keep the status. Any other 4xx stays `http_4xx`. The same code is on the admin row. The line does not include a URL, title, or token.

`fetched` is how many US listings the board returned after normalization. `upserted` is how many of those were inside the max age and saved. `too_old` is fetched listings skipped because the posted date is past the max age, including ones that were never stored. `expired_missing` is stored rows that disappeared from a successful fetch. `expired_age` is stored rows that were open and then marked past the max age. `last_expired` is `expired_missing` plus `expired_age` only.

## Legal posture

- We link out. The apply link is the employer's posting (`rel="nofollow noopener noreferrer"`).
- We store and show title, employer, city, state, remote or hybrid, posted date, category, pay when the source provided it, and a plain-text summary cut at 480 characters. HTML is stripped. Full descriptions are not stored or republished.
- `JobPosting` JSON-LD is emitted only for a listing we hold, with `directApply` false.
- Greenhouse, Lever, and Ashby are read through their public JSON APIs. A `jsonld` board is the employer's own careers URL. It honors robots.txt and stores the same short summary.
- Indeed, LinkedIn, ZipRecruiter, Glassdoor, SimplyHired, Monster, CareerBuilder, and Dice are refused by host. Do not add them.
- A listing with a non-US country and no US state is dropped. Remote and hybrid roles without a foreign country are kept.
- The same title, employer, and location from two sources shows once. The older row stays. The other is marked duplicate and hidden.
- A listing that disappears from a successful fetch is expired. A listing older than `JOB_FEED_MAX_AGE_DAYS` (default 45) is expired. Disabling a board stops refresh; remaining rows age out.

Logs are counts and timings only. They do not include titles, tokens, or the USAJOBS key.

## Schedule

`crok-worker` runs `fetch_job_feed` from `JOB_FEED_CRON` (default `15 8 * * *`, 08:15 UTC). Set `JOB_FEED_CRON=off` to disable that schedule. The Recruit module also installs `crok-cron-job-feed.timer` at 08:15 UTC, which calls `/api/job-feed` and enqueues the same job. A run that finished inside `JOB_FEED_MIN_INTERVAL_HOURS` (default 20) is skipped. Fetch now and `?force=1` bypass that gap.

Fetch now, the timer, and the worker crontab can all start that task. Only one run is open at a time. A second start logs `skipped=busy` and does not fetch. A run left unfinished for more than three hours is closed on the next start, so a crash does not stall the feed.

After a package upgrade on a host that already had Recruit enabled, start the new timer once:

`sudo systemctl enable --now crok-cron-job-feed.timer`

Secrets stay in `/etc/crok/env.d/recruit.env`. Nothing in this feature puts a secret on a command line.

## Environment

| Name | Default | Purpose |
| --- | --- | --- |
| `JOB_FEED_CRON` | `15 8 * * *` | Worker schedule. `off` disables it. |
| `JOB_FEED_MAX_AGE_DAYS` | 45 | Expire older listings. Clamped to 7–180. |
| `JOB_FEED_MIN_INTERVAL_HOURS` | 20 | Skip a second run inside this window. |
| `JOB_FEED_RATE_MS` | 1100 | Minimum gap between calls to one host. |
| `JOB_FEED_CONTACT_URL` | `https://careers.crok.us.com/jobs` | Contact URL inside the User-Agent. |
| `JOB_FEED_TIMEOUT_MS` | 90000 | Per-request deadline, including the body. Clamped to 10–180 seconds. |
| `JOB_FEED_MAX_BYTES` | 33554432 | Skip a body larger than this as `too_large`. Clamped to 1–48 MB. |
| `JOB_FEED_JSONLD_PAGES` | 50 | Job pages read from one careers sitemap. Clamped to 5–80. |
| `USAJOBS_API_KEY` | unset | Free key from developer.usajobs.gov. Unset disables USAJOBS. |
| `USAJOBS_USER_AGENT` | unset | Email address required by USAJOBS. Unset disables USAJOBS. |
| `CAREERS_JOBS_PUBLIC` | on | `false` hides `/jobs`, state pages, and listing pages. |

`CRON_SECRET` is the existing cron bearer. It is already in `cron.env`.

## Public pages

| Path | What |
| --- | --- |
| `/jobs` | List. Filters: state, city, category, work place, keyword, posted within. 25 per page. With no state filter, priority states sort first. |
| `/jobs?home=1` | Same list limited to the priority states. Not a substitute for the state pages. |
| `/jobs/state/tx` | Same list for one state. All 50 states and DC stay linked. Lowercase in the URL. |
| `/jobs/listing/123` | Summary, apply link, and Post your resume (`/account/signup`). |
| `/sitemap.xml` | `/jobs`, state pages that have listings, and up to 5000 listing URLs. |

Filtered query strings, including `home=1`, are `noindex`. The plain list, state pages, and listing pages are indexable. Posted dates on the public page are the source calendar date. The admin screen shows the last fetch in the device's local time and does not label it UTC.

Priority states default to Kentucky and Tennessee (`recruit_feed_settings`). The owner changes them on Recruit → Job feed → Coverage. The public Jobs page has a Home states jump to that set, plus a link for every state. No state is removed from the board.

These pages are rate-limited per IP (60 list requests a minute, 90 detail requests a minute).

## Admin

Recruit → **Job feed** is visible to an install Owner or Admin only. Other companies' admins and hiring managers get no tab, and the server functions return an error.

- **Boards.** Enable or disable saves on change. Last status, reason code, fetched, saved, too old, left source, past max age, duration, and fetch time are on the row. **View jobs** (or a click on the row) opens that board's saved listings on the same screen: title, employer, city and state, posted date in device local time, and the original posting in a new tab. The count is listings that are still listed and not expired. A text filter matches title, employer, city, or state, and the list pages at 25. Those rows already belong to the board through `recruit_feed_listing.board_id`. No new migration.
- **Coverage.** One list. Each state appears once, with its live count (including zero) and a priority checkbox. Priority states (default Kentucky and Tennessee; all 50 states and DC) use the save bar. They sort first on `/jobs` when no state is selected. The list scrolls inside the panel so Save and Discard stay on screen.
- **Add board.** Source, token, employer. For jsonld the token is the https careers page or sitemap. Save stays dim until the form changes.
- **Import.** CSV with header `source,token,employer` and optional `enabled`. Or **Add reviewed starter boards**, which re-applies the list in `src/lib/job-feed-seed.ts`. Migration `0153_recruit_job_feed.sql` inserted the first list. `0154_recruit_job_feed_counts.sql` adds the counters, turns the empty Ashby Vercel board off, adds the Greenhouse Vercel board, and adds the Kentucky and Tennessee boards. Do not edit `0153`.

Example:

```csv
source,token,employer,enabled
greenhouse,stripe,Stripe,true
lever,spotify,Spotify,true
ashby,linear,Linear,true
usajobs,,United States federal government,true
```

**Fetch now** queues a worker job. It does not download boards inside the page request.

`/api/job-feed` is the cron endpoint. Without `CRON_SECRET` or an Owner/Admin session it is 401. A signed-in person who is not Owner/Admin is 403.

## Adding a board later

1. Confirm the employer publishes a Greenhouse, Lever, or Ashby board (the public API returns HTTP 200), or an https careers page that contains schema.org `JobPosting` and whose robots.txt allows the job path. Do not use an aggregator URL.
2. Add the row in Job feed, or append a CSV line, or add it to `JOB_FEED_SEED` and a new migration only if it should ship for every install. Do not edit `0153` or `0154` after they have shipped.
3. Fetch now, then open `/jobs` and confirm the summary is short and the apply link is the employer site.

## Kentucky and Tennessee

The first production fetch was heavy on New York, Illinois, California, and Colorado. Migration `0154` keeps those boards (Cloudflare, Databricks, Elastic, OpenAI, and Palantir were large or slow, not dead) and adds employers that were returning Kentucky or Tennessee jobs on 2026-10-28. The live counts are in the pull request that shipped `0154`. All 50 states and DC stay on the board.

USAJOBS stays off until `USAJOBS_API_KEY` and `USAJOBS_USER_AGENT` are set. With a key, the fetch searches once per priority state (`LocationName` is the state name, default Kentucky and then Tennessee). `DatePosted` is the max-age window, capped at 60 days because that is the API's limit. Each search uses 500 results a page and continues until the page is short or the reported total is covered, up to 10 pages. With a key, that adds federal jobs in those states, including Fort Campbell, Fort Knox, Oak Ridge, and Department of Veterans Affairs listings.

# CROK careers site: careers.crok.us.com (Recruit phase 3)

The careers site is the only public part of CROK. It is served by the same app
as the rest of CROK, on production the app container and staging the staging container. `server/middleware/crok-careers.ts` answers every request on the careers host
itself and never passes anything on to the app. On that host:

| Path | What it does |
| --- | --- |
| `/` | Open jobs of every company that turned its careers page on |
| `/c/<slug>` | One company's open jobs |
| `/c/<slug>/jobs/<id>` | Job page with Google for Jobs `JobPosting` JSON-LD, plus the apply form (POST) |
| `/confirm?t=…` | Email confirm step (GET shows a button, POST confirms) |
| `/sitemap.xml`, `/robots.txt` | For Google and Indeed |
| anything else | 404, including `/login`, `/api/*`, `/_serverFn/*` and every app screen |

No session is read and no cookie is set. Built static files (`/assets/*.js`, `/assets/*.css`)
are the same public bundles the login page already loads and hold no data.

The internal host (crok.us.com) never shows careers pages.

## Asks for Admin (confirm each with the owner first)

Do not touch the `crok.us.com` apex records (MX, SPF, DMARC, protonmail-verification) or Proton.

1. **DNS.** `careers.crok.us.com` is a public hostname on the Cloudflare tunnel already running on the app container (`crok-prod` on the app container, `crok-staging` on the staging container). The tunnel dials `http://127.0.0.1:3000` on that container. Do not add a separate origin for careers.
2. **No Cloudflare Access** on `careers.crok.us.com`. Applicants must reach it without a
   login. Check that no Access application or wildcard `*.crok.us.com` policy covers it. If a
   wildcard does, add a Bypass application for `careers.crok.us.com` only.
3. **ClamAV** is the LAN gateway on the virus scan container (`crok-clamav`), not a public hostname:
   - Image: `ajilaag/clamav-rest` (0.6.5: clamd plus REST). The app posts multipart field `file`
     to `/v2/scan`. A `CLAMAV_URL` ending in `/scan` is called as `/v2/scan`, because `/scan` is
     deprecated and logged as such. Clean is HTTP 200 `[{"Status":"OK","Description":"","FileName":"…"}]`.
     Infected is HTTP 406 with `Status` `FOUND`. Anything else is an error and the file is not
     accepted. The LAN gateway (`https://192.0.2.81:9443/scan`) uses `CLAMAV_TOKEN` and
     `CLAMAV_CA_FILE` and does not receive the shared Cloudflare Access secret.
   - Let freshclam update signatures daily. Give it about 3 GB RAM, since clamd loads the
     signature database into memory.
   - Its `/etc/nftables.conf` starts with `flush ruleset`.
     `systemctl restart nftables` wipes rules Docker installed. Load the CROK table as its own file
     (for example `/etc/nftables.d/crok.nft` from a oneshot unit) or as an include. Do not restart
     the `nftables` service while Docker is running.
4. **App env** on the app container and the staging container (mode 640 `root:crok`). the owner or Admin adds these after the owner's OK:
   - Scanner, in `/etc/crok/env.d/host-carryover.env`: `CLAMAV_URL` = `https://192.0.2.81:9443/scan`
     (the app calls `/v2/scan`), `CLAMAV_TOKEN` (the bearer), `CLAMAV_CA_FILE` = `/etc/crok/clamav-ca.crt`.
     The shared `CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET` pair is not sent to the scanner.
   - Careers mail, in `/etc/crok/env.d/mail.env`: `CAREERS_MAIL_TRANSPORT` = `smtp`,
     `CAREERS_SMTP_HOST` = `smtp-relay.brevo.com`, `CAREERS_SMTP_PORT` = `587`,
     `CAREERS_SMTP_USER` / `CAREERS_SMTP_PASS` = Brevo SMTP login (the Brevo account must
     have `careers@crok.us.com` or a subdomain sender verified. **Verify a sending
     subdomain such as `mail.crok.us.com` rather than changing the apex SPF/DKIM**),
     `CAREERS_MAIL_FROM` = `"<Company> Careers <careers@…verified sender…>"`.
   - Public host, in `/etc/crok/env.d/recruit.env`: optional `CAREERS_HOST` (default `careers.crok.us.com`),
     `CAREERS_PUBLIC_URL` (default `https://careers.crok.us.com`).
   - `CRON_SECRET` is already in `/etc/crok/crok.env`. The timer `crok-cron-recruit-scan` calls
     `/api/recruit-scan` with it to rescan resumes still "not scanned yet".

Until step 4 is done:
- Without SMTP the apply form says "Online applications aren't open yet", and nothing is stored.
- Without ClamAV, resumes stay "not scanned yet" and cannot be opened or downloaded. A clean scan is required. An infected file or a scan that did not finish stays closed, and the hiring screen says why.

## Check after go-live
- `curl -I https://careers.crok.us.com/login` should return 404.
- `curl -I https://careers.crok.us.com/api/auth/get-session` should return 404.
- `curl -I https://careers.crok.us.com/` should return 200 with a `content-security-policy` header.
- Paste a job URL into Google's Rich Results Test. It should find one valid JobPosting.
- Upload the EICAR test file inside a .docx. After confirming, the resume shows "infected" in Recruit.

## Recruit phase 4: candidate email and interview scheduling

Uses the same Brevo SMTP sender as the careers site; no new account.

| Var | Needed | Notes |
| --- | --- | --- |
| `CAREERS_MAIL_TRANSPORT` | yes | `smtp` in production (`console` = log only, refused on production) |
| `CAREERS_SMTP_USER` / `CAREERS_SMTP_PASS` | yes | Brevo SMTP login + key (sensitive) |
| `CAREERS_SMTP_HOST` / `CAREERS_SMTP_PORT` | no | default `smtp-relay.brevo.com` / `587` |
| `CAREERS_MAIL_FROM` | no | default `CROK Careers <careers@crok.us.com>`; domain must be verified in Brevo |
| `RECRUIT_MAIL_FROM` | no | overrides the From for candidate mail only |
| `RECRUIT_TIME_ZONE` | no | times in emails/pick page, default `America/New_York` |
| `CAREERS_PUBLIC_URL` | no | base for the pick link, default `https://careers.crok.us.com` |

Company mailboxes (Stalwart + relay) are not this sender; replies go to
the staff member through Reply-To. Public surface added: `careers.crok.us.com/interview?t=<token>`
(single-use 32-byte token, only its sha256 stored, 14-day expiry, GET shows choices, POST books,
rate-limited, shows only job title, company and times). Migration `0053_recruit_mail.sql` is additive.

## Careers board MVP: nationwide board, captcha, privacy page

- `/` is now a nationwide board with keyword, state (50 states + DC) and work place (on site / hybrid / remote)
  filters (`?q=&state=TX&remote=remote`). Filtered views are `noindex`; the plain board and job pages stay indexable.
- `/privacy` is the applicant privacy notice (CCPA/CPRA-style notice at collection, rights, 2-year retention,
  how to request deletion). It is the only new path; everything else on the careers host is still 404, with no
  session and no cookies.
- Jobs get **State** and **Work place** fields in the Recruit job editor (migration 0068, additive).
- Each application logs the consent version and a hash of the exact consent wording in `recruit_careers_consent`.
- The public form asks no salary history, criminal history, SSN, date of birth or photo. Nobody is charged anything.

### Captcha (Cloudflare Turnstile). Off until both keys are set

| Var | Sensitive | What |
|---|---|---|
| `CAREERS_TURNSTILE_SITE_KEY` | no | Turnstile widget site key (Cloudflare dashboard → Turnstile → Add site, hostname `careers.crok.us.com`, mode Managed) |
| `CAREERS_TURNSTILE_SECRET_KEY` | yes | Turnstile secret key; checked server-side against `challenges.cloudflare.com/turnstile/v0/siteverify` |
| `CAREERS_PRIVACY_EMAIL` | no | optional address shown on `/privacy` for access and deletion requests |

With both keys set the apply form shows the widget and the server rejects a missing or bad token (fails closed if
Cloudflare can't be reached). With either key missing the form works as before (honeypot, timing, rate limits,
email confirmation).

## Job-seeker accounts (resume bank MVP step 1)

Seeker sign-up/sign-in lives at `/account/*` on the careers host only, with its own Better Auth pool
(`seeker_*` tables, migration 0072) and its own host-only cookie `crok_seeker`. It never shares users,
sessions, secrets or cookies with the staff app.

- `SEEKER_AUTH_SECRET` (required, 32+ random chars, NOT the same as `BETTER_AUTH_SECRET`): accounts stay
  "coming soon" until it is set. Generate with `openssl rand -hex 32`.
- `CAREERS_SEEKERS_ENABLED=false` turns accounts off again.
- Uses the existing `CAREERS_*` mail settings for verify and reset links (logged to the console when mail is off),
  and the existing Turnstile keys on sign-up, sign-in and forgot-password.

## Seeker profile + resume (resume bank MVP step 2)

`/account/profile` on the careers host (migration 0073: `seeker_profile`, `seeker_skill`, `seeker_cert`, `seeker_file`).

- Visibility defaults to **anonymous**; a profile only counts as searchable with MFA on, not hidden, not expired.
- Resumes (PDF/.docx, 3 MB, max 3) are encrypted with `RECRUIT_FILE_KEY` and land in **quarantine**. They are scanned
  right away when `CLAMD_SOCKET` or `CLAMAV_URL` is set, otherwise by the hourly `/api/seeker-sweep` cron
  (`CRON_SECRET`; installs: `crok-cron-seeker-sweep.timer` with the Recruit module). Infected files are wiped.
- Only clean files get text extracted (unpdf / docx XML); email, phone, address, links, SSN, DOB and the
  seeker's own name are redacted before indexing (`search_tsv`, GIN).
- `/account/export` downloads all held data as JSON; `/account/profile/delete` removes profile + resumes;
  deleting the account cascades everything.
- Idle expiry: 12 months after last save/upload. Warning mail 30 days before, hidden at expiry, profile and
  resumes deleted 30 days later.

### Talent search (resume bank step 3)

Recruit → **Talent** (migration 0074: `talent_search_grant`, `talent_audit`). Permission `recruit.talent_search`:
Recruit Admins always; Hiring Managers when an admin ticks them under "Who can search talent"; Interviewers never.
Only seekers with a verified email, MFA on, visibility not hidden and an unexpired profile show up. Cards are anonymous
(per-company ref, no name/contact) unless the seeker chose "named". Every search and view is logged to `talent_audit`;
views are capped at 30/hour and 150/day per person and 600/day per company (repeat views of the same profile that day are free),
searches at 120/hour. Opened profiles carry a watermark (viewer, company, UTC time, audit ref).

### Contact request + relay (resume bank step 4)

Migration 0075: `talent_contact_request`, `talent_thread`, `talent_message`, `talent_block` (extends `talent_audit` actions).

From Recruit → Talent, open a profile and **Request contact** (role, location, pay range required; optional open job). The seeker gets email + `/account/inbox` on careers. Accept shares name + email with that shop only and opens a relay thread (`reply+<token>@careers…`); decline / 14-day expiry / block close it. After accept, either side can message (Brevo CAREERS_*); the employer can **Convert to candidate** into Recruit ATS (`source=careers`). Hourly `seeker-sweep` expires past-due pending requests. Limits: 20 contact requests/day per person, 80/day per company, 40 messages/hour.

## Public job feed

Greenhouse, Lever, Ashby, and USAJOBS listings are documented in `docs/recruit-job-feed.md`. `/jobs`, `/jobs/state/tx`, and `/jobs/listing/123` are public on this host, like the landing page. Recruit → Job feed is Owner/Admin only.

# Lab share links (Northline v2)

An expiring, read-only link to the Northline v2 concept site, for showing it to someone who has no CROK sign-in.

**Make one.** Sign in as the software owner and open the hidden Sample sites page. Under "Share Northline v2" pick who it is for (optional) and how long it lasts (1 day to 30 days, default 7), then Create link. Copy the link then: it is shown once and only its SHA-256 is stored.

**The address.** `/share/lab/<token>/` on the CROK host. The token is 256 random bits (43 URL-safe characters).

**What it opens.** Only the Northline v2 pages and their pictures, styles and icons, read-only. It does not start a CROK session, show any CROK menu or read any app data. No other lab site is reachable, and a path that tries to leave Northline v2 (`..`, encoded dots or slashes, backslashes) answers 404. The "Current / v2" switch bar of the lab is removed, and links inside the pages stay inside the share path.

**Expiry and revoke.** Every link has an expiry set when it is made. After it, or after Revoke on the same page, the link answers 410. An unknown or malformed token answers 404. Revoking takes effect on the next request.

**Headers.** Every response carries `X-Robots-Tag: noindex, nofollow`, a robots meta tag, `Referrer-Policy: no-referrer`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff` and the lab's content security policy (forms are inert). Token lookups are limited to 120 per minute per client address (429 with Retry-After).

**Visit log.** Each page view, and each refused request, is a row in `lab_share_visits` (time, outcome, path with the token left out, client address, user agent). Rows are never deleted by time. Static files are not logged one by one.

**Who may manage links.** Only the software owner account. Anyone else gets 403 from the create, list and revoke calls.

**How it is wired.** `server/middleware/crok-lab-share.ts` answers `/share/lab/*` before sign-in and the remote gate, so the route works for a visitor from anywhere the host is reachable. Tables: `lab_share_links`, `lab_share_visits` (migration 0277, install-wide, row security forced). Rollback: deploy the previous package; the down path drops both tables and every link stops working.

# CROK

Working rules for a change, including a local model: [AGENTS.md](AGENTS.md).

Source of truth: Forgejo `crok/CROK` at https://192.0.2.27 (`https://git.example.com` is the same host). GitHub `passive-aggressive-solutions/crok` is a push mirror of `main` and tags, and it still accepts branches.

This app is **CROK** — contractor estimating and operations, continuing
`estimate.crok.us.com`. Do not ask the user to copy-paste source. Pull from / push to Forgejo `crok/CROK` on `main`. GitHub mirrors that branch.

Product notes:
- Live site: https://estimate.crok.us.com (Cloudflare Access)
- Auth ON, database ON (per-user estimates, jobs, change orders, schedule)
- Login requires the authenticator already on the account (TOTP; Proton Authenticator or Aegis: SHA-1, 6 digits, 30 seconds) for every shop account. A major delete, import, or restore also asks for the default method: a passkey (WebAuthn), a single-use https email link with no code in the message, or that authenticator. SMS codes are not a method. See [docs/mfa-step-up.md](docs/mfa-step-up.md). Storage is local; no mailbox ingest.
- Brand: industrial field-ops — charcoal steel, cool ink accent
- Totals match Open PM: direct → overhead → profit → tax → baseline + COs = revised
- Tax default 8.25% (Jefferson County KY)
- Job numbers: `{seq:06d}-{year}` in America/New_York (e.g. 000001-2026)
- Files attach to the **job**, not a line item. Record exists once name, client, or description is filled.
- Attachments table: `migrations/0003_attachments.sql` (also created on demand if missing)
- Checkpoint tag: `v0-estimates-upload`

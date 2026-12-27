// @ts-check
/**
 * Every environment variable CROK reads, grouped by feature.
 * Doctor, Diagnostics, and the startup warning all use this list.
 * Values are never returned. Empty and CHANGE_ME count as unset.
 *
 * surface:
 *   selfhost  — app process and the install's env.d / crok.env (doctor default)
 *   sender    — a worker or sidecar on another host
 *   dev       — tests, preview, and the build
 *   internal  — package scripts, not an operator setting
 */

/**
 * @typedef {"selfhost" | "sender" | "dev" | "internal"} ConfigSurface
 * @typedef {{
 *   name: string,
 *   group: string,
 *   file: string,
 *   required: boolean,
 *   surface: ConfigSurface,
 *   degraded: string,
 * }} ConfigVar
 */

/**
 * @param {string} name
 * @param {string} group
 * @param {string} file
 * @param {boolean} required
 * @param {ConfigSurface} surface
 * @param {string} degraded
 * @returns {ConfigVar}
 */
function row(name, group, file, required, surface, degraded) {
  return { name, group, file, required, surface, degraded };
}

/** @type {ConfigVar[]} */
export const CONFIG_VARS = [
  // --- core / install.env (required on a self-hosted install) ---
  row("CROK_INSTALL", "core", "install.env", true, "selfhost", "The server does not treat this as a self-hosted install, so install-only rules (including production mail) stay off."),
  row("CROK_AUTH_MODE", "core", "install.env", true, "selfhost", "Sign-in mode is unset. An install sets local (password plus authenticator)."),
  row("HOST", "core", "install.env", true, "selfhost", "The service has no listen address. The package default is 127.0.0.1, behind the TLS proxy."),
  row("PORT", "core", "install.env", true, "selfhost", "The service has no listen port. Loopback timers and the package default use 3000."),
  row("CROK_DATA_DIR", "core", "install.env", true, "selfhost", "Attachment copies and the Diagnostics disk check fall back to a default path instead of the install data directory."),
  row("CROK_BACKUP_DIR", "core", "install.env", true, "selfhost", "Nightly dumps have no destination, and Diagnostics cannot show backups."),
  row("CROK_BACKUP_KEEP_DAYS", "core", "install.env", false, "selfhost", "Unset means nightly backups are kept for 14 days. Empty or 0 disables the age limit."),
  row("CROK_BACKUP_KEEP_MIN", "core", "install.env", false, "selfhost", "Unset means nightly backups keep the newest 10 dumps."),
  row("CROK_BACKUP_KEEP_DEPLOYS", "core", "install.env", false, "selfhost", "Unset, empty, or 0 leaves pre-update group retention off, so those pre-update dumps follow the newest count and the age limit."),
  row("CROK_BACKUP_KEEP_PRE_DAYS", "core", "install.env", false, "selfhost", "Unset means a pre-deploy dump younger than 7 days is kept. Empty or 0 disables that age limit."),
  row("CROK_BACKUP_KEEP_PRE_MIN", "core", "install.env", false, "selfhost", "Unset means pre-deploy dumps keep the newest 10. It must be at least 1."),
  row("CROK_AUTH_BROKER", "auth", "install.env", false, "selfhost", "The Grok sign-in button stays off. Password sign-in is unchanged."),
  row("CROK_TRUSTED_ORIGINS", "auth", "install.env", false, "selfhost", "Extra sign-in origins are not accepted. The public URL still works."),
  row("CROK_ATTACH_DIR", "core", "install.env", false, "selfhost", "Attachment copies use CROK_DATA_DIR/files (or the dev data folder)."),
  row("CROK_COMPANY_EXPORT_DIR", "core", "install.env", false, "selfhost", "Company exports use CROK_DATA_DIR/company-exports. Set this only to put those archives on another disk. A restore needs free space for the archive and a second copy while it is checked."),
  row("CROK_OWNER_EMAILS", "auth", "install.env", false, "selfhost", "No owner emails are known until setup records one."),
  row("CROK_PASSWORD_RESET", "auth", "install.env", false, "selfhost", "Password reset by email stays off."),
  row("CROK_TRASH_DAYS", "core", "install.env", false, "selfhost", "Deleted job files use the built-in restorable period."),
  row("CROK_REQUEST_TIMEOUT_MS", "core", "install.env", false, "selfhost", "Unset means an ordinary request is refused after 30 seconds. Workbook import, company export, file scans, and open streams have their own longer clocks."),
  row("CROK_SHUTDOWN_DEADLINE_MS", "core", "install.env", false, "selfhost", "Unset means SIGTERM waits about 10 seconds for in-flight work, then the process exits. The systemd stop timeout stays at 60 seconds."),
  row("CROK_IMPORT_WORKER", "core", "install.env", false, "selfhost", "Unset means a workbook commit runs in the web process. Set to 1 to queue it when the worker heartbeat is fresh."),
  row("CROK_DEPENDENCY_POLL", "core", "install.env", false, "selfhost", "Unset means dependency checks run in the background. Set to 0 to leave those checks off."),
  row("CROK_ALERTS_POLL", "core", "install.env", false, "selfhost", "Unset means saved alert rules are checked every five minutes (nothing is checked while every rule is off). Set to 0 to stop the timer."),
  row("CROK_RESPONSE_MAX_BYTES", "core", "install.env", false, "selfhost", "Unset means a JSON response larger than 8 MB is refused. Streamed and binary responses are not held to that cap."),
  row("NODE_ENV", "core", "systemd", false, "selfhost", "The systemd unit sets production. Without it, production-only mail and safety checks stay in development behavior."),

  // --- public.env ---
  row("BETTER_AUTH_URL", "auth", "public.env", true, "selfhost", "Sign-in has no public origin."),
  row("CROK_PUBLIC_URL", "auth", "public.env", true, "selfhost", "Mail, sign-in, and password-reset links have no public origin."),
  row("DEMO_TURNSTILE_SITE_KEY", "demo", "public.env", false, "selfhost", "The industry demo form does not show a Turnstile check."),
  row("DEMO_TURNSTILE_SECRET_KEY", "demo", "public.env", false, "selfhost", "The industry demo form does not check Turnstile answers."),

  // --- auth.env ---
  row("BETTER_AUTH_SECRET", "auth", "auth.env", true, "selfhost", "Sessions cannot be signed. Sealed SMTP passwords and Local AI messages also lose their fallback key."),
  row("CROK_SECRET_KEY", "auth", "auth.env", false, "selfhost", "SMTP passwords and Local AI messages are sealed with BETTER_AUTH_SECRET instead. Setting this later still opens older seals. The next mail save re-seals passwords. Opening a chat re-seals that chat's messages."),
  row("CROK_SECRET", "auth", "auth.env", false, "selfhost", "Estimating workbook file names are sealed with BETTER_AUTH_SECRET. File storage stays off when that secret is missing or shorter than 24 characters."),
  row("GROK_AUTH_CLIENT_ID", "auth", "auth.env", false, "selfhost", "Broker sign-in has no client id. Leave unset when CROK_AUTH_MODE is local."),
  row("GROK_AUTH_CLIENT_SECRET", "auth", "auth.env", false, "selfhost", "Broker sign-in has no client secret. Leave unset when CROK_AUTH_MODE is local."),
  row("PREVIEW_CLIENT_SECRET", "auth", "auth.env", false, "selfhost", "Shared live-preview OAuth client secret (src/lib/auth/preview.ts). Leave unset unless live previews sign in through the broker preview client; unset keeps broker preview sign-in off."),
  row("CROK_ADMIN_EMAIL", "auth", "install.env", false, "selfhost", "Comma-separated software-owner emails for the hidden sample-sites page, its share links, and the developer-test shortcut. Empty or unset means nobody, so those screens stay closed."),
  row("GROK_AUTH_ISSUER", "auth", "auth.env", false, "selfhost", "Broker sign-in uses the built-in issuer. Leave unset on a local install."),

  // --- database.env ---
  row("DATABASE_URL", "database", "database.env", true, "selfhost", "The app uses the embedded database. Shop data is not the install database."),
  row("CROK_DB_CA", "database", "database.env", false, "selfhost", "The database TLS check uses only the CA already named in DATABASE_URL."),
  row("CROK_DB_POOL_MAX", "database", "database.env", false, "selfhost", "The main database pool stays at 10 connections."),
  row("CROK_DB_AUTH_POOL_MAX", "database", "database.env", false, "selfhost", "The sign-in database pool stays at 10 connections."),
  row("CROK_DB_SEEKER_POOL_MAX", "database", "database.env", false, "selfhost", "The careers sign-in pool stays at 3 connections."),
  row("CROK_DB_LONG_POOL_MAX", "database", "database.env", false, "selfhost", "Reports and payroll stay on a pool of 2 connections."),
  row("CROK_DB_STATEMENT_TIMEOUT_MS", "database", "database.env", false, "selfhost", "Ordinary queries keep the 30 second statement timeout."),
  row("CROK_DB_LONG_STATEMENT_TIMEOUT_MS", "database", "database.env", false, "selfhost", "Reports and payroll keep the 120 second statement timeout."),
  row("CROK_WORKER_CONCURRENCY", "database", "database.env", false, "selfhost", "Background jobs stay at 2 at a time."),
  row("CROK_WORKER_POOL_MAX", "database", "database.env", false, "selfhost", "The background-job database pool stays at 4 connections."),

  // --- cron.env ---
  row("CRON_SECRET", "core", "cron.env", true, "selfhost", "Scheduled jobs (price cutover, telemetry prune, resume scan, seeker sweep) refuse to run."),

  // --- mail.env ---
  row("SYSTEM_MAIL_FROM", "mail", "mail.env", false, "selfhost", "System mail has no From address until Settings or this name is set."),
  row("SYSTEM_SMTP_HOST", "mail", "mail.env", false, "selfhost", "System mail has no SMTP server until Settings or this name is set."),
  row("SYSTEM_SMTP_PORT", "mail", "mail.env", false, "selfhost", "System mail uses the preset port (587)."),
  row("SYSTEM_SMTP_USER", "mail", "mail.env", false, "selfhost", "System mail sends without an SMTP username, unless Settings saved one."),
  row("SYSTEM_SMTP_PASS", "mail", "mail.env", false, "selfhost", "System mail has no SMTP password in the environment. A password saved in Settings still works."),
  row("SYSTEM_MAIL_TRANSPORT", "mail", "mail.env", false, "selfhost", "System mail does not fall back to log-only. On an install, log-only is ignored anyway."),
  row("CAREERS_MAIL_FROM", "mail", "mail.env", false, "selfhost", "Candidate mail has no From address. RECRUIT_MAIL_FROM is not set either, so careers mail stays off."),
  row("CAREERS_MAIL_TRANSPORT", "mail", "mail.env", false, "selfhost", "Careers and candidate mail stay off until SMTP is configured."),
  row("CAREERS_SMTP_HOST", "mail", "mail.env", false, "selfhost", "Careers mail uses the Brevo preset host when the other careers SMTP names are set."),
  row("CAREERS_SMTP_PORT", "mail", "mail.env", false, "selfhost", "Careers mail uses the preset port."),
  row("CAREERS_SMTP_USER", "mail", "mail.env", false, "selfhost", "Careers mail cannot sign in to SMTP."),
  row("CAREERS_SMTP_PASS", "mail", "mail.env", false, "selfhost", "Careers mail cannot sign in to SMTP."),
  row("RECRUIT_MAIL_FROM", "mail", "mail.env", false, "selfhost", "Candidate mail uses CAREERS_MAIL_FROM."),
  row("MAIL_LAB_INSECURE", "mail", "mail.env", false, "selfhost", "A private or self-signed mail host is refused. Leave unset for a public mail server."),
  row("MAIL_LAB_DEV_NAME", "mail", "mail.env", false, "selfhost", "Lab mail has no stand-in display name. Leave unset outside a lab."),
  row("MAIL_PUBLIC_URL", "mail", "mail.env", false, "selfhost", "Mail links use the public origin."),
  row("MAIL_HOSTED_BASE_DOMAIN", "mail", "mail.env", false, "selfhost", "Hosted mailboxes use crok.us.com."),
  row("MAIL_ENABLED", "mail", "mail.env", false, "selfhost", "Company inbox and mail settings stay switched off."),
  row("MAIL_CREDENTIAL_KEY", "mail", "mail-credential.env", false, "selfhost", "Mailbox secrets cannot be sealed. Company inbox stays off."),
  row("MAIL_JMAP_URL", "mail", "mail.env", false, "selfhost", "CROK-hosted mailbox choice stays hidden."),
  row("MAIL_ACCESS_CLIENT_ID", "mail", "mail.env", false, "selfhost", "Hosted mail cannot pass the Cloudflare Access check."),
  row("MAIL_ACCESS_CLIENT_SECRET", "mail", "mail.env", false, "selfhost", "Hosted mail cannot pass the Cloudflare Access check."),
  row("MAIL_ADMIN_USER", "mail", "mail.env", false, "selfhost", "New hosted mailboxes cannot be provisioned."),
  row("MAIL_ADMIN_SECRET", "mail", "mail.env", false, "selfhost", "New hosted mailboxes cannot be provisioned."),
  row("MAIL_CF_API_TOKEN", "mail", "mail.env", false, "selfhost", "Inbound mail routing rules are not created. Mail to a new address bounces until a rule exists."),
  row("MAIL_CF_ZONE_ID", "mail", "mail.env", false, "selfhost", "Inbound mail routing rules are not created. Mail to a new address bounces until a rule exists."),
  row("DEMO_MAIL_TRANSPORT", "mail", "mail.env", false, "selfhost", "A demo install logs the sign-in link instead of emailing it."),
  row("DEMO_MAIL_FROM", "mail", "mail.env", false, "selfhost", "Demo mail uses the built-in From address."),
  row("DEMO_SMTP_HOST", "mail", "mail.env", false, "selfhost", "Demo SMTP uses the Brevo preset host."),
  row("DEMO_SMTP_PORT", "mail", "mail.env", false, "selfhost", "Demo SMTP uses the preset port."),
  row("DEMO_SMTP_USER", "mail", "mail.env", false, "selfhost", "Demo email cannot sign in to SMTP."),
  row("DEMO_SMTP_PASS", "mail", "mail.env", false, "selfhost", "Demo email cannot sign in to SMTP."),

  // --- recruit.env ---
  row("RECRUIT_FILE_KEY", "careers", "recruit.env", false, "selfhost", "Stored resumes are sealed with BETTER_AUTH_SECRET. Rotating the session secret re-keys files unless this is set before the first resume."),
  row("CAREERS_HASH_SALT", "careers", "recruit.env", false, "selfhost", "Resume hashes fall back to RECRUIT_FILE_KEY, then BETTER_AUTH_SECRET. Changing it later changes hashes."),
  row("CAREERS_PUBLIC_URL", "careers", "recruit.env", false, "selfhost", "The public careers site uses https://careers.crok.us.com."),
  row("CAREERS_HOST", "careers", "recruit.env", false, "selfhost", "Only the built-in careers host names are treated as the careers site."),
  row("CAREERS_SEEKERS_ENABLED", "careers", "recruit.env", false, "selfhost", "Job seekers can create accounts. Set this to false to turn seeker sign-in off."),
  row("SEEKER_AUTH_SECRET", "careers", "recruit.env", false, "selfhost", "Job-seeker sign-in stays off."),
  row("CAREERS_TURNSTILE_SITE_KEY", "careers", "recruit.env", false, "selfhost", "The careers forms do not show a Turnstile check."),
  row("CAREERS_TURNSTILE_SECRET_KEY", "careers", "recruit.env", false, "selfhost", "The careers forms do not show a Turnstile check."),
  row("CAREERS_JOBS_PUBLIC", "careers", "recruit.env", false, "selfhost", "The public job list stays on. Set this to false to hide it."),
  row("JOB_FEED_CRON", "careers", "recruit.env", false, "selfhost", "The worker fetches public job boards at 08:15 UTC. Set off to leave that schedule to the systemd timer only. A value that is not five cron fields is ignored."),
  row("JOB_FEED_MAX_AGE_DAYS", "careers", "recruit.env", false, "selfhost", "Public listings stay up for 45 days after the posted date."),
  row("JOB_FEED_MIN_INTERVAL_HOURS", "careers", "recruit.env", false, "selfhost", "A second fetch inside 20 hours is skipped unless Fetch now is used."),
  row("JOB_FEED_RATE_MS", "careers", "recruit.env", false, "selfhost", "Each job-board host is called at most about once a second."),
  row("JOB_FEED_TIMEOUT_MS", "careers", "recruit.env", false, "selfhost", "Each board request, including the body, waits up to 90 seconds. Large boards need the longer wait."),
  row("JOB_FEED_MAX_BYTES", "careers", "recruit.env", false, "selfhost", "A board response larger than 32 MB is skipped as too_large. Full HTML job boards are several megabytes."),
  row("JOB_FEED_JSONLD_PAGES", "careers", "recruit.env", false, "selfhost", "A careers-page crawl reads at most 50 job pages per board. Kentucky and Tennessee URLs are read first."),
  row("JOB_FEED_CONTACT_URL", "careers", "recruit.env", false, "selfhost", "Outbound requests identify CROK with https://careers.crok.us.com/jobs."),
  row("USAJOBS_API_KEY", "careers", "recruit.env", false, "selfhost", "The USAJOBS board stays off. Request a free key from developer.usajobs.gov and put it only in recruit.env."),
  row("USAJOBS_USER_AGENT", "careers", "recruit.env", false, "selfhost", "USAJOBS stays off until this is an email address. USAJOBS requires the User-Agent header to be an email. It is not printed."),
  row("CAREERS_PRIVACY_EMAIL", "careers", "recruit.env", false, "selfhost", "The careers privacy notice has no contact address."),
  row("RECRUIT_TIME_ZONE", "careers", "recruit.env", false, "selfhost", "Candidate mail uses the built-in time zone."),
  row("CLAMD_SOCKET", "scan", "recruit.env", false, "selfhost", "No unix socket on this machine. Leave unset when the authenticated gateway is used. A socket is never a network address. Uploads are rejected until a scan is clean."),
  row("CLAMD_HOST", "scan", "recruit.env", false, "selfhost", "This name is not a scanner. Unset it. A network clamd port has no authentication, and uploads stay closed while it is set."),
  row("CLAMD_PORT", "scan", "recruit.env", false, "selfhost", "This name is not a scanner. Unset it. A network clamd port has no authentication, and uploads stay closed while it is set."),
  row("CLAMAV_URL", "scan", "host-carryover.env", false, "selfhost", "Uploads are not sent to the authenticated scanner. They are rejected until it answers. Plain http to a host that is not loopback fails crok doctor. That URL is not treated as no scanner."),
  row("CLAMAV_TOKEN", "scan", "host-carryover.env", false, "selfhost", "The gateway is called without a bearer. It returns 401 and the upload is rejected. Plain http is refused when this is set."),
  row("CLAMAV_CA_FILE", "scan", "host-carryover.env", false, "selfhost", "The scanner uses the process trust store. A private CA on the LAN gateway is not trusted, and the scan fails closed. The shop file is /etc/crok/clamav-ca.crt."),
  row("CLAMAV_FILE_TIMEOUT_MS", "scan", "host-carryover.env", false, "selfhost", "A file scan waits at least 5 minutes, about 5 seconds per megabyte, and at most 40 minutes. Unset, or a value outside 1000–2400000, keeps that size-based wait."),

  // --- integrations.env: files, books, crm, access, calls, windows, office, ai, ingest ---
  row("FILES_HOST_URL", "files", "integrations.env", false, "selfhost", "Job files and sealed drops use https://files.crok.us.com."),
  row("FILES_HOST_TOKEN", "files", "integrations.env", false, "selfhost", "Job files and sealed drops cannot call the files host. Staging uses a different token file than production."),
  row("CROK_ENVIRONMENT", "files", "integrations.env", false, "selfhost", "This install is production. Set staging only on the staging app so its volumes stay under knox/crok-staging."),
  row("CROK_DATASET_PREFIX", "files", "integrations.env", false, "selfhost", "File datasets use knox/crok on production and knox/crok-staging on staging. A prefix that does not match CROK_ENVIRONMENT fails crok doctor."),
  row("CROK_DWG2DXF", "files", "integrations.env", false, "selfhost", "DWG preview looks for dwg2dxf on PATH. Set this only when that program lives somewhere else. LibreDWG stays a separate process."),
  row("BOOKS_TOKEN", "integrations", "integrations.env", false, "selfhost", "Account books stay disconnected."),
  row("CRM_TOKEN", "integrations", "integrations.env", false, "selfhost", "The CRM client list stays disconnected."),
  row("CF_ACCESS_CLIENT_ID", "access", "integrations.env", false, "selfhost", "Calls to books, CRM, files, or local AI skip Cloudflare Access. GPU bid and receipt timers on node1 also skip it for a desk behind Access. Set both halves in integrations.env and in /etc/crok-ingest.env. Hosts that are not behind Access are unchanged."),
  row("CF_ACCESS_CLIENT_SECRET", "access", "integrations.env", false, "selfhost", "Calls to books, CRM, files, or local AI skip Cloudflare Access. GPU bid and receipt timers on node1 also skip it for a desk behind Access. Set both halves in integrations.env and in /etc/crok-ingest.env. Hosts that are not behind Access are unchanged."),
  row("CROK_REMOTE_GATE", "access", "ingress.env", false, "selfhost", "Remote desk requests are logged and allowed (report). Set enforce to refuse them, or off to skip the gate."),
  row("CROK_INGRESS_SECRET", "access", "ingress.env", false, "selfhost", "No request is classified as the office LAN listener. crok setup proxy --lan writes this into ingress.env."),
  row("CROK_LAN_ONLY", "access", "ingress.env", false, "selfhost", "Unset means the saved LAN-only switch applies. Set to off from the server console to force LAN-only off (recovery)."),
  row("CROK_OFFICE_CIDRS", "access", "ingress.env", false, "selfhost", "A tunnel request stays remote. Set a comma-separated IPv4 CIDR list to treat those client addresses as office."),
  row("CROK_ACCESS_TEAM_DOMAIN", "access", "ingress.env", false, "selfhost", "Remote Access JWTs cannot be checked. Report mode allows them and records would-refuse. Enforce mode refuses remote desk requests."),
  row("CROK_ACCESS_AUD", "access", "ingress.env", false, "selfhost", "Remote Access JWTs cannot be checked. Report mode allows them and records would-refuse. Enforce mode refuses remote desk requests."),
  row("CROK_REMOTE_GATE_KEEP_DAYS", "access", "ingress.env", false, "selfhost", "Unset means remote_gate_audit rows older than 90 days are removed by the hourly telemetry prune. Empty or 0 leaves those rows in place."),
  row("INGEST_TOKEN", "ingest", "integrations.env", false, "selfhost", "Device posts (sentinel, rack, GPU, UPS) are rejected until INGEST_TOKEN or UPS_INGEST_TOKEN is set."),
  row("UPS_INGEST_TOKEN", "ingest", "integrations.env", false, "selfhost", "Used only when INGEST_TOKEN is unset. Device posts are rejected when both are missing."),
  row("STORAGE_AGENT_TOKEN", "ingest", "integrations.env", false, "selfhost", "Pool and dataset usage reports are rejected."),
  row("VOLUME_AGENT_TOKEN", "ingest", "env.d/*.env", false, "selfhost", "Volume-agent jobs are rejected. Any env.d file works; production uses ingest.env. Put the name in only one file (a later file wins)."),
  row("MODALIX_RECEIPTS", "ingest", "integrations.env", false, "selfhost", "Receipts are read on the 4090 either way. The Modalix does not serve them."),
  row("CROK_LAN_URL", "ingest", "integrations.env", false, "selfhost", "Receipt ingest does not hand expenses to a LAN service. There is no built-in host."),
  row("CROK_HOSTED_TENANT", "ingest", "integrations.env", false, "selfhost", "This install is not a hosted tenant. Volume jobs stay on the company pool."),
  row("TURN_SECRET", "chat", "integrations.env", false, "selfhost", "Calls have no relay credential. Direct connections may still work."),
  row("TURN_URLS", "chat", "integrations.env", false, "selfhost", "Calls have no TURN relay. Direct connections may still work."),
  row("STUN_URLS", "chat", "integrations.env", false, "selfhost", "Calls use the built-in public STUN servers."),
  row("VITE_STUN_URLS", "chat", "integrations.env", false, "selfhost", "The browser uses /api/ice, then the built-in public STUN servers."),
  row("LIVEKIT_URL", "chat", "integrations.env", false, "selfhost", "Group video stays off."),
  row("LIVEKIT_API_KEY", "chat", "integrations.env", false, "selfhost", "Group video stays off."),
  row("LIVEKIT_API_SECRET", "chat", "integrations.env", false, "selfhost", "Group video stays off."),
  row("CROK_VAPID_PUBLIC_KEY", "chat", "integrations.env", false, "selfhost", "Phone ring for calls stays off. Calls still ring while CROK is open."),
  row("CROK_VAPID_PRIVATE_KEY", "chat", "integrations.env", false, "selfhost", "Phone ring for calls stays off. Calls still ring while CROK is open."),
  row("CROK_VAPID_SUBJECT", "chat", "integrations.env", false, "selfhost", "Phone ring uses mailto:crok@localhost as the push contact."),
  row("GUAC_URL", "windows", "integrations.env", false, "selfhost", "Windows desktops stay hidden."),
  row("GUAC_JSON_SECRET", "windows", "integrations.env", false, "selfhost", "Windows stays in CROK and says sign-in is not configured, instead of signing in automatically."),
  row("GUAC_TOKEN_TTL_SECONDS", "windows", "integrations.env", false, "selfhost", "Windows sign-in tokens last 60 seconds."),
  row("GUAC_CONNECTION_ID", "windows", "integrations.env", false, "selfhost", "Windows uses the built-in connection id."),
  row("GUAC_RDP_HOST", "windows", "integrations.env", false, "selfhost", "Windows remote desktop uses the connection's saved host."),
  row("GUAC_RDP_PORT", "windows", "integrations.env", false, "selfhost", "Windows remote desktop uses port 3389."),
  row("GUAC_RDP_USERNAME", "windows", "integrations.env", false, "selfhost", "Automatic Windows sign-in has no username. SSO uses this name, not Guacamole's stored connection."),
  row("GUAC_RDP_PASSWORD", "windows", "integrations.env", false, "selfhost", "Automatic Windows sign-in has no password. SSO uses this name, not Guacamole's stored connection."),
  row("GUAC_RDP_DOMAIN", "windows", "integrations.env", false, "selfhost", "Automatic Windows sign-in sends no domain."),
  row("GUAC_MANUAL_CLIENT_ID", "windows", "integrations.env", false, "selfhost", "The manual Guacamole client id uses the built-in value."),
  row("OFFICE_TICKET_SECRET", "office", "integrations.env", false, "selfhost", "Office documents cannot mint an open ticket."),
  row("VITE_ONLYOFFICE_URL", "office", "integrations.env", false, "selfhost", "Office documents have no document server URL baked into the client."),
  row("CROK_OFFICE_HOST", "office", "integrations.env", false, "selfhost", "The office session helper has no document server host."),
  row("CROK_OFFICE_PORT", "office", "integrations.env", false, "selfhost", "The office session helper has no document server port."),
  row("CROK_OFFICE_STORE", "office", "integrations.env", false, "selfhost", "The office session helper has no document store path."),
  row("CROK_OFFICE_SAMPLES", "office", "integrations.env", false, "selfhost", "Blank office templates stay in /opt/crok-office-samples."),
  row("CROK_OFFICE_DS_LOCAL", "office", "integrations.env", false, "selfhost", "The office session helper does not treat the document server as local."),
  row("CROK_OFFICE_ALLOWED_ORIGINS", "office", "/etc/crok-office.env on the office signer host", false, "selfhost", "The office signer allows browser calls only from https://crok.us.com and https://staging.crok.us.com. Extra exact origins, such as the LAN and overlay VPN entries, are not allowed."),
  row("CROK_CUBBY_MARKER", "office", "integrations.env", false, "selfhost", "The office session helper uses its built-in cubby marker."),
  row("HELPER_LLM_URL", "ai", "integrations.env", false, "selfhost", "Unset means the helper does not call an optional second box. Set the base URL only; the completions path is added by the app."),
  row("HELPER_LLM_MODEL", "ai", "integrations.env", false, "selfhost", "Unset means the helper prefers qwen3-vl:30b-a3b-instruct on the GPU gateway. An owner or admin can pick another enabled chat model."),
  row("HELPER_LLM_TOKEN", "ai", "integrations.env", false, "selfhost", "Unset means the optional second box is called without a bearer. The GPU gateway uses LOCAL_AI_GATEWAY_TOKEN."),
  row("HELPER_LLM_CA", "ai", "integrations.env", false, "selfhost", "Unset means the optional second box uses the system trust store. The GPU gateway trusts NODE_EXTRA_CA_CERTS."),
  row("OLLAMA_URL", "ai", "integrations.env", false, "selfhost", "Server AI and the helper have no GPU gateway address. LOCAL_AI_URL is the other name."),
  row("LOCAL_AI_URL", "ai", "integrations.env", false, "selfhost", "Server AI calls have no fallback Ollama address when OLLAMA_URL is unset."),
  row("ANYTHINGLLM_URL", "ai", "integrations.env", false, "selfhost", "Local AI stays off."),
  row("ANYTHINGLLM_API_KEY", "ai", "integrations.env", false, "selfhost", "Local AI stays off."),
  row("ANYTHINGLLM_PUBLIC_URL", "ai", "integrations.env", false, "selfhost", "Local AI links use the AnythingLLM API address."),
  row("CROK_AI_MAX_CONCURRENT", "ai", "integrations.env", false, "selfhost", "Server AI stays at one call at a time."),
  row("CROK_AI_QUEUE_MAX", "ai", "integrations.env", false, "selfhost", "The AI queue stays at 20 waiting calls."),
  row("CROK_AI_TIMEOUT_MS", "ai", "integrations.env", false, "selfhost", "Server AI calls wait up to 900 seconds when unset, covering the GPU lock and a cold model load."),
  row("CROK_AI_KEEP_ALIVE", "ai", "integrations.env", false, "selfhost", "Ollama keep-alive stays at 10 minutes."),
  row("LOCAL_AI_GATEWAY_TOKEN", "ai", "integrations.env", false, "selfhost", "Local AI and the helper cannot pass the GPU gateway. Set this install's bearer. It must match GATEWAY_TOKEN (caller default) or one name in LOCAL_AI_GATEWAY_TOKENS on the gateway."),
  row("LOCAL_AI_IMAGE_URL", "ai", "integrations.env", false, "selfhost", "Local AI cannot draw pictures. Set the image gateway on the GPU container."),
  row("LOCAL_AI_IMAGE_TOKEN", "ai", "integrations.env", false, "selfhost", "Local AI cannot authenticate to the image gateway. Set the same secret as IMAGE_GATEWAY_TOKEN on the GPU container."),
  row("XAI_API_KEY", "ai", "integrations.env", false, "selfhost", "Grok stays off. The key is read on the server and is never sent to the browser."),
  row("XAI_API_BASE", "ai", "integrations.env", false, "selfhost", "Grok calls https://api.x.ai/v1. Set this only to point at another https xAI base URL."),
  row("XAI_MODEL", "ai", "integrations.env", false, "selfhost", "Unset means the default Grok model is grok-4.7."),
  row("XAI_MODELS", "ai", "integrations.env", false, "selfhost", "Unset means the only Grok model a company may allow is XAI_MODEL, or grok-4.7 when that is also unset."),
  row("AI_OCR_BIN", "ai", "integrations.env", false, "selfhost", "Scanned PDFs are stored as needing OCR and are not embedded. Uploads, receipts, job files, and the GPU and Modalix workers keep working."),
  row("CROK_SOFFICE", "office", "integrations.env", false, "selfhost", "LibreOffice is used from the usual install paths. An .xlsb whose formulas did not come through cannot be converted when none of those paths exist."),
  row("CROK_ESTIMATING_PARSE_TIMEOUT_MS", "office", "integrations.env", false, "selfhost", "Estimating workbook parsing keeps the 120 second limit. A workbook that exceeds it is stopped and can be discarded."),
  row("CROK_ESTIMATING_PARSE_HEAP_MB", "office", "integrations.env", false, "selfhost", "Estimating workbook parsing keeps a 4096 MB heap cap. A workbook that exceeds it is stopped and can be discarded."),
  row("CROK_ESTIMATING_PARSE_TIMING", "office", "integrations.env", false, "selfhost", "Estimating parse progress is logged as sheet and cell counts. The extra summary line stays off."),

  // --- hosting / platform. ---
  row("CROK_DEMO_MODE", "hosting", "install.env", false, "selfhost", "This is not a demo install. Live side effects stay available."),
  row("VITE_CROK_DEMO_MODE", "hosting", "install.env", false, "selfhost", "The client does not show demo-only disabled states."),
  row("DEMO_ALLOWED_HOSTS", "hosting", "install.env", false, "selfhost", "A demo install may call only loopback."),
  row("CROK_PROD_DB_HOSTS", "hosting", "database.env", false, "selfhost", "Demo-mode refuses the built-in production database hosts."),
  row("VITE_AUTH_ENABLED", "hosting", "platform", false, "selfhost", "Leave unset on a self-hosted install. Set to false only to force preview sign-in off."),
  row("GROK_PROJECT_ID", "hosting", "platform", false, "selfhost", "Leave unset on a self-hosted install. It marks a hosted publish."),
  row("GROK_GATE_ORIGIN", "hosting", "platform", false, "selfhost", "Leave unset on a self-hosted install."),
  row("GROK_CONNECTORS_URL", "hosting", "platform", false, "selfhost", "Viewer connector data stays off."),
  row("GROK_CONNECTOR_ACCESS_TOKEN", "hosting", "platform", false, "selfhost", "Viewer connector data stays off."),

  // --- crok setup / crok update. Not read by the app process. ---
  row("CROK_ACME_EMAIL", "update", "tooling", false, "selfhost", "crok setup proxy --tls acme has no default contact. Unused while Cloudflare terminates TLS."),
  row("CROK_PG_VERSION", "update", "tooling", false, "selfhost", "crok setup db uses PostgreSQL 17."),
  row("CROK_PG_SOURCE", "update", "tooling", false, "selfhost", "crok setup db uses the PGDG apt repo. Set distro to skip it."),
  row("CROK_RELEASE_BASE", "update", "tooling", false, "selfhost", "crok update without a package path has no download base."),
  row("CROK_PUBKEY", "update", "tooling", false, "selfhost", "A URL update cannot check a minisign key. The SSH deploy gate does not use this."),
  row("CROK_DEB_SHA256", "update", "tooling", false, "selfhost", "One --deb install is not pinned to a checksum."),
  row("CROK_UPDATE_HEALTH_TIMEOUT", "update", "tooling", false, "selfhost", "crok update waits 90 seconds for /login."),
  row("CROK_DEPLOY_ENV", "update", "install.env", false, "selfhost", "Deploys names this server from its hostname. Set production on the app container and staging on the staging container."),
  row("CROK_DEPLOY_APPROVAL_REQUIRED", "update", "install.env", false, "selfhost", "crok update installs without an owner deploy approval. Set on on production only after the approval tables exist and the owner has tried an approval: then a package whose commit has no staging approval, healthy staging check, and unused production approval is refused. See docs/deploy-approvals.md."),
  row("CROK_ALLOW_TEST_SHOPS", "hosting", "install.env", false, "selfhost", "Test shops stay off. Set to 1 only on a host that is not production when CROK_ENVIRONMENT and CROK_DEPLOY_ENV are unset. Production still refuses."),
  row("CROK_ALLOW_SAMPLE_SEED", "hosting", "install.env", false, "selfhost", "Sample shops stay off. Set to 1 only on a development database. Production and staging still refuse."),
  row("CROK_GITHUB_TOKEN", "update", "integrations.env", false, "selfhost", "Diagnostics > Deploys hides commits waiting on main. A read-only token shows them."),
  row("CROK_COMMIT_BASE", "update", "integrations.env", false, "selfhost", "Commit links on Diagnostics > Deploys use https://192.0.2.27/crok/CROK/commit/. Set https://git.example.com/crok/CROK/commit/ or the GitHub mirror commit URL to use that host instead."),
  row("CROK_PVE_HOSTS", "metrics", "pve-metrics.env", false, "selfhost", "Pipeline host charts say Proxmox metrics are not configured."),
  row("CROK_PVE_TOKEN_ID", "metrics", "pve-metrics.env", false, "selfhost", "Pipeline cannot sign in to Proxmox, so host charts stay empty."),
  row("CROK_PVE_TOKEN_SECRET", "metrics", "pve-metrics.env", false, "selfhost", "Pipeline cannot sign in to Proxmox, so host charts stay empty."),
  row("CROK_PVE_TLS_FINGERPRINTS", "metrics", "pve-metrics.env", false, "selfhost", "Pipeline refuses Proxmox hosts that do not have a pinned certificate."),
  row("CROK_GUEST_MEMBER_PUBLIC_KEY", "metrics", "guest-membership.env", false, "selfhost", "CROK membership is not configured: Diagnostics Cluster and Pipeline list no Proxmox guests for anyone but the software owner, who sees every guest with a warning."),
  row("CROK_GUEST_MEMBER_SIGNING_KEY_FILE", "metrics", "guest-membership.env", false, "selfhost", "The software owner cannot sign guests as CROK members. Verification still works with the public key."),
  row("CROK_PVE_MEMBER_TOKEN_ID", "metrics", "guest-membership.env", false, "selfhost", "Sign and revoke cannot write guest notes in Proxmox. Listing still works."),
  row("CROK_PVE_MEMBER_TOKEN_SECRET", "metrics", "guest-membership.env", false, "selfhost", "Same as the notes token id. Never log this value."),
  row("CROK_PIPELINE_PEER_TOKEN", "metrics", "pipeline-peer.env", false, "selfhost", "Pipeline staging stages stay unlinked until this bearer is set on both servers."),
  row("CROK_DEPLOY_EVENT_TOKEN", "metrics", "deploy-events.env", false, "selfhost", "POST /api/deploy-events stays off (404), so the deb build and staging check events cannot be recorded. Those two bars then draw as a mark or a derived gap. Never log this value."),
  row("CROK_PIPELINE_PEER_URL", "metrics", "pipeline-peer.env", false, "selfhost", "Pipeline cannot read the staging server, so staging stages stay unlinked."),
  row("CROK_PIPELINE_PEER_TLS_FINGERPRINT", "metrics", "pipeline-peer.env", false, "selfhost", "Pipeline uses the system trust store for the staging link. Set this when staging uses a self-signed certificate."),
  row("CROK_MAP_PMTILES_PATH", "map", "company-map.env", false, "selfhost", "Company map shows the bundled world outline only. Set an absolute path to a Protomaps .pmtiles file on the app host for streets."),
  row("CROK_MAP_PMTILES_ACCEL", "map", "company-map.env", false, "selfhost", "CROK reads basemap bytes itself. Set an nginx internal location so nginx sends them after CROK checks sign-in."),
  row("CROK_MAP_PMTILES_URL", "map", "company-map.env", false, "selfhost", "No LAN tile host is used. Set a LAN-only .pmtiles address that CROK fetches on the server side."),
  row("CROK_MAP_GLYPHS_DIR", "map", "company-map.env", false, "selfhost", "Company map tiles show no street or place names. Set a folder of self-hosted font glyphs to turn them on."),
  row("CROK_MAP_MAX_ZOOM", "map", "company-map.env", false, "selfhost", "Unset means the company map stops at zoom 15 with a .pmtiles basemap."),
  row("CROK_GEOCODER_URL", "map", "company-map.env", false, "selfhost", "Company map does not look up addresses. People place pins by hand. Set a self-hosted Nominatim or Photon address."),
  row("CROK_GEOCODER_KIND", "map", "company-map.env", false, "selfhost", "Unset means the company map tries the Nominatim path, then the Photon path."),
  row("CROK_GEOCODER_ALLOW_PUBLIC", "map", "company-map.env", false, "selfhost", "Unset means a public geocoder address is refused, so company addresses never leave the install."),
  row("TRACCAR_URL", "map", "company-map.env", false, "selfhost", "The software owner sees no Live Devices layer data on the company map. Set the tracking server base URL on the LAN, read on the server only."),
  row("TRACCAR_TOKEN", "map", "company-map.env", false, "selfhost", "The software owner sees no Live Devices layer data on the company map. Set a tracking server API bearer token. Server-only secret; never log this value."),
  row("CROK_FORGEJO_WEBHOOK_SECRET", "metrics", "forgejo-webhook.env", false, "selfhost", "Live pipeline does not accept Forgejo webhooks, so push, pull request, and check events stay unreported."),
  row("CROK_FORGEJO_READ_TOKEN", "metrics", "forgejo-webhook.env", false, "selfhost", "Pipeline PR opened, CI, Merge and lead time say Forgejo timings are not configured. Live pipeline shows the Forgejo Actions run result only. Each of the eight checks stays on the run result until a read-only token is set."),
  row("CROK_FORGEJO_RUNNER_TOKEN", "metrics", "forgejo-webhook.env", false, "selfhost", "Runners tab reads the runner list with CROK_FORGEJO_READ_TOKEN from the repository path, which Forgejo refuses unless that token's user owns the repository, so the tiles show Unknown. Set a read:organization token (secret, never logged) to read the organization's runner list instead."),
  row("CROK_FORGEJO_STATUS_TOKEN", "metrics", "owner-gates.env", false, "selfhost", "Approvals records a merge approval but does not post the crok/owner-approval status to Forgejo, so branch protection that requires that status keeps the pull request blocked. Use a token for a user that may write commit statuses and is not on the merge whitelist. Never log this value."),
  row("CROK_FORGEJO_TLS_FINGERPRINT", "metrics", "forgejo-webhook.env", false, "selfhost", "Live pipeline reads Forgejo with the system trust store. Set this SHA-256 pin when the Forgejo certificate is self-signed."),
  row("CROK_RUNNER_POLL_SECONDS", "metrics", "forgejo-webhook.env", false, "selfhost", "Unset means a visible Live or Runners page asks for a runner refresh every 15 seconds. Whole seconds, at least 15 and at most 3600. A hidden tab asks for nothing. Not a secret."),
  row("CROK_PIPELINE_RUNNER_MAP", "metrics", "forgejo-webhook.env", false, "selfhost", "Runners panel names the six Forgejo runners and where they live (crok-ci-fj the deploy container node2 through crok-ci-6-fj CI container 6 node1). Set name=where pairs separated by semicolons to change it. Not a secret."),
  row("CROK_RUNNER_STATUS_SECRET", "metrics", "runner-status.env", false, "selfhost", "The runner status endpoint stays off (404), so Runners tiles stay Unknown until a runner read from Forgejo succeeds."),
  row("CROK_FORGEJO_REPO", "metrics", "forgejo-webhook.env", false, "selfhost", "Live pipeline reads checks from crok/CROK. Set owner/name to read another repository on the same Forgejo host."),
  row("CROK_BUILD_ACTOR", "update", "tooling", false, "internal", "The package build leaves the deploy actor blank. The .deb records whoever started the GitHub run when this is set."),
  row("CROK_PR_HEAD_REF", "update", "tooling", false, "internal", "CI only. The coder pull request check (scripts/coder-pr-check.mjs) treats the run as not a pull request and passes."),
  row("CROK_PR_BODY", "update", "tooling", false, "internal", "CI only. A coder pull request with no body fails the risk and rollback check."),
  row("CROK_BUILD_SOURCE", "update", "tooling", false, "internal", "The package build does not mark the package as a GitHub build."),
  row("CROK_BUILD_REF", "update", "tooling", false, "internal", "The package build does not store a workflow link."),
  row("RUNNER_TOOL_CACHE", "update", "tooling", false, "internal", "The security scan keeps its tools under .cache/crok-security when the runner does not set this."),
  row("SECURITY_EVENT", "update", "tooling", false, "internal", "The security scan checks the latest commit when the workflow does not set this."),
  row("SECURITY_BASE", "update", "tooling", false, "internal", "The security scan has no pull-request base when the workflow does not set this."),
  row("SECURITY_BEFORE", "update", "tooling", false, "internal", "The security scan has no previous push tip when the workflow does not set this."),
  row("CROK_SKIP_UPGRADE_BACKUP", "update", "tooling", false, "selfhost", "Leave unset in the file. crok update sets it for the apt step after it has already backed up."),
  row("CROK_ENV_FILE", "update", "tooling", false, "selfhost", "The env loader reads /etc/crok/crok.env."),
  row("CROK_ENV_DIR", "update", "tooling", false, "selfhost", "The env loader reads /etc/crok/env.d."),
  row("PGSSLMODE", "update", "tooling", false, "selfhost", "Backup uses the SSL mode in DATABASE_URL."),
  row("PGSSLROOTCERT", "update", "tooling", false, "selfhost", "Backup uses the CA in DATABASE_URL or CROK_DB_CA."),
  row("PGCONNECT_TIMEOUT", "update", "tooling", false, "selfhost", "Backup uses the client default connect timeout."),
  row("PG_PORT", "update", "tooling", false, "selfhost", "Local Postgres setup uses the default port."),
  row("PGPORT", "update", "tooling", false, "selfhost", "The books helper uses port 5432."),
  row("PG_CLUSTER", "update", "tooling", false, "selfhost", "crok db tune uses the default cluster name."),
  row("PG_VERSION", "update", "tooling", false, "selfhost", "crok db tune uses the installed PostgreSQL version."),

  // --- senders (not the app process; missing here is normal) ---
  row("CROK_DESK_URL", "ingest", "sender", false, "sender", "Senders use https://crok.us.com. Set this on the sender, not on the app."),
  row("CROK_EXTRA_DESK_URL", "ingest", "sender", false, "sender", "GPU bid and receipt timers poll only CROK_DESK_URL. A second desk's queue stays queued."),
  row("CROK_EXTRA_INGEST_TOKEN", "ingest", "sender", false, "sender", "GPU timers cannot sign in to CROK_EXTRA_DESK_URL. Set both, on the sender, not on the app."),
  row("CROK_GPU_LOCK", "ingest", "sender", false, "sender", "GPU workers and the image service use /run/lock/crok-gpu.lock. Set this only when that file lives somewhere else."),
  row("CROK_URL", "ingest", "sender", false, "sender", "UPS and sentinel senders use https://crok.us.com. Set this on the sender."),
  row("CROK_CODER_REPO", "coder", "sender", false, "sender", "The coder runner uses /home/opencode/work/CROK. Set this on the coder container, not on the app."),
  row("CROK_CODER_JOBS", "coder", "sender", false, "sender", "Job worktrees live in /home/opencode/work/crok-jobs, next to the checkout. Set this on the coder container to use another directory outside that checkout."),
  row("CROK_CODER_MODEL", "coder", "sender", false, "sender", "Optional idle label on the coder container. A coder job uses the Developer tab tier, not this value."),
  row("CROK_CODER_TOKEN_FILE", "coder", "sender", false, "sender", "The coder runner reads /etc/crok/coder-runner.token. Set this on the coder container, not on the app."),
  row("CROK_CODER_FORGE", "coder", "sender", false, "sender", "Unset means the coder runner opens pull requests on GitHub with gh. forgejo pushes the job branch to the Forgejo remote and opens the pull request there."),
  row("CROK_FORGEJO_URL", "coder", "sender", false, "sender", "Unset means https://192.0.2.27. https://git.example.com is the same Forgejo host. The value is the origin only, with no credential in it. Live pipeline reads Forgejo checks from the same origin."),
  row("CROK_FORGEJO_REMOTE", "coder", "sender", false, "sender", "Unset means the git remote name forgejo. The coder runner pushes the job branch there when CROK_CODER_FORGE is forgejo."),
  row("CROK_FORGEJO_TOKEN_FILE", "coder", "sender", false, "sender", "Unset means /etc/crok/coder-forgejo.token when Forgejo mode is on. The file is one line. The runner does not print it."),
  row("CROK_FORGEJO_CA_FILE", "coder", "sender", false, "sender", "Unset means Forgejo TLS uses the system trust store. Set this to the Forgejo CA file when the certificate is self-signed. TLS verification stays on. The journal names this variable and does not print the path."),
  row("OLLAMA_API_BASE", "coder", "sender", false, "sender", "Aider jobs need the gateway Ollama root in gateway.env on the coder container. OpenCode jobs still run when this is unset."),
  row("CROK_CODER_CA_BUNDLE", "coder", "sender", false, "sender", "Aider trusts /etc/ssl/certs/ca-certificates.crt. Set this on the coder container when that bundle lives somewhere else. The file must include the public roots and the GPU gateway CA. TLS verification stays on."),
  row("CROK_CODER_JOB_TIMEOUT_MIN", "coder", "sender", false, "sender", "Unset means one engine run may take 45 minutes on Fast, 150 on Heavy, and 240 on Big. A value replaces that limit for every tier and is clamped between 10 and 480 minutes."),
  row("OLLAMA_BASE_URL", "coder", "sender", false, "sender", "OpenCode jobs and the coder soak need the gateway https base ending in /v1, in gateway.env on the coder container."),
  row("CROK_CODER_REVIEW_MODEL", "coder", "sender", false, "sender", "Second review is off: coder pull requests get no crok/second-review status or review comment. Set a model on the GPU gateway that is different from the coder model. Not a secret."),
  row("CROK_CODER_REVIEW_BLOCKING", "coder", "sender", false, "sender", "Second review is advisory: crok/second-review is always success, with the verdict in its description. Set 1 to make concerns and fail a failing status. Not a secret."),
  row("CROK_CODER_REVIEW_URL", "coder", "sender", false, "sender", "Second review uses OLLAMA_BASE_URL. Set another /v1 base on the local network to send reviews elsewhere. A public address is refused. Not a secret."),
  row("OLLAMA_GATEWAY_TOKEN", "coder", "sender", false, "sender", "The coder runner and the coder soak send this gateway bearer from gateway.env on the coder container. Without it no model is loaded."),
  row("CROK_SOAK_DIR", "coder", "sender", false, "sender", "The coder soak keeps results.jsonl, summary.txt, and failed-run logs in crok-soak beside the checkout on the coder container."),
  row("CROK_SOAK_TIERS", "coder", "sender", false, "sender", "The coder soak alternates Fast and Heavy. A comma list of fast, heavy, and big replaces that."),
  row("CROK_SOAK_ENGINES", "coder", "sender", false, "sender", "The coder soak rotates Aider and OpenCode. A comma list of aider and opencode replaces that."),
  row("CROK_SOAK_JOB_TIMEOUT_MIN", "coder", "sender", false, "sender", "A soak run may take 45 minutes on Fast, 150 on Heavy, and 240 on Big. A value of at least 5 replaces that, up to 480."),
  row("CROK_SOAK_PUSH", "coder", "sender", false, "sender", "The coder soak does not push. 1 makes a passing run push soak/<id> and delete it again, to test the push path. It never opens a pull request."),
  row("CROK_CODER_WARM_TIMEOUT_SEC", "coder", "sender", false, "sender", "Unset means the runner waits 600 seconds for the job model to load before OpenCode or Aider starts. The wait is clamped between 30 and 1800 seconds."),
  row("CROK_RACK_HOSTS", "ingest", "sender", false, "sender", "The rack ping sender uses its built-in host list."),
  row("CROK_NODE", "ingest", "sender", false, "sender", "The storage sender has no node name."),
  row("CROK_RECEIPT_VENV", "ingest", "sender", false, "sender", "The Modalix receipt installer picks a default virtualenv."),
  row("CROK_RECEIPT_IDLE_SEC", "ingest", "sender", false, "sender", "The Modalix receipt worker waits 10 seconds when the queue is empty."),
  row("UPS_NAME", "ingest", "sender", false, "sender", "The UPS probe uses its built-in device name."),
  row("UPS_TEXT", "ingest", "sender", false, "sender", "The UPS probe passes the live reading into its parser. Not an app setting."),
  row("GPU_LINE", "ingest", "sender", false, "sender", "The GPU sender passes one sample into its parser. Not an app setting."),
  row("GPU_GATEWAY_TOKEN", "ai", "sender", false, "sender", "The app does not read this. Workers send it as their gateway bearer. It must match GATEWAY_TOKEN or one name in LOCAL_AI_GATEWAY_TOKENS."),
  row("GPU_GATEWAY_URL", "ai", "sender", false, "sender", "4090 workers call Ollama directly instead of the GPU gateway."),
  row("GPU_BID_MODEL", "ai", "sender", false, "sender", "The bid worker uses qwen2.5:14b."),
  row("GPU_BID_PROMPT_CHARS", "ai", "sender", false, "sender", "The bid worker keeps the built-in prompt length."),
  row("GPU_RECEIPT_MODEL", "ai", "sender", false, "sender", "The receipt worker uses qwen2.5vl:32b."),
  row("EDGEKIT_VLM_URL", "ai", "sender", false, "sender", "Receipts are not read with this. The helper uses it as the optional box address only when HELPER_LLM_URL is unset."),
  row("SENTINEL_SOCK", "ingest", "sender", false, "sender", "The sentinel sender uses /run/edgekitai-sentinel/api.sock."),
  row("NODE2_IP", "ingest", "sender", false, "sender", "The LAN ingest helper uses the built-in node2 address."),
  row("SHOP_FILES", "files", "sender", false, "sender", "The files host uses /shop-files."),
  row("SHOP_DATASET", "files", "sender", false, "sender", "The files host treats this dataset as the root mount. Default knox/crok/jobs-files."),
  row("SHOP_VOLUME_MOUNTS", "files", "sender", false, "sender", "Other module datasets on the files host, dataset=path and comma-separated. An unknown dataset is refused."),
  row("SHOP_TOKEN", "files", "sender", false, "sender", "The files host reads /shop-files/token."),
  row("SHOP_CALLERS", "files", "sender", false, "sender", "The files host uses one token and the existing prod datasets. Set this to a callers file to give staging its own token and the knox/crok-staging prefix. A missing file fails closed."),
  row("SWEEP", "files", "sender", false, "sender", "The files host does not run a one-shot sweep."),
  row("CROK_TENANT", "ingest", "sender", false, "sender", "The volume agent does not limit itself to one tenant slug."),
  row("CROK_TENANT_QUOTA_MAX", "ingest", "sender", false, "sender", "The volume agent does not cap company quota."),
  row("CROK_REPLICA_SSH", "ingest", "sender", false, "sender", "The volume agent cannot replicate or move across nodes."),
  row("CROK_REPL_CLEANUP", "ingest", "sender", false, "sender", "The volume agent keeps replica cleanup on."),

  // --- dev / build ---
  row("CROK_E2E", "dev", "dev", false, "dev", "The e2e touch route stays closed."),
  row("CROK_LABOR_FIXTURE", "dev", "dev", false, "dev", "An empty dev shop is not filled with sample labor rows."),
  row("BROWSER_ALLOW_EXTERNAL_HOST", "dev", "dev", false, "dev", "Browser checks stay on loopback."),
  row("BROWSER_SMOKE_BASELINE", "dev", "dev", false, "dev", "The smoke check has no baseline file."),
  row("BROWSER_SMOKE_TIMEOUT_MS", "dev", "dev", false, "dev", "The smoke check uses its built-in timeout."),
  row("CROK_TEST_CONCURRENCY", "dev", "dev", false, "dev", "App tests use the CPU count Node can see, capped at 8."),
  row("CHROME_PATH", "dev", "dev", false, "dev", "End-to-end tests use the bundled browser."),
  row("E2E_BASE_URL", "dev", "dev", false, "dev", "End-to-end tests use the local preview."),
  row("E2E_SCREENSHOT_DIR", "dev", "dev", false, "dev", "End-to-end screenshots use the built-in folder."),
  row("NITRO_PRESET", "dev", "dev", false, "dev", "The production build uses the node-server preset."),
  row("PREVIEW_READY_TIMEOUT_MS", "dev", "dev", false, "dev", "Preview startup uses its built-in timeout."),
  row("PREVIEW_THUMBNAIL_TIMEOUT_MS", "dev", "dev", false, "dev", "Thumbnail preview uses its built-in timeout."),
  row("PREVIEW_GATE_ORIGIN", "dev", "dev", false, "dev", "Preview uses the built-in gate origin."),
  row("PREVIEW_PORT", "dev", "dev", false, "dev", "Preview uses its built-in port."),
  row("PREVIEW_URL", "dev", "dev", false, "dev", "Preview uses the local server."),
  row("VITE_PUBLIC_HOSTNAME", "dev", "dev", false, "dev", "The share-card build uses the request host."),
  row("VITE_OG_SERVICE_URL", "dev", "dev", false, "dev", "Share cards use the built-in service."),
  row("VITE_PROJECT_ID", "dev", "dev", false, "dev", "The build has no hosted project id."),
  row("GROK_EXTENSIONS_SCRIPT_SRC", "dev", "dev", false, "dev", "Platform branding uses its built-in script."),
  row("GROK_OG_IDENTITY_ID", "dev", "dev", false, "dev", "Share-card identity uses the built-in virtual module."),
  row("X_CREATOR", "dev", "dev", false, "dev", "Share cards use the built-in creator name."),
  row("X_CREATOR_ID", "dev", "dev", false, "dev", "Share cards use the built-in creator id."),

  // --- packaging internals ---
  row("CROK_SITE", "update", "internal", false, "internal", "The release feed script requires this when it runs. A running install does not."),
  row("CROK_SITE_URL", "update", "internal", false, "internal", "Bootstrap uses the built-in release site."),
  row("CROK_DEB_URL", "update", "internal", false, "internal", "Bootstrap uses the built-in package URL."),
  row("CROK_APT_FINGERPRINT", "update", "internal", false, "internal", "Bootstrap uses the packaged signing fingerprint."),
  row("CROK_APT_SUITE", "update", "internal", false, "internal", "Bootstrap uses the built-in apt suite."),
  row("CROK_BACKUP_LIB", "update", "internal", false, "internal", "Backup uses the installed helper path."),
  row("CROK_BACKUP_URL_FILE", "update", "internal", false, "internal", "Restore arm reads the installed backup login file."),
  row("CROK_RESTORE_URL_FILE", "update", "internal", false, "internal", "Restore arm writes the installed restore login path."),
  row("CREDENTIALS_DIRECTORY", "update", "internal", false, "internal", "Restore arm reads the password from stdin when systemd did not pass a credential."),
  row("CROK_CACHE_DIR", "update", "internal", false, "internal", "The package build uses its default cache."),
  row("CROK_ENV_LOADED", "update", "internal", false, "internal", "Module scripts source the env loader themselves."),
  row("CROK_MODULE_DRY_RUN", "update", "internal", false, "internal", "Module enable actually installs. Tests set this."),
  row("CROK_MODULE_MANIFEST", "update", "internal", false, "internal", "Module scripts use the installed manifest."),
  row("CROK_MODULE_SOURCE_ONLY", "update", "internal", false, "internal", "Module scripts install units. Tests set this."),
  row("CROK_ROOT", "update", "internal", false, "internal", "Module scripts use the installed tree."),
  row("CROK_NODE_VERSION", "update", "internal", false, "internal", "The package build uses the pinned Node version."),
  row("CROK_VERSION", "update", "internal", false, "internal", "The package build reads the version file."),
  row("CROK_GPG_KEY_ID", "update", "internal", false, "internal", "Package signing uses the default key."),
  row("CROK_SIGNING_KEY", "update", "internal", false, "internal", "Package signing uses the default key file."),
  row("CROK_SIGNING_PUB", "update", "internal", false, "internal", "Package signing uses the default public key."),
];

/** @type {Record<string, string>} */
export const GROUP_LABELS = {
  core: "Core",
  auth: "Sign-in",
  database: "Database",
  mail: "Mail",
  careers: "Careers",
  files: "Files",
  integrations: "Books and CRM",
  office: "Office documents",
  access: "Cloudflare Access",
  chat: "Calls",
  windows: "Windows desktops",
  scan: "Resume scan",
  ai: "Local AI",
  ingest: "Device ingest",
  hosting: "Hosted and demo",
  update: "Install and update",
  dev: "Development",
  map: "Company map",
};

/** @param {string} group */
export function groupLabel(group) {
  return GROUP_LABELS[group] || group;
}

/**
 * Empty, whitespace, and the installer placeholder CHANGE_ME count as unset.
 * @param {string | undefined} value
 */
export function isConfigured(value) {
  const v = String(value ?? "").trim();
  return v.length > 0 && !/^change_me$/i.test(v);
}

/**
 * Empty CROK_BACKUP_KEEP_DAYS is a real setting: it disables the age limit.
 * Empty CROK_BACKUP_KEEP_DEPLOYS is a real setting: it leaves pre-update group retention off.
 * Empty CROK_BACKUP_KEEP_PRE_DAYS is a real setting: it disables the pre-deploy age limit.
 * A missing name is not that setting. Unset days still means 14. Unset deploys stays off. Unset pre-deploy days still means 7.
 * @param {string} name
 * @param {Record<string, string | undefined>} env
 */
function retentionIsSet(name, env) {
  if (
    (name === "CROK_BACKUP_KEEP_DAYS" || name === "CROK_BACKUP_KEEP_DEPLOYS" || name === "CROK_BACKUP_KEEP_PRE_DAYS") &&
    Object.prototype.hasOwnProperty.call(env, name)
  ) {
    if (String(env[name] ?? "").trim() === "") return true;
  }
  return isConfigured(env[name]);
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {ConfigSurface | "all"} [surface]
 */
export function evaluateConfig(env, surface = "selfhost") {
  const rows = [];
  for (const v of CONFIG_VARS) {
    if (surface !== "all" && v.surface !== surface) continue;
    rows.push({
      name: v.name,
      group: v.group,
      file: v.file,
      required: v.required,
      set: retentionIsSet(v.name, env),
      degraded: v.degraded,
      legacy: false,
    });
    if (surface !== "selfhost" && surface !== "all") continue;
    for (const old of LEGACY_ENV) {
      if (old.rename !== v.name || !isConfigured(env[old.name])) continue;
      rows.push({
        name: old.name,
        group: v.group,
        file: v.file,
        required: false,
        set: true,
        legacy: true,
        degraded: legacyRenameNote(old.rename),
      });
    }
  }
  return rows;
}

/** @param {Record<string, string | undefined>} env */
export function missingRequired(env) {
  return evaluateConfig(env, "selfhost").filter((v) => v.required && !v.set).map((v) => v.name);
}

/**
 * Plain http to a non-loopback scanner is a failure, not "scanner off".
 * Returns "" when the URL is unset, https, or loopback http. Does not return the URL.
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function clamavPreflight(env) {
  const raw = String(env.CLAMAV_URL ?? "").trim();
  if (!raw) return "";
  let hostname = "";
  let protocol = "";
  try {
    const u = new URL(raw);
    protocol = u.protocol;
    hostname = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  } catch {
    return "";
  }
  if (protocol !== "http:") return "";
  const loopback = hostname === "localhost" || hostname === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);
  if (loopback) return "";
  return "CLAMAV_URL is plain http to a host that is not loopback. The scanner is not off. Use https. Plain http is allowed only for loopback, and files stay closed until a scan is clean.";
}

/**
 * One warning line, names only. No-op unless this is an install or production.
 * Does not throw. Optional features are not listed.
 * @param {Record<string, string | undefined>} env
 * @param {(line: string) => void} [log]
 */
export function warnMissingRequired(env, log = console.warn) {
  const install = String(env.CROK_INSTALL ?? "").trim() === "1";
  const prod = String(env.NODE_ENV ?? "").trim() === "production";
  if (!install && !prod) return;
  const missing = missingRequired(env);
  if (missing.length) log(`[crok] missing required configuration: ${missing.join(", ")}`);
  const scan = clamavPreflight(env);
  if (scan) log(`[crok] ${scan}`);
}

/**
 * Old names still read for one release. Not registry rows: doctor and Diagnostics
 * list the CROK_* names. A set old name is flagged, not offered as a setting.
 * Remove after the next release.
 * @type {{ name: string, rename: string, group: string, file: string }[]}
 */
export const LEGACY_ENV = [
  { name: "BOSS_LAN_URL", rename: "CROK_LAN_URL", group: "ingest", file: "integrations.env" },
  { name: "BOSS_OFFICE_HOST", rename: "CROK_OFFICE_HOST", group: "office", file: "integrations.env" },
  { name: "BOSS_OFFICE_PORT", rename: "CROK_OFFICE_PORT", group: "office", file: "integrations.env" },
  { name: "BOSS_OFFICE_STORE", rename: "CROK_OFFICE_STORE", group: "office", file: "integrations.env" },
  { name: "BOSS_OFFICE_DS_LOCAL", rename: "CROK_OFFICE_DS_LOCAL", group: "office", file: "integrations.env" },
];

/** @type {Set<string>} */
const legacyWarned = new Set();

/** Test hook. */
export function resetLegacyEnvWarnings() {
  legacyWarned.clear();
}

/**
 * @param {string} rename
 */
export function legacyRenameNote(rename) {
  return `legacy name, rename to ${rename}`;
}

/**
 * Read the current name. If it is unset, use the old name and warn once.
 * The warning does not include the value.
 * @param {Record<string, string | undefined>} env
 * @param {string} name
 * @param {(line: string) => void} [log]
 */
export function readEnvAlias(env, name, log = console.warn) {
  const primary = String(env[name] ?? "").trim();
  if (isConfigured(primary)) return primary;
  const legacy = LEGACY_ENV.find((row) => row.rename === name);
  if (!legacy) return "";
  const old = String(env[legacy.name] ?? "").trim();
  if (!isConfigured(old)) return "";
  if (!legacyWarned.has(legacy.name)) {
    legacyWarned.add(legacy.name);
    log(`[crok] ${legacy.name} is a legacy name, rename to ${name}`);
  }
  return old;
}

/**
 * LAN expense handoff. No built-in host. CROK_LAN_URL wins; BOSS_LAN_URL is a one-release fallback.
 * @param {Record<string, string | undefined>} env
 * @returns {string | null}
 */
export function lanExpenseUrl(env) {
  const raw = readEnvAlias(env, "CROK_LAN_URL");
  if (!isConfigured(raw)) return null;
  return `${raw.replace(/\/+$/, "")}/api/expense`;
}

/**
 * @param {{ isOwner?: boolean, isDeveloper?: boolean, role?: string }} me
 */
export function canSeeConfig(me) {
  if (me.isOwner || me.isDeveloper) return true;
  const role = String(me.role || "").trim().toLowerCase();
  return role === "owner" || role === "admin" || role === "it_admin" || role === "developer";
}

/**
 * Flags a staging/prod prefix mix-up. Does not print the prefix or any secret.
 * @param {Record<string, string | undefined>} env
 * @returns {string}
 */
export function environmentPrefixDoctor(env) {
  const name = String(env.CROK_ENVIRONMENT ?? "").trim().toLowerCase();
  const prefix = String(env.CROK_DATASET_PREFIX ?? "").trim().replace(/\/+$/, "");
  if (!name && !prefix) return "";
  if (name && name !== "prod" && name !== "staging") {
    return "CROK_ENVIRONMENT must be prod or staging. Volume writes are refused.";
  }
  const environment = name || "prod";
  const expected = environment === "staging" ? "knox/crok-staging" : "knox/crok";
  if ((prefix || expected) !== expected) {
    return "CROK_ENVIRONMENT and CROK_DATASET_PREFIX do not match. Volume writes are refused.";
  }
  return "";
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {{ all?: boolean }} [opts]
 * @returns {{ text: string, exitCode: number }}
 */
export function formatDoctor(env, opts = {}) {
  const surface = opts.all ? "all" : "selfhost";
  const rows = evaluateConfig(env, surface);
  const lines = ["CROK configuration", "Names only. Values are not printed.", ""];
  let last = "";
  for (const row of rows) {
    const label = `${groupLabel(row.group)}  (${row.file})`;
    if (label !== last) {
      if (last) lines.push("");
      lines.push(label);
      last = label;
    }
    if (row.legacy) {
      lines.push(`  ${row.name.padEnd(36)} ${row.degraded}`);
      continue;
    }
    const flag = row.required ? "required" : "optional";
    const state = row.set ? "set" : "missing";
    const tail = row.set ? "" : `  ${row.degraded}`;
    lines.push(`  ${row.name.padEnd(36)} ${flag.padEnd(10)} ${state}${tail}`);
  }
  const missing = rows.filter((r) => r.required && !r.set).map((r) => r.name);
  const scanFail = clamavPreflight(env);
  const prefixFail = environmentPrefixDoctor(env);
  lines.push("");
  if (scanFail) lines.push(scanFail, "");
  if (prefixFail) lines.push(prefixFail, "");
  lines.push(missing.length ? `Missing required: ${missing.join(", ")}` : "Missing required: none");
  if (!opts.all) {
    const extra = CONFIG_VARS.filter((v) => v.surface !== "selfhost").length;
    lines.push(`Other registered names (senders, dev, package scripts): ${extra}. crok doctor --all`);
  }
  lines.push("");
  return { text: lines.join("\n"), exitCode: missing.length || scanFail || prefixFail ? 1 : 0 };
}

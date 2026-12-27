# Security

Report a vulnerability in private to the maintainers of [passive-aggressive-solutions/crok](https://github.com/passive-aggressive-solutions/crok). Do not open a GitHub issue. Do not put the report in a pull request, a chat log, or a command line. Include what you can show without customer data, session material, or live credentials.

## Authentication

Sign-in is required on every page, server function, and API route. The only exemptions are the public marketing page for a signed-out visitor (`src/routes/index.tsx`) and the public job listings on the careers host (`server/middleware/crok-careers.ts`). `src/lib/auth/auth-crawl.test.ts` fails the suite when a new surface answers before sign-in. Do not widen that allowlist.

Login uses the authenticator on the account. A major delete, import, or restore also requires the default method. See `docs/mfa-step-up.md`.

## Secrets

Secrets never go in code, logs, chat, or command-line arguments. Do not print the environment. Do not read or commit a `.env` file. Do not rotate `BETTER_AUTH_SECRET` as part of a change. Generate install secrets on the server. The list is in `docs/self-host.md`.

Uploads are scanned before they are saved (`docs/virus-scan.md`). A database backup URL stays in `/etc/crok/backup.url`, mode 600, root-only. It is not `DATABASE_URL` and it is not in `env.d`. See `packaging/README.md`.

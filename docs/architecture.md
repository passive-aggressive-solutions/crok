# CROK architecture

One page for a reviewer who has not opened the app. Working rules stay in `AGENTS.md`. Install and the admin settings stay in `docs/self-host.md`, `docs/self-host-prod.md`, and `packaging/README.md`.

## Request path

The browser talks to TanStack Start routes in `src/routes/`. API routes live under `src/routes/api/`. Server functions and shop logic live in `src/lib/`. Screens live in `src/components/`. Nitro middleware lives in `server/middleware/`. The careers host is `server/middleware/crok-careers.ts`.

Sign-in is required before a page, server function, or API route answers. The exceptions are the signed-out marketing page (`src/routes/index.tsx`) and the public job listings on the careers host. `src/lib/auth/auth-crawl.test.ts` fails the suite when a new surface answers first.

## Shop data

`migrations/` is the schema. `scripts/migrate.mjs` (and `crok migrate` / `crok update`) applies each file once, in basename order, in one transaction. A missing number is reserved. Do not fill a gap. List `migrations/` or read `ai-map/mig.tsv` for the highest number before you pick the next file. `0156` is reserved and must never be used. `0178` is unused.

Production is Postgres 17 on the shop server. With `DATABASE_URL` unset, the app uses PGLite and the same migration files. Do not point `DATABASE_URL` at a shop database to try an idea.

## Wide screen

On a display wider than 1600 pixels, Split in the header opens a second CROK page on the right. The left page is the address in the bar. The right page is the same site in a frame, without a second menu, and it still requires sign-in. The address keeps `split` set to that right-hand path so a reload or Back can restore it. Only a same-origin path is accepted. The choice and the divider stay in this browser for the signed-in person. A narrower window shows only the left page. Other sites cannot frame CROK.

## Sign-in

Local mode is the default: email, password, and the authenticator device pass. The extra check before a major delete, import, or restore is `requireMajorStepUp` in `src/lib/auth/mfa-methods-core.ts`. The account-password check that catalog purge still runs first is `confirmAccountPassword` in `src/lib/auth/step-up.ts`. Methods, the action list, and the exemptions are in `docs/mfa-step-up.md`.

## Ship path

A change lands on a branch and a pull request into `main`. CI is the seven checks in `.github/workflows/ci.yml`. A separate workflow, `.github/workflows/security.yml`, runs Semgrep, OSV-Scanner, and Gitleaks. It is not one of the seven checks. After CI on `main`, `deploy-self-host.yml` can build the installer and update staging when `CROK_SELF_HOST_DEPLOY` and `CROK_SELF_HOST_DEPLOY_STAGING` are on. That automatic path does not update production. Production updates only from a manual run of that workflow on `main` with the full commit SHA. `crok update` writes a pre-update dump, applies migrations while the current version is still running, then installs and restarts. A failed migration does not install the new package.

## What stays on the shop

Models run on the shop machines. There is no cloud model call. The access log is append-only. See `docs/local-ai-secure-design.md`.

## Module API

How a company turns on one module, or a few, and calls it from outside the app is designed in `docs/module-api.md`. That page is a design. It does not change the app, and it does not add a migration.

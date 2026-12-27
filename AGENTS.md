# CROK

You are a local coding model (Qwen3-Coder 30B, through Ollama and OpenCode) working in this repository. Read this file before you change anything. Before you change a screen, also read `docs/ui-save-standard.md`. Before you add a control, also read `docs/ui-reuse.md`.

The first step of every task is `node scripts/ai-map.mjs`. Read `ai-map/` after that command writes it. `.gitignore` lists `ai-map/`. `scripts/ai-map-drift.test.mjs` runs the generator into a temporary directory and fails unless that run writes every expected file with content.

The short product card is `AGENTS.project.md`. Its notes are included below. When a hard rule here and that card disagree, this file wins.

An earlier copy of this file was an app-builder sandbox contract. That contract is not how this repository is changed. Do not scaffold a new app, do not turn authentication off, and do not treat the shop database as optional.

## What this repository is

CROK is the shop's business operating system: contractor estimating and operations for estimate.crok.us.com (Company Repository of Knowledge). The live site sits behind Cloudflare Access. Source of truth is Forgejo `crok/CROK` at https://192.0.2.27 (`https://git.example.com` is the same host). GitHub `passive-aggressive-solutions/crok` is a push mirror of `main` and tags, and it still accepts branches.

Production is the CROK installer on the shop's own server (Postgres 17). The old hosted database is not copied. See `docs/self-host.md` and `docs/self-host-prod.md`.

Product facts:

- Authentication is on. The database is on. Estimates, jobs, change orders, and the schedule are per shop and per user.
- Login is the password, then the authenticator. Once a person has a passkey, or the shop requires passkeys, the second step is the passkey (no authenticator or email fallback). A shop that requires passkeys and a person with none enrolls one before the desk opens. A major delete, import, or restore also requires the default method (passkey, secure email link, or that authenticator). See `docs/mfa-step-up.md`.
- Brand is industrial field-ops: charcoal steel, cool ink accent.
- Totals follow direct, then overhead, then profit, then tax. Baseline plus change orders is the revised total.
- Tax default is 8.25% (Jefferson County, Kentucky).
- Job numbers look like `{seq:06d}-{year}` in America/New_York (for example `000001-2026`).
- Files attach to the job, not to a line. A record exists once a name, client, or description is filled.
- Checkpoint tag: `v0-estimates-upload`.

## Layout

| Path | What it is |
| --- | --- |
| `src/routes/` | TanStack Start file routes. API routes live under `src/routes/api/`. |
| `src/components/` | Screens and shared UI. |
| `src/lib/` | Shop logic and server functions. Tests sit next to the module (`*.test.ts`). |
| `src/router.tsx` | `getRouter()`. |
| `src/styles.css` | Tailwind v4 entry. |
| `server/middleware/` | Nitro middleware. The careers host is `server/middleware/crok-careers.ts`. |
| `migrations/` | Numbered SQL. This is the schema. |
| `migrations/auth/` | Not applied. The migrator does not descend into subdirectories. |
| `scripts/` | `migrate.mjs`, the CI test runner, sample-data helpers, packaging helpers. |
| `ai-map/` | Generated index. `node scripts/ai-map.mjs` writes it. Gitignored. |
| `docs/` | Operator and product docs. The screen save and field-fit rule is `docs/ui-save-standard.md`. Shared controls are `docs/ui-reuse.md`. |
| `ops/` | Careers, demo, mail, storage, LiveKit, TURN, Guacamole notes. |
| `infra/` | GPU gateway and GPU image. |
| `packaging/` | The installer (`crok migrate`, `crok seed-sample`). |
| `public/` | Static assets. |
| `.github/workflows/ci.yml` | The seven merge checks. |
| `.github/actions/ci-setup/` | Node 22 and `npm ci` for those checks. |

## Stack

TanStack Start (React 19, TanStack Router, Query, and Table), Vite, Tailwind v4, Better Auth, Zod. Postgres is `pg` against self-hosted Postgres 17 when `DATABASE_URL` is set. When it is unset, the app uses PGLite and applies the same migration files (`src/lib/db.ts`). Kysely is only the Better Auth dialect adapter. Node 22.

Do not point `DATABASE_URL` at a shop database to try an idea. CI refuses a set `DATABASE_URL`.

## Install, typecheck, test, and build

CI is `.github/workflows/ci.yml`. It starts on a push to `main`, a pull request, `merge_group` (a merge queue), and `workflow_dispatch`. Jobs run on self-hosted runners labelled `crok-ci`. A fork pull request is not scheduled. Each job checks out, then runs `.github/actions/ci-setup`:

1. Fail if `DATABASE_URL` is set.
2. Fail if `.env`, `.env.production`, or `.vercel/.env.production.local` is in the workspace.
3. Install Node 22.
4. Install dependencies with `npm ci --prefer-offline` (npm cache under that runner's `RUNNER_TOOL_CACHE`).

Locally, use Node 22 and `npm ci`. Leave `DATABASE_URL` unset. Do not create a `.env` file.

`npm ci` runs `node scripts/ai-map.mjs` after dependencies are installed. The install still finishes when the generator fails. Start every task with that command, then read `ai-map/`.

These are the seven checks, in the order GitHub shows them. Run the commands from the repository root.

1. **Typecheck** — `npm run typecheck`
2. **Schema drift** — `node --experimental-strip-types --import ./scripts/register-pglite-close.mjs --test scripts/schema-drift.test.mjs`
3. **Tests (1/3)** — `npm run test:app -- --shard 1/3 --exclude scripts/schema-drift.test.mjs`
4. **Tests (2/3)** — `npm run test:app -- --shard 2/3 --exclude scripts/schema-drift.test.mjs`
5. **Tests (3/3)** — `npm run test:app -- --shard 3/3 --exclude scripts/schema-drift.test.mjs`
6. **Production build** — `npm run build` with `NODE_ENV=production`. The script also runs `npm run db:migrate`, which exits 0 without applying anything when `DATABASE_URL` is unset.
7. **typecheck · test · build** — the required status. The middle dot is part of the name. Do not rename it. The job does not re-run the suite. It fails unless typecheck, schema drift, the test shards, and the production build all finished as success.

Schema drift has its own job, so the three test shards exclude `scripts/schema-drift.test.mjs`. Do not also pass `--test-shard`; `scripts/test-app.mjs` already shards the file list. `npm run test` is the full local suite (schema drift plus the app tests) and is not one of the seven checks.

`npm run dev` starts the dev server. It is not a CI check.

## Before a commit

Never commit unless `npm run typecheck` and the tests for this change actually ran in this session and exited 0. A failing command is not a pass. If a command cannot start (`node` or `npm` missing, exit 127, `command not found`), stop and report the missing tool and the output. Do not commit, and do not substitute a different test for the one that could not run.

Commit with `git commit -m "message"` as its own command, after those commands have passed. The message does not contain the words token or secret. The headless agent denies a command that contains either word.

Run the tests that cover the files you changed. The file list is `scriptTests` and `srcTests` in `scripts/test-app.mjs`.

| Kind of change | Tests |
| --- | --- |
| Help copy, the helper, or a public HTML page | `src/lib/help/screen-help.test.ts`, `src/lib/help/help-mode.test.ts`, `src/lib/helper-layout.test.ts`. Add `src/lib/save-standard.test.ts` when the change is how a screen saves. Schema drift does not cover this. `public/open-storage-how.html` is a static page, not a migration. |
| A UI screen | `src/lib/screens.test.ts`, `src/lib/save-standard.test.ts`, and the `*.test.ts` next to that screen's module. Layout chrome also uses `src/lib/home-layout.test.ts`, `src/lib/nav-rail.test.ts`, `src/lib/nav-flyout.test.ts`, `src/lib/scroll-padding.test.ts`, and `src/lib/sticky-obstruction.test.ts`. |
| A server function | The `*.test.ts` beside that module (those tests check `authMiddleware` on `createServerFn`) and `src/lib/auth/auth-crawl.test.ts`. |
| Auth, a route, or who can sign in | `src/lib/auth/auth-crawl.test.ts`, `src/lib/auth/auth-mode.test.ts`, `src/lib/auth/sign-in-gate.test.ts`, `src/lib/auth/gate-identity.test.ts`, `src/lib/auth/mfa-pass-core.test.ts`, and `src/lib/route-guards.test.ts`. |
| A migration file | `scripts/migration-reapply.test.mjs` and `scripts/schema-drift.test.mjs`. |
| Schema (a column the app writes) | `scripts/schema-drift.test.mjs` and `scripts/no-runtime-ddl.test.mjs`. |

One or more of those files:

```
node --experimental-strip-types --import ./scripts/register-pglite-close.mjs --test path/to/file.test.ts
```

`npm run test` is the full local suite. `npm run test:app -- --shard N/3 --exclude scripts/schema-drift.test.mjs` is one CI shard. Use those when the change spans the list. A shard is not a substitute for the help tests above.

## When you finish

The last message lists every command you ran and how it ended: exit 0, a non-zero exit, or could not start. Name the tests and why they match the change. If you committed, the typecheck line and each test line show a pass.

## Docs, schema, and migrations

Docs worth reading before a change:

- `docs/ui-save-standard.md` — how a screen saves, how it stays on one screen, and how a dialog and an input fit.
- `docs/ui-reuse.md` — shared tree, menu, and dialog. New modules use these first.
- `docs/self-host.md` and `docs/self-host-prod.md` — installer, migrate, sample company.
- `docs/mfa-step-up.md` — passkey, secure email link, authenticator, and the step-up gate.
- `docs/architecture.md` — routes, shop data, sign-in, and the ship path.
- `docs/local-ai-secure-design.md` — local models, classification, and the access log.
- `docs/local-ai-coder.md` — this OpenCode setup.
- `docs/ci-self-hosted-runner.md` — why the seven checks run where they do.
- `docs/recruit-job-feed.md` — public job listings.

Humans start at `CONTRIBUTING.md` and `SECURITY.md`. When those disagree with a hard rule here, this file wins.

The database schema is the SQL in `migrations/`. The first shop tables are `migrations/0002_schema.sql`. Later files alter them. There is no hand-maintained schema dump. `scripts/schema-drift.test.mjs` applies every migration to a fresh PGLite and fails if code writes a column the migrations never created, or if a request creates a column at runtime.

How numbering works:

- A migration is `migrations/NNNN_short_snake_name.sql`. `NNNN` is four digits.
- `scripts/migrate.mjs` (and `crok migrate` / `crok update`) is the only apply path. Files apply in basename order, each in one transaction, once. Applied names are stored in `_migrations`.
- The read is not recursive. `migrations/auth/*.sql` does not run.
- A missing number is reserved. Do not fill a gap. Comments in the later files name some of those gaps.
- `0156` is reserved and must never be used. `0178` is unused.
- List `migrations/` or read `ai-map/mig.tsv` for the highest number before you pick the next file. A migration that lands on main first moves that number.

## Pull requests

Work on a branch. Open a pull request into `main`. Do not commit to `main`.

- One concern per branch. Keep the diff small.
- Subject line is an imperative sentence that says what changed for the shop. GitHub adds the number.
- Say when there is no migration. Name the reserved numbers you left unused.
- List the files.
- Wait for the required check `typecheck · test · build`.
- Do not merge. Do not force-push. Do not edit `.github/workflows/`, `.github/actions/`, or the GitHub ruleset.
- Open the pull request from this repository. A fork pull request does not run on the CI runners, and a skipped required check does not satisfy branch protection.
- No secrets, no `.env`, no real customer data in the diff or the description.

## Hard rules

1. No hand edits to a database. Schema changes only through a new numbered migration. List `migrations/` or read `ai-map/mig.tsv` for the highest number before you pick the next file. `0156` is reserved and must never be used. `0178` is unused.
2. Never run `crok seed-sample --replace`.
3. Never rotate or touch `BETTER_AUTH_SECRET`.
4. Secrets never go in code, logs, chat, or command-line arguments. Do not print the environment. Do not read or commit `.env` files.
5. Authentication is required on every route. The only exemptions are the public marketing page (`src/routes/index.tsx` for a signed-out visitor) and the public job listings (the careers host in `server/middleware/crok-careers.ts`). Do not add a public route. `src/lib/auth/auth-crawl.test.ts` fails the test suite when a new page, server function, or API route answers before sign-in. Sign-in and one-time token pages already on that allowlist stay as they are; do not widen the allowlist.
6. Every screen fits on one screen. Extra sections are tabs. Follow `docs/ui-save-standard.md`: the save control stays on screen, long forms scroll inside the panel, and a save stays dim until something changed. Every dialog and input box is reviewed for fit and to keep mouse movement short. Size fields to their content (set-and-forget settings especially). Use tabs or another method instead of long scrolling. Never put a scroll inside a scroll unless the owner directly asks for one. Favor fast, easy click-and-go operator flows. New controls use the shared pieces in `docs/ui-reuse.md`.
7. Show device-local time. Never show the label UTC. Use `src/lib/clock-time.ts` (device clock, no `timeZone` option on the primary clock).
8. The product name is CROK. Never use the old name BOSS.
9. Synthetic test data only. Never paste real customer data. The sample company is Harbor & Pine Electric, loaded only by the normal sample path, never with `--replace`.
10. Shop models stay on the local lane. The one exception is optional Grok (the xAI API): it stays off until an owner or admin turns it on, the key stays on the server, and CUI, ITAR, export-controlled, and other restricted text never go there. Never disable the AI access-log lock: `ai_access` is append-only (`ai_access_freeze` in `migrations/0119_ai_library.sql` and `migrations/0120_ai_library_rls.sql`), and `src/lib/ai-lock.ts` holds the advisory lock for a model call. Do not drop the trigger, turn off row-level security, or skip the lock.
11. Never force-push, never merge, and never edit CI or the ruleset. Work on a branch and open a pull request.
12. Keep changes small and scoped to the task.
13. Never commit unless typecheck and the relevant tests actually ran and passed. If a command cannot run, stop and report. The last message lists the commands and their results.

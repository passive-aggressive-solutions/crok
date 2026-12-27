# Contributing

CROK changes follow [AGENTS.md](AGENTS.md). That file is the contract for merge rules, migration numbers, and CI. This page is the short version for a person.

## Branch and pull request

Work on a branch. Open a pull request into `main`. Do not commit to `main`. Do not merge. Do not force-push. Do not edit `.github/workflows/`, `.github/actions/`, or the GitHub ruleset.

One concern per branch. The subject is an imperative sentence about what changed for the shop. Say when there is no migration, and name the reserved numbers you left unused. `0156` is reserved. `0178` is unused. List `migrations/` or read `ai-map/mig.tsv` for the highest number.

No `.env` file and no real customer data in the diff or the description. Report a vulnerability through [SECURITY.md](SECURITY.md), not through a pull request.

Wait for the required check `typecheck · test · build`. A fork pull request is not scheduled on the CI runners, and a skipped required check does not satisfy branch protection. Open the pull request from this repository.

## Migrations

Schema changes are a new file `migrations/NNNN_short_snake_name.sql`. `scripts/migrate.mjs` (and `crok migrate` / `crok update`) is the only apply path. Files apply in basename order, each in one transaction, once. The read is not recursive. `migrations/auth/*.sql` does not run.

A missing number is reserved. Do not fill a gap. List `migrations/` or read `ai-map/mig.tsv` for the highest number before you pick the next file. A migration that lands on `main` first moves that number.

## CI

From the repository root, with Node 22, `npm ci`, `DATABASE_URL` unset, and no `.env` file:

1. `npm run typecheck`
2. Schema drift: `node --experimental-strip-types --import ./scripts/register-pglite-close.mjs --test scripts/schema-drift.test.mjs`
3. The three test shards: `npm run test:app -- --shard N/3 --exclude scripts/schema-drift.test.mjs`
4. `npm run build` with `NODE_ENV=production`

The seventh job does not re-run the suite. It fails unless those jobs finished as success. `AGENTS.md` maps a kind of change to the test files to run before a commit. `npm run dev` is not a CI check.

## Screens

Every dialog and input box is reviewed for fit and to keep mouse movement short. Size fields to their content (set-and-forget settings especially). Use tabs or another method instead of long scrolling. Never put a scroll inside a scroll unless the owner directly asks for one. Favor fast, easy click-and-go operator flows. How a screen saves, and how that fit rule sits with the one panel scroll, is [docs/ui-save-standard.md](docs/ui-save-standard.md).

---
name: crok-change
description: Make a local CROK change and commit it. Find the files first, keep generated files out of the commit, and run typecheck and the relevant tests. Does not push, merge, or deploy.
license: Original CROK skill. See LICENSE.txt.
---

# CROK change

You are already on the job branch. Stay on it. The runner created it from origin/main. Do not create another branch. Do not push, merge, deploy, or run a migration. The runner publishes the branch after you commit. If you do not commit, the job fails.

Read `AGENTS.md` before you edit. If the change touches a screen, also read `docs/ui-save-standard.md`. If the change adds a control, also read `docs/ui-reuse.md`.

## Where the code lives

CROK is a TanStack Start app: React 19, TanStack Router, TanStack Query, and TanStack Table, with Vite, Tailwind v4, Better Auth, and Zod. Shop data is Postgres. When no shop database is configured, the app uses PGLite and the same migration files. Node 22.

| Path | What it is |
| --- | --- |
| `src/routes/` | File routes. A file is a page. API routes are under `src/routes/api/`. |
| `src/components/` | Screens and shared UI. |
| `src/lib/` | Shop logic and server functions. Tests sit next to the module (`*.test.ts`). |
| `migrations/` | Numbered SQL. This is the schema. |
| `docs/ui-save-standard.md` | How a screen saves, how it stays on one screen, and how a dialog and an input fit. |
| `docs/ui-reuse.md` | Shared tree, menu, and dialog. New modules use these first. |

List `migrations/` or read `ai-map/mig.tsv` for the highest number before you pick the next file. `0156` is reserved and must never be used. `0178` is unused. Do not fill a gap. This agent cannot edit `migrations/`. If the task needs a schema change, stop and say so. Do not invent the migration in another file.

## Tabs and lifted state

A page keeps an inner tab in one of two places.

- The URL, when the tab is the page. The route `validateSearch` reads it, `Route.useSearch()` returns it, and `navigate({ search })` writes it. Account does this: `src/routes/account.tsx` holds `tab` and passes `tab` and `onTab` into `AccountBooks` (`src/components/account-books.tsx`). The Jobs list does this for My jobs / All jobs: `src/routes/field.index.tsx` treats `tab=jobs` as All jobs and anything else as My jobs.
- `useState` inside the component, when only that component renders the tab. Nothing outside can see that state.

Cross-component visibility means the parent owns the state. If a sibling has to appear or hide because a child's tab changed, lift the tab. The parent holds it, passes `tab` and `onTab` down, and the child calls `onTab` instead of setting its own state. Do not reach into the child.

Worked example, the Jobs page:

- The page is `src/routes/field.index.tsx` (route `/field/`).
- For the open job it renders `JobMaterials` (`src/components/job-materials.tsx`) and then `JobExplorer` (`src/components/job-explorer.tsx`) below it. `JobExplorer` is the job file manager.
- `JobMaterials` tabs are `"estimate" | "material" | "requests"`. Today that `useState` lives inside `JobMaterials`. `JobExplorer` is a sibling. It cannot see the tab, and the page shows the file manager once the job has loaded.
- To hide or show `JobExplorer` when the materials tab changes, move the tab up to the parent in `src/routes/field.index.tsx`. Pass `tab` and `onTab` into `JobMaterials`. Render `JobExplorer` from that parent value. Copy the shape `AccountBooks` already uses: `{ tab, onTab }`.

## Files you must not edit by hand

These are generated. A later command overwrites them. Do not type into them, and do not `git add` them.

- `src/routeTree.gen.ts` — TanStack Router writes this. The header says it will be overwritten. ESLint ignores it.
- `src/lib/build-info.generated.ts` — `scripts/write-build-info.mjs` writes this during `npm run build`. The committed copy is an empty stub.
- `src/lib/build-info.generated.json` — the same script. It is gitignored and is copied into the package. `npm run build` rewrites it.

`npm run build` rewrites the build-info files. Do not run it unless the task asks for a build. If a generated file is the only thing `git diff --stat` shows, stop. Do not commit it.

## Shop rules

- Do not add migration `0156`. That number is reserved.
- Never put a credential in code, a log, or a command. The commit command must not contain the words token or secret. A command that contains either word is denied.
- Authentication is required on every route. The signed-out marketing page is `src/routes/index.tsx`. Public job listings are the careers host in `server/middleware/crok-careers.ts`. Do not add a public route.
- Show device-local time. Never show the label UTC. Use `src/lib/clock-time.ts` for the primary clock, and do not pass a timeZone option on that clock.
- Every screen fits on one screen. Extra sections are tabs. Follow `docs/ui-save-standard.md`: the save control stays on screen, long forms scroll inside the panel, and a save stays dim until something changed. Every dialog and input box is reviewed for fit and to keep mouse movement short. Size fields to their content (set-and-forget settings especially). Use tabs or another method instead of long scrolling. Never put a scroll inside a scroll unless the owner directly asks for one. Favor fast, easy click-and-go operator flows. New controls use `docs/ui-reuse.md`.
- Do not push, merge, deploy, or force-push. Do not pass `--auto`.

## Finish

Do these in order. Do not skip ahead.

1. Find the exact files first. Read them. Do not edit a path you have not opened.
2. Make the change.
3. Run `git diff --stat`. It must list the files you meant to change. If it is empty, you did not change a tracked file. If the only paths are generated files, stop without committing.
4. Run `npm run typecheck`. Run the tests `AGENTS.md` names for this kind of change:

   `node --experimental-strip-types --import ./scripts/register-pglite-close.mjs --test path/to/file.test.ts`

   Both have to exit 0. If `node` or `npm` cannot start, stop and report the missing tool. Do not commit.
5. `git add` each intended path on its own. Do not use `git add -A`, `git add .`, or `git add -u`. Do not add a generated file.
6. `git commit -m` with a short imperative sentence taken from the task. That command stands alone. Do not amend.

If nothing could be changed, say `No change made` and why. Do not commit. Do not claim success. Do not end with a `CROK_CHECKS` line that says pass.

When a real change is committed and the commands you ran exited 0, end with one line and nothing after it: `CROK_CHECKS typecheck=pass tests=pass`. Use pass or fail for each command you actually ran. Omit a command you did not run.

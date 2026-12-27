---
name: crok-review
description: Review local CROK changes before a pull request. Use when the task asks for a code review, a pass over the diff, or a check against shop rules. Read-only unless the task also asks for a fix. Does not merge, push, or deploy.
license: Original CROK skill. See LICENSE.txt.
---

# CROK review

Review the current branch against `main`. Report problems. Do not edit files unless the task also asks for a fix. Do not push, merge, deploy, or run migrations.

1. Read `AGENTS.md`. If the diff touches a screen, also read `docs/ui-save-standard.md`. If the diff adds a control, also read `docs/ui-reuse.md`.
2. Use the allowed read-only git commands (`git status`, `git diff`, `git log`) to see the change against `main`.
3. Report only problems that would mislead the shop or fail a check:
   - a page, server function, or API route that answers before sign-in
   - a schema change that is not a new numbered migration
   - a credential or gateway value written into the diff, a log, or a command
   - a clock that shows the label UTC, or a screen that does not fit one screen
   - a dialog or input that is not sized to its content, a long scroll where a tab would do, or a scroll inside a scroll
   - a test the change needs that did not run
4. Do not suggest a merge, a force-push, or `seed-sample --replace`.
5. End with one line, and nothing after it: `CROK_CHECKS review=pass` or `CROK_CHECKS review=fail`.

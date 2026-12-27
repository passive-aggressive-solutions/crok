# Owner deploy approvals

A package is deployed to staging on an approval that names its commit, then to production on a second approval that names the same commit. Production refuses a commit that was not first approved for staging and checked healthy there.

## On the Approvals tab (Diagnostics > Deploys)

- **Approve deploy** takes the full 40-character commit and a target, Staging or Production. It spends a `deploy.approve` step-up grant (passkey first, then secure email link, then authenticator; no SMS). Software owner account only.
- Production is refused unless the same commit already has a staging approval and a healthy staging check: a `staging-checks` end event with status `ok` for that commit in `pipeline_stage_events` (posted to `POST /api/deploy-events`, see `ops/deploy-events/README.md`).
- One unused approval per commit and target. A production approval is spent by the deploy it allowed.

Records live in `owner_deploy_approvals` (migration 0280): commit, target, approver, method, time, staging evidence, and when and where it was used.

## On the server (`crok update`)

With `CROK_DEPLOY_APPROVAL_REQUIRED=on` in production's install env, `crok update` runs `scripts/deploy-approval-check.mjs` before the backup, the migration and the install. It reads the commit from the package's `build-info.json` and refuses unless that exact commit has a staging approval, a healthy staging check, and an unused production approval. It then marks the approval used, in the same transaction. A refusal changes nothing. The check fails closed: no script, no database, or no tables means no install. Both paths go through it: the SSH deploy gate and `crok update --deb` by hand.

On staging the check prints that it runs on production only (staging has its own database; the approvals live on production). `crok update rollback` is never blocked.

## Turn on (owner's OK)

1. Deploy a release that has migration 0280 and this check to staging, then production, as today.
2. Make sure staging check events reach production (`CROK_DEPLOY_EVENT_TOKEN`, see `ops/deploy-events/README.md`).
3. Approve the next commit for staging, deploy it, let the staging checks post `staging-checks` ok, approve it for production.
4. Add `CROK_DEPLOY_APPROVAL_REQUIRED=on` to production's `/etc/crok/env.d/install.env`. The next `crok update` enforces it.

## Demo

Build a package from a commit with no approvals and run `crok update --deb <file> --yes` on production: "has no staging approval. Not installing." Approve it for production before staging: the tab refuses. Approve staging, deploy, wait for the check, approve production, run the update: it installs, and the approval shows "used".

## Rollback

Remove `CROK_DEPLOY_APPROVAL_REQUIRED` from the env file. The next update no longer checks. The tables stay.

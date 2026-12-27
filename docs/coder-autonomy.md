# Coder autonomy and second review

Both live with the owner approvals: **Diagnostics > Deploys > Approvals**. Only the software owner account sees or changes them.

## Autonomy levels

Each company can have its own level. A company without one uses the install default. With nothing saved the coder works as it always has (level 1, no categories flagged).

| Level | What the coder does |
| --- | --- |
| 0 Suggest only | Writes the change on the coder machine and puts the diff in the job log. Nothing is pushed and no pull request opens. |
| 1 Open a pull request | Pushes the job branch and opens a pull request. Nothing merges by itself. |
| 2 Pull request and staging request | As level 1, and the pull request and job summary ask for a staging deploy. A person still approves and runs it. |

No level lets the coder deploy to production.

A job runs at the **lower** of the company level and the ceiling of the person who queued it, so a setting never lets someone do more than their role already allows:

- software owner: up to 2
- owner, admin, IT admin, developer who may queue coder jobs: up to 1
- anyone else: 0 (and they cannot queue jobs anyway)

The level is stored on the job when it is queued (`coder_jobs.autonomy_level`). Jobs queued before migration 0281 have no level and run at level 1.

## Categories that always need owner approval

Tick any of: schema and migrations, sign-in and security, packaging/CI/deploy, screens and cosmetics. When a coder change touches a ticked category, the runner:

- adds an "Owner approval required" line to the pull request body, and
- posts a **pending** `crok/owner-approval` status on the head commit.

The owner approval from the Approvals tab replaces it with **success** for that exact commit. When branch protection on main requires `crok/owner-approval` (ops/owner-gates/README.md), the pull request cannot merge until the owner approves.

## Saving needs a passkey

"Save autonomy" opens the step-up dialog (action `coder.autonomy`). The server accepts only a grant made with a passkey, and refuses every change when step-up is off on the server. Each change is written to the change log.

## Second review

After the coder opens a pull request, a second, different model on the local GPU gateway reads the diff and answers pass, concerns, or fail with findings. The runner posts:

- the commit status `crok/second-review`, and
- a "Second review" comment on the pull request.

Settings on the coder machine (the coder container, `gateway.env`):

| Name | Meaning |
| --- | --- |
| `CROK_CODER_REVIEW_MODEL` | The reviewer model. Unset means the second review is off. It must differ from the coder model or the review is skipped. |
| `CROK_CODER_REVIEW_BLOCKING` | Unset: advisory, the status is always success with the verdict in its description. `1`: concerns and fail post a failing status. |
| `CROK_CODER_REVIEW_URL` | Optional /v1 base. Unset uses `OLLAMA_BASE_URL`. Only private (LAN, overlay VPN, localhost) addresses are accepted, so the diff never leaves the local network. |

The reviewer uses the same gateway bearer as the coder (`OLLAMA_GATEWAY_TOKEN`). An unreadable answer, a gateway error, or a pass with a major finding is reported as concerns, never as pass. A review problem never fails the coder job.

## Rollback

- Turn the second review off: unset `CROK_CODER_REVIEW_MODEL` and restart the coder runner.
- Put autonomy back to the old behavior: set the install default to level 1 with no categories, or run `migrations/down/0281_coder_autonomy.sql`.

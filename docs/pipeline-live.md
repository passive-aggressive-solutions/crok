# Live pipeline

Diagnostics → Deploys → Pipeline → Live shows each change from the last 24 hours as it moves. Stages, Hosts, and Names stay as they are. The browser holds one server stream (`/api/pipeline-live`) and does not poll. The server pushes a new board when a Forgejo webhook lands, or when a coder job or deploy step is recorded. Pushes, pull requests and CI checks come from the webhook (and the per-commit check follow it starts). There is no 10-second Forgejo poll. Only runners are refreshed on a timer, and only from a visible page (see Runner refresh).

The same people who can open Deploys can open Live. A signed-out caller gets 401. Anyone else gets 403. The stream is not a public page.

Times on the page are this device's clock. A stage whose source did not send a time says **Not reported**. CROK does not invent that time, and it does not call Cursor.

## Stages, in order

The flow is Forgejo only. GitHub is not a stage.

| Group | Stage | Where it comes from |
| --- | --- | --- |
| OPEN | Branch pushed | Push or pull request `synchronized` webhook, the pull request's head branch, or a coder job that has a Forgejo PR. |
| OPEN | PR opened | Pull request `opened` webhook or the Forgejo pull request list. Time is `created_at`. |
| CI | Schema drift, Typecheck, Tests 1/3, Tests 2/3, Tests 3/3, Production build, `typecheck · test · build`, Security scan | One per Forgejo Actions job, by name. Waiting, Running, Passed, Failed, with that job's own start and end. |
| SHIP | Merge | Pull request `merged_at`, or a push to `main`. |
| SHIP | Deb build | `deploys.build_time`, the package build time `crok update` records. |
| SHIP | Staging dump, Staging install, Prod dump, Prod install | Deploy steps `crok update` records. |
| SHIP | Post-deploy backup | The first dump after the production install (see below). |

The stage ids `intake` and `forgejo-pr` are kept in the database (the check constraint on `pipeline_live_events` lists them). They now mean Branch pushed and PR opened. Old `agent` and `github-push` rows are ignored.

CI that gated the merge is the CI a change shows. The same checks run again on `main` after the merge. Those only count for a check no earlier run reported. Median CI is the time from a change's first check start to its last check end, for changes whose pre-merge checks have all finished, and then the median of those.

## What each change shows

The source chip is text plus an icon:

| Source | When |
| --- | --- |
| Local coder | A job on the Developer tab (`coder_jobs`), or a branch named `coder/` plus 8 hex digits, which is the branch that desk creates. |
| Cloud agent | A branch named `sbot/…` or `cursor/…`, or a commit message line `Agent-Id:`, `Cursor-Agent:`, or `Cloud-Agent:`. |
| Manual | Anything else. |

An event that did not start inside CROK is marked **External** with the origin Forgejo. Rows written before this change may still say GitHub push or Cloud agent. A coder job and a deploy step recorded by CROK say CROK.

Each card has a History control when a git SHA is known. That opens the existing Stages view on that change. If the SHA was not sent, the card says History not recorded.

## Environment

`CROK_FORGEJO_WEBHOOK_SECRET` in `/etc/crok/env.d/forgejo-webhook.env`. The same file holds the optional `CROK_FORGEJO_READ_TOKEN` and `CROK_FORGEJO_TLS_FINGERPRINT` (see CI checks below).

Mode 640, `root:crok`, on the app container. `crok.service` already loads every file in `/etc/crok/env.d`. Restart `crok` after adding the file.

```
openssl rand -hex 32
```

Put that value on one line. Do not commit it, do not pass it on a command line that gets logged, and do not paste it into chat. Empty and `CHANGE_ME` count as unset. While it is unset, Live still shows coder jobs and deploy steps that CROK recorded. Forgejo events stay unreported.

`crok doctor` lists the name as set or missing and does not print the value.

## Forgejo webhook

On Forgejo, open `crok/CROK` → Settings → Webhooks → Add webhook → Forgejo (or Gitea).

| Field | Value |
| --- | --- |
| Target URL | `https://<the CROK app host>/api/forgejo-webhook` |
| HTTP method | POST |
| Content type | `application/json` |
| Secret | The same value as `CROK_FORGEJO_WEBHOOK_SECRET` |
| Events | Custom events: Push, Pull request, and under **Action Run events** all three: Failure, Recover, Success |

Forgejo signs the raw body with HMAC-SHA256 and sends `X-Forgejo-Signature` (and usually `X-Gitea-Signature`). CROK accepts the request only when every signature header that is present matches. A missing signature, a bad signature, or an unset secret is 401. The body is not logged. More than 120 requests from one address in a minute is 429.

A Forgejo push is Branch pushed. The push clock is not in that payload, so the stage time says Not reported. A commit's author time is not used as the push time. A Forgejo pull request uses `created_at` when Forgejo sends it, and a merge uses `merged_at` when Forgejo sends it. Forgejo Actions runs, workflow jobs, and commit statuses are labeled Forgejo. Job names map onto Schema drift, Typecheck, Tests 1/3, Tests 2/3, Tests 3/3, Production build, `typecheck · test · build`, Security scan, and Deb build. `started_at` and `completed_at` are used when the payload includes them.

## CI checks from Forgejo Actions

Forgejo 15 does not send a webhook for each job or commit status. It sends one webhook when a whole workflow run finishes:

| `X-Forgejo-Event` | When |
| --- | --- |
| `action_run_success` | The run passed. |
| `action_run_failure` | The run failed, was cancelled, or was skipped. |
| `action_run_recover` | The run passed after the last run of the same workflow failed. Forgejo sends `action_run_success` for the same run too. |

The body is `{ action, run, prior_status, last_run }`. CROK reads `run.id`, `run.index_in_repo`, `run.workflow_id`, `run.prettyref`, `run.commit_sha`, `run.event_payload`, `run.status`, `run.started`, `run.stopped`, and `run.repository.full_name`. A pull request run takes the branch, the head SHA, and the pull request number from `event_payload`. A push run takes the branch from `prettyref`. Zero times (year 1) are Not reported.

What the run alone shows:

- `ci.yml` passed: Schema drift, Typecheck, Tests 1/3, 2/3, 3/3, Production build, and `typecheck · test · build` are Passed. Forgejo marks a run passed only when every job passed or was skipped.
- `ci.yml` failed: `typecheck · test · build` is Failed. The run cannot say which job failed.
- `security.yml` passed or failed: Security scan is Passed or Failed.
- Any other workflow file is left off the board.

Each card lists the run (for example "CI run 412 passed") and the eight required checks as a shape plus a word (Passed, Failed, Running, Waiting, Not reported) and Forgejo's description, such as "Successful in 2m". Color is never the only signal.

### Each check, live

With a read-only token, CROK reads `GET /api/v1/repos/{owner}/{repo}/commits/{sha}/status` on the Forgejo host:

- once after each run webhook, and
- after a push or a new pull request webhook, again every 20 seconds while any check is Waiting or Running, for up to 75 minutes. At most 12 commits are followed at once.

A pending status that Forgejo describes as "Waiting to run" or "Blocked by required conditions" is Waiting. Any other pending status is Running. `success` is Passed. `failure` and `error` are Failed. The newest report for a check is what the card shows, so a rerun replaces an older failure. An unchanged read is not written again. The browser still holds one stream and does not poll.

Without the token, the board shows the run result only and says "Run result only. Each check is shown once the read-only Forgejo token is set." If Forgejo refuses the token or does not answer, the run result stays and the journal gets one line naming the reason (`no-token`, `bad-target`, `refused`, or `unreachable`). The token, URL, and body are never logged.

The reader calls only the configured Forgejo origin. `CROK_FORGEJO_URL` must be `https://192.0.2.27` or `https://git.example.com` with no path, port, or credential. Unset means `https://192.0.2.27`. The repository is `CROK_FORGEJO_REPO` (owner/name, default `crok/CROK`). The commit must be a full SHA. Redirects are refused and each read times out after 6 seconds. Nothing in the webhook body chooses the host.

## Ops: turn on live CI

On the Forgejo host:

1. `crok/CROK` → Settings → Webhooks → edit the CROK Live webhook. Under Trigger on, choose Custom events. Keep Push and Pull request. Under **Action Run events**, check Failure, Recover, and Success. Update webhook. Test delivery should answer 200.
2. Sign in as a service account that can read `crok/CROK` (not a person's account). User settings → Applications → Generate new token. Name it for the Live pipeline. Select **repository: Read** and nothing else. Copy the value once. Do not paste it into chat.

On the app container (and on staging for staging):

3. Add one line to `/etc/crok/env.d/forgejo-webhook.env` with an editor, not on a command line that gets logged:

   ```
   CROK_FORGEJO_READ_TOKEN=<the token>
   ```

   Keep the file 640 `root:crok`. If the Forgejo certificate is self-signed, also add `CROK_FORGEJO_TLS_FINGERPRINT=<SHA-256 of the Forgejo certificate>`. That value is public, not a secret.
4. `systemctl restart crok`. `crok doctor` should list `CROK_FORGEJO_READ_TOKEN` as set without printing it.
5. Push a branch or open a pull request. Live should show the checks move from Waiting to Running to Passed or Failed.

To turn it off, remove the line and restart. The board goes back to run results.

## Runner refresh

Forgejo sends no webhook when a runner changes between Busy, Idle and Offline, so runners are refreshed on demand. The server has no timer of its own.

- **On open:** when a browser opens the Live stream, the server reads the runners once.
- **While visible:** a visible Live or Runners page sends `POST /api/pipeline-live` (same Deploys seat check as the stream) every `CROK_RUNNER_POLL_SECONDS` seconds. Unset means 15. The value is whole seconds, at least 15 and at most 3600; anything else means 15.
- **While hidden:** the page watches `document.visibilityState` and the `visibilitychange` event. A hidden tab clears its timer and asks for nothing. When the tab is visible again it asks once right away, then resumes the cadence. Window blur alone does not pause, because a page on a second monitor is still visible. Each page holds at most one timer, cleared on hide and on unmount.
- **After a webhook:** when a Forgejo webhook lands while at least one browser holds the stream, the server re-reads the runners.
- **Shared read:** a runner read newer than 10 seconds is reused, and callers that arrive during a read join it (single-flight). Several open tabs cost one Forgejo read per refresh.

One refresh reads the runner list (`GET /orgs/{owner}/actions/runners` with `CROK_FORGEJO_RUNNER_TOKEN`, otherwise `GET /repos/{owner}/{repo}/actions/runners`) and the first page of `GET /actions/tasks?limit=50` for Running now, queued and Recent jobs. It reads no pull requests and no commit checks. The new runner board is pushed over the Live stream only when it differs. A refused or unreachable Forgejo logs one line naming the reason; the last good runner list stays. Tokens are never logged.

The per-commit check follow described above is not this refresh. It starts only from a webhook, reads every 20 seconds only while a check is Waiting or Running, and stops when the checks finish or after 75 minutes.

## Deb build and Post-deploy backup

Deb build is `deploys.build_time`, read from `build-info.json` by `crok update`. It needs no extra recording. Post-deploy backup is the first non-`pre-update` dump in `/var/lib/crok/backups` taken after the production install. The 2:30 AM nightly dump fills it. For an immediate fill, run `crok backup --label post-<sha>` after the deploy.

## Migration

CI checks need no migration. Run and check rows use the existing `ci-*` stages in `pipeline_live_events`, with ids `run:<run id>:<stage>` and `chk:<sha>:<stage>`.

`migrations/0255_pipeline_live.sql` creates `pipeline_live_events`. `0254` is unused. The down file is `migrations/down/0255_pipeline_live.sql`. `crok migrate` does not run the down file. Applying it drops the live events and leaves deploy history and coder jobs in place.

`0261` turns on and forces row security for `pipeline_live_events`. The table has no shop. Its policy allows a row only when the transaction sets `crok.install_scope = 'on'`. The webhook receiver and the Live board read run inside `withInstallScope` (`src/lib/shop-scope.ts`). A shop transaction never sets it, so a shop desk cannot read or write the install's pipeline log.

## Runners tab

Diagnostics > Deploys > Pipeline > Runners shows the Forgejo CI runners, refreshed on demand (see Runner refresh) and pushed over the same stream as Live. Nothing new is stored: the runner board lives in server memory and is rebuilt on every refresh.

- **Tiles:** one per runner: name, where it lives, and Busy, Idle, Offline, Not registered (named in the map but not known to Forgejo) or Unknown.
- **Running now:** every job Forgejo reports as running, with workflow, job name (for example `Tests (2/3)`), PR number or branch, and a live elapsed clock.
- **Recent jobs:** up to 12 jobs that finished in the last 3 hours, with result and duration, so fan noise can be matched to work after the fact.

Forgejo 15 does not say through its API which runner took which job, so jobs are listed beside the runners, not inside a tile.

**Where each runner lives** comes from `CROK_PIPELINE_RUNNER_MAP` (optional, not a secret), as `name=where` pairs separated by semicolons. Unset means:

`crok-ci-fj=the deploy container node2;crok-ci-2-fj=CI container 2 node2;crok-ci-3-fj=CI container 2 node2;crok-ci-4-fj=CI container 4 node1;crok-ci-5-fj=CI container 5 node1;crok-ci-6-fj=CI container 6 node1`

**Token.** The jobs come from `GET /repos/{owner}/{repo}/actions/tasks`, which the existing read-only `CROK_FORGEJO_READ_TOKEN` (scope `read:repository`) already allows. Runner state comes from `GET /repos/{owner}/{repo}/actions/runners`. Forgejo only answers that for a user who owns the repository: for `crok/CROK`, a member of the crok organization's Owners team, or a site admin. The token scope stays `read:repository`; no write scope is needed. Without that, Forgejo answers 403, the tiles show the map with state Unknown, and a note says why. Jobs still show.

**Organization runner token (optional).** When the runners are registered on the organization, give CROK a second, narrower secret instead of an owner-level repository token: `CROK_FORGEJO_RUNNER_TOKEN`, scope `read:organization`, from a service account that is an owner of the organization. With it set, the Runners tab reads `GET /orgs/{owner}/actions/runners` (the owner is the owner in `CROK_FORGEJO_REPO`, default `crok`) and `CROK_FORGEJO_READ_TOKEN` is no longer used for runners. It goes to the same Forgejo origin, with the same TLS pin and timeout, and is never logged or returned. Put it in `/etc/crok/env.d/forgejo-webhook.env` (mode 640 `root:crok`) with an editor, then `systemctl restart crok`; `crok doctor` lists it as set without printing it. Unset means the behavior above. To turn it off, remove the line and restart.


### Runner status feed (no admin token on CROK)

Forgejo only shows runner state to an owner of the repository or organization, or a site admin. Instead of giving CROK that power, a small pusher on the Forgejo container (the Forgejo container) reads the runner list with its own read-only admin-scoped token and POSTs only a signed list of `{name, status, busy, last_online}` to CROK. CROK holds the shared HMAC secret and nothing from Forgejo that can change anything.

- **Endpoint:** `POST /api/pipeline-runner-status`. Off (404) while `CROK_RUNNER_STATUS_SECRET` is unset. Body capped at 16 KB (413). No other auth: the request is accepted only with `X-Crok-Signature: sha256=<HMAC-SHA256 of the raw body>` (401 otherwise, constant-time compare). The body is `{"v":1,"ts":<unix seconds>,"runners":[…]}`; `ts` is inside the signed body and must be within 60 s of the CROK clock (401) and newer than the last accepted snapshot (409). Bad JSON is 400, a bad schema 422, more than 30 requests a minute from one address 429.
- **Storage:** the latest snapshot lives in server memory only (no table, no migration). A restart empties it and the next push (within 10 s) refills it.
- **Runners tab:** a fresh snapshot sets each tile to Busy, Idle or Offline; a runner in the map but not in the snapshot is Not registered. A snapshot older than 60 s turns every tile **Unknown (status feed stale)**, and the page says how long ago the last push was. The jobs table is unchanged and still comes from the read-only token. A board that Forgejo itself reported to a runner refresh (a token that may list runners) is left alone.
- **Pusher:** `ops/forgejo-runner-status/` (Python 3 standard library, systemd loop service, every 10 s). Settings in `/etc/crok-runner-status/env`; the Forgejo token in `/etc/crok-runner-status/token` and the shared secret in `/etc/crok-runner-status/secret`, both mode 600 root. The pusher refuses a token or secret file that group or others can read, never prints either, and sends nothing when Forgejo cannot be read, so a broken pusher shows as stale rather than wrong.
- **Token scope:** the narrowest that works for where the runners are registered. `FORGEJO_SCOPE=admin`: `read:admin` (site admin service account, covers instance, organization and repository runners). `org`: `read:organization` (owner of the crok organization). `repo`: `read:repository` (owner of crok/CROK). Never a write scope, and never mrb-ops or sbot.
- **Prod:** `CROK_RUNNER_STATUS_SECRET` in `/etc/crok/env.d/runner-status.env` (mode 640, root:crok), then restart `crok`. Same value as the `secret` file on the Forgejo container.
# Deploy events

CROK's /deploys Day timeline draws every working period as a bar with a real start and end. Most bars come from data CROK already has (Forgejo PR and CI times, `deploys` / `deploy_steps` written by `crok update`). Four kinds of work happen outside those sources, so the deploy host reports them to **POST /api/deploy-events**:

| stage | what it covers |
| --- | --- |
| `deb` | the .deb build |
| `staging-checks` | the checks run on staging |
| `staging-login-check` | the logged-in check on staging |
| `prod-login-check` | the logged-in check on prod |
| `banner-on` | the site banner while it is up |
| `banner-off` | the banner being taken down |

Waiting for the owner's merge word is idle time. It is drawn as a dashed "Idle: waiting for merge OK" outline, never as a work bar, and nothing is reported for it.

## Setup (prod only, needs the owner's OK)

1. Create `/etc/crok/env.d/deploy-events.env`, mode 640, owner root:crok, containing `CROK_DEPLOY_EVENT_TOKEN=<long random value>`. Mount it only in the prod app container.
2. Restart the app. Until the variable is set the endpoint answers 404.
3. Apply migration 0278 (creates `pipeline_stage_events`). Until it is applied the endpoint answers 503.

Staging has its own database, so events posted to prod show on prod's timeline only.

## Request

```
curl -sS -X POST "https://<CROK-HOST>/api/deploy-events" \
  -H "Authorization: Bearer $CROK_DEPLOY_EVENT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"sha":"<merge commit sha, 7-40 hex>","stage":"deb","phase":"start","at":"2026-12-14T20:40:00Z","run":"1","actor":"mrs-b","note":""}'
```

When the stage finishes, send the same `sha`, `stage` and `run` with `"phase":"end"` and `"status":"ok"` (or `"failed"`).

| field | rule |
| --- | --- |
| `sha` | required, 7-40 lowercase hex |
| `stage` | required, one of the stages above |
| `phase` | required, `start` or `end` |
| `at` | optional ISO time; default is now. Rejected if more than 5 minutes in the future or older than 30 days |
| `status` | `ok` (default) or `failed`; only used on `end` |
| `run` | optional, up to 40 of `A-Za-z0-9._-`; use it when a stage runs twice for one sha (a retry) |
| `actor`, `note` | optional, up to 64 and 200 characters |

Responses: 200 `{"ok":true,"stored":true|false,...}`, 400 bad JSON, 401 bad token, 404 token not configured, 405 not POST, 413 over 4096 bytes, 422 bad field (the message names it), 429 more than 60 per minute, 503 migration not applied. The first write for a given sha, stage, run and phase wins; a repeat answers 200 with `"stored":false`, so retrying is safe.

## How the timeline reads these

- A start with no end shows as a running bar up to now. Nothing is marked done until its end event arrives.
- A start with no end after 6 hours shows as an unknown mark ("No end event was recorded").
- An end with no start (an old record) shows as a single tick.

## Dumps and installs

Staging and prod dumps and installs come from `crok update`, which records `deploy_steps`. `scripts/deploy-record.mjs step` now accepts `--started-at` and `--finished-at` (ISO times) so the dump and migrate steps keep their real start and end. A package built before this change records them as one moment; the effect starts with the next package install.

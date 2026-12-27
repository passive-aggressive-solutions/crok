# CROK maintenance-page Worker

A Cloudflare Worker that shows a scheduled-maintenance page when a CROK
origin is down, or when maintenance is forced for a hostname. It lives
only under `infra/maint-worker/`. Merging this PR does not deploy it and
does not change app code, migrations, or live traffic.

`MAINT_FORCE` defaults to `off`. In that mode the Worker forwards each
request to the origin with no buffering, caching, or retries. If the
origin responds with 502, 503, 504, 520–527, or 530, or if the fetch
throws, the Worker returns a 503 maintenance page (or a small JSON body
for non-GET/HEAD requests and for `Accept: application/json`). Every
other origin response, including 3xx and Access redirects, is returned
untouched.

The Worker does not read or change `CF_Authorization` or any cookie
other than the optional bypass cookie described below.

## Deploy

Ops deploys from `main` after an owner OK, from this directory:

```bash
wrangler deploy
```

Supply the Cloudflare account at deploy time (`CLOUDFLARE_ACCOUNT_ID`
or `wrangler deploy --account-id`). Do not commit an account id, an API
token, or any secret.

The owner types the bypass secret themselves (it is never committed):

```bash
wrangler secret put MAINT_BYPASS
```

The Workers free plan includes 100,000 requests per day. Every request
on a routed hostname counts, including passthrough, so confirm daily
volume or use a paid plan before this goes live.

## Force maintenance on, and off

`MAINT_FORCE` is a Worker variable, not a secret. The default is `off`.
To force the maintenance page on one or more hostnames, set it to a
comma-separated list and deploy, for example:

```bash
wrangler deploy --var MAINT_FORCE:app.crok.us.com,crok.us.com
```

Or edit `[vars] MAINT_FORCE` in `wrangler.toml` and run `wrangler deploy`.

To turn forcing off, set `MAINT_FORCE` back to `off` and deploy:

```bash
wrangler deploy --var MAINT_FORCE:off
```

`MAINT_ETA` is an optional short phrase shown on the page (it is
HTML-escaped). If it is empty, the page says the service is expected
back shortly.

## Bypass cookie for testing

When a hostname is in `MAINT_FORCE`, a request still goes to the origin
if the cookie `crok_maint_bypass` equals the `MAINT_BYPASS` secret. If
that secret is unset, the bypass never works.

In a browser on the HTTPS host you are testing, set the cookie (replace
the value with the secret the owner set; do not paste the secret into
chat or into this repo):

```javascript
document.cookie = "crok_maint_bypass=<secret>; path=/; secure; samesite=lax";
```

Then reload. To clear it:

```javascript
document.cookie = "crok_maint_bypass=; path=/; secure; samesite=lax; max-age=0";
```

## Rollback

`wrangler delete`, or remove the routes in the Cloudflare dashboard (or
from `wrangler.toml` and redeploy). The origin servers are not changed
by this Worker, so they keep serving as they did before the deploy.

## Tests

These tests are not registered in the app CI runner. Run them locally:

```bash
node --test infra/maint-worker/worker.test.mjs
```

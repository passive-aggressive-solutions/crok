# Pipeline metrics

Diagnostics → Deploys → Pipeline is owner and admin only. Signed-out calls are 401. Signed-in people who are not the install owner, and not an Owner or Admin of that owner's shop, are 403. Nothing on this screen is reachable without a session.

Times on the page are this device's clock. The screen does not label a zone.

## Environment files

Production and staging keep the values in:

- `/etc/crok/env.d/forgejo-webhook.env`
- `/etc/crok/env.d/pve-metrics.env`
- `/etc/crok/env.d/pipeline-peer.env`

`crok.service` and `crok-worker.service` already load every file with:

```
EnvironmentFile=-/etc/crok/crok.env
EnvironmentFile=-/etc/crok/env.d/*.env
```

The leading `-` means a missing file is not fatal. `packaging/lib/load-env.sh` sources `crok.env`, then `/etc/crok/env.d/*.env` in lexical order. A later file wins. `forgejo-webhook.env`, `pve-metrics.env`, and `pipeline-peer.env` need no extra unit line. Mode 640, `root:crok`, on production and on staging. Restart `crok` after adding them.

The hourly sample job runs inside the `crok` process. It starts about 20 seconds after the database is ready, then once an hour. It does not use `crok-cron`.

Empty values and `CHANGE_ME` count as unset.

| Name                        | File                    | Missing means                                                                                                       |
| --------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `CROK_FORGEJO_READ_TOKEN`   | `forgejo-webhook.env`   | PR opened, CI, Merge and Lead time say `Forgejo timings not configured`. Deploy stages, dumps, and Deb build still show. Never log this value. |
| `CROK_FORGEJO_RUNNER_TOKEN` | `forgejo-webhook.env`   | Optional secret, scope `read:organization`. Used only for the Runners tab's organization runner list. Unset means the repository runner list is read with `CROK_FORGEJO_READ_TOKEN`. Never log this value. |
| `CROK_FORGEJO_URL`          | `forgejo-webhook.env`   | Optional. Unset means `https://192.0.2.27`. Origin only (`https://git.example.com` is the same host). |
| `CROK_FORGEJO_REPO`         | `forgejo-webhook.env`   | Optional. `owner/name`. Unset means `crok/CROK`. |
| `CROK_FORGEJO_TLS_FINGERPRINT` | `forgejo-webhook.env` | Needed while Forgejo's certificate is self-signed. SHA-256 of that certificate. Public, not a secret. |
| `CROK_PVE_HOSTS`            | `pve-metrics.env`       | Host charts say `Proxmox metrics are not configured`.                                                               |
| `CROK_PVE_TOKEN_ID`         | `pve-metrics.env`       | Pipeline cannot sign in to Proxmox, so host charts stay empty.                                                      |
| `CROK_PVE_TOKEN_SECRET`     | `pve-metrics.env`       | Same as the token id. Never log this value.                                                                         |
| `CROK_PVE_TLS_FINGERPRINTS` | `pve-metrics.env`       | Pipeline refuses Proxmox hosts that do not have a pinned certificate.                                               |
| `CROK_BACKUP_DIR`           | `install.env` (already) | Post-deploy backup says `No backup since the install yet` until a `.dump` here is newer than the production install. |
| `CROK_PIPELINE_PEER_TOKEN`  | `pipeline-peer.env`     | Staging lanes say `Staging not linked` until this bearer is set on both servers.                                   |
| `CROK_PIPELINE_PEER_URL`    | `pipeline-peer.env`     | Production cannot read staging, so staging lanes say `Staging not linked`.                                         |
| `CROK_PIPELINE_PEER_TLS_FINGERPRINT` | `pipeline-peer.env` | The staging link uses the system trust store. Set this when staging uses a self-signed certificate.          |
| `CROK_FORGEJO_WEBHOOK_SECRET` | `forgejo-webhook.env` | Live does not accept Forgejo webhooks. Push, pull request, and check events stay unreported. See `docs/pipeline-live.md`. |

`CROK_GITHUB_TOKEN` in `integrations.env` is a different token. It is contents read for commits waiting on main. Pipeline does not use it.

## Forgejo

The repository of record is Forgejo `crok/CROK` at https://192.0.2.27. https://git.example.com is the same host. Commit links on Deploys use that Forgejo URL (`CROK_COMMIT_BASE` can select git.example.com or the mirror).

## Where each stage time comes from

| Stage | Source |
| --- | --- |
| PR opened | Forgejo `GET /repos/{owner}/{repo}/commits/{merge sha}/pull`, field `created_at`. The deployed commit is matched to its pull request by the merge commit SHA (squash merge). |
| Merge | Same response, `merged_at`. |
| CI | Forgejo `GET /repos/{owner}/{repo}/actions/runs?head_sha={sha}`: each run's `started` to `stopped`. Read for the pull request head (before the merge) and for the deployed merge commit (CI on main after the merge). |
| Deb build | The package build time stored with the deploy row (`deploys.build_time`, from `build-info.json` `buildTime`). It is one instant, so the bar is a mark with no length. |
| Staging and Prod dump, install | `deploy_steps` rows written by `crok update`. |
| Post-deploy backup | The first `.dump` in `CROK_BACKUP_DIR` after the production install (below). |
| Lead time | PR opened to the end of the production install step. |

All reads are GET. The token is sent in a header, only to the configured Forgejo origin, and is never logged or returned to the browser. Results are cached in memory for 60 seconds. The token needs repository read only (Forgejo: repository Read, nothing else). The same token turns on the per-check Live board (`docs/pipeline-live.md`). GitHub is not called.

If Forgejo refuses the token the page says `Forgejo refused the read. Check CROK_FORGEJO_READ_TOKEN.` If it does not answer it says `Forgejo did not answer.` A commit with no pull request (a direct push, or a deploy older than the Forgejo move) says `No pull request found for this commit` on PR opened and Merge.

### Token

Create it as a service account that can read `crok/CROK`, not a person's account (User settings → Applications). Scope: **repository: Read** and nothing else. The calls above need no write access and no admin scope. Runner names are not read: Forgejo's run list does not name the runner, so the CI runners strip shows one `Forgejo Actions` entry.

Responses are cached for about 60 seconds.

The Deb build lane is a mark at the package build time stored on the deploy row. It is empty for a deploy that was recorded without a build time (a `deb` with no `build-info.json`). Dump and install come from the `deploys` and `deploy_steps` tables written by `crok update`.

## Staging on the other server

Staging (the staging container) has its own database, so production cannot see its `deploys` rows. Every CROK instance serves `GET /api/pipeline-peer` for the other one. The route is not an owner session. It is a machine bearer.

Unset, empty, and `CHANGE_ME` answer 404, before the bearer is compared. A wrong bearer answers 401. The compare hashes both sides with SHA-256 and then uses a constant-time check, so the length of the token is not a signal. A match answers 200:

```json
{ "rows": [{ "sha": "", "stage": "backup", "start": "", "end": "", "rc": "ok", "dump": "crok-20260301-171000.dump" }] }
```

`stage` is `backup`, `install`, or `rollback`. `rc` is that step's status. `dump` is the backup file name, and only when it ends in `.dump`. There is no log text, no path, and no other column. At most 40 deploys and 80 rows.

Production calls `CROK_PIPELINE_PEER_URL` (the staging `https://` origin) with the same token. Plain `http://` is refused, so the bearer is not sent in the clear. When staging uses a self-signed certificate, set `CROK_PIPELINE_PEER_TLS_FINGERPRINT` to its SHA-256 (colon hex or plain hex). The pin is checked the same way as Proxmox, before the token is written. A fingerprint that is not 64 hex digits does not send the token. With no fingerprint, the system trust store is used.

If the peer is unset or unreachable, the staging lanes say `Staging not linked`, with the hint that this server cannot read the staging deploy history. They do not say `Not recorded`. When this server already has staging rows, it uses those and does not call the peer.

## Post-deploy backup

The lane does not read pgBackRest. It uses the first `.dump` in `CROK_BACKUP_DIR` created after the production install step finished. `backup.sh` names files `crok-YYYYMMDD-HHMMSS[-label].dump` with a UTC instant (`date -u`). The screen shows that instant on this device's clock. A name without that stamp uses the file's modification time. Names containing `pre-update` are the pre-deploy dump and are skipped. If none is newer than the install, the lane says `No backup since the install yet` and fills when the next backup runs (the nightly one). To fill it right away, run `crok backup --label post-<sha>` after the deploy. The label must not contain `pre-update`.

## Proxmox

API token with the PVEAuditor role, or `VM.Audit` and `Sys.Audit`. Read-only. Example id: `crok-metrics@pve!crok`.

Header: `Authorization: PVEAPIToken=<id>=<secret>`.

`CROK_PVE_HOSTS` is a comma-separated list of `https://` base URLs, port included (`https://node1.example:8006,https://node2.example:8006`). node1 and node2 are one cluster, so `GET /api2/json/cluster/resources?type=vm` from any host lists every container. Hosts are tried in list order. A dead host, a TLS mismatch, or a 5xx moves to the next. A 401 or 403 stops and says the token was refused. Plain `http://` hosts are ignored.

`CROK_PVE_TLS_FINGERPRINTS` is one SHA-256 per host, in the same order, separated by commas. Each value is colon-separated hex or plain hex, any case. Colons are inside a fingerprint, so the list itself is comma-separated, not colon-separated. `host=fingerprint` is also accepted when the host is the URL hostname. A host with no fingerprint is left out. Certificate verification is not turned off for the process. Each socket is checked against its pin before the token is sent. A mismatch returns no HTTP response.

Discovery uses the cluster list. Container ids are not hardcoded. Per-node `GET /api2/json/nodes` and `GET /api2/json/nodes/{node}/lxc` run only when every host fails the cluster call.

Live sample:

- `GET /api2/json/nodes/{node}/lxc/{vmid}/status/current` — `status`, `cpu` (0–1 fraction of guest `cpus`), `mem`, `maxmem`, `cpus`, `uptime`, `name`.
- `GET /api2/json/nodes/{node}/lxc/{vmid}/rrddata?timeframe=hour|day|week&cf=AVERAGE` — `time` (epoch seconds), `cpu`, `maxcpu`, `mem`, `maxmem`, `disk`, `maxdisk`, `diskread`, `diskwrite`, `netin`, `netout`. `timeframe=day` is about 70 points at about 30 minutes. Missing points and `NaN` stay gaps. Charts do not carry the previous value across a gap.
- Node `status` and `rrddata` for the node total line.

CPU on the chart is cores (`cpu × maxcpu`, or `cpu × cpus` for the live reading). Memory is GB (1024³).

## Names and the CI pool

The Names segment saves a display name, role, and hide flag. Discovery still decides which containers exist. Until someone saves a row, the fallback map below supplies the name and role. Role `other` is hidden until Show other is on.

| VMID | Hostname     | Node | Cores | Memory    | Role                                           |
| ---- | ------------ | ---- | ----- | --------- | ---------------------------------------------- |
| 871  | crok-app     | node1 | 4     | 16160 MiB | prod app                                       |
| 872  | crok-db      | node1 | 4     | 8192 MiB  | prod db + pgBackRest                           |
| 873  | crok-staging | node2 | 4     | 4096 MiB  | staging app + db                               |
| 874  | crok-deploy  | node2 | 6     | 10240 MiB | ci-runner (crok-ci, crok-deploy)               |
| 881  | crok-ci      | node2 | 10    | 10240 MiB | ci-runner (crok-ci-2, crok-ci-3)               |
| 882  | crok-ci-4    | node1 | 8     | 8192 MiB  | ci-runner                                      |
| 883  | crok-ci-5    | node1 | 8     | 8192 MiB  | ci-runner                                      |
| 884  | crok-ci-6    | node1 | 8     | 8192 MiB  | ci-runner                                      |
| 811  | files        | node2 | 2     | 2048 MiB  | other, hidden by default, not on the code path |

The CI runners in that map are 40 cores and 44 GiB. The Hosts segment shows runner capacity against the live CI pool (sum of discovered ci-runner `maxcpu` and `maxmem`) and against each node's CPU and memory totals. CI helpers stacks only the ci-runner containers so their share of the node line is visible. Deploy starts in the selected window are marks on the chart.

## Live

The Live segment is the last 24 hours, pushed over a server stream. Setup, the webhook, and `CROK_FORGEJO_WEBHOOK_SECRET` are in `docs/pipeline-live.md`. The Stages, Hosts, and Names segments are unchanged. Migration `0255_pipeline_live.sql` stores webhook events. `0254` is left unused.

## History past the RRD window

Migration `0152_lxc_metric_hours.sql` adds `lxc_metric_hours` and `lxc_labels`. Each hour stores `ts`, `node`, `vmid`, `cpu_avg`, `cpu_max` (cores), `mem_avg`, `mem_max`, and `maxmem` (bytes). The in-process job upserts those hours and deletes rows older than 90 days. The week chart prefers those hourly rows when they exist. Hour and day prefer live RRD. No request path creates or alters tables.

## CROK guest membership

Diagnostics > Cluster and Pipeline (Hosts and Names) list a Proxmox guest only when it is a signed CROK member. A VMID range is not trusted. The 800 range is a habit, not a rule the server checks.

### The membership line

A member guest carries one line in its Proxmox notes (the Notes panel, `description` in the guest config):

```
crok-member: v1.<base64url payload>.<base64url signature>
```

The payload names the Proxmox cluster, the VMID, the guest type (`lxc` or `qemu`), the CROK module, its version, and the time it was signed. The signature is Ed25519 over a fixed canonical string built from those fields (`src/lib/guest-membership-core.ts`). The line copied onto another guest fails because the VMID, type, or cluster no longer match. Editing any field breaks the signature. Other text in the notes is kept.

### Who sees what

The filter runs on the server (`filterGuests` in `src/lib/guest-membership-rules.ts`). Non-member guests are not sent to anyone else's browser.

| Viewer | Key configured and notes read | Key not configured, or notes cannot be read |
| ------ | ----------------------------- | ------------------------------------------- |
| Anyone with Diagnostics access | Members only | No guests, with a notice |
| Software owner | Members. Non-members too when **Show non-CROK guests** is on (off by default, kept on that device). Non-members are marked `Non-CROK`. | Every guest, with a warning |

A guest whose notes cannot be read is treated as not a member. Notes are read with the read-only metrics token (`VM.Audit` is enough) and cached for one minute. Pipeline's saved hourly samples are filtered with the same rule. When Proxmox is unreachable the samples are not shown to anyone but the software owner, because membership cannot be checked.

### Signing and revoking

Diagnostics > Cluster > **CROK membership** (software owner only) lists every guest with its check: member, unsigned, invalid (and why), or unreadable. Pick guests, set the module name and version, and choose **Sign selected** or **Revoke selected**. Both spend a `cluster.membership` step-up grant first (`docs/mfa-step-up.md`). Signing replaces any old membership line. Revoking removes it. Each change writes one line to the company change log. Nothing is signed automatically. Existing guests are added by the owner through this list.

`crok admin guest-members keygen --out DIR` writes a new key pair. `crok admin guest-members check` says whether the public key, the signing key file, and the notes token are set and agree, without printing a value. Listing, signing, and revoking are not offered on the command line: listing is on the card, and sign and revoke need the step-up.

### Setup

1. On the app container, as root: `crok admin guest-members keygen --out /etc/crok/guest-member`. It writes `signing-key.pem` (mode 600) and `public-key.txt`, and prints only the public key and the two lines to add. It refuses to overwrite.
2. `chown root:crok /etc/crok/guest-member/signing-key.pem && chmod 640 /etc/crok/guest-member/signing-key.pem`, so the service can read it.
3. In `/etc/crok/env.d/guest-membership.env` (mode 640, `root:crok`): `CROK_GUEST_MEMBER_PUBLIC_KEY=<public key>` and `CROK_GUEST_MEMBER_SIGNING_KEY_FILE=/etc/crok/guest-member/signing-key.pem`.
4. In Proxmox, make a role with `VM.Audit` and `VM.Config.Options` only, a token for it (privilege separation on), and grant the role on `/vms`. Put the token in the same file as `CROK_PVE_MEMBER_TOKEN_ID` and `CROK_PVE_MEMBER_TOKEN_SECRET`. The hosts and pinned fingerprints are the `CROK_PVE_*` values above.
5. Run `crok admin guest-members check`, then restart `crok`. Then sign the CROK guests from Diagnostics > Cluster.

The key pair belongs to one install. Staging uses its own pair, or its public key only (verify without signing). The signing key never leaves the server, is not in the repository, and is not logged or returned by any API. To rotate, make a new pair, swap both values, restart, and sign the guests again.

| Name | File | Missing means |
| ---- | ---- | ------------- |
| `CROK_GUEST_MEMBER_PUBLIC_KEY` | `guest-membership.env` | Membership is not configured. Only the software owner sees guests. |
| `CROK_GUEST_MEMBER_SIGNING_KEY_FILE` | `guest-membership.env` | Sign is off. Verification still works. |
| `CROK_PVE_MEMBER_TOKEN_ID` | `guest-membership.env` | Sign and revoke cannot write notes. |
| `CROK_PVE_MEMBER_TOKEN_SECRET` | `guest-membership.env` | Same. Never log this value. |

Limits: anyone who can edit notes in Proxmox can put back a line that was revoked on the same guest (there is no revocation list). A guest destroyed and re-created with the same VMID and type keeps nothing, because its notes are new.

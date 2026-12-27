# Closed-network kit (runbook)

How to run a CROK install and its local AI coder with **no internet connection**. This page only
describes the steps. Nothing in the kit is applied by CI or by a deploy, and every script is a dry run
until it is given `--apply` or `--run`. Scripts live in `infra/closed-network/`.

All tools are open source: npm, Node.js, Verdaccio (MIT), skopeo (Apache-2.0), Ollama (MIT),
iproute2 (`ss`), and util-linux (`unshare`).

## What has to be local

| Need | Local source |
|---|---|
| App code and build | the bundle's `app/` (built output) and `app-src/` (migrations, scripts, lockfile) |
| npm packages | the bundle's `npm-cache/`, or a Verdaccio mirror with no uplink |
| Container images (office, video, scan, etc.) | the bundle's `images/*.tar` (OCI archives, load with `skopeo copy oci-archive:… containers-storage:…` or `docker load`) |
| AI models | the bundle's `models/` copied into the Ollama models folder on the GPU host |
| Database, mail, file scan | already self-hosted on the install (PostgreSQL, the local mail relay, ClamAV with a local signature mirror) |
| Time | a LAN NTP server (the firewall, or chrony on one host) |

## 1. Build the bundle (connected build host)

```sh
infra/closed-network/build-offline-bundle.sh                 # read the plan first
infra/closed-network/seed-verdaccio.sh --apply --storage /srv/verdaccio-storage   # optional npm mirror
infra/closed-network/build-offline-bundle.sh --apply --out /srv/crok-bundle-<sha> \
  --images images.txt --models /usr/share/ollama/.ollama/models --verdaccio /srv/verdaccio-storage
cd /srv/crok-bundle-<sha> && sha256sum -c SHA256SUMS
```

`images.txt` is one image reference per line, pinned by digest where possible. Carry the folder to
the closed network on removable media and run `sha256sum -c SHA256SUMS` again on arrival.

## 2. npm mirror on the closed network (optional)

Run Verdaccio with `infra/closed-network/verdaccio/config.yaml` (no uplink) over the copied
`verdaccio-storage/`, then on each build or coder machine:

```sh
npm config set registry http://<mirror-host>:4873/
```

Without a mirror, `npm ci --offline --cache <bundle>/npm-cache` works on its own.

## 3. Local AI coder and model gateway

The coder and CROK reach models only through the local gateway (see `infra/gpu-gateway/README.md`).
Copy `models/` into the GPU host's Ollama models folder, restart Ollama, then check:

```sh
infra/closed-network/check-model-gateway.sh --run --env-file /etc/crok/crok.env
```

It passes only when every model URL setting resolves to a private, loopback, or overlay VPN address,
answers `/api/tags`, and no cloud AI key name (xAI, OpenAI, Anthropic, Gemini, Groq) is set. Key values
are never printed.

## 4. Prove nothing reaches out

```sh
infra/closed-network/verify-no-egress.sh --run --env-file /etc/crok/crok.env \
  --bundle /srv/crok-bundle-<sha> --watch 600
```

- **Settings:** every URL setting must point at a private address.
- **Install:** `npm ci` runs inside `unshare -rn` (a namespace with no network at all) from the bundle cache.
- **Running app:** for `--watch` seconds, every established TCP connection is sampled with `ss`; any public peer fails the check.
  Use the app and the coder normally during the window (open estimates, run a chat, run a coder job).
- **DNS:** reports whether a public name resolves. On a closed network it should not.

The script changes nothing: no firewall rule, no service, no file outside a scratch folder.

## 5. Recommended with the kit

- Turn on **LAN-only mode** (My settings > Security) so the app itself refuses anything outside the local networks. See [lan-only.md](lan-only.md).
- Turn on the **Diagnostics > Alerts** rules for health checks, disk, and backup age. Alert email uses the local system mail relay.
- Keep the firewall's default outbound policy at deny for the CROK and coder hosts. That change is made by hand on the firewall, not by this kit.

## Rollback

Nothing is installed by the kit. To go back to a connected setup, point npm back at the public
registry (`npm config delete registry`) and stop the Verdaccio service if one was started by hand.

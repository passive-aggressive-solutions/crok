# Coder container egress allowlist (the coder container)

The local coder runner (the coder container on node1) should reach two things: the GPU gateway that serves the local model, and Forgejo, where it pushes a branch and opens a pull request. This folder limits its outbound network to that list, plus DNS. It runs on the Proxmox host, in an nftables `bridge` table that matches the container's host-side interfaces, so nothing inside the container (root included) can turn it off.

Nothing here is applied by CI, a merge, or a deploy. Each step below needs the owner's OK.

| File | What it is |
| --- | --- |
| `coder-egress.sh` | Renders, checks, loads, or removes the table. `render` changes nothing. |
| `coder-egress.env.example` | Settings. Copy to `/etc/crok/coder-egress.env` on node1. No secrets. |
| `crok-coder-egress.service` | Loads the table at boot (log mode until changed). |

## Allowed by default

| Destination | Why |
| --- | --- |
| 192.0.2.31:11443 (TCP) | GPU gateway: the only model the runner calls |
| 192.0.2.27:443 (TCP) | Forgejo: fetch main, push `coder/<id>`, open the pull request |
| 192.0.2.1:53 (UDP and TCP) | DNS |
| replies to connections that came in | `CODER_CONNTRACK=1` (console and host SSH keep working) |

Everything else is logged with the prefix `crok-coder-egress:`. In log mode it still passes. In enforce mode it is dropped.

## Decisions before enforce mode

1. **Queue poll.** The runner polls CROK for jobs at `https://crok.us.com` (443). Today that leaves through the internet. Options: (a) resolve `crok.us.com` to the LAN address through the local DNS override and set `CODER_QUEUE=192.0.2.32:443`, after allowing the coder container to reach that address; (b) proxy the poll through the gateway host so the list stays at two destinations. Until one is chosen, enforce mode stops the queue.
2. **npm install per job.** Each job runs `npm ci` in a fresh worktree, which needs the npm registry. Options: a LAN package mirror (for example Verdaccio, open source) added with `CODER_EXTRA_TCP`, or a warm offline cache. Without one, enforce mode fails every job at the clean start.
3. **Package builds on the coder container.** If release packages are still built in this container, the build downloads Node.js and npm packages and copies the result to the servers. Move builds to another container first, or they fail in enforce mode.
4. **Aider install.** A one-time `pip install` needs the internet. Do it before enforce mode, or switch to off, install, then back.

Log mode is safe to run while these are open: it changes no traffic and shows exactly which destinations each job uses.

## Turn it on (node1, as root, owner's OK)

```sh
install -d -m 755 /root/crok-coder-egress
cp coder-egress.sh crok-coder-egress.service README.md /root/crok-coder-egress/
cp coder-egress.env.example /etc/crok/coder-egress.env    # edit if an address differs
sh /root/crok-coder-egress/coder-egress.sh render log     # read it
sh /root/crok-coder-egress/coder-egress.sh check log      # nft parses it, loads nothing
sh /root/crok-coder-egress/coder-egress.sh log            # log-first
journalctl -k -g crok-coder-egress --since -1h            # what would have been dropped
```

Run one coder job of each engine and read the log. When the only entries are the expected ones (see Decisions), switch to enforce:

```sh
sh /root/crok-coder-egress/coder-egress.sh enforce
cp /root/crok-coder-egress/crok-coder-egress.service /etc/systemd/system/
systemctl edit crok-coder-egress    # Environment=CODER_EGRESS_MODE=enforce
systemctl enable --now crok-coder-egress
```

## Demo

From the host: `pct exec <container-id> -- curl -sS -m 5 https://example.com` fails (timeout) and the kernel log shows a `crok-coder-egress:` line for it. `pct exec <container-id> -- curl -sS -m 5 -o /dev/null -w '%{http_code}\n' https://192.0.2.27/` still answers. A coder job still opens its pull request.

## Rollback

`sh /root/crok-coder-egress/coder-egress.sh off` removes the table at once. `systemctl disable --now crok-coder-egress` keeps it off after a reboot. Nothing else on the host or in the container changes.

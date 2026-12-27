# Volume agent, phase 5 (off-site replication + move)

After this PR deploys, Admin needs to refresh the agent script on each Proxmox host that already runs it, create the replica parent on node1, and set SSH from node2 to node1 for send|recv. No new env.d names. The only destroy is still pruning old automatic snapshots (the owner 2026-10-14).

## Refresh (both nodes that have the agent)

```bash
# From a checkout of this PR (or main after merge).
# Use the directory in the unit's ExecStart (systemctl cat crok-volume-agent.service).
# Do not guess /usr/local/bin or /usr/local/sbin.
# scripts/crok_http.py must be installed next to crok-volume-agent.py.
install -m 0755 scripts/crok-volume-agent.py scripts/crok_http.py "$EXEC_DIR/"
systemctl restart crok-volume-agent.timer
systemctl start crok-volume-agent.service
journalctl -u crok-volume-agent.service -n 40 --no-pager
```

## New on node1 (once)

```bash
zfs list tank/crok-replicas >/dev/null 2>&1 || zfs create tank/crok-replicas
```

This parent holds off-site copies only. Live volumes stay under `tank/crok` / `knox/crok`.

## Replica retention on node1

Sanoid may prune its own snapshots under `tank/crok-replicas`. It must not take snapshots there. Add a prune-only template and a recursive section:

```
[template_crok_replicas]
autosnap = no
autoprune = yes

[tank/crok-replicas]
use_template = template_crok_replicas
recursive = yes
```

Never snapshot replicas. A snapshot on `tank/crok-replicas` or a child blocks `zfs recv`. Leave `autosnap = no`. Do not run `zfs snapshot` on these datasets.

Keep `crok-repl-*` by hand. Sanoid's autoprune removes Sanoid's own `autosnap_*` names. Do not add a rule that destroys `crok-repl-*`. Those snapshots are the incremental base for the next recv. Delete one only by hand, and only when the next recv no longer needs it.

## SSH from node2 → node1 (once)

The agent on node2 runs `zfs send | ssh … zfs recv` with no shell. Use a dedicated key, BatchMode only.

The volume-agent unit must not set `ProtectHome` or `PrivateTmp`. Those give the oneshot a private mount namespace, so a dataset it creates is not mounted on the host after the unit exits. Leave `ProtectClock` unset too. It was not the mount bug: on systemd 252 it adds a clock device rule only when `DevicePolicy` or `DeviceAllow` is already set. Do not set `DeviceAllow=` or `DevicePolicy=`, because once any device rule exists only that list is allowed, and `/dev/zfs` is not on it. Keep the key, ssh config and known hosts under `/etc` anyway, not under `/root/.ssh`. The agent runs `ssh -F /etc/ssh/ssh_config`, so it does not read `/root/.ssh/config`. `/etc/ssh/ssh_config` still includes `ssh_config.d`:

| File | Purpose |
|---|---|
| `/etc/crok-volume-agent/repl_ed25519` | replication private key (0600, root) |
| `/etc/ssh/ssh_config.d/crok-volume-repl.conf` | `Host node1` entry pointing at that key |
| `/etc/ssh/ssh_known_hosts` | node1 host key (StrictHostKeyChecking=yes) |

The agent also passes `-i /etc/crok-volume-agent/repl_ed25519 -o IdentitiesOnly=yes` itself
when that file exists, so the config.d entry is a backup.

```bash
# On node2, as root:
install -d -m 700 /etc/crok-volume-agent
ssh-keygen -t ed25519 -N '' -f /etc/crok-volume-agent/repl_ed25519 -C crok-volume-repl
chmod 600 /etc/crok-volume-agent/repl_ed25519
# Install /etc/crok-volume-agent/repl_ed25519.pub on node1 for root (or a zfs-recv-capable user).
cat > /etc/ssh/ssh_config.d/crok-volume-repl.conf <<'EOF'
Host node1
    IdentityFile /etc/crok-volume-agent/repl_ed25519
    IdentitiesOnly yes
    BatchMode yes
    StrictHostKeyChecking yes
    UserKnownHostsFile /etc/ssh/ssh_known_hosts
EOF
ssh-keyscan -t ed25519 node1 >> /etc/ssh/ssh_known_hosts   # verify the fingerprint first
umask 077
grep -q CROK_REPLICA_SSH /etc/crok-volume-agent.env || echo 'CROK_REPLICA_SSH=root@node1' >> /etc/crok-volume-agent.env
chmod 600 /etc/crok-volume-agent.env
# Check the key the agent uses. Same -F as the agent, so /root/.ssh/config is not read.
# Do not add ProtectHome (that is the private mount namespace). Leave ProtectClock
# unset too. It does not by itself block /dev/zfs. Do not set DeviceAllow or DevicePolicy.
ssh -F /etc/ssh/ssh_config -o BatchMode=yes -i /etc/crok-volume-agent/repl_ed25519 -o IdentitiesOnly=yes root@node1 zfs list tank/crok-replicas
```

If replicate fails, the error now names each side with its return code, for example
`ssh/zfs recv rc=255 (ssh error; …): Permission denied (publickey).; zfs send rc=1: …`.

`/etc/crok-volume-agent.env` on node2 after this:

```
CROK_NODE=node2
VOLUME_AGENT_TOKEN=<same value as VOLUME_AGENT_TOKEN in /etc/crok/env.d. Any env.d/*.env file works. Production uses ingest.env. Put the name in only one file; systemd loads every env.d file and a later file wins.>
CROK_DESK_URL=https://crok.us.com
CROK_REPLICA_SSH=root@node1
```

node1 does not need `CROK_REPLICA_SSH` (it does not send off-site copies).

Test once by hand from node2 after the owner enables nightly copy or asks to replicate a small volume:

```bash
/usr/bin/python3 <ExecStart path>/crok-volume-agent.py
journalctl -u crok-volume-agent.service -n 40 --no-pager
zfs list -r tank/crok-replicas   # on node1
```

## What the agent does now

- Same as phases 3–4: create, resize, snapshot, clone-restore, auto snapshots, prune old auto snapshots only.
- New: `zfs send` / `zfs recv -u` for owner-approved **replicate** and **move**, and for nightly replicate when the policy is on.
- Replicate: node2 → `tank/crok-replicas/<child>` on node1. Live volume untouched. Incremental when a previous `crok-repl-*` snap is known.
- Move: send to another CROK parent (local on the same node, or SSH for cross-node). CROK then points the volume row at the new place. **The old dataset is never destroyed.**
- Stale `crok-repl-*` cleanup (the owner approved 2026-10-14 2:21 PM ET): failed attempts leave `crok-repl-<stamp>` snapshots on the source. Right after a **successful** nightly replicate, the agent deletes that dataset's other `crok-repl-<YYYYMMDDHHMM>` snapshots older than the one just sent, one `zfs destroy <ds>@<snap>` per call, never one with clones. The new base and anything newer stay. Nothing is deleted after a failure. On by default; set `CROK_REPL_CLEANUP=0` in `/etc/crok-volume-agent.env` to turn it off.
- Still never: destroy a dataset, destroy a manual snapshot, rename, rollback, mount, pct, pvesh, qm, `zfs recv -F`.

## UI

CROKPIT → Company Modules → Off-site copy and move:

- Nightly copy to Atlanta (per Nashville volume)
- Ask to replicate now (owner-approved)
- Ask to move (pick destination node/pool; owner-approved)

## Parents

| Node | Role | Parent |
|---|---|---|
| node1 | live | `tank/crok` |
| node1 | off-site replicas only | `tank/crok-replicas` |
| node2 | live | `knox/crok`, `tank/crok` |

# CROK storage agents (module volumes)

Two separate agents run on the Proxmox hosts. Keep them separate.

| Agent | What it may do | Token (site env var) | Runs |
|---|---|---|---|
| `crok-storage-report.sh` (phase 2) | **Read only**: `zpool list`, `zfs list`, posts usage | `STORAGE_AGENT_TOKEN` | every 5 min |
| `crok-volume-agent.py` (phases 3–5, 7) | create/resize; snapshot/clone-restore; send\|recv for off-site replicate and move; prune old auto snapshots only | `VOLUME_AGENT_TOKEN` | every 1 min |

The volume agent never destroys a dataset, renames, rolls back or mounts anything, never creates
parent datasets (except, in hosted mode, its own company parent `<root>/<slug>`; see
`volume-agent-phase7.md`), and never runs `pct`, `pvesh` or `qm`. Snapshots, clone-restore, send|recv
(replicate/move) and pruning old automatic snapshots are intentional (phases 4–5); see
`volume-agent-phase4.md` and `volume-agent-phase5.md`. Commands are
run as argv lists, not through a shell. A test (`src/lib/storage-usage-core.test.ts`) fails
the build if any of that changes.

## How a job flows
1. CROKPIT > Company Modules > Module volumes: a storage admin or the owner clicks **Ask to create** / **Ask to resize** (status `requested`).
2. The owner clicks **Approve** (or Reject). Only the owner can approve.
3. The agent on that node polls `GET https://crok.us.com/api/volume-agent?node=<node>` with `Authorization: Bearer $VOLUME_AGENT_TOKEN`. Approved jobs come back and are marked `running`.
4. The agent re-checks the job (pool on this node, dataset exactly one level under the fixed parent, 1 GB–1 PB quota, kind create/resize), runs the one command, and posts `POST /api/volume-agent?node=<node>` with `{id, ok, message, used, avail, quota}`. The job becomes `done` or `failed`; a created volume becomes `ready` (or `error`).
5. Every request, approval, rejection and agent result is written to the CROKPIT change log.

Repeats are safe: a create on a dataset that already exists with the same quota counts as done;
one that exists with a different quota is left alone and reported as failed. A shrink below
what is used is refused (CROK also refuses shrinking below used + 10%). A job stuck in
`running` for 15 minutes is handed out again.

## Fixed parent datasets
| Node | Pool | Parent (agent only works directly under this) |
|---|---|---|
| node1 (Atlanta) | tank (2× 4TB WD Red, 3.6 TB; Diagnostics card "node1 tank") | `tank/crok` |
| node2 (Nashville) | knox (files) | `knox/crok` |
| node2 (Nashville) | tank (NVMe; databases, mail) | `tank/crok` |

node1 has **no rpool**: its root is ext4/LVM and its only ZFS pool is `tank`. Both nodes
have a pool called `tank`, so parents are keyed **by node, then pool**, and every volume
record, job, usage report and pool card carries the node (`node1:tank` vs `node2:tank`). An
agent only ever acts on jobs for its own `CROK_NODE`, and the dataset `tank/crok/x` on node1
is a different dataset from `tank/crok/x` on node2.

These are hard-coded in both `scripts/crok-volume-agent.py` (`PARENTS`) and
`src/lib/storage-volume-jobs-core.ts` (`VOLUME_PARENTS`). A test keeps them in sync node by node.

## Install (Admin) — node2 first, then node1

Do node2 first and test one small create before doing node1.

1. **Create the parent datasets once, by hand** (the agent will not create them):
   ```sh
   # node2
   zfs list knox/crok >/dev/null 2>&1 || zfs create knox/crok
   zfs list tank/crok >/dev/null 2>&1 || zfs create tank/crok
   # node1 (later; its only pool is tank)
   zfs list tank/crok >/dev/null 2>&1 || zfs create tank/crok
   ```
2. **Copy the script and units** from the repo (`main` after the PR merges). Put both Python files in the directory named by `ExecStart` in the unit (`scripts/crok-volume-agent.service`, or `systemctl cat crok-volume-agent.service` when that unit is already installed). Do not guess `/usr/local/bin` or `/usr/local/sbin`. `scripts/crok_http.py` must sit next to `crok-volume-agent.py` (the agent imports it). The unit in this repo runs `/usr/local/bin/crok-volume-agent.py`; a host whose unit names another path uses that path.
   ```sh
   # EXEC_DIR is the directory of the python file in ExecStart.
   install -m 0755 scripts/crok-volume-agent.py scripts/crok_http.py "$EXEC_DIR/"
   install -m 0644 scripts/crok-volume-agent.service /etc/systemd/system/crok-volume-agent.service
   install -m 0644 scripts/crok-volume-agent.timer   /etc/systemd/system/crok-volume-agent.timer
   ```
   Needs only `python3` (stdlib) and `/usr/sbin/zfs`, both already on Proxmox. Runs as root (zfs needs it).
3. **Env file**, root-only:
   ```sh
   umask 077
   cat > /etc/crok-volume-agent.env <<'ENV'
   CROK_NODE=node2
   VOLUME_AGENT_TOKEN=<same value as VOLUME_AGENT_TOKEN in /etc/crok/env.d. Any env.d/*.env file works. Production uses ingest.env. Put the name in only one file; systemd loads every env.d file and a later file wins.>
   CROK_DESK_URL=https://crok.us.com
   ENV
   chmod 600 /etc/crok-volume-agent.env
   ```
   Use `CROK_NODE=node1` on node1. This token is **not** `STORAGE_AGENT_TOKEN`; do not reuse it.
4. **Test once by hand**, then enable the timer:
   ```sh
   /usr/bin/python3 <ExecStart path>/crok-volume-agent.py   # prints nothing when no jobs are approved
   systemctl daemon-reload
   systemctl enable --now crok-volume-agent.timer
   systemctl list-timers crok-volume-agent.timer
   journalctl -u crok-volume-agent.service -n 20
   ```
   A 401 means the token on the host and in env.d differ.
   `systemctl cat crok-volume-agent.service` must not show `PrivateTmp=`, `ProtectHome=`, or `ProtectClock=`. `PrivateTmp` and `ProtectHome` put `zfs create` in a private mount namespace and the mount is gone when the oneshot exits. `ProtectClock` stays unset, but it was not that bug: on systemd 252 it adds a clock device rule only when `DevicePolicy` or `DeviceAllow` is already set. Do not set `DeviceAllow=` or `DevicePolicy=`, because a device allow-list does not include `/dev/zfs`. After replacing the unit, `systemctl daemon-reload`.
5. **First real test**: in CROKPIT add a small planned volume, e.g. name `vol-test`, node2, Knox,
   default dataset `knox/crok/vol-test`, 1 GB. the owner asks to create and approves. Within a minute
   `zfs get quota knox/crok/vol-test` should show 1G, `zfs get -H -o value mounted knox/crok/vol-test` should show `yes`, and `findmnt -n -o SOURCE,FSTYPE -M /knox/crok/vol-test` should print exactly `knox/crok/vol-test zfs`. CROKPIT shows the job `done` and the volume `ready`. If `mounted` is `no`, or findmnt does not print that line, the job must be `failed` and the volume must not be `ready`. The mount doctor only checks `knox/crok/*-files` datasets CROK already has. It does not scan the rest of the pool.
   Remove the test dataset by hand afterwards if wanted (`zfs destroy` is deliberately not something CROK can do).

## Replica retention on node1

Sanoid may prune its own snapshots under `tank/crok-replicas`. It must not take snapshots there. Use a prune-only template and a recursive section:

```
[template_crok_replicas]
autosnap = no
autoprune = yes

[tank/crok-replicas]
use_template = template_crok_replicas
recursive = yes
```

Never snapshot replicas. A snapshot on `tank/crok-replicas` or a child blocks `zfs recv`. Leave `autosnap = no`. Do not run `zfs snapshot` on these datasets.

Keep `crok-repl-*` by hand. Sanoid's autoprune removes Sanoid's own `autosnap_*` names. Do not add a rule that destroys `crok-repl-*`. Those snapshots are the incremental base for the next recv. Delete one only by hand, and only when the next recv no longer needs it. The same notes are in `volume-agent-phase5.md`.

## Not in this phase
- Bind-mounting a dataset into a container (`pct set <ctid> -mpN …`) stays manual for Admin. The dataset mounts at its default ZFS mountpoint (`/knox/crok/<name>`).
- Delete of a dataset is never offered. Snapshots/restore: phase 4. Replicate/move: phase 5 (`volume-agent-phase5.md`). Hosted mode, per-company parents and company quota: phase 7 (`volume-agent-phase7.md`).

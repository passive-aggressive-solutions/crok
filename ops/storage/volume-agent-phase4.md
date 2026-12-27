# Volume agent, phase 4 (snapshots + restore)

After this PR deploys, Admin needs to refresh the agent script on each Proxmox host that already runs it (node2 today; node1 after its parent fix). No new env vars. No rollback. The only delete is pruning old automatic snapshots (approved by the owner 2026-10-14).

## Refresh (both nodes that have the agent)

```bash
# From a checkout of this PR (or main after merge):
install -m 0755 scripts/crok-volume-agent.py /usr/local/sbin/crok-volume-agent.py
install -m 0755 scripts/crok_http.py /usr/local/sbin/crok_http.py
systemctl restart crok-volume-agent.timer
# Optional one-shot check:
systemctl start crok-volume-agent.service
journalctl -u crok-volume-agent.service -n 40 --no-pager
```

`/etc/crok-volume-agent.env` is unchanged: `CROK_NODE`, `VOLUME_AGENT_TOKEN`, optional `CROK_DESK_URL`.

## What the agent does now

- Same as phase 3: `zfs create` / `zfs set quota=` under the fixed parents only.
- New: `zfs snapshot <ds>@<name>` for owner-approved "snapshot now" jobs and for schedule.
- New: `zfs clone -o quota=… <ds>@<snap> <sibling>` for owner-approved restore. The live volume is never rolled back.
- New: after each poll, report the snapshot list for every ready CROK volume on this node.
- New: prune old automatic snapshots beyond the keep counts (see below), reported to CROK and logged in the CROKPIT change log.
- Still never: destroy a dataset, destroy a manual snapshot, rename, rollback, send, recv, mount, pct, pvesh, qm.

## Schedule

When a volume's policy is on (CROKPIT → Company Modules → Snapshots), the agent takes:

- `@crok-auto-hourly-<YYYYMMDDHHMM>` when the newest hourly is older than 1 hour
- `@crok-auto-daily-…` older than 1 day
- `@crok-auto-monthly-…` older than 30 days

## Pruning

After taking due snapshots, for each tier the agent keeps the newest *keep* `crok-auto-<tier>-<YYYYMMDDHHMM>` snapshots and deletes the older ones, one per call:

```
zfs destroy <parent>/<name>@crok-auto-<hourly|daily|monthly>-<YYYYMMDDHHMM>
```

Guards (in `destroy_own_snapshot`, re-checked per call):

- dataset must be a direct child of this node's parent (`in_parent`); the name must match `^crok-auto-(hourly|daily|monthly)-[0-9]{12}$`
- never `-r`, `-R` or `-f`; never a dataset; never `crok-manual-*` or any other name
- skipped if `zfs get clones` shows the snapshot is the origin of a restored copy (or the check fails)
- a tier with keep 0, or a policy turned off, is never pruned

Pruned names go back in the snapshot report as `pruned: [{dataset, name}]`; CROK accepts only auto names there and writes one change-log line per volume ("Volume agent pruned N old automatic snapshots of …").

## Parents

Must match `VOLUME_PARENTS` / `PARENTS` in the agent. Node-scoped (from #92): node1 `tank/crok`; node2 `knox/crok` and `tank/crok`.

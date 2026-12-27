#!/usr/bin/env python3
"""CROK volume agent (module volumes, phases 3-5). WRITE agent, kept separate from the
read-only crok-storage-report.sh.

Runs on a Proxmox host from crok-volume-agent.timer every minute. It asks CROK for
owner-approved jobs for this node and runs exactly one of these commands per job:

    zfs create -o quota=<bytes> -o compression=lz4 <parent>/<name>        (create)
    zfs set quota=<bytes> <parent>/<name>                                 (resize)
    zfs snapshot <parent>/<name>@crok-manual-<stamp>                      (snapshot)
    zfs clone -o quota=<bytes> <parent>/<name>@<snap> <parent>/<new-name> (restore)
    zfs snapshot + zfs send [| ssh] zfs recv                              (replicate / move)

Restore never rolls back: it clones the snapshot into a NEW sibling dataset, so the live
volume and its snapshots stay as they are.

Replicate (phase 5): from node2 only, takes @crok-repl-<stamp> and zfs-sends it to
tank/crok-replicas/<child> on node1 over SSH (CROK_REPLICA_SSH). The live volume is untouched.
Move (phase 5): takes @crok-move-<stamp> and zfs-sends it to another CROK parent (same node
locally, or over SSH). The volume row is updated by CROK; the old dataset is left on disk.

Snapshot policy (phase 4): for each CROK volume with a policy on, it takes
<ds>@crok-auto-<hourly|daily|monthly>-<stamp> when the newest one of that kind is older
than an hour / day / 30 days, then reports the snapshot list back to CROK.

Pruning (approved by the owner 2026-10-14): after taking due snapshots, for each tier it keeps
the newest <keep> crok-auto-<tier>-<YYYYMMDDHHMM> snapshots and deletes older ones with

    zfs destroy <parent>/<name>@crok-auto-<tier>-<YYYYMMDDHHMM>              (prune)

exactly one snapshot per call: never -r/-R/-f, never a dataset, never a crok-manual-* or any
other snapshot, never a snapshot that has clones (the origin of a restored copy). A tier with
keep 0 (or a policy turned off) is never pruned. Pruned names are reported back to CROK.

Nightly replication (phase 5): for each volume with replication on and last success older
than a day, the agent runs the same send|recv as a replicate job and reports the result.

<parent> is fixed per node and pool in PARENTS below and must already exist (Admin creates it once).
REPLICA_PARENTS on node1 (tank/crok-replicas) must also exist before the first replicate.
The agent never creates parents, never destroys a dataset, renames, or rolls back, and
never runs pct/pvesh/qm. Commands run as argv lists (no shell).

`zfs create` and `zfs clone` mount in the host mount namespace. The systemd unit must
not set PrivateTmp, ProtectHome, ProtectSystem, PrivateDevices, or PrivateMounts: those
give the oneshot its own mount namespace, the mount disappears when the unit exits, and
`zfs get mounted` stays no on the host. After create or clone the agent requires
`zfs get mounted` = yes and a real findmnt mountpoint. Otherwise the job fails.

The only extra mount command is `zfs mount` for a knox/crok/*-files dataset CROK knows
about, and only after the owner asks. A canmount=on dataset that is not mounted is
reported, not treated as success.

Hosted mode (phase 7, approved by the owner): with CROK_TENANT=<slug>, every parent above becomes
<root>/<slug> from TENANT_ROOTS (knox/tenants/<slug>, tank/tenants/<slug>) and off-site copies
go to tank/tenant-replicas/<slug> on node1. The agent may then also run, for its own slug only:

    zfs create -o quota=<bytes> -o compression=lz4 <root>/<slug>     (company parent)
    zfs set quota=<bytes> <root>/<slug>                              (company quota)

It never creates or touches the roots themselves, another company's parent, or on-prem
<pool>/crok parents. Optional CROK_TENANT_QUOTA_MAX (bytes) caps the company quota.

/etc/crok-volume-agent.env:
    CROK_NODE=node2
    VOLUME_AGENT_TOKEN=<long random token, same value set on the site>
    CROK_DESK_URL=https://crok.us.com   (optional)
    CROK_REPLICA_SSH=root@node1          (node2 only; required for replicate and cross-node move)
    CROK_TENANT=<slug>                  (hosted only; same as CROK_HOSTED_TENANT on that site)
    CROK_TENANT_QUOTA_MAX=<bytes>       (hosted only, optional)
    CROK_REPL_CLEANUP=1                 (optional; default on. 0/off/no/false turns off the
                                         stale crok-repl-* cleanup below)

Stale replication snapshot cleanup (approved by the owner 2026-10-14 2:21 PM ET): failed replicate
attempts leave <ds>@crok-repl-<stamp> on the source. Right after a SUCCESSFUL nightly
replicate of a dataset, the agent deletes that dataset's other crok-repl-<YYYYMMDDHHMM>
snapshots that are older than the one just sent (the new replication base), one per
zfs destroy call, through the same guarded destroy as pruning (no flags, no clones).
It never touches the base, a newer snapshot, crok-auto-*, crok-manual-*, crok-move-* or
any other name, and does nothing after a failed attempt.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

_here = str(Path(__file__).resolve().parent)
if _here not in sys.path:
    sys.path.insert(0, _here)
import crok_http

# Keyed by node, then pool: pool names repeat across nodes (node1 and node2 both have a
# "tank"), so a pool name alone never identifies a parent. node1 root is ext4/LVM; its only pool is tank.
# Must match VOLUME_PARENTS in src/lib/storage-volume-jobs-core.ts (a test checks this).
PARENTS = {
    "node1": {"tank": "tank/crok"},
    "node2": {"knox": "knox/crok", "tank": "tank/crok"},
}
# Off-site copies only. Must match REPLICA_PARENTS in storage-volume-jobs-core.ts.
REPLICA_PARENTS = {
    "node1": "tank/crok-replicas",
}
# Phase 7, hosted mode. Fixed roots that hold one parent per hosted company. Admin creates these
# once by hand. With CROK_TENANT=<slug> set, this agent works ONLY under <root>/<slug> (its own
# company): PARENTS become those, and it may create or set the quota of <root>/<slug> itself.
# Must match TENANT_ROOTS in src/lib/storage-volume-jobs-core.ts (a test checks this).
TENANT_ROOTS = {
    "node1": {"tank": "tank/tenants"},
    "node2": {"knox": "knox/tenants", "tank": "tank/tenants"},
}
TENANT_REPLICA_ROOT = "tank/tenant-replicas"
TENANT_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$")
CHILD_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$")
GB = 1024 ** 3
MIN_QUOTA, MAX_QUOTA = GB, 1024 * 1024 * GB
ZFS = "/usr/sbin/zfs"
SSH = "/usr/bin/ssh"
FIND_MNT = "/usr/bin/findmnt"
# Replication key stays under /etc, not /root/.ssh (see ops/storage/volume-agent-phase5.md):
#   /etc/crok-volume-agent/repl_ed25519, /etc/ssh/ssh_config.d/crok-volume-repl.conf,
#   /etc/ssh/ssh_known_hosts
# The unit must not hide /root with ProtectHome. That option uses a private mount
# namespace, so a zfs mount made by this oneshot never appears on the host.
REPL_KEY = "/etc/crok-volume-agent/repl_ed25519"
FILES_RE = re.compile(r"^knox/crok/[a-z0-9][a-z0-9-]{0,40}-files$")
SNAP_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$")
AUTO_RE = re.compile(r"^crok-auto-(hourly|daily|monthly)-[0-9]{12}$")
REPL_RE = re.compile(r"^crok-repl-[0-9]{12}$")
MOVE_RE = re.compile(r"^crok-move-[0-9]{12}$")
AUTO_PERIOD = {"hourly": 3600, "daily": 86400, "monthly": 30 * 86400}
# send|recv of a large volume can take a long time; create/resize/snapshot stay short.
SEND_TIMEOUT = 4 * 3600
SHORT_TIMEOUT = 120


def load_env(path="/etc/crok-volume-agent.env"):
    if not os.path.exists(path):
        return
    for line in open(path):
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def apply_tenant(tenant):
    """Hosted mode: swap the on-prem parents for this company's own parents. Returns an error or None."""
    if not tenant:
        return None
    if not TENANT_RE.match(tenant):
        return "CROK_TENANT must be 3-32 lowercase letters, numbers or dashes"
    for node in list(PARENTS):
        PARENTS[node] = {pool: f"{root}/{tenant}" for pool, root in TENANT_ROOTS.get(node, {}).items()}
    for node in list(REPLICA_PARENTS):
        REPLICA_PARENTS[node] = f"{TENANT_REPLICA_ROOT}/{tenant}"
    return None


def tenant_allowed(node, tenant, job):
    """Re-check a company quota change from CROK. Returns (root, error)."""
    if not tenant:
        return None, "this agent is not running for a hosted company (CROK_TENANT is not set)"
    if job.get("node") != node:
        return None, "job is for another node"
    pool = job.get("pool")
    root = TENANT_ROOTS.get(node, {}).get(pool)
    if root is None:
        return None, "pool has no tenant root on this node"
    if job.get("dataset") != f"{root}/{tenant}":
        return None, "dataset is not this company's parent"
    q = job.get("quotaBytes")
    if not isinstance(q, int) or q < MIN_QUOTA or q > MAX_QUOTA:
        return None, "quota out of range"
    cap = os.environ.get("CROK_TENANT_QUOTA_MAX", "").strip()
    if cap:
        if not cap.isdigit():
            return None, "CROK_TENANT_QUOTA_MAX must be a byte count"
        if q > int(cap):
            return None, "quota is above the hosting limit for this company; ask CROK support"
    return root, None


def do_tenant_job(node, tenant, job):
    """Create <root>/<slug> with a quota, or set its quota. Never deletes anything."""
    root, why = tenant_allowed(node, tenant, job)
    if why:
        return False, why
    ds, quota = job["dataset"], job["quotaBytes"]
    if zfs_get(root) is None:
        return False, f"tenant root {root} does not exist; ask Admin to create it"
    have = zfs_get(ds)
    if have is None:
        ok, msg = run([ZFS, "create", "-o", f"quota={quota}", "-o", "compression=lz4", ds])
        if not ok:
            return False, msg
        return confirm_host_mount(ds)
    if have[2] == str(quota):
        ok, msg = confirm_host_mount(ds)
        if not ok:
            return False, msg
        return True, "already has this quota"
    if int(have[0]) > quota:
        return False, "new company quota is below what is used"
    return run([ZFS, "set", f"quota={quota}", ds])


def allowed(node, job):
    """Re-check everything CROK sent; trust nothing."""
    pool = job.get("pool")
    if job.get("node") != node:
        return None, "job is for another node"
    parent = PARENTS.get(node, {}).get(pool)
    if parent is None:
        return None, "pool is not on this node"
    ds = job.get("dataset", "")
    if not isinstance(ds, str) or not ds.startswith(parent + "/"):
        return None, "dataset outside the allowed parent"
    if not CHILD_RE.match(ds[len(parent) + 1:]):
        return None, "dataset name looks wrong"
    q = job.get("quotaBytes")
    if not isinstance(q, int) or q < MIN_QUOTA or q > MAX_QUOTA:
        return None, "quota out of range"
    kind = job.get("kind")
    if kind not in ("create", "resize", "snapshot", "restore", "replicate", "move"):
        return None, "only create, resize, snapshot, restore, replicate and move are allowed"
    if kind in ("snapshot", "restore", "replicate", "move") and not SNAP_RE.match(job.get("snapshot") or ""):
        return None, "snapshot name looks wrong"
    if kind == "restore":
        t = job.get("target", "")
        if not isinstance(t, str) or not t.startswith(parent + "/") or not CHILD_RE.match(t[len(parent) + 1:]) or t == ds:
            return None, "restore target outside the allowed parent"
    if kind == "replicate":
        if node != "node2":
            return None, "replicate only runs on node2"
        if not REPL_RE.match(job.get("snapshot") or ""):
            return None, "replicate snapshot name looks wrong"
        tnode, tpool, t = job.get("targetNode"), job.get("targetPool"), job.get("target", "")
        rparent = REPLICA_PARENTS.get(tnode)
        if tnode != "node1" or tpool != "tank" or rparent is None:
            return None, f"replicate target must be node1 {rparent or 'tank/crok-replicas'}"
        if not isinstance(t, str) or not t.startswith(rparent + "/") or not CHILD_RE.match(t[len(rparent) + 1:]):
            return None, "replicate target outside the replica parent"
        prev = job.get("prevSnapshot") or ""
        if prev and not SNAP_RE.match(prev):
            return None, "prev snapshot name looks wrong"
    if kind == "move":
        if not MOVE_RE.match(job.get("snapshot") or ""):
            return None, "move snapshot name looks wrong"
        tnode, tpool, t = job.get("targetNode"), job.get("targetPool"), job.get("target", "")
        tparent = PARENTS.get(tnode, {}).get(tpool)
        if tparent is None:
            return None, "move target pool is not on the target node"
        if not isinstance(t, str) or not t.startswith(tparent + "/") or not CHILD_RE.match(t[len(tparent) + 1:]):
            return None, "move target outside the allowed parent"
        if tnode == node and tpool == pool:
            return None, "move target is the same as the source"
    return parent, None


def in_parent(node, ds):
    """True when ds is a direct child of one of this node's parents."""
    for parent in PARENTS.get(node, {}).values():
        if isinstance(ds, str) and ds.startswith(parent + "/") and CHILD_RE.match(ds[len(parent) + 1:]):
            return True
    return False


def list_snapshots(ds):
    """Read-only: [(name, creation epoch, used bytes)] for ds, newest last."""
    r = subprocess.run([ZFS, "list", "-Hp", "-t", "snapshot", "-d", "1", "-o", "name,creation,used", "-s", "creation", ds],
                       capture_output=True, text=True)
    if r.returncode != 0:
        return []
    out = []
    for line in r.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) == 3 and "@" in parts[0]:
            out.append((parts[0].split("@", 1)[1], int(parts[1]), parts[2]))
    return out


def policy_snapshots(node, policies, now=None):
    """Take any auto snapshots that are due. Returns log lines. Deletes nothing (see prune_snapshots)."""
    now = int(now or time.time())
    stamp = time.strftime("%Y%m%d%H%M", time.gmtime(now))
    log = []
    for p in policies:
        ds = p.get("dataset")
        if not in_parent(node, ds) or zfs_get(ds) is None:
            continue
        have = list_snapshots(ds)
        for kind, period in AUTO_PERIOD.items():
            keep = p.get(kind)
            if not isinstance(keep, int) or keep <= 0:
                continue
            newest = max((c for n, c, _ in have if n.startswith(f"crok-auto-{kind}-")), default=0)
            if now - newest < period:
                continue
            ok, msg = run([ZFS, "snapshot", f"{ds}@crok-auto-{kind}-{stamp}"])
            log.append(f"auto {kind} {ds}: {'ok' if ok else 'FAILED ' + msg}")
    return log


def snapshot_has_clones(full):
    """Read-only. True when the snapshot is the origin of a clone, or when we can't tell."""
    r = subprocess.run([ZFS, "get", "-H", "-o", "value", "clones", full], capture_output=True, text=True)
    if r.returncode != 0:
        return True
    v = r.stdout.strip()
    return v not in ("", "-")


def prune_plan(snaps, keep):
    """Pure: names of auto snapshots to delete for one dataset. snaps = [(name, creation, used)].
    Only names matching AUTO_RE; per tier keep the newest `keep` (by creation, then name).
    A tier with a missing, non-int or <= 0 keep is never pruned."""
    out = []
    for kind in AUTO_PERIOD:
        k = keep.get(kind)
        if not isinstance(k, int) or isinstance(k, bool) or k <= 0:
            continue
        tier = sorted(((c, n) for n, c, _ in snaps if AUTO_RE.match(n) and n.startswith(f"crok-auto-{kind}-")), reverse=True)
        out += [n for _, n in tier[k:]]
    return out


def destroy_own_snapshot(node, ds, name):
    """The ONLY destroy in this agent: one agent-made snapshot (crok-auto-* or crok-repl-*),
    by full name, no flags, never one with clones."""
    if not in_parent(node, ds) or not (AUTO_RE.match(name or "") or REPL_RE.match(name or "")):
        return False, "refused: not a CROK auto/repl snapshot under an allowed parent"
    full = f"{ds}@{name}"
    if snapshot_has_clones(full):
        return False, "kept: snapshot has a restored copy (clone)"
    return run([ZFS, "destroy", full])


def repl_cleanup_enabled():
    """Stale crok-repl-* cleanup flag. Default ON (the owner approved 2026-10-14)."""
    v = (os.environ.get("CROK_REPL_CLEANUP") or "1").strip().lower()
    return v not in ("0", "off", "no", "false")


def repl_cleanup_plan(snaps, base):
    """Pure: stale crok-repl-* names to delete for one dataset. snaps = [(name, creation, used)].
    base = the crok-repl-* snapshot that was just sent successfully. Returns names matching
    REPL_RE that are strictly older than base (by creation, then name), oldest first.
    Returns [] when base is missing, malformed or not on the dataset."""
    if not REPL_RE.match(base or ""):
        return []
    found = [(c, n) for n, c, _ in snaps if n == base]
    if not found:
        return []
    bkey = found[0]
    return [n for c, n in sorted((c, n) for n, c, _ in snaps if REPL_RE.match(n) and n != base and (c, n) < bkey)]


def cleanup_repl_snapshots(node, ds, base):
    """Delete stale crok-repl-* on ds older than base, one at a time. Returns log lines."""
    log = []
    if node != "node2" or not repl_cleanup_enabled() or not in_parent(node, ds):
        return log
    for name in repl_cleanup_plan(list_snapshots(ds), base):
        ok, msg = destroy_own_snapshot(node, ds, name)
        log.append(f"repl cleanup {ds}@{name}: {'ok' if ok else msg}")
    return log


def prune_snapshots(node, policies):
    """Delete old auto snapshots beyond the keep counts. Returns (log lines, pruned list)."""
    log, pruned = [], []
    for p in policies:
        ds = p.get("dataset")
        if not in_parent(node, ds) or zfs_get(ds) is None:
            continue
        for name in prune_plan(list_snapshots(ds), p):
            ok, msg = destroy_own_snapshot(node, ds, name)
            log.append(f"prune {ds}@{name}: {'ok' if ok else msg}")
            if ok:
                pruned.append({"dataset": ds, "name": name})
    return log, pruned


def zfs_get(ds):
    """Read-only: used, avail, quota in bytes, or None if the dataset does not exist."""
    r = subprocess.run([ZFS, "get", "-Hp", "-o", "value", "used,available,quota", ds], capture_output=True, text=True)
    if r.returncode != 0:
        return None
    vals = r.stdout.split()
    return vals if len(vals) == 3 else None


def files_dataset(ds):
    """True for a direct knox/crok/<name>-files child. Other datasets are not doctor targets."""
    return isinstance(ds, str) and FILES_RE.fullmatch(ds) is not None


def mount_action(canmount, mounted):
    """Pure. 'mount' when canmount=on and the dataset is not mounted. 'skip' otherwise unless already mounted."""
    if str(canmount or "") != "on":
        return "skip"
    if str(mounted or "") == "yes":
        return "ok"
    return "mount"


def mount_failure_message(ds, mounted, mountpoint, findmnt_ok):
    """None when the dataset is a real host mount. Otherwise the CROKPIT job error."""
    if mounted != "yes":
        shown = mounted if mounted else "unknown"
        return f"{ds} is not mounted on the host (zfs mounted={shown}). Refusing to mark the job done."
    if not findmnt_ok:
        where = mountpoint if mountpoint else "its mountpoint"
        return f"{ds} is not a mount at {where} (findmnt). Refusing to mark the job done."
    return None


def zfs_prop(ds, prop):
    r = subprocess.run([ZFS, "get", "-H", "-o", "value", prop, ds], capture_output=True, text=True)
    if r.returncode != 0:
        return None
    lines = [ln.strip() for ln in r.stdout.splitlines() if ln.strip()]
    return lines[0] if lines else None


def findmnt_is_dataset(stdout, dataset):
    """True only when `findmnt -n -o SOURCE,FSTYPE` printed exactly '<dataset> zfs'."""
    return " ".join((stdout or "").split()) == f"{dataset} zfs"


def confirm_host_mount(ds):
    """Fail the job unless zfs says mounted=yes and findmnt shows this dataset as zfs."""
    mounted = zfs_prop(ds, "mounted")
    mp = zfs_prop(ds, "mountpoint")
    findmnt_ok = False
    if mp and mp not in ("none", "legacy", "-"):
        found = subprocess.run([FIND_MNT, "-n", "-o", "SOURCE,FSTYPE", "-M", mp], capture_output=True, text=True)
        findmnt_ok = found.returncode == 0 and findmnt_is_dataset(found.stdout, ds)
    err = mount_failure_message(ds, mounted, mp, findmnt_ok)
    if err:
        return False, err
    return True, f"mounted at {mp}"


def doctor_mounts(node, policies, fixes):
    """Flag knox/crok/*-files datasets CROK knows that are canmount=on and not mounted.

    `zfs mount` runs only for datasets in fixes (the owner asked). A flag is not a success.
    """
    known = []
    seen = set()
    for p in policies or []:
        ds = p.get("dataset") if isinstance(p, dict) else None
        if files_dataset(ds) and in_parent(node, ds) and ds not in seen:
            seen.add(ds)
            known.append(ds)
    asked = []
    for ds in fixes or []:
        if files_dataset(ds) and in_parent(node, ds) and ds not in asked:
            asked.append(ds)
            if ds not in seen:
                seen.add(ds)
                known.append(ds)
    asked_set = set(asked)
    rows = []
    for ds in known:
        canmount = zfs_prop(ds, "canmount")
        mounted = zfs_prop(ds, "mounted")
        if canmount is None and mounted is None:
            continue
        action = mount_action(canmount, mounted)
        if action == "skip":
            continue
        if action == "ok":
            # Always report a mounted dataset, including one mounted by hand, so CROK can clear the flag.
            rows.append({"dataset": ds, "ok": True, "attempted": ds in asked_set, "message": "mounted"})
            continue
        if ds not in asked_set:
            rows.append({
                "dataset": ds,
                "ok": False,
                "attempted": False,
                "message": f"{ds} canmount is on but it is not mounted on the host.",
            })
            continue
        ok, msg = run([ZFS, "mount", ds])
        if not ok:
            rows.append({"dataset": ds, "ok": False, "attempted": True, "message": msg or f"zfs mount {ds} failed"})
            continue
        ok, msg = confirm_host_mount(ds)
        rows.append({"dataset": ds, "ok": ok, "attempted": True, "message": msg})
    return rows


def run(argv, timeout=SHORT_TIMEOUT):
    r = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
    return r.returncode == 0, (r.stderr or r.stdout).strip()[:400]


def replica_ssh():
    """SSH destination for node1, e.g. root@node1. Empty means not configured."""
    return (os.environ.get("CROK_REPLICA_SSH") or "").strip()


def recv_command(dest_dataset, remote_ssh=None, key=REPL_KEY):
    """argv for the receiving side. Remote recv uses the /etc key (never /root/.ssh)."""
    if not remote_ssh:
        return [ZFS, "recv", "-u", dest_dataset]
    # -F skips /root/.ssh/config. ProtectHome used to hide that file; the unit no longer does.
    argv = [SSH, "-F", "/etc/ssh/ssh_config", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes"]
    if key and os.path.exists(key):
        argv += ["-i", key, "-o", "IdentitiesOnly=yes"]
    return argv + [remote_ssh, ZFS, "recv", "-u", dest_dataset]


def send_recv_message(send_rc, send_err, recv_rc, recv_err, remote=False):
    """Pure: one message naming every side that failed, with its return code and stderr."""
    if send_rc == 0 and recv_rc == 0:
        return True, "ok"
    rname = "ssh/zfs recv" if remote else "zfs recv"
    parts = []
    if recv_rc != 0:
        hint = " (ssh error; check /etc/crok-volume-agent/repl_ed25519 and /etc/ssh)" if remote and recv_rc == 255 else ""
        parts.append(f"{rname} rc={recv_rc}{hint}: {(recv_err or '').strip()[:240] or 'no stderr'}")
    if send_rc != 0:
        parts.append(f"zfs send rc={send_rc}: {(send_err or '').strip()[:240] or 'no stderr'}")
    return False, "; ".join(parts)[:400]


def send_recv(source_snap, dest_dataset, prev_snap=None, remote_ssh=None):
    """zfs send [| -I prev] source_snap | [ssh host] zfs recv -u dest_dataset.
    Never uses a shell. remote_ssh None = local recv on this host. Checks both sides and
    reports recv/ssh stderr too (a dead ssh makes send fail with a broken pipe)."""
    if prev_snap:
        send_argv = [ZFS, "send", "-I", prev_snap, source_snap]
    else:
        send_argv = [ZFS, "send", source_snap]
    recv_argv = recv_command(dest_dataset, remote_ssh)
    with tempfile.TemporaryFile() as send_errf:
        try:
            send = subprocess.Popen(send_argv, stdout=subprocess.PIPE, stderr=send_errf)
        except OSError as e:
            return False, f"send start failed: {e}"[:400]
        try:
            recv = subprocess.run(recv_argv, stdin=send.stdout, capture_output=True, text=True, timeout=SEND_TIMEOUT)
        except subprocess.TimeoutExpired:
            send.kill()
            send.wait()
            return False, "send|recv timed out"
        except OSError as e:
            send.kill()
            send.wait()
            return False, f"recv start failed: {e}"[:400]
        finally:
            if send.stdout:
                send.stdout.close()
        try:
            send.wait(timeout=60)
        except subprocess.TimeoutExpired:
            send.kill()
            send.wait()
        send_errf.seek(0)
        send_err = send_errf.read().decode("utf-8", "replace")
    return send_recv_message(send.returncode, send_err, recv.returncode, recv.stderr or recv.stdout, bool(remote_ssh))


def do_send_job(node, job, kind):
    """Shared path for replicate and move after allowed() has checked the shape."""
    ds, snap = job["dataset"], job["snapshot"]
    target = job["target"]
    tnode = job.get("targetNode")
    have = zfs_get(ds)
    if have is None:
        return False, f"{ds} does not exist"
    # Take the named snapshot (safe to repeat if it already exists).
    if not any(n == snap for n, _, _ in list_snapshots(ds)):
        ok, msg = run([ZFS, "snapshot", f"{ds}@{snap}"])
        if not ok:
            return False, msg
    source_snap = f"{ds}@{snap}"
    prev = (job.get("prevSnapshot") or "").strip()
    prev_full = f"{ds}@{prev}" if prev else None
    if prev_full and not any(n == prev for n, _, _ in list_snapshots(ds)):
        # Last reported snap is gone; fall back to a full send.
        prev_full = None
    if tnode == node:
        # Same-node move: local recv. Replicate is never same-node.
        if zfs_get(target) is not None and not prev_full:
            return False, f"{target} already exists; not touching it"
        ok, msg = send_recv(source_snap, target, prev_full, remote_ssh=None)
    else:
        ssh = replica_ssh()
        if not ssh or "@" not in ssh:
            return False, "set CROK_REPLICA_SSH (e.g. root@node1) for cross-node send"
        ok, msg = send_recv(source_snap, target, prev_full, remote_ssh=ssh)
    if not ok:
        return False, msg
    # Apply quota on the destination when we can see it locally (same-node move).
    if tnode == node:
        run([ZFS, "set", f"quota={job['quotaBytes']}", target])
    return True, f"{snap}: sent to {tnode}:{target}"


def do_job(node, job):
    parent, why = allowed(node, job)
    if why:
        return False, why
    ds, quota = job["dataset"], job["quotaBytes"]
    if zfs_get(parent) is None:
        return False, f"parent {parent} does not exist; ask Admin to create it"
    have = zfs_get(ds)
    if job["kind"] == "create":
        if have is not None and have[2] != str(quota):
            return False, f"{ds} already exists with a different quota; not touching it"
        if have is None:
            ok, msg = run([ZFS, "create", "-o", f"quota={quota}", "-o", "compression=lz4", ds])
            if not ok:
                return False, msg
        ok, msg = confirm_host_mount(ds)
        if not ok:
            return False, msg
        if have is not None:
            return True, "already exists with this quota"
        return True, msg
    if have is None and job["kind"] not in ("replicate", "move"):
        return False, f"{ds} does not exist"
    if job["kind"] == "snapshot":
        snap = job["snapshot"]
        if any(n == snap for n, _, _ in list_snapshots(ds)):
            return True, "snapshot already exists"
        return run([ZFS, "snapshot", f"{ds}@{snap}"])
    if job["kind"] == "restore":
        snap, target = job["snapshot"], job["target"]
        if not any(n == snap for n, _, _ in list_snapshots(ds)):
            return False, f"snapshot {snap} not found"
        if zfs_get(target) is not None:
            return False, f"{target} already exists; not touching it"
        ok, msg = run([ZFS, "clone", "-o", f"quota={quota}", f"{ds}@{snap}", target])
        if not ok:
            return False, msg
        return confirm_host_mount(target)
    if job["kind"] in ("replicate", "move"):
        return do_send_job(node, job, job["kind"])
    if int(have[0]) > quota:
        return False, "new quota is below what is used"
    return run([ZFS, "set", f"quota={quota}", ds])


def run_scheduled_replicas(node, replicas):
    """Nightly off-site copies that are due. Returns list of result dicts for CROK."""
    out = []
    if node != "node2":
        return out
    stamp = time.strftime("%Y%m%d%H%M", time.gmtime())
    for r in replicas:
        ds = r.get("dataset")
        if not in_parent(node, ds):
            continue
        job = {
            "kind": "replicate",
            "node": node,
            "pool": r.get("pool"),
            "dataset": ds,
            "quotaBytes": r.get("quotaBytes"),
            "snapshot": f"crok-repl-{stamp}",
            "prevSnapshot": r.get("prevSnapshot") or "",
            "target": r.get("target"),
            "targetNode": r.get("targetNode"),
            "targetPool": r.get("targetPool"),
        }
        try:
            ok, msg = do_job(node, job)
        except Exception as e:
            ok, msg = False, f"agent error: {e}"[:400]
        snap = job["snapshot"] if ok else ""
        out.append({
            "dataset": ds,
            "ok": ok,
            "snapshot": snap,
            "message": msg,
            "used": None,
            "avail": None,
        })
        print(f"replica {ds}: {'ok' if ok else 'FAILED'} {msg}")
        if ok:
            for line in cleanup_repl_snapshots(node, ds, snap):
                print(line)
    return out


def http(method, url, token, body=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Authorization": f"Bearer {token}"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = crok_http.request(url, data=data, method=method, headers=headers, sender="volume-agent")
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read() or b"{}")


def main():
    load_env()
    desk = os.environ.get("CROK_DESK_URL", "https://crok.us.com").rstrip("/")
    node = os.environ.get("CROK_NODE", "")
    token = os.environ.get("VOLUME_AGENT_TOKEN", "")
    if node not in ("node1", "node2"):
        sys.exit("Set CROK_NODE to node1 or node2")
    if len(token) < 24:
        sys.exit("Set VOLUME_AGENT_TOKEN (24+ characters)")
    tenant = os.environ.get("CROK_TENANT", "").strip().lower()
    bad = apply_tenant(tenant)
    if bad:
        sys.exit(bad)
    url = f"{desk}/api/volume-agent?node={node}"
    got_all = http("GET", url, token)
    jobs = got_all.get("jobs", [])
    policies = got_all.get("policies", [])
    replicas = got_all.get("replicas", [])
    for job in jobs:
        try:
            ok, msg = do_job(node, job)
        except Exception as e:  # report, never crash the loop
            ok, msg = False, f"agent error: {e}"[:400]
        measured = job.get("target") if job.get("kind") in ("restore", "move") else job.get("dataset", "")
        # For cross-node move/replicate the destination is not on this node, so measure the source.
        if job.get("kind") in ("replicate", "move") and job.get("targetNode") != node:
            measured = job.get("dataset", "")
        got = zfs_get(measured or "") if ok else None
        result = {"id": job.get("id"), "ok": ok, "message": msg,
                  "used": got[0] if got else None, "avail": got[1] if got else None, "quota": got[2] if got else None}
        print(f"job {job.get('id')} {job.get('kind')} {job.get('dataset')}: {'ok' if ok else 'FAILED'} {msg}")
        http("POST", url, token, result)
    # Phase 7: company quota changes (hosted only; CROK sends none on-prem).
    for t in got_all.get("tenants", []) or []:
        try:
            ok, msg = do_tenant_job(node, tenant, t)
        except Exception as e:
            ok, msg = False, f"agent error: {e}"[:400]
        got = zfs_get(t.get("dataset", "")) if ok else None
        print(f"tenant {t.get('dataset')}: {'ok' if ok else 'FAILED'} {msg}")
        http("POST", url, token, {"tenant": {"pool": t.get("pool"), "dataset": t.get("dataset"), "ok": ok, "message": msg,
                                              "used": got[0] if got else None, "avail": got[1] if got else None,
                                              "quota": got[2] if got else None}})
    for line in policy_snapshots(node, policies):
        print(line)
    prune_log, pruned = prune_snapshots(node, policies)
    for line in prune_log:
        print(line)
    # Report snapshots of every ready CROK volume on this node (CROK sends them all in policies).
    seen = {p.get("dataset") for p in policies} | {j.get("dataset") for j in jobs}
    report = []
    for ds in sorted(d for d in seen if in_parent(node, d)):
        for name, created, used in list_snapshots(ds):
            if SNAP_RE.match(name):
                report.append({"dataset": ds, "name": name, "creation": created, "used": used})
    if seen:
        http("POST", url, token, {"snapshots": report, "pruned": pruned})
    # Nightly off-site copies (node2 only).
    repl_results = run_scheduled_replicas(node, replicas)
    if repl_results:
        http("POST", url, token, {"replications": repl_results})
    fixes = got_all.get("mountFixes") or []
    if not isinstance(fixes, list):
        fixes = []
    try:
        mount_rows = doctor_mounts(node, policies, [d for d in fixes if isinstance(d, str)])
    except Exception as e:
        print(f"mount doctor failed: {e}")
        mount_rows = []
    if mount_rows:
        try:
            http("POST", url, token, {"mounts": mount_rows})
        except Exception as e:
            print(f"mount report failed: {e}")


def self_test():
    assert mount_action("on", "no") == "mount"
    assert mount_action("on", "yes") == "ok"
    assert mount_action("off", "no") == "skip"
    assert mount_action("noauto", "no") == "skip"
    assert mount_action("", "no") == "skip"
    assert files_dataset("knox/crok/estimate-files")
    assert files_dataset("knox/crok/storage-files")
    assert files_dataset("knox/crok/ai-files")
    assert not files_dataset("knox/crok/estimate")
    assert not files_dataset("tank/crok/estimate-files")
    assert not files_dataset("knox/crok/a/estimate-files")
    assert not files_dataset("knox/crok/-files")
    assert not files_dataset("knox/crok/estimate-files\n")
    assert findmnt_is_dataset("knox/crok/expense-files zfs\n", "knox/crok/expense-files")
    assert not findmnt_is_dataset("knox/crok zfs\n", "knox/crok/expense-files")
    assert not findmnt_is_dataset("knox/crok/expense-files ext4\n", "knox/crok/expense-files")
    assert not findmnt_is_dataset("knox/crok/expense-files zfs\nextra\n", "knox/crok/expense-files")
    missing = mount_failure_message("knox/crok/expense-files", "no", "/knox/crok/expense-files", False)
    assert missing and "not mounted on the host" in missing and "Refusing to mark the job done" in missing
    plain = mount_failure_message("knox/crok/expense-files", "yes", "/knox/crok/expense-files", False)
    assert plain and "findmnt" in plain and "Refusing to mark the job done" in plain
    assert mount_failure_message("knox/crok/expense-files", "yes", "/knox/crok/expense-files", True) is None
    print("self-test ok")


if __name__ == "__main__":
    if "--self-test" in sys.argv[1:]:
        self_test()
    else:
        main()

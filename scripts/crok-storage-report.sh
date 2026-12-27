#!/usr/bin/env bash
# CROK storage report (module volumes, phase 2). READ-ONLY.
# Runs on a Proxmox host (node1, node2 or node3) from crok-storage-report.timer every 5 minutes.
# It only runs `zpool list` and `zfs list` and posts the numbers to CROK.
# It never creates, changes, mounts or deletes anything. Writes come in phase 3, after the owner approves.
#
# /etc/crok-storage-report.env:
#   CROK_NODE=node2
#   STORAGE_AGENT_TOKEN=<long random token, same value set on the site>
#   CROK_DESK_URL=https://crok.us.com   (optional)
set -euo pipefail
[[ -f /etc/crok-storage-report.env ]] && . /etc/crok-storage-report.env
DESK="${CROK_DESK_URL:-https://crok.us.com}"
NODE="${CROK_NODE:-}"
TOKEN="${STORAGE_AGENT_TOKEN:-}"
[[ "$NODE" == "node1" || "$NODE" == "node2" || "$NODE" == "node3" ]] || { echo "Set CROK_NODE to node1, node2 or node3"; exit 1; }
[[ -n "$TOKEN" ]] || { echo "Set STORAGE_AGENT_TOKEN"; exit 1; }

POOLS=$(zpool list -Hp -o name,size,alloc,free,health)
SETS=$(zfs list -Hp -t filesystem -o name,used,avail,quota)

BODY=$(NODE="$NODE" POOLS="$POOLS" SETS="$SETS" python3 -c '
import json, os
def rows(s, keys):
    out = []
    for line in s.splitlines():
        parts = line.split("\t")
        if len(parts) == len(keys):
            out.append(dict(zip(keys, parts)))
    return out
pools = rows(os.environ["POOLS"], ["name","size","alloc","free","health"])
sets = rows(os.environ["SETS"], ["name","used","avail","quota"])
for s in sets:
    if s["quota"] in ("0", "none"):
        s["quota"] = "-"
print(json.dumps({"node": os.environ["NODE"], "pools": pools, "datasets": sets}))
')

# Token goes in a header file, not argv, so it does not show in `ps`.
HDR=$(mktemp); trap 'rm -f "$HDR"' EXIT
chmod 600 "$HDR"
printf 'Authorization: Bearer %s\n' "$TOKEN" > "$HDR"
curl -fsS --max-time 20 -A "CROK-storage-report/1" -H @"$HDR" -H 'Content-Type: application/json' \
  --data-binary "$BODY" "$DESK/api/storage-usage"
echo

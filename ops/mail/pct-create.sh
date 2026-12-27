#!/usr/bin/env bash
# Create the CROK Mail LXC on a Proxmox node. Review and edit before running. Run as root on node1.
set -euo pipefail
CTID=${CTID:?set CTID to the new container id}
HOST=${HOST:-crok-mail}
IP=${IP:-192.0.2.230/24}
GW=${GW:-192.0.2.1}
STORAGE=${STORAGE:-local-zfs}
TEMPLATE=${TEMPLATE:-local:vztmpl/debian-12-standard_12.12-1_amd64.tar.zst}  # pveam available | grep debian-12
DATA_GB=${DATA_GB:-100}

pct status "$CTID" >/dev/null 2>&1 && { echo "CT $CTID already exists; pick another CTID"; exit 1; }
pct create "$CTID" "$TEMPLATE" \
  --hostname "$HOST" --unprivileged 1 --features nesting=0 \
  --cores 2 --memory 4096 --swap 1024 \
  --rootfs "$STORAGE:16" --mp0 "$STORAGE:$DATA_GB,mp=/var/lib/stalwart,backup=1" \
  --net0 "name=eth0,bridge=vmbr0,ip=$IP,gw=$GW,firewall=1" \
  --onboot 1 --startup order=50 --tags crok,mail --description "CROK Mail (Stalwart). Runbook: ops/mail/RUNBOOK.md"
pct start "$CTID"
echo "Created CT $CTID ($HOST, $IP). Next: pct push $CTID ops/mail/install-stalwart.sh /root/install-stalwart.sh"

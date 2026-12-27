#!/usr/bin/env bash
# Ping the shop LAN and post the sweep to CROK.
# Run on the estimate guest (or node1). The desk cannot see 192.0.2.0/24.
set -u
DESK="${CROK_DESK_URL:-https://crok.us.com}"
TOKEN="${UPS_INGEST_TOKEN:-${INGEST_TOKEN:-}}"
UA="CROK-rack-ping/1"
if [[ -z "$TOKEN" ]]; then
  for f in /opt/open-estimate/.env /etc/crok-ingest.env; do
    [[ -f "$f" ]] || continue
    TOKEN=$(grep -E '^(UPS_INGEST_TOKEN|INGEST_TOKEN)=' "$f" | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'")
    [[ -n "$TOKEN" ]] && break
  done
fi
[[ -n "$TOKEN" ]] || { echo "Set UPS_INGEST_TOKEN"; exit 1; }

# id|Name|ip, comma-separated. Watch is 192.0.2.160.
# The stopped Estimate guest is not in the default list.
# Override the whole list with CROK_RACK_HOSTS.
if [[ -z "${CROK_RACK_HOSTS:-}" ]]; then
  CROK_RACK_HOSTS="node1|Atlanta|192.0.2.30,node2|Nashville|192.0.2.28,node3|Busy Ranch|192.0.2.52,ups|Vertiv|192.0.2.156,edgekit|EdgeKit|192.0.2.82,palette|Palette|192.0.2.86,watch|Watch|192.0.2.160"
fi
export CROK_RACK_HOSTS

sweep() {
  python3 -c '
import json, os, re, subprocess
hosts = []
for part in os.environ.get("CROK_RACK_HOSTS", "").split(","):
    bits = [b.strip() for b in part.split("|")]
    if len(bits) == 3 and bits[0] and bits[2]:
        hosts.append(tuple(bits))
out = []
for i, name, ip in hosts:
    ms = None
    try:
        p = subprocess.run(["ping","-c","1","-W","1",ip], capture_output=True, text=True, timeout=3)
        if p.returncode == 0:
            m = re.search(r"time[=<]([0-9.]+)", p.stdout or "")
            ms = float(m.group(1)) if m else 0.0
    except Exception:
        ms = None
    out.append({"id": i, "name": name, "ip": ip, "ms": ms, "ok": ms is not None})
print(json.dumps({"kind":"pings","hosts": out}))
'
}

post() {
  local body http
  body=$(sweep)
  http=$(curl -sS -m 20 -A "$UA" -o /tmp/crok-rack-ping.out -w '%{http_code}' -X POST "${DESK%/}/api/ingest" \
    -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" -d "$body" || echo err)
  echo "desk:${http}"
  head -c 180 /tmp/crok-rack-ping.out 2>/dev/null || true
  echo
}

post
if [[ "${1:-}" == "--loop" ]]; then
  while true; do
    sleep 20
    post || true
  done
fi

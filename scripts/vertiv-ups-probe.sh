#!/usr/bin/env bash
# Run on NODE-1. Reads live Vertiv data from NUT (already polling SNMPv3) and
# posts to CROK Diagnostics → Power at https://crok.us.com/api/ups (Bearer UPS_INGEST_TOKEN).
# node1 keeps its live copy as crok-ups-push.sh, run from root's crontab every minute:
#   * * * * * . /root/.crok-ups.env; /usr/local/sbin/crok-ups-push.sh >>/var/log/crok-ups.log 2>&1
# Exits 1 unless the desk answers HTTP 200.
set -euo pipefail

CROK_URL="${CROK_URL:-https://crok.us.com}"
TOKEN="${UPS_INGEST_TOKEN:-}"
UPS="${UPS_NAME:-liebert}"

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing $1"; exit 1; }; }
need upsc
need python3
need curl

RAW=$(upsc "$UPS" 2>/dev/null) || { echo "upsc $UPS failed"; exit 2; }

JSON=$(UPS_TEXT="$RAW" python3 - <<'PY'
import json, os
kv = {}
for line in os.environ.get("UPS_TEXT", "").splitlines():
    if ":" not in line:
        continue
    k, v = line.split(":", 1)
    kv[k.strip()] = v.strip()

def num(key, default=0.0):
    try:
        return float(kv.get(key, default))
    except ValueError:
        return default

raw = kv.get("ups.status", "")
status = "online"
if "OB" in raw:
    status = "battery"
if "ALARM" in raw or "FSD" in raw:
    status = "fault"

print(json.dumps({
    "chargePct": num("battery.charge"),
    "loadPct": num("ups.load"),
    "runtimeSeconds": num("battery.runtime"),
    "inputVac": num("input.L1-N.voltage") or num("input.bypass.L1-N.voltage") or num("input.bypass.voltage") or num("input.voltage") or num("input.voltage.nominal"),
    "outputVac": num("output.voltage") or num("output.voltage.nominal"),
    "batteryTempC": num("battery.temperature"),
    "lastTest": kv.get("ups.test.result", ""),
    "status": status,
    "rawStatus": raw,
    "vendor": kv.get("ups.mfr") or kv.get("device.mfr") or "Vertiv",
    "model": kv.get("ups.model") or kv.get("device.model") or "",
    "comm": "NODE-1 NUT snmp-ups v3 → 192.0.2.156",
    "source": "nut",
    "inputAmp": num("input.L1.current"),
    "inputHz": num("input.L1.frequency") or num("input.bypass.frequency"),
    "outputAmp": num("output.current"),
    "outputHz": num("output.frequency"),
    "outputVa": num("ups.power") or num("output.power"),
    "outputWatts": num("output.realpower"),
    "batteryVdc": num("battery.voltage"),
}))
PY
)

echo "$JSON"

if [[ -z "$TOKEN" ]]; then
  echo "Set UPS_INGEST_TOKEN in /root/.crok-ups.env or /etc/crok-ingest.env"
  exit 1
fi

out=$(curl -sS -m 15 -A "CROK-ups-probe/1" -w "\nHTTP:%{http_code}" -X POST "${CROK_URL%/}/api/ups" \
  -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/json" \
  -d "$JSON" || true)
echo "$out"
[[ "$out" == *"HTTP:200" ]] || exit 1


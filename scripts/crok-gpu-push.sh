#!/usr/bin/env bash
# node1 nvidia-smi -> the public desk (crok.us.com/api/gpu), from crok-gpu.timer.
# This script runs on node1, not on the GPU container. Cloudflare is not in this path.
# The old LAN copy to 192.0.2.122 (the retired ingest container, retired) is gone. Exits 1 unless the desk answers HTTP 200.
set -euo pipefail
DESK_URL="${CROK_DESK_URL:-https://crok.us.com}"
TOKEN="${UPS_INGEST_TOKEN:-${INGEST_TOKEN:-}}"
need() { command -v "$1" >/dev/null 2>&1 || { echo "missing $1"; exit 1; }; }
need nvidia-smi; need python3; need curl
RAW=$(nvidia-smi --query-gpu=name,driver_version,uuid,utilization.gpu,utilization.memory,memory.used,memory.total,temperature.gpu,power.draw,power.limit --format=csv,noheader,nounits 2>/dev/null | head -1) \
  || { echo "nvidia-smi failed"; exit 2; }
JSON=$(GPU_LINE="$RAW" python3 - <<'PY'
import json, os, re, subprocess
line = os.environ.get("GPU_LINE", "").strip()
parts = [p.strip() for p in line.split(",")]
def num(i, default=0.0):
    try: return float(re.sub(r"[^0-9.+-]", "", parts[i] or "") or default)
    except (IndexError, ValueError): return default
def text(i, default=""):
    try: return parts[i] or default
    except IndexError: return default
procs = ""
try:
    raw = subprocess.check_output(
        ["nvidia-smi", "--query-compute-apps=process_name,used_gpu_memory", "--format=csv,noheader"],
        text=True, timeout=5,
    )
    names = []
    for row in raw.splitlines():
        bits = [b.strip() for b in row.split(",")]
        if not bits or not bits[0]:
            continue
        name = bits[0].split("/")[-1][:40]
        mem = bits[1] if len(bits) > 1 else ""
        names.append((name + " " + mem).strip())
    procs = "; ".join(names)[:180]
except Exception:
    procs = ""
print(json.dumps({
    "kind": "gpu", "device": "gpu", "label": "NODE-1 24GB GPU",
    "name": text(0, "NVIDIA GPU"), "driver": text(1), "uuid": text(2),
    "utilPct": num(3), "memUtilPct": num(4), "memUsedMb": num(5),
    "memTotalMb": num(6), "vramGb": round(num(6) / 1024, 1),
    "tempC": num(7), "powerW": num(8), "powerLimitW": num(9), "host": "node1",
    "procs": procs,
}))
PY
)
echo "$JSON"
[[ -n "$TOKEN" ]] || { echo "Set UPS_INGEST_TOKEN in /etc/crok-ingest.env"; exit 1; }

echo "$JSON" | python3 -c "import json,sys; json.load(sys.stdin)" >/dev/null
out=$(curl -sS -m 15 -A "CROK-gpu-push/1" -w "\nHTTP:%{http_code}" -X POST "${DESK_URL%/}/api/gpu" \
  -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" -d "$JSON" || true)
echo "$DESK_URL"
echo "$out"
[[ "$out" == *"HTTP:200" ]] || exit 1

#!/usr/bin/env python3
"""Push Sentinel cache from Modalix (192.0.2.82) straight to CROK.

Posts to $CROK_URL/api/ingest (default https://crok.us.com) with
Authorization: Bearer $UPS_INGEST_TOKEN (or $INGEST_TOKEN), read from
/etc/crok-ingest.env. Installed on the DevKit as
/usr/local/bin/crok-sentinel-push.py, run every 5s by crok-sentinel.timer.

EdgeKit's /v1/cache often leaves power.current empty. Board watts live in
metric keys: power_current_watts, power_average_watts, power_peak_watts,
plus power_rail_*_watts. Never sum those — current is the envelope.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

_here = str(Path(__file__).resolve().parent)
if _here not in sys.path:
    sys.path.insert(0, _here)
import crok_http

SOCK = os.environ.get("SENTINEL_SOCK") or "/run/edgekitai-sentinel/api.sock"
CROK = (os.environ.get("CROK_URL") or "https://crok.us.com").rstrip("/")
TOKEN = (os.environ.get("UPS_INGEST_TOKEN") or os.environ.get("INGEST_TOKEN") or "").strip()


def _num(values: dict, *keys):
    for key in keys:
        val = values.get(key)
        if isinstance(val, (int, float)):
            return float(val)
    return None


def assemble(doc: dict) -> dict:
    metrics = doc.get("metrics") if isinstance(doc.get("metrics"), list) else []
    latest = doc.get("latest") if isinstance(doc.get("latest"), dict) else {}
    values = latest.get("values") if isinstance(latest.get("values"), dict) else {}
    power = doc.get("power") if isinstance(doc.get("power"), dict) else {}
    procs = doc.get("processes") if isinstance(doc.get("processes"), list) else []
    health = doc.get("health") if isinstance(doc.get("health"), dict) else {"ok": True}
    by = {m.get("key"): m for m in metrics if isinstance(m, dict) and m.get("key")}

    board_temps = []
    mla_temps = []
    for key, val in values.items():
        if not isinstance(val, (int, float)):
            continue
        meta = by.get(key) or {}
        unit = str(meta.get("unit") or "").lower()
        group = str(meta.get("group") or "").lower()
        blob = ("%s %s %s" % (key, meta.get("label") or "", group)).lower()
        if unit not in ("c", "°c", "celsius", "degc") and "temp" not in blob:
            continue
        if "mla" in group or key.startswith("rtsn_"):
            mla_temps.append(float(val))
        else:
            board_temps.append(float(val))

    current = _num(values, "power_current_watts")
    if current is None and isinstance(power.get("current"), (int, float)):
        current = float(power["current"])
    average = _num(values, "power_average_watts")
    if average is None:
        for k in ("average", "session_average"):
            if isinstance(power.get(k), (int, float)):
                average = float(power[k])
                break
    peak = _num(values, "power_peak_watts")
    if peak is None:
        for k in ("peak", "session_peak"):
            if isinstance(power.get(k), (int, float)):
                peak = float(power[k])
                break

    rails = power.get("rails") if isinstance(power.get("rails"), list) else []
    if not rails:
        rails = []
        for key, val in values.items():
            if not key.startswith("power_rail_") or not isinstance(val, (int, float)):
                continue
            meta = by.get(key) or {}
            rails.append({"key": key, "label": meta.get("label") or key, "watts": float(val)})

    stats = {
        "host": "192.0.2.82",
        "hostname": "modalix",
        "source": "sentinel",
        "tops": 50,
    }
    util = _num(values, "cpu_usage_pct", "cpu_load_1_pct")
    if util is not None:
        stats["utilPct"] = round(util, 2)
    load = _num(values, "cpu_load_1")
    if load is not None:
        stats["load"] = round(load, 2)
    mla_mem = _num(values, "mla_mem_allocated_mb")
    if mla_mem is not None:
        stats["memUsedMb"] = round(mla_mem, 1)
        stats["mlaMemMb"] = round(mla_mem, 1)
    if board_temps:
        stats["tempC"] = round(max(board_temps), 1)
    elif mla_temps:
        stats["tempC"] = round(max(mla_temps), 1)
    if mla_temps:
        stats["mlaTempC"] = round(sum(mla_temps) / len(mla_temps), 1)
    if current is not None:
        stats["powerW"] = round(current, 2)
    if average is not None:
        stats["powerAvgW"] = round(average, 2)
    if peak is not None:
        stats["powerPeakW"] = round(peak, 2)

    keep = ("key", "label", "short", "group", "unit", "description", "warn", "critical")
    clean = []
    for m in metrics:
        if isinstance(m, dict):
            clean.append({k: m.get(k) for k in keep})
        if len(clean) >= 200:
            break
    slim = {
        "health": health,
        "metrics": clean,
        "latest": {"timestamp": latest.get("timestamp"), "values": values},
        "power": {
            "profile": power.get("profile") or "board",
            "current": current,
            "average": average,
            "peak": peak,
            "last_error": power.get("last_error"),
            "rails": rails,
        },
        "processes": procs[:16],
    }
    stats["sentinelJson"] = json.dumps(slim, separators=(",", ":"))
    stats["metricCount"] = len(clean)
    return {
        "kind": "sentinel",
        "device": "edgekit",
        "label": "EdgeKit Modalix DevKit",
        "stats": stats,
    }


def deliver(payload: dict) -> tuple[int, bytes]:
    req = crok_http.request(
        CROK + "/api/ingest",
        data=json.dumps(payload).encode(),
        method="POST",
        headers={
            "Authorization": "Bearer " + TOKEN,
            "Content-Type": "application/json",
        },
        sender="sentinel-push",
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.status, r.read()


def main() -> int:
    if not TOKEN:
        print("Set UPS_INGEST_TOKEN")
        return 1
    raw = subprocess.check_output(
        ["curl", "-sS", "-m", "8", "--unix-socket", SOCK, "http://localhost/v1/cache"],
        text=True,
    )
    payload = assemble(json.loads(raw))
    stats = payload["stats"]
    print(
        "metrics",
        stats.get("metricCount"),
        "powerW",
        stats.get("powerW"),
        "tempC",
        stats.get("tempC"),
        "mlaC",
        stats.get("mlaTempC"),
    )
    try:
        status, body = deliver(payload)
        print("HTTP", status)
        print(body[:240].decode())
    except Exception as e:
        print("POST failed:", e)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

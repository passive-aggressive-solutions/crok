"""LAN ingest + compute desk on the estimate guest."""
from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timezone
from html import escape
from pathlib import Path

_here = str(Path(__file__).resolve().parent)
if _here not in sys.path:
    sys.path.insert(0, _here)
import crok_http

from fastapi import APIRouter, Header, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse

router = APIRouter()
KEEP_DAYS = 7
KEEP_ROWS = 130000
WINDOWS = ((0.25, "15m"), (1, "1h"), (6, "6h"), (24, "24h"), (168, "7d"))


def _token() -> str:
    return (os.environ.get("UPS_INGEST_TOKEN") or os.environ.get("INGEST_TOKEN") or "").strip()


def _auth(authorization: str | None) -> None:
    expected = _token()
    if not expected:
        raise HTTPException(503, "UPS_INGEST_TOKEN is not set on the estimate guest")
    got = (authorization or "").strip()
    if got.lower().startswith("bearer "):
        got = got[7:].strip()
    if got != expected:
        raise HTTPException(401, "unauthorized")


def _engine():
    from app import engine
    return engine


def _exec(sql: str, params: dict | None = None):
    from sqlalchemy import text
    with _engine().begin() as conn:
        return conn.execute(text(sql), params or {})


def _ensure() -> None:
    _exec(
        """
        create table if not exists ingest_devices (
          id text primary key,
          label text not null,
          role text not null,
          payload text not null default '{}',
          seen_at timestamptz
        )
        """
    )
    _exec(
        """
        create table if not exists ingest_samples (
          id serial primary key,
          device_id text not null,
          util_pct double precision not null default 0,
          mem_used_mb double precision not null default 0,
          seen_at timestamptz not null default now()
        )
        """
    )
    try:
        _exec("alter table ingest_samples add column if not exists power_w double precision not null default 0")
    except Exception:
        pass
    _exec(
        """
        insert into ingest_devices (id, label, role, payload)
        values
          ('gpu', 'NODE-1 24GB GPU', 'digest', '{"host":"node1"}'),
          ('edgekit', 'EdgeKit Modalix DevKit', 'ingest', '{"host":"192.0.2.82","hostname":"modalix"}')
        on conflict (id) do nothing
        """
    )


def _prune() -> None:
    _exec(
        f"delete from ingest_samples where seen_at < now() - interval '{int(KEEP_DAYS)} days'"
    )
    _exec(
        f"""
        delete from ingest_samples where id in (
          select id from (
            select id, row_number() over (partition by device_id order by seen_at desc) as rn
            from ingest_samples
          ) t where rn > {int(KEEP_ROWS)}
        )
        """
    )


def _desk_url() -> str:
    return (os.environ.get("CROK_DESK_URL") or "https://crok.us.com").rstrip("/")


def _hopped(headers) -> bool:
    """True when this pulse already left the LAN host.

    New copies send X-Crok-Hop. X-Boss-Hop is the previous name, still accepted
    for one release. Remove the old name after the next release.
    """
    return bool(headers.get("x-crok-hop") or headers.get("x-boss-hop"))


def _fanout(path: str, body: dict) -> str:
    """Copy the pulse to the public desk. Returns '' on success, else the error."""
    import urllib.error
    import urllib.request

    try:
        req = crok_http.request(
            _desk_url() + path,
            data=json.dumps(body).encode(),
            headers={
                "Authorization": f"Bearer {_token()}",
                "Content-Type": "application/json",
                "X-Crok-Hop": "lan",
            },
            method="POST",
            sender="lan-ingest",
        )
        with urllib.request.urlopen(req, timeout=20) as resp:
            resp.read()
        return ""
    except urllib.error.HTTPError as e:
        detail = e.read()[:180].decode("utf-8", "replace")
        return "HTTP %s %s" % (e.code, detail)
    except Exception as e:
        return str(e)[:180]


def _pulse(device: str, label: str, role: str, stats: dict) -> dict:
    _ensure()
    raw = stats.get("sentinelJson")
    if isinstance(raw, str) and len(raw) > 8:
        try:
            snap = json.loads(raw)
        except Exception:
            snap = None
        if isinstance(snap, dict):
            metrics = snap.get("metrics") if isinstance(snap.get("metrics"), list) else []
            if metrics:
                stats["metricCount"] = len(metrics)
            power = snap.get("power") if isinstance(snap.get("power"), dict) else {}
            if "powerW" not in stats or not stats.get("powerW"):
                cur = power.get("current")
                if isinstance(cur, (int, float)):
                    stats["powerW"] = round(float(cur), 2)
            if isinstance(power.get("average"), (int, float)):
                stats["powerAvgW"] = round(float(power["average"]), 2)
            if isinstance(power.get("peak"), (int, float)):
                stats["powerPeakW"] = round(float(power["peak"]), 2)
    payload = json.dumps(stats)
    _exec(
        """
        insert into ingest_devices (id, label, role, payload, seen_at)
        values (:did, :label, :role, :payload, now())
        on conflict (id) do update set
          label = excluded.label,
          payload = excluded.payload,
          seen_at = now()
        """,
        {"did": device, "label": label, "role": role, "payload": payload},
    )
    util = float(stats.get("utilPct") or 0)
    mem = float(stats.get("memUsedMb") or 0)
    power = stats.get("powerW") if "powerW" in stats else stats.get("power_w")
    power_w = None
    try:
        if power is not None and float(power) > 0:
            power_w = float(power)
    except (TypeError, ValueError):
        power_w = None
    if power_w is not None:
        _exec(
            """
            insert into ingest_samples (device_id, util_pct, mem_used_mb, power_w, seen_at)
            values (:did, :util, :mem, :pwr, now())
            """,
            {"did": device, "util": util, "mem": mem, "pwr": power_w},
        )
    _prune()
    return {
        "ok": True,
        "device": device,
        "live": True,
        "ageSec": 0,
        "at": datetime.now(timezone.utc).isoformat(),
    }


def _clean(raw) -> dict:
    if not isinstance(raw, dict):
        return {}
    skip = {"kind", "device", "label", "stats", "text", "facts", "sentinel"}
    return {k: v for k, v in raw.items() if k not in skip and isinstance(v, (str, int, float))}


def _devices() -> list:
    _ensure()
    from sqlalchemy import text
    with _engine().begin() as conn:
        rows = conn.execute(
            text("select id, label, role, payload, seen_at from ingest_devices order by id")
        ).mappings().all()
    out = []
    now = datetime.now(timezone.utc)
    for r in rows:
        try:
            stats = json.loads(r["payload"] or "{}")
        except Exception:
            stats = {}
        seen = r["seen_at"]
        age = None
        if seen is not None:
            if getattr(seen, "tzinfo", None) is None:
                seen = seen.replace(tzinfo=timezone.utc)
            age = max(0, int((now - seen).total_seconds()))
        live = age is not None and age < 150
        out.append({"id": r["id"], "label": r["label"], "role": r["role"], "stats": stats, "ageSec": age, "live": live})
    return out


def _series(device: str, hours: float) -> list[dict]:
    _ensure()
    hrs = max(0.25, min(float(hours), 168.0))
    from sqlalchemy import text
    with _engine().begin() as conn:
        rows = conn.execute(
            text(
                f"""
                select seen_at, util_pct, mem_used_mb, coalesce(power_w, 0) as power_w
                from ingest_samples
                where device_id = :did
                  and seen_at > now() - interval '{hrs} hours'
                  and power_w > 0
                order by seen_at
                """
            ),
            {"did": device},
        ).mappings().all()
    out = []
    for r in rows:
        ts = r["seen_at"]
        out.append(
            {
                "t": ts.isoformat() if ts is not None else "",
                "util": float(r["util_pct"] or 0),
                "mem": float(r["mem_used_mb"] or 0),
                "w": float(r["power_w"] or 0),
            }
        )
    return out


def _spark(values: list[float], color: str = "#3dd68c", w: int = 520, h: int = 88) -> str:
    if len(values) < 2:
        return (
            f'<svg viewBox="0 0 {w} {h}" class="spark" preserveAspectRatio="none">'
            f'<text x="12" y="{h/2+4}" fill="#9aa3b2" font-size="12">waiting for samples</text></svg>'
        )
    mn, mx = min(values), max(values)
    span = (mx - mn) or 1.0
    n = len(values)
    pts = []
    for i, v in enumerate(values):
        x = i / (n - 1) * (w - 8) + 4
        y = (h - 10) - ((v - mn) / span) * (h - 20)
        pts.append("%.1f,%.1f" % (x, y))
    last = values[-1]
    return (
        f'<svg viewBox="0 0 {w} {h}" class="spark" preserveAspectRatio="none">'
        f'<polyline fill="none" stroke="{color}" stroke-width="2" points="{" ".join(pts)}"/>'
        f'<text x="{w-8}" y="14" text-anchor="end" fill="{color}" font-size="12">{last:.0f}</text>'
        f'<text x="8" y="{h-4}" fill="#6b7380" font-size="10">{mn:.0f}</text>'
        f'<text x="8" y="14" fill="#6b7380" font-size="10">{mx:.0f}</text>'
        f"</svg>"
    )


@router.get("/api/health")
def health():
    return {
        "ok": True,
        "app": "crok-lan",
        "door": "lan",
        "crokLan": "http://192.0.2.122",
        "ingest": ["/api/gpu", "/api/ingest", "/api/ups", "/api/edgekit-read"],
        "tokenSet": bool(_token()),
        "keepDays": KEEP_DAYS,
    }


@router.get("/api/gpu")
def gpu_get():
    devs = _devices()
    gpu = next((d for d in devs if d["id"] == "gpu"), None)
    return gpu or {"id": "gpu", "live": False}


@router.get("/api/samples")
def samples_get(device: str = "gpu", hours: float = 1):
    return {"device": device, "hours": hours, "points": _series(device, hours)}


@router.post("/api/gpu")
async def gpu_post(request: Request, authorization: str | None = Header(default=None)):
    _auth(authorization)
    body = await request.json()
    stats = body.get("stats") if isinstance(body.get("stats"), dict) else body
    label = body.get("label") if isinstance(body.get("label"), str) else "NODE-1 24GB GPU"
    clean = _clean(stats)
    out = _pulse("gpu", label, "digest", clean)
    if not _hopped(request.headers):
        _fanout("/api/gpu", {"kind": "gpu", "device": "gpu", "label": label, **clean})
    return JSONResponse(out)


@router.post("/api/ingest")
async def ingest_post(request: Request, authorization: str | None = Header(default=None)):
    _auth(authorization)
    body = await request.json()
    if body.get("kind") == "pings":
        if _hopped(request.headers):
            return JSONResponse({"ok": True, "fanout": "hop"})
        err = _fanout("/api/ingest", {"kind": "pings", "hosts": body.get("hosts") or []})
        return JSONResponse({"ok": not err, "fanout": err or "ok"})
    kind = body.get("kind") if body.get("kind") in ("heartbeat", "ocr", "digest", "sentinel") else "heartbeat"
    device = "gpu" if body.get("device") == "gpu" else "edgekit"
    stats = body.get("stats") if isinstance(body.get("stats"), dict) else body
    label = body.get("label") if isinstance(body.get("label"), str) else (
        "NODE-1 24GB GPU" if device == "gpu" else "EdgeKit Modalix"
    )
    role = "digest" if device == "gpu" else "ingest"
    clean = _clean(stats)
    if device == "edgekit" and not (isinstance(clean.get("sentinelJson"), str) and len(clean.get("sentinelJson") or "") > 8):
        prev = next((d for d in _devices() if d["id"] == "edgekit"), None)
        old = (prev or {}).get("stats") or {}
        if isinstance(old.get("sentinelJson"), str) and len(old["sentinelJson"]) > 8:
            clean["sentinelJson"] = old["sentinelJson"]
    out = _pulse(device, label, role, clean)
    path = "/api/gpu" if device == "gpu" else "/api/ingest"
    if _hopped(request.headers):
        out["fanout"] = "hop"
    else:
        err = _fanout(path, {"kind": kind, "device": device, "label": label, "stats": clean})
        out["fanout"] = err or "ok"
    out["sensors"] = clean.get("metricCount") or (1 if clean.get("sentinelJson") else 0)
    return JSONResponse(out)


def _edgekit_vlm(image: bytes, filename: str, job: str) -> tuple[dict, str]:
    """Receipt photos are not read here. The 4090 queue copies them."""
    raise HTTPException(409, "Photo receipts are read on the 4090. Leave the file queued.")


@router.post("/api/edgekit-read")
@router.post("/api/expense/read")
async def edgekit_read(request: Request, authorization: str | None = Header(default=None)):
    """Photo receipts are copied on the 4090. This door no longer calls Modalix."""
    _auth(authorization)
    return JSONResponse(
        {"ok": False, "error": "Photo receipts are read on the 4090. Leave the file queued."},
        status_code=409,
    )


def _card(d: dict) -> str:
    live = d.get("live")
    stats = d.get("stats") or {}
    age = d.get("ageSec")
    bits = []
    if "utilPct" in stats:
        try:
            bits.append("%s%% util" % int(float(stats["utilPct"])))
        except (TypeError, ValueError):
            pass
    if stats.get("tempC"):
        try:
            bits.append("%s C" % int(float(stats["tempC"])))
        except (TypeError, ValueError):
            pass
    if "powerW" in stats:
        try:
            bits.append("%.1f W" % float(stats["powerW"]))
        except (TypeError, ValueError):
            pass
    if stats.get("metricCount"):
        bits.append("%s sensors" % stats["metricCount"])
    if age is not None:
        bits.append("%ss" % age)
    hostname = str(stats.get("hostname") or "")
    host = str(stats.get("host") or "")
    if d["id"] == "gpu":
        title = "NODE-1 24GB GPU"
        role = "Digest - always on"
        if stats.get("name"):
            role = "%s · %s" % (role, stats.get("name"))
    else:
        title = "EdgeKit Modalix"
        role = "DevKit · 192.0.2.82"
        if hostname:
            role = "%s · %s" % (role, hostname)
        elif host:
            role = "%s · %s" % (role, host)
    note = " | ".join(bits) if live and bits else (
        "waiting on Sentinel" if d["id"] == "edgekit" else "waiting on first heartbeat"
    )
    badge = "LIVE" if live else "NO PULSE"
    badge_cls = "ok" if live else "off"
    watts = ""
    try:
        w = float(stats.get("powerW") or 0)
        if w > 0:
            watts = '<p class="watts">%.1f W</p>' % w
    except (TypeError, ValueError):
        watts = ""
    return (
        '<article class="card"><header><div><h2>%s</h2><p class="role">%s</p></div>'
        '<span class="badge %s">%s</span></header>%s<p class="note">%s</p></article>'
        % (escape(title), escape(str(role)), badge_cls, badge, watts, escape(note))
    )


def _sentinel_html(stats: dict) -> str:
    raw = stats.get("sentinelJson")
    if not isinstance(raw, str) or len(raw) < 8:
        return (
            '<section class="chart" style="margin-top:16px">'
            '<p class="sub">EdgeKit Sentinel</p>'
            '<p class="note">Waiting on the next pulse from modalix. No placeholder values.</p>'
            "</section>"
        )
    try:
        snap = json.loads(raw)
    except Exception:
        return ""
    if not isinstance(snap, dict):
        return ""
    values = ((snap.get("latest") or {}) if isinstance(snap.get("latest"), dict) else {}).get("values") or {}
    metrics = snap.get("metrics") if isinstance(snap.get("metrics"), list) else []
    by = {}
    for m in metrics:
        if isinstance(m, dict) and m.get("key"):
            by[m["key"]] = m
    groups: dict[str, list[str]] = {}
    order: list[str] = []
    n = 0
    for key, val in values.items():
        if not isinstance(val, (int, float)):
            continue
        m = by.get(key) or {}
        g = str(m.get("group") or "other")
        if g not in groups:
            groups[g] = []
            order.append(g)
        label = escape(str(m.get("short") or m.get("label") or key))
        unit = escape(str(m.get("unit") or ""))
        groups[g].append(
            "<li><span>%s</span><span>%.4g %s</span></li>" % (label, float(val), unit)
        )
        n += 1
    if not n:
        return ""
    power = snap.get("power") if isinstance(snap.get("power"), dict) else {}
    now, avg, peak = power.get("current"), power.get("average"), power.get("peak")

    def _w(v):
        try:
            return "%.2f W" % float(v)
        except (TypeError, ValueError):
            return "—"

    rails = ""
    if any(v is not None for v in (now, avg, peak)):
        rails = (
            '<div class="row"><span>now %s</span><span>avg %s</span><span>peak %s</span></div>'
            % (_w(now), _w(avg), _w(peak))
        )
    blocks = []
    for g in order:
        rows = groups[g]
        blocks.append(
            '<div><p class="sub">%s · %s</p><ul class="sensors">%s</ul></div>'
            % (escape(g), len(rows), "".join(rows))
        )
    return (
        '<section class="chart" style="margin-top:16px">'
        '<p class="sub">EdgeKit Sentinel · %s sensors</p>' % n
        + rails
        + "".join(blocks)
        + "</section>"
    )


@router.get("/diagnostics")
def diagnostics(hours: float = Query(default=1)):
    hours = max(0.25, min(float(hours), 168.0))
    devices = _devices()
    cards = "".join(_card(d) for d in devices)
    gpu_w = [p["w"] for p in _series("gpu", hours)]
    edgekit_w = [p["w"] for p in _series("edgekit", hours)]
    edgekit_dev = next((d for d in devices if d["id"] == "edgekit"), None)
    sentinel = _sentinel_html((edgekit_dev or {}).get("stats") or {})
    tabs = []
    for h, label in WINDOWS:
        cls = "on" if abs(h - hours) < 0.01 else ""
        tabs.append('<a class="tf %s" href="/diagnostics?hours=%s">%s</a>' % (cls, h, label))
    gpu_now = gpu_w[-1] if gpu_w else 0
    edgekit_now = edgekit_w[-1] if edgekit_w else 0
    html = f"""<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"/>
<meta http-equiv="refresh" content="8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Diagnostics</title>
<style>
:root {{ color-scheme: dark; }}
body {{ margin:0; background:#12141a; color:#e8eaef; font:15px/1.45 ui-sans-serif,system-ui,sans-serif; }}
main {{ max-width:1100px; margin:0 auto; padding:28px 18px; }}
h1 {{ font-size:28px; margin:0 0 6px; }}
.sub {{ color:#9aa3b2; font-size:11px; letter-spacing:.18em; text-transform:uppercase; }}
.row {{ display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin:10px 0 18px; }}
.tf {{ color:#c5cbd6; text-decoration:none; border:1px solid #2a2f3a; border-radius:6px; padding:4px 10px; font-size:12px; }}
.tf.on {{ color:#3dd68c; border-color:#3dd68c55; }}
.grid {{ display:grid; gap:16px; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); }}
.card, .chart {{ background:#1b1e26; border:1px solid #2a2f3a; border-radius:16px; padding:18px 20px; }}
.charts {{ display:grid; gap:16px; grid-template-columns:1fr 1fr; margin-top:16px; }}
@media (max-width:800px) {{ .charts {{ grid-template-columns:1fr; }} }}
header {{ display:flex; justify-content:space-between; gap:12px; align-items:flex-start; }}
h2 {{ margin:0; font-size:18px; }}
.role {{ margin:4px 0 0; color:#9aa3b2; font-size:13px; }}
.specs {{ color:#c5cbd6; margin:14px 0; }}
.note {{ color:#d7dde8; margin:0; }}
.badge {{ font-size:10px; font-weight:700; letter-spacing:.14em; padding:4px 8px; border-radius:4px; border:1px solid #2a2f3a; }}
.badge.ok {{ color:#3dd68c; border-color:#3dd68c55; }}
.badge.off {{ color:#c9a227; }}
.path {{ margin-top:22px; color:#9aa3b2; font-size:13px; }}
.spark {{ width:100%; height:88px; display:block; }}
.watts {{ font-variant-numeric:tabular-nums; font-size:22px; margin:6px 0 10px; }}
.sensors {{ list-style:none; margin:4px 0 14px; padding:0; display:grid; gap:4px 18px; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); font:12px/1.4 ui-monospace,monospace; }}
.sensors li {{ display:flex; justify-content:space-between; gap:10px; color:#c5cbd6; }}
.sensors span:last-child {{ color:#e8eaef; }}
</style></head>
<body><main>
<p class="sub">Rack - LAN only</p>
<h1>Diagnostics</h1>
<div class="row">{"".join(tabs)}<span class="path">keep {KEEP_DAYS}d / {KEEP_ROWS} samples each</span></div>
<div class="grid">{cards}</div>
{sentinel}
<div class="charts">
  <section class="chart">
    <p class="sub">NODE-1 4090 power</p>
    <p class="watts">{gpu_now:.0f} W</p>
    {_spark(gpu_w, "#5eead4")}
  </section>
  <section class="chart">
    <p class="sub">EdgeKit power</p>
    <p class="watts">{edgekit_now:.0f} W</p>
    {_spark(edgekit_w, "#fbbf24")}
  </section>
</div>
<p class="path">4090 to /api/gpu - EdgeKit Sentinel to /api/ingest - Vertiv to /api/ups. Watts are posted, not estimated.</p>
</main></body></html>"""
    return HTMLResponse(html)


def mount_lan_ingest(app) -> None:
    app.include_router(router)
    _start_pings()


WATCH = (
    ("node1", "NODE-1", "192.0.2.30"),
    ("node2", "NODE-2", os.environ.get("NODE2_IP", "192.0.2.28")),
    ("node3", "Busy Ranch", "192.0.2.52"),
    ("ups", "Vertiv", "192.0.2.156"),
    ("edgekit", "EdgeKit Modalix", "192.0.2.82"),
    ("palette", "Palette", "192.0.2.86"),
    ("estimate", "Estimate", "192.0.2.122"),
)


def _ping_ms(host: str):
    import re
    import subprocess

    try:
        proc = subprocess.run(
            ["ping", "-c", "1", "-W", "1", host],
            capture_output=True,
            text=True,
            timeout=3,
        )
    except Exception:
        return None
    if proc.returncode != 0:
        return None
    found = re.search(r"time[=<]([0-9.]+)", proc.stdout or "")
    return float(found.group(1)) if found else 0.0


def _sweep_pings() -> None:
    hosts = []
    for hid, name, ip in WATCH:
        ms = _ping_ms(ip)
        hosts.append({"id": hid, "name": name, "ip": ip, "ms": ms, "ok": ms is not None})
    err = _fanout("/api/ingest", {"kind": "pings", "hosts": hosts})
    if err:
        print("rack ping fanout:", err)


def _ping_loop() -> None:
    import time

    while True:
        try:
            _sweep_pings()
        except Exception as exc:
            print("rack ping:", exc)
        time.sleep(20)


def _start_pings() -> None:
    import fcntl
    import threading

    try:
        fh = open("/tmp/crok-rack-ping.lock", "w")
        fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return
    threading.Thread(target=_ping_loop, name="rack-ping", daemon=True).start()
    globals()["_ping_lock"] = fh

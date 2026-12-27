#!/usr/bin/env python3
"""Push Forgejo CI runner status to CROK. Runs on the Forgejo container (the Forgejo container) only.

Reads the runner list from Forgejo with a read-only admin-scoped token that never leaves
this machine, and POSTs only {name, status, busy, last_online} for each runner to CROK,
signed with HMAC-SHA256. CROK holds the shared secret, never the Forgejo token.

Python 3 standard library only. Nothing is printed except fixed reason words: never a
token, a secret, a URL query, or a response body.

  push.py              loop forever (the systemd service)
  push.py --once       read and push once, exit 0 on success
  push.py --dry-run    read Forgejo and print name/status per runner; send nothing, needs no secret
  push.py --selftest   print a signed sample body as JSON (no network); used by the CROK tests
"""
import hashlib
import hmac
import json
import os
import ssl
import stat
import sys
import time
import urllib.error
import urllib.request

CONF = os.environ.get("RUNNER_STATUS_CONF", "/etc/crok-runner-status")
API = os.environ.get("FORGEJO_API", "http://127.0.0.1:3000/api/v1").rstrip("/")
SCOPE = os.environ.get("FORGEJO_SCOPE", "admin")  # admin | org | repo
REPO = os.environ.get("FORGEJO_REPO", "crok/CROK")
ORG = os.environ.get("FORGEJO_ORG", "crok")
URL = os.environ.get("CROK_STATUS_URL", "")
INTERVAL = max(5.0, float(os.environ.get("INTERVAL", "10")))
FORGEJO_CA = os.environ.get("FORGEJO_CA_FILE", "")
CROK_CA = os.environ.get("CROK_CA_FILE", "")
STATUSES = ("online", "offline", "idle", "active")


def read_private(name):
    """Read a secret file. Refuse one that group or others can read."""
    path = os.path.join(CONF, name)
    info = os.stat(path)
    if info.st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        raise PermissionError(name + " must be mode 600")
    with open(path, "r", encoding="utf-8") as fh:
        value = fh.read().strip()
    if not value:
        raise ValueError(name + " is empty")
    return value


def runners_path():
    if SCOPE == "admin":
        return "/admin/actions/runners"
    if SCOPE == "org":
        return "/orgs/" + ORG + "/actions/runners"
    if SCOPE == "repo":
        return "/repos/" + REPO + "/actions/runners"
    raise ValueError("FORGEJO_SCOPE must be admin, org or repo")


def ctx(ca_file):
    return ssl.create_default_context(cafile=ca_file) if ca_file else ssl.create_default_context()


def to_iso(value):
    if isinstance(value, (int, float)) and value > 0:
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(value))
    if isinstance(value, str) and value.strip():
        return value.strip()[:40]
    return None


def normalize(rows):
    """Forgejo/Gitea runner rows -> the minimal feed rows. Unknown statuses are skipped."""
    out, seen = [], set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        name = str(row.get("name") or "")[:64]
        status = str(row.get("status") or "").lower()
        if not name or name in seen or status not in STATUSES:
            continue
        seen.add(name)
        busy = (row.get("busy") is True or status == "active") and status != "offline"
        out.append({"name": name, "status": status, "busy": busy, "last_online": to_iso(row.get("last_online"))})
    return out[:32]


def rows_of(data):
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for key in ("runners", "data"):
            if isinstance(data.get(key), list):
                return data[key]
    return []


def read_runners(token):
    rows = []
    for page in range(1, 6):
        req = urllib.request.Request(
            API + runners_path() + "?limit=50&page=" + str(page),
            headers={"Authorization": "token " + token, "Accept": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=8, context=ctx(FORGEJO_CA)) as resp:
            got = rows_of(json.loads(resp.read(1_000_000).decode("utf-8")))
        rows.extend(got)
        if len(got) < 50:
            break
    return normalize(rows)


def body_for(runners, ts):
    return json.dumps({"v": 1, "ts": int(ts), "runners": runners}, separators=(",", ":")).encode("utf-8")


def sign(secret, body):
    return "sha256=" + hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()


def post(secret, runners):
    body = body_for(runners, time.time())
    req = urllib.request.Request(
        URL,
        data=body,
        method="POST",
        headers={"Content-Type": "application/json", "X-Crok-Signature": sign(secret, body)},
    )
    with urllib.request.urlopen(req, timeout=8, context=ctx(CROK_CA)) as resp:
        return resp.status


def cycle(token, secret):
    """One read and one push. Returns a fixed reason word."""
    try:
        runners = read_runners(token)
    except urllib.error.HTTPError as err:
        return "forgejo-http-" + str(err.code)
    except Exception as err:  # never print the message: it can carry a URL
        return "forgejo-" + type(err).__name__
    try:
        status = post(secret, runners)
    except urllib.error.HTTPError as err:
        return "crok-http-" + str(err.code)
    except Exception as err:
        return "crok-" + type(err).__name__
    return "ok" if status == 200 else "crok-http-" + str(status)


def main(argv):
    if "--selftest" in argv:
        ts = int(os.environ.get("SELFTEST_TS", "1765670000"))
        secret = os.environ.get("SELFTEST_SECRET", "selftest-secret")
        sample = [
            {"id": 1, "name": "crok-ci-fj", "status": "active", "busy": True, "last_online": ts},
            {"id": 2, "name": "crok-ci-2-fj", "status": "idle", "busy": False},
            {"id": 3, "name": "crok-ci-3-fj", "status": "offline", "busy": True, "last_online": "2026-12-13T20:00:00Z"},
            {"id": 4, "name": "crok-ci-4-fj", "status": "online", "busy": False},
            {"id": 5, "name": "crok-ci-5-fj", "status": "mystery"},
        ]
        body = body_for(normalize(rows_of({"runners": sample})), ts)
        print(json.dumps({"body": body.decode("utf-8"), "signature": sign(secret, body)}))
        return 0
    dry = "--dry-run" in argv
    once = "--once" in argv or dry
    try:
        token = read_private("token")
        secret = "" if dry else read_private("secret")
        if not dry and not URL.startswith(("https://", "http://")):
            raise ValueError("CROK_STATUS_URL is not set")
        runners_path()
    except Exception as err:
        print("runner-status: config error:", type(err).__name__, str(err) if isinstance(err, (ValueError, PermissionError)) else "", flush=True)
        return 2
    if dry:
        try:
            for r in read_runners(token):
                print(r["name"], r["status"], "busy" if r["busy"] else "-")
        except urllib.error.HTTPError as err:
            print("runner-status: forgejo-http-" + str(err.code))
            return 1
        except Exception as err:
            print("runner-status: forgejo-" + type(err).__name__)
            return 1
        return 0
    last = None
    while True:
        started = time.monotonic()
        reason = cycle(token, secret)
        if reason != last:  # log only a change, so the journal stays quiet
            print("runner-status:", reason, flush=True)
            last = reason
        if once:
            return 0 if reason == "ok" else 1
        time.sleep(max(1.0, INTERVAL - (time.monotonic() - started)))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

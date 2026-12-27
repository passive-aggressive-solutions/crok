#!/usr/bin/env python3
"""Senders that post to CROK set a CROK-<name>/<version> User-Agent."""
from __future__ import annotations

import importlib.util
import io
import json
import os
import sys
import threading
import types
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEEN: list[str | None] = []
ACCESS_IDS: list[str | None] = []
PROD_MODE = {"kind": "ok"}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        return

    def _reply(self):
        SEEN.append(self.headers.get("User-Agent"))
        ACCESS_IDS.append(self.headers.get("CF-Access-Client-Id"))
        if PROD_MODE["kind"] == "down":
            body = b"prod-queue-down"
            self.send_response(500)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if PROD_MODE["kind"] == "status":
            raw = PROD_MODE.get("body") or b""
            body = raw if isinstance(raw, bytes) else str(raw).encode()
            self.send_response(int(PROD_MODE["code"]))
            self.send_header("Content-Type", PROD_MODE.get("type") or "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        body = b'{"ok":true,"empty":true,"choices":[{"message":{"content":"{\\"vendor\\":\\"Ace\\"}"}}]}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = _reply
    do_POST = _reply


def load(name: str):
    path = HERE / name
    spec = importlib.util.spec_from_file_location(name.replace("-", "_").replace(".", "_"), path)
    if spec is None or spec.loader is None:
        raise RuntimeError(name)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def stub_fastapi():
    fastapi = types.ModuleType("fastapi")

    class HTTPException(Exception):
        def __init__(self, status, detail=""):
            super().__init__(detail)
            self.status_code = status

    class APIRouter:
        def get(self, *_a, **_k):
            return lambda fn: fn

        def post(self, *_a, **_k):
            return lambda fn: fn

        def __getattr__(self, _name):
            return lambda *_a, **_k: (lambda fn: fn)

    fastapi.APIRouter = APIRouter
    fastapi.HTTPException = HTTPException
    fastapi.Header = lambda *_a, **_k: None
    fastapi.Query = lambda *_a, **_k: None
    fastapi.Request = object
    fastapi.File = lambda *_a, **_k: None
    fastapi.Form = lambda *_a, **_k: None
    fastapi.UploadFile = object
    responses = types.ModuleType("fastapi.responses")

    class JSONResponse:
        def __init__(self, content=None, status_code=200):
            self.content = content
            self.status_code = status_code

    responses.HTMLResponse = object
    responses.JSONResponse = JSONResponse
    sys.modules["fastapi"] = fastapi
    sys.modules["fastapi.responses"] = responses


def _capture(fn):
    out, err = io.StringIO(), io.StringIO()
    old = sys.stdout, sys.stderr
    sys.stdout, sys.stderr = out, err
    try:
        code = fn()
    finally:
        sys.stdout, sys.stderr = old
    return code, out.getvalue(), err.getvalue()


def _header_map(req) -> dict:
    return {str(key).lower(): value for key, value in req.header_items()}


def access_checks(bid, receipt) -> bool:
    """Access headers, login redirects, Access 403s, and a skipped extra desk."""
    import crok_http

    cid = "Za9cfId-sample-value"
    sec = "Za9cfSec-sample-value"
    for key in ("CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"):
        os.environ.pop(key, None)

    def bare(sender):
        return crok_http.request(
            "http://127.0.0.1/api/gpu-queue",
            headers={"Authorization": "Bearer t"},
            sender=sender,
        )

    missing = _header_map(bare("gpu-bid"))
    if "cf-access-client-id" in missing or "cf-access-client-secret" in missing:
        print("access headers sent while unset", file=sys.stderr)
        return False
    if missing.get("user-agent") != "CROK-gpu-bid/1" or missing.get("authorization") != "Bearer t":
        print("unset access changed the request", file=sys.stderr)
        return False
    os.environ["CF_ACCESS_CLIENT_ID"] = cid
    one_sided = _header_map(bare("gpu-bid"))
    if "cf-access-client-id" in one_sided or "cf-access-client-secret" in one_sided:
        print("access headers sent with one half", file=sys.stderr)
        return False
    os.environ["CF_ACCESS_CLIENT_ID"] = "  "
    os.environ["CF_ACCESS_CLIENT_SECRET"] = "  "
    blank = _header_map(bare("gpu-receipt"))
    if "cf-access-client-id" in blank or "cf-access-client-secret" in blank:
        print("blank access headers were sent", file=sys.stderr)
        return False
    os.environ["CF_ACCESS_CLIENT_SECRET"] = sec
    still = _header_map(bare("gpu-receipt"))
    if "cf-access-client-id" in still or "cf-access-client-secret" in still:
        print("access headers sent with a blank id", file=sys.stderr)
        return False
    os.environ["CF_ACCESS_CLIENT_ID"] = cid
    os.environ["CF_ACCESS_CLIENT_SECRET"] = sec
    full = _header_map(bare("gpu-bid"))
    if full.get("cf-access-client-id") != cid or full.get("cf-access-client-secret") != sec:
        print("access headers missing", file=sys.stderr)
        return False
    if cid in bare("gpu-bid").full_url or sec in bare("gpu-bid").full_url:
        print("access values were put on the url", file=sys.stderr)
        return False
    if any(cid in arg or sec in arg for arg in sys.argv):
        print("access values were put on argv", file=sys.stderr)
        return False
    shown = crok_http.safe_error(RuntimeError("dial %s %s" % (cid, sec)))
    if cid in shown or sec in shown or "[redacted]" not in shown:
        print("safe_error did not redact", file=sys.stderr)
        return False
    src = (HERE / "crok_http.py").read_text()
    if "subprocess" in src or "sys.argv" in src:
        print("crok_http puts values on a command", file=sys.stderr)
        return False

    import crok_http as http

    access = "cloudflareaccess.com"
    desk = "staging.crok.us.com"
    login = "https:" + "//team." + access + "/cdn-cgi/access/login"
    queue = "https://" + desk + "/api/gpu-queue"
    if not http.access_host(login):
        print("access host not detected", file=sys.stderr)
        return False
    if http.access_host(queue):
        print("desk host looked like Access", file=sys.stderr)
        return False
    if http.access_host("https://" + access + ".evil.example.com/login"):
        print("suffix host looked like Access", file=sys.stderr)
        return False
    if not http.access_denied(200, None, b'{"empty":true}', login):
        print("final Access url was not an auth failure", file=sys.stderr)
        return False
    if not http.access_denied(302, {"Location": login}, b"<html>login</html>", "http://127.0.0.1/api/gpu-queue"):
        print("redirect was not an auth failure", file=sys.stderr)
        return False
    html = b"<html><title>Cloudflare Access</title>" + sec.encode() + b"</html>"
    if not http.access_denied(403, {"Content-Type": "text/html; charset=UTF-8"}, html, "https://" + desk + "/api/edgekit-queue"):
        print("html 403 was not an auth failure", file=sys.stderr)
        return False
    if not http.access_denied(403, {"Content-Type": "text/plain"}, b"Forbidden", queue):
        print("non-json 403 was not an auth failure", file=sys.stderr)
        return False
    if not http.access_denied(
        403,
        {"Content-Type": "application/json", "CF-Access-Error": "denied"},
        b'{"empty":false,"id":99}',
        queue,
    ):
        print("access header 403 was not an auth failure", file=sys.stderr)
        return False
    if http.access_denied(403, {"Content-Type": "application/json"}, b'{"error":"unauthorized"}', queue):
        print("json 403 was treated as Access", file=sys.stderr)
        return False
    if http.access_denied(401, {"Content-Type": "application/json"}, b'{"error":"unauthorized"}', "https://" + "crok.us.com" + "/api/gpu-queue"):
        print("app 401 was treated as Access", file=sys.stderr)
        return False

    extra_kind = {"kind": "redirect"}

    class Extra(BaseHTTPRequestHandler):
        hits: list[str] = []
        ids: list[str | None] = []
        secrets: list[str | None] = []

        def log_message(self, *_args):
            return

        def _handle(self):
            Extra.hits.append(self.path)
            Extra.ids.append(self.headers.get("CF-Access-Client-Id"))
            Extra.secrets.append(self.headers.get("CF-Access-Client-Secret"))
            kind = extra_kind["kind"]
            if self.path.startswith("/followed"):
                body = b'{"empty":false,"id":99,"shopId":"s","filename":"a.pdf"}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if kind == "redirect":
                body = b"<html>login " + sec.encode() + b"</html>"
                self.send_response(302)
                self.send_header("Location", "/followed")
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if kind == "html403":
                body = b"<html>Access " + sec.encode() + b"</html>"
                self.send_response(403)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if kind == "header403":
                body = b'{"empty":false,"id":99,"shopId":"s","filename":"a.pdf"}'
                self.send_response(403)
                self.send_header("Content-Type", "application/json")
                self.send_header("CF-Access-Error", "denied")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if kind == "json403":
                body = json.dumps({"error": sec}).encode()
                self.send_response(403)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if kind == "down":
                body = ("down " + sec).encode()
                self.send_response(503)
                self.send_header("Content-Type", "text/plain")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            body = b'{"empty":true}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        do_GET = _handle
        do_POST = _handle

    server = ThreadingHTTPServer(("127.0.0.1", 0), Extra)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    extra_base = "http://127.0.0.1:%d" % port
    os.environ["CROK_EXTRA_DESK_URL"] = extra_base
    os.environ["CROK_EXTRA_INGEST_TOKEN"] = "extra-ingest"

    def reset():
        Extra.hits = []
        Extra.ids = []
        Extra.secrets = []

    def leaked(blob: str) -> bool:
        return cid in blob or sec in blob or "<html" in blob.lower() or "Traceback" in blob

    def skipped(blob: str, access: bool) -> bool:
        lines = [ln for ln in blob.splitlines() if "extra desk skipped" in ln or "Traceback" in ln]
        if len(lines) != 1 or not lines[0].startswith("extra desk skipped:"):
            print("extra desk log count", len(lines), file=sys.stderr)
            return False
        if access and "Cloudflare Access refused this request." not in lines[0]:
            print("missing access message", file=sys.stderr)
            return False
        if not access and "Cloudflare Access refused this request." in blob:
            print("app error classified as Access", file=sys.stderr)
            return False
        return True

    workers = (
        (bid, "no bid waiting", "/api/gpu-queue"),
        (receipt, "empty", "/api/edgekit-queue"),
    )

    def run_pair(kind: str, access: bool, expect_header: bool):
        extra_kind["kind"] = kind
        for mod, empty, path in workers:
            reset()
            before = len(ACCESS_IDS)
            code, out, err = _capture(mod._run_desks)
            blob = out + err
            if code != 0 or empty not in out or leaked(blob) or not skipped(blob, access):
                print("extra desk changed the prod run", kind, file=sys.stderr)
                return False
            if "/followed" in Extra.hits:
                print("redirect was followed", file=sys.stderr)
                return False
            if path not in Extra.hits:
                print("extra desk was not called", file=sys.stderr)
                return False
            if "scoring" in out or "claim" in out:
                print("access body was treated as a job", file=sys.stderr)
                return False
            ids = Extra.ids + ACCESS_IDS[before:]
            if expect_header:
                if not ids or any(v != cid for v in ids):
                    print("access id header missing on the wire", file=sys.stderr)
                    return False
                if any(v != sec for v in Extra.secrets):
                    print("access secret header missing on the wire", file=sys.stderr)
                    return False
            elif any(ids) or any(Extra.secrets):
                print("access headers sent while unset", file=sys.stderr)
                return False
        return True

    os.environ["CF_ACCESS_CLIENT_ID"] = cid
    os.environ["CF_ACCESS_CLIENT_SECRET"] = sec
    if not run_pair("redirect", True, True):
        server.shutdown()
        return False
    if not run_pair("html403", True, True):
        server.shutdown()
        return False
    if not run_pair("header403", True, True):
        server.shutdown()
        return False
    if not run_pair("json403", False, True):
        server.shutdown()
        return False
    reset()
    extra_kind["kind"] = "json403"
    _code, _out, err = _capture(bid._run_desks)
    if sec in err or cid in err or "[redacted]" not in err:
        print("json error was not redacted", file=sys.stderr)
        server.shutdown()
        return False
    reset()
    extra_kind["kind"] = "down"
    code, out, err = _capture(receipt._run_desks)
    blob = out + err
    if code != 0 or "empty" not in out or leaked(blob) or not skipped(blob, False):
        print("non-2xx extra desk failed the timer", file=sys.stderr)
        server.shutdown()
        return False

    os.environ["CROK_EXTRA_DESK_URL"] = "http://127.0.0.1:1"
    for mod, empty, _path in workers:
        code, out, err = _capture(mod._run_desks)
        blob = out + err
        if code != 0 or empty not in out or leaked(blob) or not skipped(blob, False):
            print("network extra desk failed the timer", file=sys.stderr)
            server.shutdown()
            return False

    os.environ["CROK_EXTRA_DESK_URL"] = extra_base
    extra_kind["kind"] = "empty"
    reset()
    code, out, err = _capture(bid._run_desks)
    if code != 0 or "no bid waiting" not in out or "Cloudflare Access refused" in (out + err):
        print("service headers did not reach the app", file=sys.stderr)
        server.shutdown()
        return False
    if not Extra.ids or any(v != cid for v in Extra.ids) or any(v != sec for v in Extra.secrets):
        print("service headers were not sent to the app", file=sys.stderr)
        server.shutdown()
        return False
    if cid in (out + err) or sec in (out + err):
        print("service values were printed", file=sys.stderr)
        server.shutdown()
        return False

    for key in ("CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"):
        os.environ.pop(key, None)
    reset()
    code, out, err = _capture(receipt._run_desks)
    if code != 0 or "empty" not in out or any(Extra.ids) or any(Extra.secrets):
        print("headers were sent while unset", file=sys.stderr)
        server.shutdown()
        return False

    PROD_MODE["kind"] = "down"
    os.environ["CF_ACCESS_CLIENT_ID"] = cid
    os.environ["CF_ACCESS_CLIENT_SECRET"] = sec
    reset()
    code, out, err = _capture(bid._run_desks)
    PROD_MODE["kind"] = "ok"
    if code != 1 or Extra.hits or cid in (out + err) or sec in (out + err) or "Traceback" in (out + err):
        print("prod failure did not stay on the prod desk", file=sys.stderr)
        server.shutdown()
        return False

    server.shutdown()
    for key in ("CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "CROK_EXTRA_DESK_URL", "CROK_EXTRA_INGEST_TOKEN"):
        os.environ.pop(key, None)
    return True


def restart_checks(bid, receipt) -> bool:
    """A prod-desk restart is one log line and exit 0. 500 and 401 still fail."""
    import socket
    import struct
    import urllib.error

    import crok_http

    cid = "Za9cfId-sample-value"
    sec = "Za9cfSec-sample-value"
    gate = os.environ.get("UPS_INGEST_TOKEN") or ""
    os.environ["CF_ACCESS_CLIENT_ID"] = cid
    os.environ["CF_ACCESS_CLIENT_SECRET"] = sec
    os.environ.pop("CROK_EXTRA_DESK_URL", None)
    os.environ.pop("CROK_EXTRA_INGEST_TOKEN", None)
    old_mode = dict(PROD_MODE)
    old_crok = (bid.CROK, receipt.CROK)

    def leaked(blob: str) -> bool:
        return any(v and v in blob for v in (cid, sec, gate)) or "Traceback" in blob

    def lines(blob: str) -> list[str]:
        return [ln for ln in blob.splitlines() if ln.strip()]

    def reset_port() -> int:
        srv = socket.socket()
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("127.0.0.1", 0))
        srv.listen(1)
        port = srv.getsockname()[1]

        def accept() -> None:
            try:
                conn, _addr = srv.accept()
                conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
                conn.close()
            finally:
                srv.close()

        threading.Thread(target=accept, daemon=True).start()
        return port

    try:
        if crok_http.restart_kind(urllib.error.URLError(ConnectionRefusedError())) != "connection refused":
            print("refused connection was not classified", file=sys.stderr)
            return False
        if crok_http.restart_kind(urllib.error.URLError(ConnectionResetError())) != "connection reset":
            print("reset connection was not classified", file=sys.stderr)
            return False
        if crok_http.restart_kind(urllib.error.URLError(TimeoutError("timed out"))):
            print("timeout was treated as a restart", file=sys.stderr)
            return False
        if not all(crok_http.restart_status(code) for code in (502, 503, 504)):
            print("gateway status was not a restart", file=sys.stderr)
            return False
        if crok_http.restart_status(500) or crok_http.restart_status(401):
            print("hard status was treated as a restart", file=sys.stderr)
            return False

        PROD_MODE["kind"] = "status"
        PROD_MODE["type"] = "text/plain"
        PROD_MODE["body"] = ("%s %s %s" % (cid, sec, gate)).encode()
        for status in (502, 503, 504):
            PROD_MODE["code"] = status
            for mod in (bid, receipt):
                code, out, err = _capture(mod._run_desks)
                blob = out + err
                got = lines(blob)
                if code != 0 or len(got) != 1 or got[0] != "desk restarting, skipped: %s" % status or leaked(blob):
                    print("restart skip failed", status, code, got, file=sys.stderr)
                    return False

        for status, ctype, body in (
            (500, "text/plain", ("down %s %s" % (cid, sec)).encode()),
            (401, "application/json", json.dumps({"error": "unauthorized %s %s" % (cid, sec)}).encode()),
        ):
            PROD_MODE["code"] = status
            PROD_MODE["type"] = ctype
            PROD_MODE["body"] = body
            for mod in (bid, receipt):
                code, out, err = _capture(mod._run_desks)
                blob = out + err
                if code == 0 or "desk restarting" in blob or leaked(blob):
                    print("hard failure was skipped", status, code, lines(blob), file=sys.stderr)
                    return False

        for mod in (bid, receipt):
            mod.CROK = "http://127.0.0.1:1"
            code, out, err = _capture(mod._run_desks)
            blob = out + err
            got = lines(blob)
            if code != 0 or len(got) != 1 or got[0] != "desk restarting, skipped: connection refused" or leaked(blob):
                print("refused connection was not a skip", code, got, file=sys.stderr)
                return False

        for mod in (bid, receipt):
            mod.CROK = "http://127.0.0.1:%d" % reset_port()
            code, out, err = _capture(mod._run_desks)
            blob = out + err
            got = lines(blob)
            if (
                code != 0
                or len(got) != 1
                or not got[0].startswith("desk restarting, skipped:")
                or "connection reset" not in got[0]
                or leaked(blob)
            ):
                print("reset connection was not a skip", code, got, file=sys.stderr)
                return False
        return True
    finally:
        PROD_MODE.clear()
        PROD_MODE.update(old_mode)
        bid.CROK, receipt.CROK = old_crok
        for key in ("CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET"):
            os.environ.pop(key, None)


def main() -> int:
    for key in ("CF_ACCESS_CLIENT_ID", "CF_ACCESS_CLIENT_SECRET", "CROK_EXTRA_DESK_URL", "CROK_EXTRA_INGEST_TOKEN"):
        os.environ.pop(key, None)
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d" % port
    os.environ["UPS_INGEST_TOKEN"] = "test-token"
    os.environ["CROK_DESK_URL"] = base
    os.environ["CROK_URL"] = base
    os.environ["EDGEKIT_VLM_URL"] = base

    import crok_http

    assert crok_http.user_agent("sentinel-push") == "CROK-sentinel-push/1"
    assert crok_http.user_agent("gpu-bid", "1") == "CROK-gpu-bid/1"

    sentinel = load("sentinel-push.py")
    sentinel.CROK = base
    sentinel.TOKEN = "test-token"
    sentinel.deliver({"kind": "sentinel"})

    bid = load("crok-gpu-bid.py")
    bid.TOKEN = "test-token"
    bid._req(base + "/api/gpu-queue", b"{}", timeout=5)

    receipt = load("crok-gpu-receipt.py")
    receipt.TOKEN = "test-token"
    receipt._req(base + "/api/edgekit-queue", timeout=5)

    modalix = load("crok-modalix-receipt.py")
    modalix.TOKEN = "test-token"
    modalix._req(base + "/api/edgekit-queue", timeout=5)

    agent = load("crok-volume-agent.py")
    agent.http("GET", base + "/api/volume-agent?node=node1", "volume-token-value-24ch")

    stub_fastapi()
    ingest = load("lan_ingest.py")
    err = ingest._fanout("/api/ingest", {"kind": "pings", "hosts": []})
    assert err == "", err
    try:
        ingest._edgekit_vlm(b"not-an-image", "slip.jpg", "100")
    except Exception:
        pass

    expense = load("lan_expense.py")
    try:
        expense._vlm_read(b"not-an-image", "slip.jpg", "100")
    except Exception:
        pass

    desk = load("lan_desk.py")
    try:
        desk._vlm(b"not-an-image", "slip.jpg", "100")
    except Exception:
        pass
    opened = urllib.request.urlopen

    def capture(req, timeout=20):
        SEEN.append(req.get_header("User-agent"))
        class Resp:
            status = 200
            def read(self):
                return b'{"ok":true}'
            def __enter__(self):
                return self
            def __exit__(self, *_a):
                return False
        return Resp()

    urllib.request.urlopen = capture
    try:
        desk._hang({"vendor": "Ace"})
    finally:
        urllib.request.urlopen = opened

    expected = [
        "CROK-sentinel-push/1",
        "CROK-gpu-bid/1",
        "CROK-gpu-receipt/1",
        "CROK-modalix-receipt/1",
        "CROK-volume-agent/1",
        "CROK-lan-ingest/1",
        "CROK-lan-desk/1",
    ]
    if any(ACCESS_IDS):
        print("access header sent while unset", file=sys.stderr)
        server.shutdown()
        return 1
    if SEEN != expected:
        print("user agents:", json.dumps(SEEN), file=sys.stderr)
        print("expected:", json.dumps(expected), file=sys.stderr)
        server.shutdown()
        return 1
    if not access_checks(bid, receipt):
        server.shutdown()
        return 1
    if not restart_checks(bid, receipt):
        server.shutdown()
        return 1
    server.shutdown()
    print("user-agent ok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

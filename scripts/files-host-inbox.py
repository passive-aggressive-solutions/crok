#!/usr/bin/env python3
"""the files container ciphertext store. Matches knox-drop.ts. Password never arrives.

Every route, including GET /health and /healthcheck, needs a bearer from a
token file: Authorization: Bearer <token>, or the same value in x-drop-token.
No token or a bad token is 401. An empty or missing token file never matches.

SHOP_CALLERS unset keeps today's prod host: one token file (SHOP_TOKEN) and
the datasets in SHOP_DATASET and SHOP_VOLUME_MOUNTS. When SHOP_CALLERS names
a file, each caller has its own token file and dataset prefix. Prod is
knox/crok/ and does not include knox/crok-staging/. Staging is
knox/crok-staging/. A missing or empty callers file fails closed. Token
values are read from files, never from argv.
"""
import hmac
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(os.environ.get("SHOP_FILES", "/shop-files"))
DROPS = ROOT / "drops"
TOKEN_PATH = Path(os.environ.get("SHOP_TOKEN", "/shop-files/token"))
PORT = int(os.environ.get("PORT", "8088"))
SLICE = 1_200_000
PROD_PREFIX = "knox/crok"
STAGING_PREFIX = "knox/crok-staging"
ALLOWED_PREFIXES = {PROD_PREFIX, STAGING_PREFIX}
SHOP_RE = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")
DATASET_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]*(?:/[A-Za-z0-9][A-Za-z0-9_.:-]*)+\Z")


class Caller:
    """Authenticated environment. prefix None is the legacy single-token host."""

    def __init__(self, name: str, prefix: str | None):
        self.name = name
        self.prefix = prefix


def log_refuse(reason: str) -> None:
    text = reason.replace("\n", " ").replace("\r", " ")
    sys.stderr.write(f"files-host refused: {text}\n")


def read_token(path: Path) -> str:
    try:
        return path.read_text().strip()
    except OSError:
        return ""


def token() -> str:
    return read_token(TOKEN_PATH)


def _eq(left: str, right: str) -> bool:
    if not left or not right:
        return False
    try:
        return hmac.compare_digest(left.encode(), right.encode())
    except Exception:
        return False


def _clean_prefix(raw: str) -> str:
    return raw.strip().strip("/")


def under_prefix(dataset: str, prefix: str) -> bool:
    """True when dataset is prefix or one of its children. knox/crok does not cover staging."""
    ds = dataset.strip().strip("/")
    p = _clean_prefix(prefix)
    if not ds or not p or ".." in ds.split("/") or ".." in p.split("/"):
        return False
    if ds != p and not ds.startswith(p + "/"):
        return False
    if p == PROD_PREFIX and (ds == STAGING_PREFIX or ds.startswith(STAGING_PREFIX + "/")):
        return False
    return True


def _dataset_ok(dataset: str) -> bool:
    if not dataset or ".." in dataset or "\\" in dataset or "\x00" in dataset or "\n" in dataset:
        return False
    return DATASET_RE.fullmatch(dataset) is not None


def presented_secret(headers) -> str:
    bearer = headers.get("Authorization", "")
    if bearer.startswith("Bearer "):
        return bearer[len("Bearer ") :]
    return headers.get("x-drop-token", "")


def load_callers(path: str) -> list[tuple[str, str, str]] | None:
    """Lines are: name token-file prefix. None means fail closed (already logged)."""
    file = Path(path)
    try:
        text = file.read_text()
    except OSError:
        log_refuse("callers config missing")
        return None
    found: list[tuple[str, str, str]] = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) != 3:
            log_refuse("callers config line rejected")
            continue
        name, token_file, prefix = parts
        prefix = _clean_prefix(prefix)
        if prefix not in ALLOWED_PREFIXES or not name:
            log_refuse(f"callers prefix rejected for {name or 'caller'}")
            continue
        secret = read_token(Path(token_file))
        if not secret:
            log_refuse(f"token file missing for {name}")
            continue
        found.append((name, secret, prefix))
    if not found:
        log_refuse("callers config missing")
        return None
    return found


def identify(headers) -> Caller | None:
    presented = presented_secret(headers)
    if not presented:
        return None
    callers_path = os.environ.get("SHOP_CALLERS", "").strip()
    if not callers_path:
        if _eq(presented, token()):
            return Caller("prod", None)
        return None
    callers = load_callers(callers_path)
    if not callers:
        return None
    for name, secret, prefix in callers:
        if _eq(presented, secret):
            return Caller(name, prefix)
    return None


# `retain <unix>` is the only sidecar sweep may delete. Bare timestamps
# (including the old 10-year and 24-hour stamps) are not a configured retention.
_RETAIN = re.compile(r"retain ([1-9][0-9]{0,18})\Z")
_SWEEP_LOCK = threading.Lock()
_AUDIT: list[str] = []


def _audit(actor: str, reason: str, key: str) -> None:
    safe_actor = "".join(ch for ch in actor if ch.isalnum() or ch in "._:-")[:80] or "files-host"
    safe_reason = "".join(ch for ch in reason if ch.isalnum() or ch in "._:-")[:80] or "explicit"
    safe_key = "".join(ch for ch in key if ch.isalnum())[:64]
    line = f"file-delete actor={safe_actor} reason={safe_reason} key={safe_key}"
    _AUDIT.append(line)
    sys.stderr.write(line + "\n")


def _classify(text: str) -> tuple[str, int]:
    raw = text.strip()
    if raw == "" or raw == "none":
        return ("none", 0)
    match = _RETAIN.fullmatch(raw)
    if not match:
        return ("ambiguous", 0)
    return ("retain", int(match.group(1)))


def _header_retention(headers) -> str:
    """none, retain, or omit. A bare x-expires number is not a retention."""
    retention = (headers.get("x-retention") or "").strip().lower()
    raw = (headers.get("x-expires") or "").strip()
    if retention == "retain" and raw.isdigit() and int(raw) > 0:
        return f"retain {int(raw)}"
    if retention == "retain":
        return "none"
    if retention == "none" or raw:
        # An older writer sent only a timestamp. That is not configured retention.
        return "none"
    return ""


def _void_sidecar(meta: Path) -> None:
    """Rewrite a non-retain sidecar to none. Never unlinks the object."""
    try:
        text = meta.read_text()
    except OSError:
        return
    kind, _until = _classify(text)
    if kind == "retain" or text.strip() == "none":
        return
    tmp = meta.with_name(meta.name + ".void")
    try:
        tmp.write_text("none\n")
        tmp.replace(meta)
    except OSError:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            return


def _each_object_dir(caller: Caller | None):
    roots: list[Path] = []
    root_ds = os.environ.get("SHOP_DATASET", "knox/crok/jobs-files")
    allow_root = caller is None or caller.prefix is None or under_prefix(root_ds, caller.prefix)
    if allow_root:
        yield DROPS
        roots.append(ROOT)
    for name, path in _mount_rows():
        if caller is not None and caller.prefix and not under_prefix(name, caller.prefix):
            continue
        roots.append(path)
    seen = set()
    for root in roots:
        key = str(root)
        if key in seen:
            continue
        seen.add(key)
        yield root / "drops"
        shops = root / "shops"
        if shops.exists():
            for shop in shops.iterdir():
                if shop.is_dir():
                    yield shop


def void_unconfigured_sidecars(caller: Caller | None = None) -> int:
    """One idempotent pass. Existing non-retain .exp files become none. No object is deleted."""
    n = 0
    for folder in _each_object_dir(caller):
        if not folder.exists():
            continue
        for meta in folder.glob("*.exp"):
            before = ""
            try:
                before = meta.read_text().strip()
            except OSError:
                continue
            _void_sidecar(meta)
            try:
                after = meta.read_text().strip()
            except OSError:
                continue
            if before != after:
                n += 1
    return n


def _sweep_dir(folder: Path, now: float, referenced: set[str]) -> int:
    if not folder.exists():
        return 0
    n = 0
    for meta in folder.glob("*.exp"):
        try:
            kind, until = _classify(meta.read_text())
        except Exception:
            continue
        if kind != "retain" or until > now or meta.stem in referenced:
            continue
        _audit("files-host-sweep", "retain-expired", meta.stem)
        (folder / f"{meta.stem}.bin").unlink(missing_ok=True)
        meta.unlink(missing_ok=True)
        n += 1
    return n


def _mount_rows() -> list[tuple[str, Path]]:
    rows: list[tuple[str, Path]] = []
    raw = os.environ.get("SHOP_VOLUME_MOUNTS", "")
    for part in raw.split(","):
        part = part.strip()
        if "=" not in part:
            continue
        name, path = part.split("=", 1)
        rows.append((name.strip(), Path(path.strip())))
    return rows


def sweep(caller: Caller | None = None, referenced: set[str] | None = None) -> int:
    """Delete only an explicit retain marker that is due and not a referenced id.

    Voids every other sidecar first. That pass does not delete an object.
    """
    protected = referenced or set()
    with _SWEEP_LOCK:
        void_unconfigured_sidecars(caller)
        now = time.time()
        n = 0
        for folder in _each_object_dir(caller):
            n += _sweep_dir(folder, now, protected)
        return n


def _mount_for(dataset: str) -> Path | None:
    if dataset == os.environ.get("SHOP_DATASET", "knox/crok/jobs-files"):
        return ROOT
    raw = os.environ.get("SHOP_VOLUME_MOUNTS", "")
    for part in raw.split(","):
        part = part.strip()
        if "=" not in part:
            continue
        name, path = part.split("=", 1)
        if name.strip() == dataset:
            return Path(path.strip())
    return None


def _safe_shop(shop: str) -> str | None:
    if SHOP_RE.fullmatch(shop) is None:
        return None
    return shop


def confine(root: Path, folder: Path) -> Path | None:
    """Real directory for folder, or None when a symlink or .. leaves root."""
    try:
        root.mkdir(parents=True, exist_ok=True)
        root_real = root.resolve(strict=True)
    except OSError:
        log_refuse("mount path unavailable")
        return None
    try:
        rel = folder.relative_to(root)
    except ValueError:
        log_refuse("path outside mount")
        return None
    current = root_real
    pending: list[str] = []
    started_missing = False
    for part in rel.parts:
        if part in ("", ".", "..") or "/" in part or "\\" in part:
            log_refuse("path traversal")
            return None
        if started_missing:
            pending.append(part)
            continue
        nxt = current / part
        if nxt.is_symlink():
            log_refuse("symlink escape")
            return None
        if not nxt.exists():
            started_missing = True
            pending.append(part)
            continue
        if not nxt.is_dir():
            log_refuse("path outside mount")
            return None
        current = nxt
    if pending:
        for part in pending:
            if SHOP_RE.fullmatch(part) is None and part != "drops" and part != "shops":
                log_refuse("path traversal")
                return None
        return current.joinpath(*pending)
    return current


def object_dir(headers, caller: Caller) -> tuple[Path | None, int, bytes]:
    """Legacy calls (no dataset header) stay on ROOT/drops for the prod caller.

    A dataset header must name the jobs dataset or an entry in
    SHOP_VOLUME_MOUNTS, and that dataset must sit under the caller's prefix
    when SHOP_CALLERS is set. Anything else is 409 or 403. No fallback to
    the app host. A shop header stores the object under shops/<shop>/ on
    that mount. The resolved path has to stay inside the mount.
    """
    dataset = (headers.get("x-volume-dataset") or "").strip()
    shop = (headers.get("x-shop-id") or "").strip()
    if dataset and not _dataset_ok(dataset):
        log_refuse("dataset rejected")
        return None, 403, b"outside prefix"
    if caller.prefix and dataset and not under_prefix(dataset, caller.prefix):
        log_refuse(f"dataset {dataset} outside {caller.prefix}")
        return None, 403, b"outside prefix"
    if not dataset:
        root_ds = os.environ.get("SHOP_DATASET", "knox/crok/jobs-files")
        if caller.prefix and not under_prefix(root_ds, caller.prefix):
            log_refuse(f"legacy path outside {caller.prefix}")
            return None, 403, b"outside prefix"
        folder = confine(ROOT, DROPS)
        if folder is None:
            return None, 403, b"outside prefix"
        return folder, 0, b""
    root = _mount_for(dataset)
    if root is None:
        return None, 409, b"unknown volume"
    if shop:
        safe = _safe_shop(shop)
        if not safe:
            log_refuse("shop path rejected")
            return None, 400, b"bad shop"
        target = root / "shops" / safe
    else:
        target = root / "drops"
    folder = confine(root, target)
    if folder is None:
        return None, 403, b"outside prefix"
    return folder, 0, b""


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return

    def _send(self, code: int, body: bytes, ctype: str = "text/plain", extra: dict | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _auth(self) -> bool:
        # Fail closed: an empty or missing token file must never match an empty header.
        caller = identify(self.headers)
        if caller is None:
            self.caller = None
            return False
        self.caller = caller
        return True

    def handle_one_request(self) -> None:
        """Auth before any route, including ones this class does not implement."""
        try:
            self.raw_requestline = self.rfile.readline(65537)
            if len(self.raw_requestline) > 65536:
                self.requestline = ""
                self.request_version = ""
                self.command = ""
                self.send_error(414)
                return
            if not self.raw_requestline:
                self.close_connection = True
                return
            if not self.parse_request():
                return
            if not self._auth():
                self._send(401, b"unauthorized")
                return
            mname = "do_" + self.command
            if not hasattr(self, mname):
                self._send(501, b"unsupported")
                return
            getattr(self, mname)()
            self.wfile.flush()
        except TimeoutError as exc:
            self.log_error("Request timed out: %r", exc)
            self.close_connection = True

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_GET(self) -> None:
        if not self._auth():
            self._send(401, b"unauthorized")
            return
        path = self.path.split("?", 1)[0]
        if path in ("/health", "/healthcheck"):
            self._send(200, b"ok")
            return
        if path == "/sweep":
            self._send(200, str(sweep(getattr(self, "caller", None))).encode())
            return
        sweep(getattr(self, "caller", None))
        if path.startswith("/drop/"):
            drop_id = path.split("/", 2)[2]
            caller = getattr(self, "caller", None) or Caller("prod", None)
            folder, code, err = object_dir(self.headers, caller)
            if folder is None:
                self._send(code, err)
                return
            blob = folder / f"{drop_id}.bin"
            if not drop_id.isalnum() or not blob.exists():
                self._send(404, b"gone")
                return
            # sweep() already ran. A file that is still here is kept.
            # Do not answer 410 and do not delete on read.
            offset = int(self.headers.get("x-drop-offset") or 0)
            length = int(self.headers.get("x-drop-length") or 0)
            if length:
                length = min(length, SLICE)
                with blob.open("rb") as fh:
                    fh.seek(max(0, offset))
                    data = fh.read(length)
                self._send(200, data, "application/octet-stream", {"x-drop-slice": "1"})
                return
            self._send(200, blob.read_bytes(), "application/octet-stream")
            return
        self._send(404, b"not found")

    def do_PUT(self) -> None:
        if not self._auth():
            self._send(401, b"unauthorized")
            return
        path = self.path.split("?", 1)[0]
        drop_id = path.split("/", 2)[2] if path.startswith("/drop/") else ""
        if not drop_id.isalnum():
            self._send(404, b"bad id")
            return
        n = int(self.headers.get("Content-Length") or 0)
        if n > 16_777_216:
            self._send(413, b"too big")
            return
        offset = int(self.headers.get("x-drop-offset") or 0)
        if offset < 0 or offset > 1_073_741_824:
            self._send(400, b"bad offset")
            return
        sidecar = _header_retention(self.headers)
        caller = getattr(self, "caller", None) or Caller("prod", None)
        folder, code, err = object_dir(self.headers, caller)
        if folder is None:
            self._send(code, err)
            return
        body = self.rfile.read(n)
        folder.mkdir(parents=True, exist_ok=True)
        blob = folder / f"{drop_id}.bin"
        mode = "r+b" if blob.exists() else "w+b"
        with blob.open(mode) as fh:
            fh.seek(offset)
            fh.write(body)
        if sidecar:
            (folder / f"{drop_id}.exp").write_text(sidecar + "\n")
        self._send(200, b"ok")

    def do_DELETE(self) -> None:
        if not self._auth():
            self._send(401, b"unauthorized")
            return
        path = self.path.split("?", 1)[0]
        drop_id = path.split("/", 2)[2] if path.startswith("/drop/") else ""
        if not drop_id.isalnum():
            self._send(404, b"bad id")
            return
        caller = getattr(self, "caller", None) or Caller("prod", None)
        folder, code, err = object_dir(self.headers, caller)
        if folder is None:
            self._send(code, err)
            return
        actor = self.headers.get("x-delete-actor") or "files-host"
        reason = self.headers.get("x-delete-reason") or "explicit"
        _audit(actor, reason, drop_id)
        (folder / f"{drop_id}.bin").unlink(missing_ok=True)
        (folder / f"{drop_id}.exp").unlink(missing_ok=True)
        self._send(200, b"ok")


def main() -> None:
    if "--self-test" in sys.argv[1:]:
        raise SystemExit(_self_test())
    # Existing non-retain sidecars (the 2036 stamps included) become none.
    # This pass does not delete an object.
    void_unconfigured_sidecars()
    if os.environ.get("SWEEP") == "1":
        print(sweep())
        return
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


def _self_test() -> int:
    import http.client
    import tempfile

    global ROOT, DROPS, TOKEN_PATH
    secret = "s3cret-token"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        ROOT = root
        DROPS = root / "drops"
        TOKEN_PATH = root / "token"
        TOKEN_PATH.write_text(secret + "\n")
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        port = int(httpd.server_address[1])
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            def req(method: str, path: str, headers: dict | None = None, body: bytes | None = None) -> tuple[int, bytes]:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                conn.request(method, path, body=body, headers=headers or {})
                res = conn.getresponse()
                data = res.read()
                conn.close()
                return res.status, data

            good = {"Authorization": f"Bearer {secret}"}
            drop = {"x-drop-token": secret}
            closed = [
                ("GET", "/health"),
                ("GET", "/healthcheck"),
                ("GET", "/health?ready=1"),
                ("GET", "/health/"),
                ("GET", "/"),
                ("GET", "/sweep"),
                ("GET", "/drop/abc12345"),
                ("PUT", "/drop/abc12345"),
                ("DELETE", "/drop/abc12345"),
                ("POST", "/health"),
                ("HEAD", "/health"),
                ("OPTIONS", "/health"),
                ("TRACE", "/health"),
            ]
            for method, path in closed:
                status, body = req(method, path)
                # A HEAD response carries no body on the client side. The status is the check.
                assert status == 401 and (method == "HEAD" or body == b"unauthorized"), (method, path, status, body)
            for bad in ("", "nope", secret, f"Bearer {secret}x", f"Bearer  {secret}", "Bearer"):
                status, body = req("GET", "/health", {"Authorization": bad})
                assert status == 401 and body == b"unauthorized", (bad, status, body)
            status, body = req("GET", "/health", {"x-drop-token": "nope"})
            assert status == 401 and body == b"unauthorized", (status, body)

            TOKEN_PATH.write_text("")
            status, body = req("GET", "/health", good)
            assert status == 401 and body == b"unauthorized", (status, body)
            TOKEN_PATH.unlink()
            status, body = req("GET", "/healthcheck", good)
            assert status == 401 and body == b"unauthorized", (status, body)
            TOKEN_PATH.write_text(secret + "\n")

            for headers in (good, drop):
                status, body = req("GET", "/health", headers)
                assert status == 200 and body == b"ok", (headers, status, body)
                status, body = req("GET", "/health?ready=1", headers)
                assert status == 200 and body == b"ok", (headers, status, body)
                status, body = req("GET", "/healthcheck?x=1", headers)
                assert status == 200 and body == b"ok", (headers, status, body)
                status, body = req("HEAD", "/health", headers)
                assert status == 200 and body == b"", (headers, status, body)

            status, body = req("POST", "/health", good)
            assert status == 501 and body == b"unsupported", (status, body)
            status, body = req("GET", "/nope", good)
            assert status == 404 and body == b"not found", (status, body)

            put_headers = {**good, "x-drop-offset": "0", "x-expires": "4102444800"}
            status, body = req("PUT", "/drop/abc12345", put_headers, b"hi")
            assert status == 200 and body == b"ok", (status, body)
            status, body = req("GET", "/drop/abc12345")
            assert status == 401, (status, body)
            status, body = req("GET", "/drop/abc12345", good)
            assert status == 200 and body == b"hi", (status, body)
            assert not (DROPS / "abc12345.bin").exists() or (DROPS / "abc12345.bin").read_bytes() == b"hi"
            status, _ = req("DELETE", "/drop/abc12345")
            assert status == 401
            status, body = req("DELETE", "/drop/abc12345", good)
            assert status == 200 and body == b"ok"
            assert not (DROPS / "abc12345.bin").exists()

            other = root / "estimate"
            os.environ["SHOP_DATASET"] = "knox/crok/jobs-files"
            os.environ["SHOP_VOLUME_MOUNTS"] = f"knox/crok/estimate-files={other}"
            vol = {**good, "x-volume-dataset": "knox/crok/jobs-files", "x-shop-id": "shop-a", "x-drop-offset": "0"}
            status, body = req("PUT", "/drop/shopfile1", vol, b"job-bytes")
            assert status == 200 and body == b"ok", (status, body)
            assert (root / "shops" / "shop-a" / "shopfile1.bin").read_bytes() == b"job-bytes"
            status, body = req("GET", "/drop/shopfile1", good)
            assert status == 404, (status, body)
            status, body = req("GET", "/drop/shopfile1", vol)
            assert status == 200 and body == b"job-bytes", (status, body)
            status, body = req("PUT", "/drop/nopefile1", {**good, "x-volume-dataset": "knox/crok/missing-files"}, b"x")
            assert status == 409 and body == b"unknown volume", (status, body)
            assert not (root / "drops" / "nopefile1.bin").exists()
            est = {**good, "x-volume-dataset": "knox/crok/estimate-files", "x-shop-id": "shop-a", "x-drop-offset": "0"}
            status, body = req("PUT", "/drop/estimate1", est, b"est")
            assert status == 200, (status, body)
            assert (other / "shops" / "shop-a" / "estimate1.bin").read_bytes() == b"est"
            bare = {**good, "x-volume-dataset": "knox/crok/estimate-files", "x-drop-offset": "0"}
            status, body = req("PUT", "/drop/estimated", bare, b"drop")
            assert status == 200, (status, body)
            assert (other / "drops" / "estimated.bin").read_bytes() == b"drop"
            os.environ.pop("SHOP_VOLUME_MOUNTS", None)

            prod_secret = "prod-token-value"
            staging_secret = "staging-token-value"
            TOKEN_PATH.write_text(prod_secret + "\n")
            staging_token = root / "staging.token"
            staging_token.write_text(staging_secret + "\n")
            callers = root / "callers"
            callers.write_text(
                f"prod {TOKEN_PATH} knox/crok/\n"
                f"staging {staging_token} knox/crok-staging/\n"
            )
            os.environ["SHOP_CALLERS"] = str(callers)
            os.environ["SHOP_DATASET"] = "knox/crok/jobs-files"
            staging_mount = root / "staging-jobs"
            os.environ["SHOP_VOLUME_MOUNTS"] = f"knox/crok-staging/jobs-files={staging_mount}"
            prod_h = {"Authorization": f"Bearer {prod_secret}", "x-volume-dataset": "knox/crok/jobs-files", "x-shop-id": "shop-a", "x-drop-offset": "0"}
            staging_h = {"Authorization": f"Bearer {staging_secret}", "x-volume-dataset": "knox/crok-staging/jobs-files", "x-shop-id": "shop-a", "x-drop-offset": "0"}
            status, body = req("PUT", "/drop/prodfile1", prod_h, b"prod")
            assert status == 200 and body == b"ok", (status, body)
            assert (root / "shops" / "shop-a" / "prodfile1.bin").read_bytes() == b"prod"
            status, body = req("PUT", "/drop/cross1", {**prod_h, "x-volume-dataset": "knox/crok-staging/jobs-files"}, b"nope")
            assert status == 403 and body == b"outside prefix", (status, body)
            assert not (staging_mount / "shops" / "shop-a" / "cross1.bin").exists()
            status, body = req("PUT", "/drop/cross2", {**staging_h, "x-volume-dataset": "knox/crok/jobs-files"}, b"nope")
            assert status == 403 and body == b"outside prefix", (status, body)
            assert not (root / "shops" / "shop-a" / "cross2.bin").exists()
            status, body = req("GET", "/drop/prodfile1", {**staging_h, "x-volume-dataset": "knox/crok/jobs-files"})
            assert status == 403, (status, body)
            status, body = req("PUT", "/drop/stagefile", staging_h, b"stage")
            assert status == 200, (status, body)
            assert (staging_mount / "shops" / "shop-a" / "stagefile.bin").read_bytes() == b"stage"
            status, body = req("PUT", "/drop/legacy1", {"Authorization": f"Bearer {staging_secret}", "x-drop-offset": "0"}, b"legacy")
            assert status == 403, (status, body)
            assert not (root / "drops" / "legacy1.bin").exists()
            status, body = req("PUT", "/drop/trav1", {**prod_h, "x-volume-dataset": "knox/crok/../crok-staging/jobs-files"}, b"trav")
            assert status == 403, (status, body)
            status, body = req("PUT", "/drop/trav2", {**prod_h, "x-shop-id": "../etc"}, b"trav")
            assert status == 400, (status, body)
            outside = root / "outside"
            outside.mkdir()
            (staging_mount / "shops").mkdir(parents=True, exist_ok=True)
            (staging_mount / "shops" / "linked").symlink_to(outside)
            status, body = req("PUT", "/drop/link1", {**staging_h, "x-shop-id": "linked"}, b"escaped")
            assert status == 403, (status, body)
            assert not (outside / "link1.bin").exists()
            missing = root / "no-callers"
            os.environ["SHOP_CALLERS"] = str(missing)
            status, body = req("PUT", "/drop/closed1", prod_h, b"closed")
            assert status == 401, (status, body)
            assert not (root / "shops" / "shop-a" / "closed1.bin").exists()
            status, body = req("GET", "/health", {"Authorization": f"Bearer {prod_secret}"})
            assert status == 401, (status, body)
            callers.write_text("")
            os.environ["SHOP_CALLERS"] = str(callers)
            status, body = req("GET", "/health", {"Authorization": f"Bearer {prod_secret}"})
            assert status == 401, (status, body)
            TOKEN_PATH.write_text(secret + "\n")
            os.environ.pop("SHOP_CALLERS", None)
            os.environ["SHOP_VOLUME_MOUNTS"] = f"knox/crok/estimate-files={other}"
            status, body = req("PUT", "/drop/again1", {**good, "x-volume-dataset": "knox/crok/estimate-files", "x-shop-id": "shop-a", "x-drop-offset": "0"}, b"still")
            assert status == 200, (status, body)
            assert (other / "shops" / "shop-a" / "again1.bin").read_bytes() == b"still"
            os.environ.pop("SHOP_VOLUME_MOUNTS", None)
            os.environ["SHOP_DATASET"] = "knox/crok/jobs-files"
            shop = root / "shops" / "shop-a"
            shop.mkdir(parents=True, exist_ok=True)
            past = str(int(time.time()) - 50)
            vol = {**good, "x-volume-dataset": "knox/crok/jobs-files", "x-shop-id": "shop-a"}
            (shop / "olddwg01.bin").write_bytes(b"AC1032")
            (shop / "olddwg01.exp").write_text(past + "\n")
            (shop / "plain0001.bin").write_bytes(b"plain")
            (shop / "ambig001.bin").write_bytes(b"amb")
            (shop / "ambig001.exp").write_text("retain later\n")
            (shop / "year2036a.bin").write_bytes(b"keep")
            (shop / "year2036a.exp").write_text("2100000000\n")
            (shop / "dropkeep1.bin").write_bytes(b"sealed")
            (shop / "dropkeep1.exp").write_text(f"retain {past}\n")
            removed = sweep(referenced={"olddwg01"})
            assert removed == 1, removed
            assert (shop / "olddwg01.bin").read_bytes() == b"AC1032"
            assert (shop / "olddwg01.exp").read_text().strip() == "none"
            assert (shop / "plain0001.bin").read_bytes() == b"plain"
            assert (shop / "ambig001.bin").read_bytes() == b"amb"
            assert (shop / "ambig001.exp").read_text().strip() == "none"
            assert (shop / "year2036a.bin").read_bytes() == b"keep"
            assert (shop / "year2036a.exp").read_text().strip() == "none"
            assert not (shop / "dropkeep1.bin").exists()
            assert any("key=dropkeep1" in line and "reason=retain-expired" in line for line in _AUDIT)
            status, body = req("GET", "/drop/olddwg01", vol)
            assert status == 200 and body == b"AC1032", (status, body)
            retain_h = {**vol, "x-drop-offset": "0", "x-retention": "retain", "x-expires": past}
            status, body = req("PUT", "/drop/dropkeep2", retain_h, b"gone")
            assert status == 200, (status, body)
            status, body = req("GET", "/drop/dropkeep2", vol)
            assert status == 404, (status, body)
            bare_h = {**vol, "x-drop-offset": "0", "x-expires": past}
            status, body = req("PUT", "/drop/bareexp01", bare_h, b"bare")
            assert status == 200, (status, body)
            assert (shop / "bareexp01.exp").read_text().strip() == "none"
            assert (shop / "bareexp01.bin").read_bytes() == b"bare"
            (shop / "drawkeep1.bin").write_bytes(b"dwg")
            (shop / "drawkeep1.exp").write_text(f"retain {past}\n")
            assert sweep(referenced={"drawkeep1"}) == 0
            assert (shop / "drawkeep1.bin").read_bytes() == b"dwg"
        finally:
            httpd.shutdown()
            httpd.server_close()
    print("self-test ok")
    return 0


if __name__ == "__main__":
    main()

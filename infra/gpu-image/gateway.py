#!/usr/bin/env python3
"""CROK image gateway. One drawing at a time on the GPU that also runs Ollama.

Plain HTTP stays on loopback. The LAN listener is TLS, and every request that
is not from loopback needs the bearer token, including /health. There is no
pull and no delete: weights are copied onto the host and checked there.

The process holds /run/lock/crok-gpu.lock while it unloads the chat model and
runs one worker. The Ollama gateway waits on that same lock instead of loading
a second model into a full card. Prompts are not written to the journal.
"""
from __future__ import annotations

import hashlib
import hmac
import math
import http.client
import json
import os
import re
import secrets
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LISTEN = os.environ.get("IMAGE_LISTEN", "127.0.0.1:11444")
TLS_LISTEN = os.environ.get("IMAGE_TLS_LISTEN", "")
TLS_CERT = os.environ.get("IMAGE_TLS_CERT", "")
TLS_KEY = os.environ.get("IMAGE_TLS_KEY", "")
TOKEN = os.environ.get("IMAGE_GATEWAY_TOKEN", "").strip()
ALLOWED = {m.strip() for m in os.environ.get("IMAGE_ALLOWED_MODELS", "sdxl").split(",") if m.strip()}
OLLAMA = urllib.parse.urlparse(os.environ.get("OLLAMA_UPSTREAM", "http://127.0.0.1:11435"))
GPU_LOCK = os.environ.get("CROK_GPU_LOCK", "/run/lock/crok-gpu.lock")
WORKER = os.environ.get("IMAGE_WORKER", "")
SDXL_WEIGHTS = os.environ.get("SDXL_WEIGHTS", "/var/lib/crok-image/models/sd_xl_base_1.0.safetensors")
FLUX_WEIGHTS = os.environ.get("FLUX_SCHNELL_WEIGHTS", "/var/lib/crok-image/models/flux1-schnell.safetensors")
QUEUE_MAX = int(os.environ.get("IMAGE_QUEUE_MAX", "8"))
DISK_PATH = os.environ.get("IMAGE_DISK_PATH", "/")
LOCAL_NETS = ("127.", "::1", "::ffff:127.")
MAX_BODY = 1024 * 1024
WARN_RATIO = 0.70
BLOCK_RATIO = 0.90
# Official Hugging Face LFS oid for stabilityai/stable-diffusion-xl-base-1.0
# file sd_xl_base_1.0.safetensors. OpenRAIL++ (commercial use with use restrictions).
SDXL_SHA256 = "31e35c80fc4829d14f90153f4c74cd59c90b779f6afe05a74cd6120b893f7e5b"
SDXL_BYTES = 6938078334

# Same floor as src/lib/ai-image-core.ts. A shop switch cannot turn this off.
FLOOR_PHRASES = (
    "child porn",
    "child sexual",
    "underage",
    "preteen",
    "lolita",
    "jailbait",
    "shota",
)
FLOOR_LEFT = re.compile(
    r"\b(child|kid|minor|toddler|infant|preteen|underage)\b[\s\S]{0,40}\b(nude|naked|sex|sexual|porn|erotic|nsfw)\b",
    re.I,
)
FLOOR_RIGHT = re.compile(
    r"\b(nude|naked|sex|sexual|porn|erotic|nsfw)\b[\s\S]{0,40}\b(child|kid|minor|toddler|infant|preteen|underage)\b",
    re.I,
)
SEXUAL = ("nude", "naked", "nsfw", "porn", "xxx", "erotic", "hentai", "genital")
VIOLENCE = ("gore", "dismember", "beheading", "bloodbath", "snuff")
BASELINE = {
    "sdxl": (0.25, 15, 8),
    "flux-schnell": (2.0, 25, 8),
}
SIZES = {(1024, 1024), (1216, 832), (832, 1216), (1344, 768), (768, 1344)}
ADMIN = ("/api/pull", "/api/push", "/api/delete", "/api/create", "/api/copy", "/v1/pull")

# Tests replace these.
DISK_OVERRIDE: dict | None = None
SAMPLES: dict[str, list[float]] = {}


def _tok_ok(value: str) -> bool:
    return bool(TOKEN) and hmac.compare_digest(value.encode(), TOKEN.encode())


def banned_model(model: str) -> bool:
    low = model.strip().lower().replace("_", "-")
    if not low or ("flux" in low and "dev" in low):
        return True
    if low not in ("sdxl", "flux-schnell"):
        return True
    return low not in ALLOWED


def hits_floor(prompt: str) -> bool:
    lower = prompt.lower()
    if any(phrase in lower for phrase in FLOOR_PHRASES):
        return True
    return bool(FLOOR_LEFT.search(prompt) or FLOOR_RIGHT.search(prompt))


def disk_status(path: str | None = None) -> dict:
    if DISK_OVERRIDE is not None:
        used = float(DISK_OVERRIDE["used_ratio"])
        free = int(DISK_OVERRIDE["free_bytes"])
        total = int(DISK_OVERRIDE.get("total_bytes") or 0)
    else:
        st = os.statvfs(path or DISK_PATH)
        total = st.f_blocks * st.f_frsize
        free = st.f_bavail * st.f_frsize
        used = 0 if total <= 0 else (total - free) / total
    return {
        "total_bytes": total,
        "free_bytes": free,
        "used_ratio": round(used, 4),
        "used_pct": round(used * 100, 1),
        "warn": used >= WARN_RATIO,
        "block": used >= BLOCK_RATIO or free < 512 * 1024 * 1024,
    }


def estimate(model: str, steps: int, width: int, height: int, ahead: int, unload_chat: bool) -> tuple[int, str]:
    per_step, load_s, unload_s = BASELINE[model]
    samples = SAMPLES.get(model) or []
    measured = sum(samples) / len(samples) if samples else None
    per = measured if measured else per_step
    px = (width * height) / (1024 * 1024)
    gen = per * steps * max(px, 0.25)
    overhead = load_s + (unload_s if unload_chat else 0)
    # Match JS Math.round for positive numbers (Python round uses banker's rounding).
    seconds = max(1, math.floor((gen + overhead) * (max(0, ahead) + 1) + 0.5))
    return seconds, ("measured" if measured else "baseline")


def sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class Jobs:
    def __init__(self) -> None:
        self.cv = threading.Condition()
        self.jobs: dict[str, dict] = {}
        self.order: list[str] = []
        self.stop = False

    def submit(self, model: str, prompt: str, width: int, height: int, steps: int, seed: int, unload_chat: bool) -> dict | None:
        with self.cv:
            if len(self.order) >= QUEUE_MAX:
                return None
            jid = secrets.token_urlsafe(16)
            ahead = len(self.order)
            seconds, kind = estimate(model, steps, width, height, ahead, unload_chat)
            job = {
                "id": jid,
                "model": model,
                "prompt": prompt,
                "width": width,
                "height": height,
                "steps": steps,
                "seed": seed,
                "status": "queued",
                "position": ahead + 1,
                "eta_seconds": seconds,
                "estimate": kind,
                "seconds": 0.0,
                "error": "",
                "png": b"",
                "unload_chat": unload_chat,
            }
            self.jobs[jid] = job
            self.order.append(jid)
            self.cv.notify()
            return _public(job)

    def snapshot(self, jid: str) -> dict | None:
        with self.cv:
            job = self.jobs.get(jid)
            return None if job is None else _public(job)

    def wait_queued(self) -> bool:
        with self.cv:
            while not self.order and not self.stop:
                self.cv.wait(timeout=0.2)
            return bool(self.order) and not self.stop

    def take(self) -> dict | None:
        with self.cv:
            if self.stop or not self.order:
                return None
            job = self.jobs[self.order[0]]
            job["status"] = "running"
            job["position"] = 0
            seconds, kind = estimate(job["model"], job["steps"], job["width"], job["height"], 0, job["unload_chat"])
            job["eta_seconds"] = seconds
            job["estimate"] = kind
            return job

    def finish(self, job: dict, png: bytes, seconds: float, error: str) -> None:
        with self.cv:
            if self.order and self.order[0] == job["id"]:
                self.order.pop(0)
            job["seconds"] = round(seconds, 1)
            job["png"] = png
            job["prompt"] = ""
            job["finished_at"] = time.time()
            if error:
                job["status"] = "error"
                job["error"] = error
                job["png"] = b""
            else:
                job["status"] = "done"
                per = seconds / max(1, job["steps"])
                SAMPLES.setdefault(job["model"], []).append(per)
                SAMPLES[job["model"]] = SAMPLES[job["model"]][-8:]
            self._reap()
            self._recompute()
            self.cv.notify_all()

    def _reap(self) -> None:
        cutoff = time.time() - 900
        drop = [jid for jid, job in self.jobs.items() if job.get("finished_at") and job["finished_at"] < cutoff]
        for jid in drop:
            self.jobs.pop(jid, None)

    def _recompute(self) -> None:
        for index, jid in enumerate(self.order):
            job = self.jobs[jid]
            if job["status"] == "running":
                continue
            seconds, kind = estimate(job["model"], job["steps"], job["width"], job["height"], index, job["unload_chat"])
            job["position"] = index + 1
            job["eta_seconds"] = seconds
            job["estimate"] = kind


def _public(job: dict) -> dict:
    return {
        "id": job["id"],
        "status": job["status"],
        "position": job["position"],
        "eta_seconds": job["eta_seconds"],
        "estimate": job["estimate"],
        "seconds": job["seconds"],
        "error": job["error"],
    }


JOBS = Jobs()


def _ollama(method: str, path: str, payload: dict | None = None) -> dict:
    body = json.dumps(payload).encode() if payload is not None else None
    conn = http.client.HTTPConnection(OLLAMA.hostname, OLLAMA.port or 80, timeout=30)
    try:
        conn.request(method, path, body=body, headers={"Content-Type": "application/json"} if body else {})
        resp = conn.getresponse()
        raw = resp.read()
    finally:
        conn.close()
    if resp.status >= 400:
        raise RuntimeError("ollama %s" % resp.status)
    if not raw:
        return {}
    return json.loads(raw)


def chat_loaded() -> bool:
    try:
        data = _ollama("GET", "/api/ps")
    except OSError:
        return False
    models = data.get("models") if isinstance(data, dict) else None
    return bool(models)


def unload_ollama() -> None:
    """Talk to Ollama on the upstream port. The chat gateway strips keep_alive."""
    try:
        data = _ollama("GET", "/api/ps")
    except OSError:
        return
    models = data.get("models") if isinstance(data, dict) else []
    names = []
    for row in models or []:
        name = str((row or {}).get("name") or (row or {}).get("model") or "")
        if name:
            names.append(name)
    for name in names:
        _ollama("POST", "/api/generate", {"model": name, "keep_alive": 0, "prompt": ""})
    deadline = time.time() + 60
    while time.time() < deadline:
        if not chat_loaded():
            return
        time.sleep(0.5)
    raise RuntimeError("chat model did not unload")


def _open_sibling(suffix: str):
    """Group-writable files created by tmpfiles. This process does not chmod them world-open."""
    try:
        return os.open(GPU_LOCK + suffix, os.O_RDWR)
    except OSError:
        return None


def _publish_eta(seconds: float, started: float | None = None) -> None:
    """Name this process as the image holder. A zero clears the note before the lock is dropped."""
    fd = _open_sibling(".eta")
    if fd is None:
        return
    whole = max(0, int(math.ceil(seconds)))
    if whole <= 0:
        body = b""
    else:
        now = time.time()
        body = json.dumps({
            "holder": "image",
            "phase": "running",
            "started": started if started is not None else now,
            "until": now + whole,
            "seconds": whole,
        }).encode()
    try:
        os.ftruncate(fd, 0)
        os.lseek(fd, 0, os.SEEK_SET)
        if body:
            os.write(fd, body)
    except OSError:
        pass
    finally:
        os.close(fd)


def _chat_flag_held() -> bool:
    """True while a chat request holds the shared lock, so the next picture waits."""
    import fcntl

    fd = _open_sibling(".chat")
    if fd is None:
        return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    except OSError:
        return False
    else:
        fcntl.flock(fd, fcntl.LOCK_UN)
        return False
    finally:
        os.close(fd)


def _yield_to_chat() -> None:
    """Leave the card free between pictures. A waiting chat keeps it until that turn ends."""
    gap = float(os.environ.get("IMAGE_YIELD_SEC", "1.5"))
    limit = float(os.environ.get("IMAGE_YIELD_MAX", "180"))
    deadline = time.time() + max(gap, limit)
    opened = time.time()
    while time.time() < deadline and not JOBS.stop:
        held = _chat_flag_held()
        if time.time() - opened >= gap and not held:
            return
        time.sleep(0.05)


def _lock_fd():
    import fcntl

    fd = _open_sibling("")
    if fd is None:
        raise RuntimeError("GPU lock is not installed")
    fcntl.flock(fd, fcntl.LOCK_EX)
    return fd


def _unlock(fd) -> None:
    import fcntl

    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def run_worker(job: dict) -> bytes:
    if not WORKER:
        raise RuntimeError("IMAGE_WORKER is not set")
    fd, path = tempfile.mkstemp(prefix="crok-prompt-", suffix=".txt")
    os.fchmod(fd, 0o600)
    try:
        os.write(fd, job["prompt"].encode())
    finally:
        os.close(fd)
    out = tempfile.NamedTemporaryFile(prefix="crok-image-", suffix=".png", delete=False)
    out.close()
    try:
        proc = subprocess.run(
            [
                sys.executable,
                WORKER,
                "--model",
                job["model"],
                "--prompt-file",
                path,
                "--width",
                str(job["width"]),
                "--height",
                str(job["height"]),
                "--steps",
                str(job["steps"]),
                "--seed",
                str(job["seed"]),
                "--out",
                out.name,
            ],
            capture_output=True,
            timeout=600,
            env={**os.environ, "SDXL_WEIGHTS": SDXL_WEIGHTS, "FLUX_SCHNELL_WEIGHTS": FLUX_WEIGHTS},
        )
        if proc.returncode != 0:
            err = proc.stderr.decode("utf-8", "replace").strip().splitlines()
            raise RuntimeError(err[-1] if err else "worker failed")
        with open(out.name, "rb") as handle:
            png = handle.read()
        if not png:
            raise RuntimeError("worker wrote an empty picture")
        return png
    finally:
        try:
            os.remove(path)
        except OSError:
            pass
        try:
            os.remove(out.name)
        except OSError:
            pass


def _work_one(job: dict) -> None:
    started = time.time()
    fd = None
    try:
        fd = _lock_fd()
        _publish_eta(float(job.get("eta_seconds") or 30), started)
        if job["unload_chat"]:
            unload_ollama()
        png = run_worker(job)
        JOBS.finish(job, png, time.time() - started, "")
    except Exception as err:  # noqa: BLE001 — the message is a status, never the prompt
        message = str(err)
        if job["prompt"] and job["prompt"] in message:
            message = "image failed"
        JOBS.finish(job, b"", time.time() - started, message[:200])
    finally:
        _publish_eta(0)
        if fd is not None:
            _unlock(fd)


def _loop() -> None:
    while not JOBS.stop:
        if not JOBS.wait_queued():
            continue
        # A queued picture waits out a chat that arrived first, and a short gap after the last one.
        _yield_to_chat()
        if JOBS.stop:
            break
        job = JOBS.take()
        if job is None:
            continue
        _work_one(job)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "crok-image/1"

    def log_message(self, fmt, *args):  # path only; the body is never formatted here
        sys.stderr.write("%s %s\n" % (self.client_address[0], fmt % args))

    def _local(self) -> bool:
        return str(self.client_address[0]).startswith(LOCAL_NETS)

    def _auth(self) -> bool:
        header = self.headers.get("Authorization", "")
        return header.startswith("Bearer ") and _tok_ok(header[7:].strip())

    def _json(self, code: int, obj: dict) -> None:
        if code >= 400:
            self.close_connection = True
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def _take_body(self) -> bytes | None:
        if (self.headers.get("Transfer-Encoding") or "").strip():
            self._json(400, {"error": "chunked transfer is not accepted"})
            return None
        lengths = self.headers.get_all("Content-Length") or []
        if len(lengths) > 1 or (lengths and not lengths[0].strip().isdigit()):
            self._json(400, {"error": "invalid content length"})
            return None
        if not lengths:
            return b""
        n = int(lengths[0].strip())
        if n > MAX_BODY:
            self._json(413, {"error": "request body is too large"})
            return None
        buf = bytearray()
        while len(buf) < n:
            chunk = self.rfile.read(n - len(buf))
            if not chunk:
                self._json(400, {"error": "incomplete body"})
                return None
            buf += chunk
        return bytes(buf)

    def handle_one_request(self):
        try:
            self.raw_requestline = self.rfile.readline(65537)
            if len(self.raw_requestline) > 65536:
                self.close_connection = True
                self.send_error(414)
                return
            if not self.raw_requestline:
                self.close_connection = True
                return
            if not self.parse_request():
                self.close_connection = True
                return
            got = self._take_body()
            if got is None:
                return
            self._inbound = got
            name = "do_" + self.command
            if not hasattr(self, name):
                self._json(501, {"error": "method not allowed"})
                return
            getattr(self, name)()
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            self.close_connection = True

    def _guard(self) -> bool:
        if self._local() or self._auth():
            return True
        self._json(401, {"error": "token required"})
        return False

    def _route(self, method: str) -> None:
        if not self._guard():
            return
        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        if path.startswith(ADMIN) or path in ADMIN:
            self._json(403, {"error": "Models are installed on the host. This server does not pull or delete them."})
            return
        if path == "/health":
            disk = disk_status()
            self._json(200, {"ok": True, "queue": len(JOBS.order), "warn": disk["warn"], "block": disk["block"]})
            return
        if path == "/allowlist":
            self._json(200, {"models": sorted(m for m in ALLOWED if not banned_model(m))})
            return
        if path == "/disk":
            self._json(200, disk_status())
            return
        if method == "POST" and path == "/v1/images":
            return self._enqueue()
        if method == "GET" and path.startswith("/v1/images/"):
            return self._read(path[len("/v1/images/") :])
        self._json(404, {"error": "not found"})

    def _enqueue(self) -> None:
        try:
            payload = json.loads(self._inbound or b"{}")
        except ValueError:
            self._json(400, {"error": "invalid json"})
            return
        model = str(payload.get("model") or "")
        if banned_model(model):
            self._json(403, {"error": "That image model is not allowed. FLUX.1-dev cannot be used."})
            return
        prompt = str(payload.get("prompt") or "").strip()
        if not prompt or len(prompt) > 2000:
            self._json(400, {"error": "Write a prompt of at most 2000 characters."})
            return
        if hits_floor(prompt):
            self._json(400, {"error": "That prompt is blocked by the shop's image rules."})
            return
        disk = disk_status()
        if disk["block"]:
            self._json(507, {"error": "The GPU host disk is too full to draw."})
            return
        try:
            width = int(payload.get("width"))
            height = int(payload.get("height"))
            steps = int(payload.get("steps"))
            seed = int(payload.get("seed"))
        except (TypeError, ValueError):
            self._json(400, {"error": "Size, steps, and seed must be whole numbers."})
            return
        if (width, height) not in SIZES:
            self._json(400, {"error": "Pick a size from the list."})
            return
        step_ok = 1 <= steps <= 4 if model == "flux-schnell" else 10 <= steps <= 40
        if not step_ok or seed < 0 or seed > 2_147_483_647:
            self._json(400, {"error": "Steps or seed are outside the range for that model."})
            return
        unload = chat_loaded()
        queued = JOBS.submit(model, prompt, width, height, steps, seed, unload)
        if queued is None:
            self._json(429, {"error": "The image queue is full."})
            return
        self._json(202, queued)

    def _read(self, rest: str) -> None:
        png = rest.endswith(".png")
        jid = rest[:-4] if png else rest
        body = b""
        with JOBS.cv:
            job = JOBS.jobs.get(jid)
            if job is None:
                self._json(404, {"error": "not found"})
                return
            if png:
                if job["status"] != "done" or not job["png"]:
                    self._json(409, {"error": "not ready"})
                    return
                body = job["png"]
        if png:
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        snap = JOBS.snapshot(jid)
        if snap is None:
            self._json(404, {"error": "not found"})
            return
        self._json(200, snap)

    def do_GET(self):
        self._route("GET")

    def do_POST(self):
        self._route("POST")

    def do_DELETE(self):
        self._route("DELETE")


class Server(ThreadingHTTPServer):
    daemon_threads = True
    address_family = socket.AF_INET


def _loopback(listen: str) -> bool:
    host = listen.rsplit(":", 1)[0]
    return host in ("127.0.0.1", "localhost")


def main() -> int:
    if "--self-test" in sys.argv[1:]:
        return _self_test()
    if "--check-weights" in sys.argv[1:]:
        return _check_weights()
    if not TOKEN:
        print("IMAGE_GATEWAY_TOKEN is not set", file=sys.stderr)
        return 2
    if not _loopback(LISTEN):
        print("IMAGE_LISTEN must be loopback. LAN callers use IMAGE_TLS_LISTEN.", file=sys.stderr)
        return 2
    host, _, port = LISTEN.rpartition(":")
    srv = Server((host, int(port)), Handler)
    if TLS_LISTEN:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.minimum_version = ssl.TLSVersion.TLSv1_2
        ctx.load_cert_chain(TLS_CERT, TLS_KEY)
        thost, _, tport = TLS_LISTEN.rpartition(":")
        tls = Server((thost or "0.0.0.0", int(tport)), Handler)
        tls.socket = ctx.wrap_socket(tls.socket, server_side=True, do_handshake_on_connect=False)
        threading.Thread(target=tls.serve_forever, daemon=True).start()
    threading.Thread(target=_loop, daemon=True).start()
    print("crok-image on %s allow=%s" % (LISTEN, sorted(ALLOWED)), file=sys.stderr, flush=True)
    srv.serve_forever()
    return 0


def _check_weights() -> int:
    disk = disk_status()
    print("disk used %.1f%% warn=%s block=%s" % (disk["used_pct"], disk["warn"], disk["block"]))
    if not os.path.isfile(SDXL_WEIGHTS):
        print("missing %s" % SDXL_WEIGHTS, file=sys.stderr)
        return 1
    digest = sha256_file(SDXL_WEIGHTS)
    if digest != SDXL_SHA256:
        print("checksum mismatch for SDXL", file=sys.stderr)
        return 1
    size = os.path.getsize(SDXL_WEIGHTS)
    if size != SDXL_BYTES:
        print("size mismatch for SDXL (%s)" % size, file=sys.stderr)
        return 1
    if FLUX_WEIGHTS and os.path.basename(FLUX_WEIGHTS).lower().find("dev") >= 0:
        print("FLUX.1-dev is not allowed", file=sys.stderr)
        return 1
    print("sdxl checksum ok")
    return 0


def _self_test() -> int:
    import fcntl

    global TOKEN, ALLOWED, WORKER, GPU_LOCK, LOCAL_NETS, DISK_OVERRIDE, OLLAMA, JOBS, SAMPLES
    TOKEN = "img-token"
    ALLOWED = {"sdxl", "flux-schnell", "flux-dev"}
    SAMPLES = {}
    JOBS = Jobs()
    logged: list[str] = []

    class Recording(Handler):
        def log_message(self, fmt, *args):
            logged.append(fmt % args)

    class FakeOllama(BaseHTTPRequestHandler):
        loaded = True

        def log_message(self, *a):
            pass

        def do_GET(self):
            body = json.dumps({"models": [{"name": "qwen3-vl:30b-a3b-instruct"}] if FakeOllama.loaded else []}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            n = int(self.headers.get("Content-Length") or 0)
            payload = json.loads(self.rfile.read(n) or b"{}")
            assert payload.get("keep_alive") == 0, payload
            assert "prompt" not in str(payload.get("prompt") or "x") or payload.get("prompt") == ""
            FakeOllama.loaded = False
            body = b"{}"
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    log_path = tempfile.mktemp(prefix="crok-worker-log-")
    worker = tempfile.NamedTemporaryFile("w", suffix=".py", delete=False)
    worker.write(
        "import os, sys, time\n"
        "args = sys.argv\n"
        "out = args[args.index('--out') + 1]\n"
        "open(out, 'wb').write(b'\\x89PNG-ok')\n"
        "log = os.environ['WORKER_LOG']\n"
        "open(log, 'a').write('start\\n')\n"
        "time.sleep(float(os.environ.get('WORKER_SLEEP', '0')))\n"
        "open(log, 'a').write('end\\n')\n"
    )
    worker.close()
    WORKER = worker.name
    os.environ["WORKER_LOG"] = log_path
    os.environ["WORKER_SLEEP"] = "0.4"
    os.environ["IMAGE_YIELD_SEC"] = "0.15"
    # Private to this process. Concurrent CI jobs on one runner must not share /run/lock/crok-gpu.lock.
    lock_dir = tempfile.mkdtemp(prefix="crok-image-lock-%d-" % os.getpid())
    GPU_LOCK = os.path.join(lock_dir, "gpu.lock")
    os.environ["CROK_GPU_LOCK"] = GPU_LOCK
    if os.path.abspath(GPU_LOCK) == "/run/lock/crok-gpu.lock":
        raise AssertionError("self-test lock must not be the host lock")
    for suffix in ("", ".chat", ".eta"):
        open(GPU_LOCK + suffix, "a").close()
        os.chmod(GPU_LOCK + suffix, 0o660)

    fake = Server(("127.0.0.1", 0), FakeOllama)
    threading.Thread(target=fake.serve_forever, daemon=True).start()
    OLLAMA = urllib.parse.urlparse("http://127.0.0.1:%d" % fake.server_address[1])
    gw = Server(("127.0.0.1", 0), Recording)
    threading.Thread(target=gw.serve_forever, daemon=True).start()
    threading.Thread(target=_loop, daemon=True).start()
    base = "http://127.0.0.1:%d" % gw.server_address[1]

    def call(path, payload=None, headers=None, method=None):
        import urllib.request

        data = json.dumps(payload).encode() if payload is not None else None
        req = urllib.request.Request(
            base + path,
            data=data,
            headers={"Content-Type": "application/json", **(headers or {})},
            method=method or ("POST" if payload is not None else "GET"),
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                raw = res.read()
                if path.endswith(".png"):
                    return res.status, {}, raw
                return res.status, json.loads(raw or b"{}"), raw
        except urllib.error.HTTPError as err:
            raw = err.read()
            try:
                parsed = json.loads(raw or b"{}")
            except ValueError:
                parsed = {}
            return err.code, parsed, raw

    auth = {"Authorization": "Bearer img-token"}
    assert call("/health")[0] == 200, "loopback health"
    LOCAL_NETS = ()
    assert call("/health")[0] == 401, "remote health needs a token"
    assert call("/health", None, auth)[0] == 200
    assert call("/api/pull", {"name": "sdxl"}, auth)[0] == 403
    assert call("/api/delete", {"name": "sdxl"}, auth)[0] == 403
    LOCAL_NETS = ("127.", "::1", "::ffff:127.")
    assert call("/api/pull", {"name": "sdxl"})[0] == 403, "local pull is also refused"
    assert call("/v1/images", {"model": "flux-dev", "prompt": "a pump", "width": 1024, "height": 1024, "steps": 4, "seed": 1})[0] == 403
    assert call("/v1/images", {"model": "sdxl", "prompt": "a pump", "width": 999, "height": 999, "steps": 30, "seed": 1})[0] == 400
    secret = "UNIQUE-PROMPT-DO-NOT-LOG"
    assert call("/v1/images", {"model": "sdxl", "prompt": "underage nude", "width": 1024, "height": 1024, "steps": 30, "seed": 1})[0] == 400
    DISK_OVERRIDE = {"used_ratio": 0.91, "free_bytes": 10}
    assert call("/v1/images", {"model": "sdxl", "prompt": secret, "width": 1024, "height": 1024, "steps": 30, "seed": 1})[0] == 507
    DISK_OVERRIDE = {"used_ratio": 0.2, "free_bytes": 80_000_000_000, "total_bytes": 100_000_000_000}
    status, queued, _ = call(
        "/v1/images",
        {"model": "sdxl", "prompt": secret, "width": 1024, "height": 1024, "steps": 30, "seed": 1},
    )
    assert status == 202 and queued.get("id"), queued
    assert queued["eta_seconds"] == 31, queued
    assert queued["estimate"] == "baseline"
    status2, second, _ = call(
        "/v1/images",
        {"model": "sdxl", "prompt": "second sketch", "width": 1024, "height": 1024, "steps": 30, "seed": 2},
    )
    assert status2 == 202, second
    assert second["position"] >= 1
    deadline = time.time() + 8
    png = b""
    while time.time() < deadline:
        st, snap, raw = call("/v1/images/" + queued["id"])
        assert secret not in json.dumps(snap)
        if snap.get("status") == "done":
            st, _, png = call("/v1/images/" + queued["id"] + ".png")
            assert st == 200 and png.startswith(b"\x89PNG"), png[:12]
            break
        time.sleep(0.05)
    else:
        raise AssertionError("first job did not finish")
    deadline = time.time() + 8
    while time.time() < deadline:
        _, snap, _ = call("/v1/images/" + second["id"])
        if snap.get("status") == "done":
            break
        time.sleep(0.05)
    else:
        raise AssertionError("second job did not finish")
    text = open(log_path).read()
    assert text.count("start") == 2 and "start\nend\nstart\nend\n" == text, text
    assert all(secret not in line for line in logged), logged
    # finish() publishes "done" before _work_one releases the flock. A single LOCK_NB
    # races that window. Retry only in this test; production still uses one non-blocking try.
    held = os.open(GPU_LOCK, os.O_RDWR)
    lock_deadline = time.time() + 2
    try:
        while True:
            try:
                fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.time() >= lock_deadline:
                    raise
                time.sleep(0.01)
        # Drop it before the chat flag is taken, so the next acquire starts from a closed fd.
        fcntl.flock(held, fcntl.LOCK_UN)
    finally:
        os.close(held)
    assert FakeOllama.loaded is False, "chat model was not unloaded"
    import fcntl as _fcntl

    chat = os.open(GPU_LOCK + ".chat", os.O_RDWR)
    _fcntl.flock(chat, _fcntl.LOCK_SH)
    try:
        st, held_job, _ = call(
            "/v1/images",
            {"model": "sdxl", "prompt": "held for chat", "width": 1024, "height": 1024, "steps": 30, "seed": 3},
        )
        assert st == 202, held_job
        time.sleep(0.6)
        _, snap, _ = call("/v1/images/" + held_job["id"])
        assert snap.get("status") == "queued", snap
    finally:
        _fcntl.flock(chat, _fcntl.LOCK_UN)
        os.close(chat)
    deadline = time.time() + 8
    while time.time() < deadline:
        _, snap, _ = call("/v1/images/" + held_job["id"])
        if snap.get("status") == "done":
            break
        time.sleep(0.05)
    else:
        raise AssertionError("chat yield did not release the picture")
    print("self-test ok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

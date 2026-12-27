#!/usr/bin/env python3
"""CROK GPU gateway: one front door for the single RTX 4090.

Ollama is the resident server. llama-swap (OpenAI /v1 on GATEWAY_LLAMASWAP_URL)
can serve extra model ids. They share the card and do not yield to each other,
so a request unloads the other backend before it loads. That unload and the
following load hold the same card lock as a chat turn, and a live load keeps
the batch lease from starting.

Two lanes share the card:
  interactive  AnythingLLM and people's agents. Always forwarded at once.
  batch        crok-gpu-receipt / crok-gpu-bid. Waits until no chat is running
               and none has finished in the last IDLE_SECS, one batch at a time.

Batch callers identify themselves with a gateway token, either
  * Authorization: Bearer <token> plus X-Priority: batch, or
  * a path prefix /b/<token>/... (lets unchanged workers use OLLAMA_URL=http://host:11434/b/<token>).
Workers that hold a lease (POST /lease) skip the wait; others queue up to BATCH_MAX_WAIT
seconds and then get 429.

Tokens: GATEWAY_TOKEN is caller "default" (LOCAL_AI_GATEWAY_TOKEN on this process is the
same caller). LOCAL_AI_GATEWAY_TOKENS is comma-separated name=token pairs, one per holder.
The journal logs the caller name, never the token.

Other rules: model allowlist on inference paths, num_ctx/keep_alive stripped so the one
resident model never reloads, admin paths (pull/delete/create/...) only from localhost,
remote callers need a token. Python stdlib only.
"""
from __future__ import annotations

import base64
import fcntl
import hashlib
import hmac
import http.client
import json
import math
import os
import queue
import re
import secrets
import signal
import socket
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

LISTEN = os.environ.get("GATEWAY_LISTEN", "0.0.0.0:11434")
# Optional TLS listener for LAN callers (node1 forwarder pins the CA). Plain LISTEN can then stay on loopback.
TLS_LISTEN = os.environ.get("GATEWAY_TLS_LISTEN", "")
TLS_CERT = os.environ.get("GATEWAY_TLS_CERT", "")
TLS_KEY = os.environ.get("GATEWAY_TLS_KEY", "")
UPSTREAM = urllib.parse.urlparse(os.environ.get("GATEWAY_UPSTREAM", "http://127.0.0.1:11435"))
# (caller name, sha256 digest). Filled by main() or a self-test. Digests only, so a
# log of this list cannot print a token.
CALLERS: list[tuple[str, bytes]] = []
ALLOWED = {m.strip() for m in os.environ.get("GATEWAY_ALLOWED_MODELS", "").split(",") if m.strip()}
IDLE_SECS = float(os.environ.get("GATEWAY_IDLE_SECS", "20"))
BATCH_MAX_WAIT = float(os.environ.get("GATEWAY_BATCH_MAX_WAIT", "540"))
LEASE_TTL = float(os.environ.get("GATEWAY_LEASE_TTL", "900"))
# Shared with crok-image. While an image job holds this lock, chat waits.
# A missing file means the image server is not installed, and chat runs as before.
GPU_LOCK = os.environ.get("CROK_GPU_LOCK", "/run/lock/crok-gpu.lock")
GPU_WAIT = float(os.environ.get("CROK_GPU_LOCK_WAIT", "180"))
# Studio. The gateway never runs comfy-job (that binary is root). Production
# writes a spec into GATEWAY_COMFY_SPOOL for comfy-runner.py. GATEWAY_COMFY_JOB_FAKE
# is the in-process runner for tests. GATEWAY_COMFY_JOB_CMD is a dev command that
# receives the spec path; do not point it at comfy-job.
COMFY_FAKE = os.environ.get("GATEWAY_COMFY_JOB_FAKE", "").strip().lower() in ("1", "true", "yes")
COMFY_CMD = os.environ.get("GATEWAY_COMFY_JOB_CMD", "").strip()
COMFY_SPOOL = os.environ.get("GATEWAY_COMFY_SPOOL", "").strip()
LOCAL_NETS = ("127.", "::1", "::ffff:127.")
# How much of a Content-Length this process will buffer. A larger length is refused
# and the socket is closed, so those bytes cannot be parsed as the next request.
# A chat body that carries video_url or input_video may use VIDEO_MAX_BODY instead.
MAX_BODY = 64 * 1024 * 1024
VIDEO_MAX_BODY = 256 * 1024 * 1024
# Explicit vision ids, same shape as GATEWAY_SLOW_MODELS. A name that already
# matches the image rule (vl, vision, llava) is vision-capable without this list.
VISION_MODELS: set[str] = set()
# Hosts whose requests always ride the batch lane without a token (the node1 host: its root
# already controls this CT). Lets unchanged workers point OLLAMA_URL here without putting a
# token in a URL that ends up in error messages.
# Fill-only defaults for batch requests (never override what the caller sent).
BATCH_DEFAULTS = json.loads(os.environ.get("GATEWAY_BATCH_DEFAULTS", '{"num_predict": 3072, "repeat_penalty": 1.15, "temperature": 0.3}'))
# llama-swap beside Ollama. Empty URL or an empty model list leaves the old path.
LLAMA_URL = os.environ.get("GATEWAY_LLAMASWAP_URL", "").strip()
LLAMA_RAW = {m.strip() for m in os.environ.get("GATEWAY_LLAMASWAP_MODELS", "").split(",") if m.strip()}
SLOW_MODELS = {m.strip() for m in os.environ.get("GATEWAY_SLOW_MODELS", "").split(",") if m.strip()}
UNLOAD_TIMEOUT = float(os.environ.get("GATEWAY_UNLOAD_TIMEOUT", "60"))
LOAD_TIMEOUT = float(os.environ.get("GATEWAY_LOAD_TIMEOUT", "600"))
LOADING_MSG = "loading model"
LOADING_OTHER = "A model is loading on the GPU. Try again shortly."
# No upstream bytes for this long ends a stream. A Heavy first completion can
# sit silent for about 20 minutes. Clamped so a blank or huge value cannot
# hold the card forever, and cannot be shorter than a minute.
STREAM_TIMEOUT = 3600.0
STREAM_KEEPALIVE = 15.0
# The coder caller waits out another completion on the same card instead of
# the short image-lock wait. Lab GPU mode already keeps chat off the card.
CODER_LOCK_WAIT = 3600.0
LLAMA_CONTEXT_DEFAULT = 65536
LLAMA_CONTEXT: dict[str, int] = {}
_CONTEXT_MARKERS = (
    "context length",
    "context size",
    "context window",
    "n_ctx",
    "maximum context",
    "exceeds the context",
    "exceed the context",
    "too many tokens",
    "prompt is too long",
    "request too large",
    "input is too long",
)


def _env_float(name: str, default: float, lo: float, hi: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError:
        return default
    if value != value:  # NaN
        return default
    return min(hi, max(lo, value))


def _load_stream_limits() -> None:
    global STREAM_TIMEOUT, STREAM_KEEPALIVE, CODER_LOCK_WAIT, LLAMA_CONTEXT
    STREAM_TIMEOUT = _env_float("GATEWAY_STREAM_TIMEOUT", 3600.0, 60.0, 6 * 3600.0)
    STREAM_KEEPALIVE = _env_float("GATEWAY_STREAM_KEEPALIVE", 15.0, 0.0, 120.0)
    CODER_LOCK_WAIT = _env_float("GATEWAY_CODER_LOCK_WAIT", 3600.0, 30.0, 6 * 3600.0)
    parsed: dict[str, int] = {}
    for part in os.environ.get("GATEWAY_LLAMASWAP_CONTEXT", "").split(","):
        name, _, size = part.strip().partition("=")
        if not name or not size.isdigit():
            continue
        n = int(size)
        if 1024 <= n <= 262144:
            parsed[_upstream_id(name)] = n
    LLAMA_CONTEXT = parsed


def _tune_socket(sock) -> None:
    """TCP keep-alive so a quiet TLS or upstream socket is not treated as dead."""
    if sock is None:
        return
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        if hasattr(socket, "TCP_KEEPIDLE"):
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPIDLE, 60)
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPINTVL, 15)
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPCNT, 6)
    except OSError:
        return


def _is_context_limit(msg: str) -> bool:
    text = (msg or "").lower()
    return any(mark in text for mark in _CONTEXT_MARKERS)


def _context_limit_message(msg: str) -> str:
    lead = "The prompt is longer than this model's context window."
    detail = " ".join((msg or "").split())[:180]
    if not detail:
        return lead
    return "%s %s" % (lead, detail)


def _upstream_status(status: int, msg: str) -> tuple[int, str]:
    """Client errors stay client errors. A context-length 400 is not a 502."""
    if status == 400 and _is_context_limit(msg):
        return 400, _context_limit_message(msg)
    if status == 400:
        return 400, (msg or "llama-swap rejected the request")[:300]
    if status == 429:
        return 429, (msg or "llama-swap is busy")[:300]
    if _looks_loading(msg) or status == 503:
        return 503, LOADING_MSG
    return 502, (msg or "llama-swap answered %s" % status)[:300]

INFER = {"/api/chat", "/api/generate", "/api/embed", "/api/embeddings",
         "/v1/chat/completions", "/v1/completions", "/v1/embeddings"}
READ = {"/api/tags", "/api/ps", "/api/version", "/api/show", "/v1/models", "/"}
ADMIN = ("/api/pull", "/api/push", "/api/delete", "/api/create", "/api/copy", "/api/blobs")
HOP = {"connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade", "proxy-authorization", "proxy-authenticate", "content-length", "host"}


class State:
    def __init__(self) -> None:
        self.cv = threading.Condition()
        self.interactive = 0
        self.last_interactive = 0.0
        self.batch_running = 0
        self.batch_waiting = 0
        self.lease: tuple[str, float] | None = None  # (id, expires)
        # Which backend last took the card, and a model whose weights are still coming in.
        self.resident: str | None = None  # "ollama" | "llamaswap"
        self.loading: str | None = None  # llama-swap id being loaded
        self.loading_error: tuple[str, str] | None = None  # (id, message)
        self.stats = {"interactive": 0, "batch": 0, "batch_refused": 0, "lease_granted": 0, "lease_refused": 0, "blocked_model": 0}

    def _lease_live(self) -> bool:
        if self.lease and self.lease[1] < time.time():
            self.lease = None
        return self.lease is not None

    def idle_for(self) -> float:
        return 1e9 if self.last_interactive == 0 else time.time() - self.last_interactive

    def gpu_free_for_batch(self) -> bool:
        return (self.interactive == 0 and self.idle_for() >= IDLE_SECS and self.batch_running == 0
                and not self._lease_live() and not self.loading)

    def snapshot(self) -> dict:
        with self.cv:
            return {"interactive_inflight": self.interactive, "idle_secs": round(min(self.idle_for(), 1e6), 1),
                    "batch_running": self.batch_running, "batch_waiting": self.batch_waiting,
                    "lease_active": self._lease_live(), "loading": self.loading, "idle_window": IDLE_SECS, **self.stats}


S = State()


# Caller names are safe to write to the journal. Tokens are not.
_CALLER_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,63}\Z")
_PATH_TOKEN = re.compile(r"/b/[^/\s?]+")
# Single-value env vars. GATEWAY_TOKEN is what the gateway file already sets.
# LOCAL_AI_GATEWAY_TOKEN is the same caller when this process has that name set.
_LEGACY_TOKEN_VARS = ("GATEWAY_TOKEN", "LOCAL_AI_GATEWAY_TOKEN")


class TokenConfigError(Exception):
    """Auth config is missing or malformed. The message never includes a token."""


def _token_digest(token: str) -> bytes:
    return hashlib.sha256(token.encode("utf-8")).digest()


def _reject_token_material(token: str, *, pair: bool) -> None:
    """Refuse a blank token. Named pairs also refuse any whitespace inside the value.

    The legacy single variable is stripped before this runs, matching the
    previous gateway, so a value that already worked still works.
    """
    if (not token) or token.strip() != token or (pair and any(ch.isspace() for ch in token)):
        raise TokenConfigError("gateway token config has an empty or whitespace token")


def _add_caller(rows: list[tuple[str, bytes]], names: set[str], digests: set[bytes], name: str, token: str, *, pair: bool) -> None:
    if not _CALLER_NAME.fullmatch(name):
        raise TokenConfigError("gateway token config has a malformed caller name")
    _reject_token_material(token, pair=pair)
    if name in names:
        raise TokenConfigError("gateway token config repeats a caller name")
    digest = _token_digest(token)
    if digest in digests:
        raise TokenConfigError("gateway token config repeats a token")
    names.add(name)
    digests.add(digest)
    rows.append((name, digest))


def _legacy_token(env, key: str) -> str | None:
    """Return the stripped legacy token, or None when that variable is unset.

    A set-but-blank value is refused. Surrounding whitespace is stripped so a
    file that already works keeps working.
    """
    if key not in env or env.get(key) is None:
        return None
    raw = env.get(key)
    if not isinstance(raw, str):
        raise TokenConfigError("gateway token config has an empty or whitespace token")
    stripped = raw.strip()
    if stripped == "":
        raise TokenConfigError("gateway token config has an empty or whitespace token")
    return stripped


def parse_token_config(env) -> list[tuple[str, bytes]]:
    """Build (caller, sha256) rows from the process environment.

    GATEWAY_TOKEN and LOCAL_AI_GATEWAY_TOKEN are caller "default".
    LOCAL_AI_GATEWAY_TOKENS is name=token pairs separated by commas.
    The returned rows hold digests, not the token strings.
    """
    rows: list[tuple[str, bytes]] = []
    names: set[str] = set()
    digests: set[bytes] = set()
    legacy: list[str] = []
    for key in _LEGACY_TOKEN_VARS:
        value = _legacy_token(env, key)
        if value is not None:
            legacy.append(value)
    if len(legacy) == 2 and legacy[0] != legacy[1]:
        raise TokenConfigError("GATEWAY_TOKEN and LOCAL_AI_GATEWAY_TOKEN disagree")
    if legacy:
        _add_caller(rows, names, digests, "default", legacy[0], pair=False)

    raw_pairs = env.get("LOCAL_AI_GATEWAY_TOKENS") if hasattr(env, "get") else None
    if isinstance(raw_pairs, str) and raw_pairs.strip():
        for segment in raw_pairs.split(","):
            piece = segment.strip()
            if piece == "":
                continue
            if "=" not in piece:
                raise TokenConfigError("LOCAL_AI_GATEWAY_TOKENS has a malformed pair")
            name, token = piece.split("=", 1)
            name = name.strip()
            # Do not strip the token. A leading or trailing space is whitespace.
            _add_caller(rows, names, digests, name, token, pair=True)
    if not rows:
        raise TokenConfigError("no gateway token is configured")
    return rows


def _install_callers(pairs: list[tuple[str, str]]) -> None:
    """Test helper. pairs are (name, token) and only the digests are kept."""
    global CALLERS
    rows: list[tuple[str, bytes]] = []
    names: set[str] = set()
    digests: set[bytes] = set()
    for name, token in pairs:
        _add_caller(rows, names, digests, name, token, pair=False)
    CALLERS = rows


def match_caller(value: str, callers: list[tuple[str, bytes]] | None = None) -> str | None:
    """Return the caller name, or None.

    Compares sha256 digests with hmac.compare_digest so each compare is over
    equal-length bytes. Every configured digest is checked. An empty or
    whitespace value never matches.
    """
    if (not value) or value.strip() == "":
        return None
    digest = _token_digest(value)
    found: str | None = None
    for name, token_digest in (CALLERS if callers is None else callers):
        # Always compare. Stopping at the first hit would make the match
        # position visible in the time the check takes.
        if hmac.compare_digest(digest, token_digest) and found is None:
            found = name
    return found


def _redact_log(line: str) -> str:
    """Drop a path-prefix token before the line is written."""
    return _PATH_TOKEN.sub("/b/*", line)


def _auth_log(line: str) -> None:
    """Journal line for one auth decision. Callers pass a fixed sentence."""
    sys.stderr.write(line + "\n")


def _norm(model: str) -> str:
    return model if ":" in model else model + ":latest"


def _open_gpu_file(suffix: str):
    """Open a lock sibling. None when tmpfiles has not created it. Never creates a world-writable file."""
    path = GPU_LOCK + suffix
    if not path or path == suffix:
        return None
    try:
        return os.open(path, os.O_RDWR)
    except OSError:
        return None


def _format_clock(seconds: int) -> str:
    whole = max(0, int(seconds))
    return "%d:%02d" % (whole // 60, whole % 60)


def _safe_model(model: str) -> str:
    return " ".join(str(model).split())[:80]


def _read_holder() -> dict:
    """Who holds the card, from the lock's eta sibling. Empty when nobody published."""
    fd = _open_gpu_file(".eta")
    if fd is None:
        return {}
    try:
        raw = os.read(fd, 1024).decode("utf-8", "replace")
        data = json.loads(raw or "{}")
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError, TypeError):
        return {}
    finally:
        os.close(fd)


def _write_holder(data: dict | None) -> None:
    fd = _open_gpu_file(".eta")
    if fd is None:
        return
    try:
        os.ftruncate(fd, 0)
        os.lseek(fd, 0, os.SEEK_SET)
        if data:
            os.write(fd, json.dumps(data).encode())
    except OSError:
        pass
    finally:
        os.close(fd)


def _publish_holder(holder: str, model: str, phase: str, started: float | None = None, eta: float | None = None) -> None:
    """Record the lock holder. Call only while this process holds the card lock."""
    body: dict = {
        "holder": holder if holder in ("chat", "image", "vision") else "chat",
        "phase": phase if phase in ("loading", "running") else "running",
        "started": started if started is not None else time.time(),
    }
    safe = _safe_model(model)
    if safe:
        body["model"] = safe
    if eta is not None and eta > 0:
        whole = max(1, min(int(math.ceil(eta)), 600))
        body["until"] = time.time() + whole
        body["seconds"] = whole
    _write_holder(body)


def _clear_holder() -> None:
    """Drop the holder note. Call only while this process still holds the card lock."""
    _write_holder(None)


def _payload_holder(payload: dict) -> tuple[str, str]:
    model = _safe_model(_norm(str(payload.get("model") or "")))
    messages = payload.get("messages")
    if isinstance(messages, list):
        for item in messages:
            if not isinstance(item, dict):
                continue
            images = item.get("images")
            if isinstance(images, list) and any(isinstance(img, str) and img for img in images):
                return "vision", model
            content = item.get("content")
            if isinstance(content, list):
                for part in content:
                    if isinstance(part, dict) and str(part.get("type") or "") in ("image", "image_url", "video_url", "input_video"):
                        return "vision", model
    return "chat", model


def _payload_kind(body: bytes) -> tuple[str, str]:
    try:
        payload = json.loads(body or b"{}")
    except ValueError:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}
    return _payload_holder(payload)


def _busy_message(holder: str, model: str, phase: str, elapsed: int | None, eta: int | None) -> str:
    """Name the lock holder. ETA only when it is still in the future. A cold load has no ETA."""
    clock = _format_clock(elapsed) if elapsed is not None else ""
    safe = _safe_model(model)
    if phase == "loading" and safe:
        return "Loading %s... (%s)" % (safe, clock or "0:00")
    if holder == "chat" and safe:
        who = "chat (%s)" % safe
    elif holder == "image":
        who = "image"
    elif holder == "vision":
        who = "vision"
    elif holder == "chat":
        who = "chat"
    else:
        return "GPU busy (%s)" % clock if clock else "GPU busy"
    bits = ["GPU busy with %s" % who]
    if clock:
        bits.append("%s elapsed" % clock)
    if eta is not None:
        bits.append("about %d s left" % eta)
    return ", ".join(bits)


def _busy_report(now: float | None = None) -> dict:
    """Status for a waiter. An empty eta file is not a picture and is not 30 seconds."""
    now = time.time() if now is None else now
    data = _read_holder()
    holder = data.get("holder") if data.get("holder") in ("chat", "image", "vision") else ""
    model = _safe_model(str(data.get("model") or ""))
    phase = str(data.get("phase") or "")
    if phase not in ("loading", "running"):
        phase = ""
    try:
        started = float(data.get("started") or 0)
    except (TypeError, ValueError):
        started = 0.0
    try:
        until = float(data.get("until") or 0)
    except (TypeError, ValueError):
        until = 0.0
    elapsed = int(now - started) if started > 0 and now >= started else None
    eta = int(math.ceil(until - now)) if until > now + 0.05 else None
    if eta is not None:
        eta = max(1, min(eta, 600))
    # An older image gateway wrote until/seconds and no holder.
    if not holder and eta is not None:
        holder = "image"
        phase = phase or "running"
    if not phase and holder:
        phase = "running"
    message = _busy_message(holder, model, phase, elapsed, eta)
    return {
        "message": message,
        "retry_after": eta if eta is not None else 15,
        "holder": holder,
        "model": model,
        "phase": phase,
        "elapsed": elapsed,
        "eta": eta,
    }


def _gpu_locked() -> bool:
    fd = _acquire_gpu_lock(0)
    if fd == "busy":
        return True
    _release_gpu_lock(fd)
    return False


def _hold_chat_flag():
    """Shared lock so the image queue yields this turn instead of starting the next picture."""
    fd = _open_gpu_file(".chat")
    if fd is None:
        return None
    try:
        fcntl.flock(fd, fcntl.LOCK_SH)
        return fd
    except OSError:
        os.close(fd)
        return None


def _drop_chat_flag(fd) -> None:
    if fd is None:
        return
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def _acquire_gpu_lock(timeout: float):
    """Exclusive lock shared with the image server. None if the lock is not installed."""
    fd = _open_gpu_file("")
    if fd is None:
        return None
    deadline = time.time() + max(0.0, timeout)
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except BlockingIOError:
            if time.time() >= deadline:
                os.close(fd)
                return "busy"
            time.sleep(0.05)


def _release_gpu_lock(fd) -> None:
    if fd is None or fd == "busy":
        return
    try:
        fcntl.flock(fd, fcntl.LOCK_UN)
    finally:
        os.close(fd)


def _gpu_busy_body() -> tuple[dict, dict]:
    report = _busy_report()
    body = {"error": report["message"], "retry_after": report["retry_after"], "waiting": True}
    if report["holder"]:
        body["holder"] = report["holder"]
    if report["model"]:
        body["model"] = report["model"]
    if report["elapsed"] is not None:
        body["elapsed"] = report["elapsed"]
    if report["eta"] is not None:
        body["eta"] = report["eta"]
    return body, {"Retry-After": str(report["retry_after"])}


def _llama_parsed():
    raw = (LLAMA_URL or "").strip()
    if not raw:
        return None
    if "://" not in raw:
        raw = "http://" + raw
    parsed = urllib.parse.urlparse(raw)
    if parsed.scheme not in ("http", "") or not parsed.hostname:
        return None
    return parsed


def _llama_on() -> bool:
    return bool(LLAMA_RAW) and _llama_parsed() is not None


def _upstream_id(configured: str) -> str:
    """llama-swap ids have no :latest tag. CROK stores a bare name as name:latest."""
    return configured[:-7] if configured.endswith(":latest") else configured


def _public_id(configured: str) -> str:
    return _norm(configured)


def _llama_raw_for(model: str) -> str | None:
    if not _llama_on():
        return None
    want = _norm(model)
    for configured in LLAMA_RAW:
        if _public_id(configured) == want or configured == want or configured == model:
            return _upstream_id(configured)
    return None


def _allowlist() -> list[str]:
    ids = set(ALLOWED)
    if _llama_on():
        ids.update(_public_id(m) for m in LLAMA_RAW)
    return sorted(ids)


def _model_permitted(model: str) -> bool:
    if _llama_raw_for(model):
        return True
    if not ALLOWED:
        return True
    return model in ALLOWED


def _is_slow(raw: str) -> bool:
    key = raw.lower()
    if "480b" in key:
        return True
    for item in SLOW_MODELS:
        if item.lower() == key or _upstream_id(item).lower() == key:
            return True
    return False


# Same signal modelSeesImages uses when Ollama did not send a capability list.
_VISION_NAME = re.compile(r"(?:^|[^a-z0-9])vl(?:[^a-z0-9]|$)|vision|llava", re.IGNORECASE)
_VIDEO_TYPES = ("video_url", "input_video")
_VIDEO_MIME = {
    "video/mp4": "video/mp4",
    "video/webm": "video/webm",
    "video/quicktime": "video/quicktime",
    "video/mov": "video/quicktime",
    "video/x-matroska": "video/x-matroska",
    "video/mkv": "video/x-matroska",
}
_VIDEO_EXT = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
}
_VIDEO_FORMAT = {
    "mp4": "video/mp4",
    "webm": "video/webm",
    "mov": "video/quicktime",
    "quicktime": "video/quicktime",
    "mkv": "video/x-matroska",
    "matroska": "video/x-matroska",
}
VIDEO_MODEL_MSG = "This model does not accept video. Pick a vision model."
VIDEO_MIME_MSG = "That video type is not supported. Send MP4, WebM, MOV, or MKV."
VIDEO_EMPTY_MSG = "That video is empty."
VIDEO_SIZE_MSG = "That video is over the size limit."


def _parse_video_max(raw: str) -> int:
    """Byte cap for a body that carries video. Blank or unusable values use 256MB."""
    default = 256 * 1024 * 1024
    text = (raw or "").strip().lower().replace("_", "")
    if not text:
        return default
    mult = 1
    for suffix, scale in (("mb", 1024 * 1024), ("gb", 1024 * 1024 * 1024), ("kb", 1024), ("m", 1024 * 1024), ("g", 1024 * 1024 * 1024), ("k", 1024)):
        if text.endswith(suffix) and text[: -len(suffix)].isdigit():
            mult = scale
            text = text[: -len(suffix)]
            break
    if not text.isdigit():
        return default
    n = int(text) * mult
    if n < 1 or n > 1024 * 1024 * 1024:
        return default
    return n


_CAP_WORDS = ("vision", "video", "tools", "thinking")


def _parse_llama_caps(raw: str) -> dict:
    """GATEWAY_LLAMASWAP_CAPS: `id=cap+cap,id2=cap`. Words: vision, video, tools, thinking. An empty list is completion only."""
    out: dict = {}
    for entry in (raw or "").split(","):
        name, sep, caps = entry.partition("=")
        name = name.strip()
        if not name or not sep:
            continue
        words = {word.strip().lower() for word in caps.split("+") if word.strip()}
        out[name] = {word for word in words if word in _CAP_WORDS}
    return out


def _load_video_limits() -> None:
    global VIDEO_MAX_BODY, VISION_MODELS, LLAMA_CAPS
    VIDEO_MAX_BODY = _parse_video_max(os.environ.get("GATEWAY_VIDEO_MAX_BODY", ""))
    VISION_MODELS = {m.strip() for m in os.environ.get("GATEWAY_VISION_MODELS", "").split(",") if m.strip()}
    LLAMA_CAPS = _parse_llama_caps(os.environ.get("GATEWAY_LLAMASWAP_CAPS", ""))


LLAMA_CAPS: dict = {}


def _listed_caps(model: str):
    """The GATEWAY_LLAMASWAP_CAPS row for this id, or None when it is not listed."""
    want = _norm(model)
    raw = _upstream_id(model)
    for item, caps in LLAMA_CAPS.items():
        if item == model or _norm(item) == want or _upstream_id(item) == raw:
            return caps
    return None


def _video_cap_label() -> str:
    if VIDEO_MAX_BODY >= 1024 * 1024 and VIDEO_MAX_BODY % (1024 * 1024) == 0:
        return "%dMB" % (VIDEO_MAX_BODY // (1024 * 1024))
    return "%dB" % VIDEO_MAX_BODY


def _on_vision_list(model: str) -> bool:
    want = _norm(model)
    raw = _upstream_id(model)
    for item in VISION_MODELS:
        if item == model or _norm(item) == want or _upstream_id(item) == raw or _public_id(item) == want:
            return True
    return False


def _model_sees_video(model: str) -> bool:
    """Vision/video models. GATEWAY_LLAMASWAP_CAPS wins, then the allowlist, then the name rule."""
    listed = _listed_caps(model)
    if listed is not None:
        return "video" in listed
    if _on_vision_list(model):
        return True
    return _VISION_NAME.search(model or "") is not None


def _llama_capabilities(model: str) -> list[str]:
    """completion, plus vision and video when this id may receive a picture or a clip.

    A GATEWAY_LLAMASWAP_CAPS row is the real list for that id (what its llama-server
    loads: mmproj for vision, --jinja for tools), so the label follows the host.
    """
    caps = ["completion"]
    listed = _listed_caps(model)
    if listed is not None:
        if "vision" in listed or "video" in listed:
            caps.append("vision")
        caps.extend(word for word in ("video", "tools", "thinking") if word in listed)
        return caps
    if _model_sees_video(model):
        caps.extend(("vision", "video"))
    return caps


def _iter_message_parts(payload: dict):
    messages = payload.get("messages")
    if not isinstance(messages, list):
        return
    for item in messages:
        if not isinstance(item, dict):
            continue
        content = item.get("content")
        if not isinstance(content, list):
            continue
        for part in content:
            if isinstance(part, dict):
                yield part


def _video_parts(payload: dict) -> list[dict]:
    return [part for part in _iter_message_parts(payload) if str(part.get("type") or "") in _VIDEO_TYPES]


def _bytes_have_video(raw: bytes) -> bool:
    try:
        payload = json.loads(raw or b"{}")
    except ValueError:
        return False
    if not isinstance(payload, dict):
        return False
    return bool(_video_parts(payload))


def _norm_video_mime(value: str) -> str:
    mime = value.strip().lower().split(";", 1)[0].strip()
    return _VIDEO_MIME.get(mime, "")


def _mime_from_ref(ref: str) -> tuple[str, str]:
    """(mime, problem). problem is empty, bad, or '' when the reference is usable."""
    text = (ref or "").strip()
    if not text:
        return "", "empty"
    if text.lower().startswith("data:"):
        header, sep, data = text[5:].partition(",")
        if not sep:
            return "", "bad"
        mime = _norm_video_mime(header.split(";", 1)[0])
        if not data.strip():
            return mime, "empty"
        if not mime:
            return "", "bad"
        return mime, ""
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return "", "bad"
    path = urllib.parse.unquote(parsed.path or "").lower()
    for ext, mime in _VIDEO_EXT.items():
        if path.endswith(ext):
            return mime, ""
    return "", "bad"


def _video_part_problem(part: dict) -> tuple[int, str] | None:
    kind = str(part.get("type") or "")
    blob = part.get("video_url") if kind == "video_url" else part.get("input_video")
    if isinstance(blob, str):
        _mime, problem = _mime_from_ref(blob)
    elif isinstance(blob, dict):
        declared = ""
        for key in ("mime_type", "mime", "media_type"):
            if isinstance(blob.get(key), str):
                declared = _norm_video_mime(blob[key])
                break
        fmt = str(blob.get("format") or "").strip().lower().lstrip(".")
        url = blob.get("url") if isinstance(blob.get("url"), str) else ""
        data = blob.get("data") if isinstance(blob.get("data"), str) else ""
        if url.strip():
            mime, problem = _mime_from_ref(url)
            if problem:
                return (400 if problem == "empty" else 415), VIDEO_EMPTY_MSG if problem == "empty" else VIDEO_MIME_MSG
            if declared and declared != mime:
                return 415, VIDEO_MIME_MSG
            return None
        if data.strip():
            if data.strip().lower().startswith("data:"):
                mime, problem = _mime_from_ref(data)
                if problem:
                    return (400 if problem == "empty" else 415), VIDEO_EMPTY_MSG if problem == "empty" else VIDEO_MIME_MSG
                if declared and declared != mime:
                    return 415, VIDEO_MIME_MSG
                return None
            mime = declared or _VIDEO_FORMAT.get(fmt, "")
            if fmt and declared and _VIDEO_FORMAT.get(fmt) and _VIDEO_FORMAT[fmt] != declared:
                return 415, VIDEO_MIME_MSG
            if not mime:
                return 415, VIDEO_MIME_MSG
            return None
        return 400, VIDEO_EMPTY_MSG
    else:
        return 415, VIDEO_MIME_MSG
    if problem == "empty":
        return 400, VIDEO_EMPTY_MSG
    if problem:
        return 415, VIDEO_MIME_MSG
    return None


def _video_problem(payload: dict) -> tuple[int, str] | None:
    parts = _video_parts(payload)
    if not parts:
        return None
    if not _model_sees_video(str(payload.get("model") or "")):
        return 400, VIDEO_MODEL_MSG
    for part in parts:
        problem = _video_part_problem(part)
        if problem:
            return problem
    return None


def _err_text(data) -> str:
    if isinstance(data, dict):
        err = data.get("error")
        if isinstance(err, str) and err.strip():
            return err.strip()
        if isinstance(err, dict):
            msg = err.get("message")
            if isinstance(msg, str) and msg.strip():
                return msg.strip()
        msg = data.get("message")
        if isinstance(msg, str) and msg.strip():
            return msg.strip()
    return ""


def _looks_loading(msg: str) -> bool:
    text = msg.lower()
    return "loading" in text or "starting" in text


def _conn_for(url, timeout: float) -> http.client.HTTPConnection:
    port = url.port or (443 if url.scheme == "https" else 80)
    conn = http.client.HTTPConnection(url.hostname, port, timeout=timeout)
    connect = conn.connect

    def _connect() -> None:
        connect()
        _tune_socket(conn.sock)

    conn.connect = _connect  # type: ignore[method-assign]
    return conn


def _json_call(url, method: str, path: str, body, timeout: float):
    """One JSON request. Returns (status, parsed). Raises ConnectionRefusedError or TimeoutError."""
    data = None if body is None else json.dumps(body).encode()
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
        headers["Content-Length"] = str(len(data))
    conn = _conn_for(url, timeout)
    try:
        conn.request(method, path, body=data, headers=headers)
        resp = conn.getresponse()
        raw = resp.read()
    except ConnectionRefusedError:
        raise
    except (TimeoutError, socket.timeout) as e:
        raise TimeoutError("timed out") from e
    finally:
        conn.close()
    try:
        parsed = json.loads(raw or b"{}")
    except ValueError:
        parsed = {"message": raw.decode("utf-8", "replace")[:300]}
    return resp.status, parsed


def _unload_ollama() -> None:
    """Stop whatever Ollama has on the card. keep_alive 0 is the unload. A closed port means it is already down."""
    try:
        status, data = _json_call(UPSTREAM, "GET", "/api/ps", None, UNLOAD_TIMEOUT)
    except ConnectionRefusedError:
        return
    except TimeoutError as e:
        raise RuntimeError("Could not unload Ollama to free the GPU: timed out") from e
    except OSError as e:
        raise RuntimeError("Could not unload Ollama to free the GPU: %s" % e) from e
    if status >= 400:
        raise RuntimeError("Could not unload Ollama to free the GPU: %s" % (_err_text(data) or status))
    models = data.get("models") if isinstance(data, dict) else None
    if not isinstance(models, list):
        return
    for row in models:
        if not isinstance(row, dict):
            continue
        name = str(row.get("name") or row.get("model") or "").strip()
        if not name:
            continue
        try:
            st, body = _json_call(UPSTREAM, "POST", "/api/generate", {"model": name, "keep_alive": 0, "prompt": ""}, UNLOAD_TIMEOUT)
        except ConnectionRefusedError:
            return
        except TimeoutError as e:
            raise RuntimeError("Could not unload Ollama to free the GPU: timed out") from e
        except OSError as e:
            raise RuntimeError("Could not unload Ollama to free the GPU: %s" % e) from e
        if st >= 400:
            raise RuntimeError("Could not unload Ollama to free the GPU: %s" % (_err_text(body) or st))


def _unload_llama() -> None:
    """Ask llama-swap to drop every loaded model. GET /unload, then the newer unload route."""
    base = _llama_parsed()
    if base is None:
        return
    try:
        status, data = _json_call(base, "GET", "/unload", None, UNLOAD_TIMEOUT)
    except ConnectionRefusedError:
        return
    except TimeoutError as e:
        raise RuntimeError("Could not unload llama-swap to free the GPU: timed out") from e
    except OSError as e:
        raise RuntimeError("Could not unload llama-swap to free the GPU: %s" % e) from e
    if status in (404, 405):
        try:
            status, data = _json_call(base, "POST", "/api/models/unload", {}, UNLOAD_TIMEOUT)
        except ConnectionRefusedError:
            return
        except TimeoutError as e:
            raise RuntimeError("Could not unload llama-swap to free the GPU: timed out") from e
        except OSError as e:
            raise RuntimeError("Could not unload llama-swap to free the GPU: %s" % e) from e
    if status >= 400:
        raise RuntimeError("Could not unload llama-swap to free the GPU: %s" % (_err_text(data) or status))


def _ensure_backend(target: str) -> None:
    """Free the other server before this one loads. Serialized by the card lock the caller holds."""
    if S.resident == target:
        return
    if target == "llamaswap":
        _unload_ollama()
    else:
        _unload_llama()
    S.resident = target
    sys.stderr.write("gpu handoff: card is %s\n" % target)
    sys.stderr.flush()


def _llama_state(raw: str) -> str:
    """ready, starting, stopped, or empty when llama-swap did not say."""
    base = _llama_parsed()
    if base is None:
        return ""
    try:
        status, data = _json_call(base, "GET", "/running", None, min(10.0, UNLOAD_TIMEOUT))
    except (OSError, TimeoutError):
        return ""
    if status >= 400 or not isinstance(data, dict):
        return ""
    rows = data.get("running")
    if isinstance(rows, list):
        for row in rows:
            if isinstance(row, dict) and str(row.get("model") or "") == raw:
                return str(row.get("state") or "")
        return "stopped" if rows else ""
    if str(data.get("model") or "") == raw:
        return str(data.get("state") or "")
    return ""


def _warm_llama(raw: str) -> None:
    """Load weights with a one-token request, or wait while llama-swap is already starting."""
    base = _llama_parsed()
    if base is None:
        raise RuntimeError("llama-swap is not configured")
    deadline = time.time() + LOAD_TIMEOUT
    state = _llama_state(raw)
    if state == "ready":
        return
    if state != "starting":
        timeout = max(1.0, deadline - time.time())
        try:
            status, data = _json_call(base, "POST", "/v1/chat/completions", {
                "model": raw,
                "messages": [{"role": "user", "content": "."}],
                "max_tokens": 1,
                "stream": False,
            }, timeout)
        except ConnectionRefusedError as e:
            raise RuntimeError("llama-swap is not answering") from e
        except TimeoutError as e:
            raise RuntimeError("The model did not finish loading.") from e
        except OSError as e:
            raise RuntimeError("llama-swap is not answering: %s" % e) from e
        if status < 400:
            return
        msg = _err_text(data)
        if not (_looks_loading(msg) or status == 503):
            raise RuntimeError(msg or "llama-swap answered %s" % status)
    while time.time() < deadline:
        state = _llama_state(raw)
        if state == "ready":
            return
        if state in ("stopped", "shutdown"):
            raise RuntimeError("llama-swap stopped loading %s" % raw)
        time.sleep(0.5)
    raise RuntimeError("The model did not finish loading.")


def _load_failure(exc: BaseException) -> str:
    text = str(exc).strip()
    if text.startswith("Could not unload"):
        return text
    if text.startswith("llama-swap is not answering"):
        return text
    if text.startswith("The model did not finish loading"):
        return "The model did not finish loading."
    if isinstance(exc, (TimeoutError, socket.timeout)) or "timed out" in text.lower():
        return "The model did not finish loading."
    if not text:
        return "The model did not finish loading."
    return "The model did not finish loading: %s" % text[:180]


def _ollama_messages(payload: dict) -> list:
    messages = payload.get("messages")
    out = []
    if isinstance(messages, list) and messages:
        for item in messages:
            if not isinstance(item, dict):
                continue
            role = str(item.get("role") or "user")
            content = item.get("content")
            images = item.get("images") if isinstance(item.get("images"), list) else []
            texts: list[str] = []
            videos: list[dict] = []
            url_pictures = False
            if isinstance(content, list):
                for part in content:
                    if isinstance(part, str):
                        texts.append(part)
                        continue
                    if not isinstance(part, dict):
                        continue
                    ptype = str(part.get("type") or "")
                    if ptype in _VIDEO_TYPES:
                        videos.append(part)
                    elif ptype == "text" and isinstance(part.get("text"), str):
                        texts.append(part["text"])
                    elif ptype == "image_url":
                        # OpenAI-style picture part. Kept as a picture instead of dropped.
                        url = part.get("image_url")
                        url = url.get("url") if isinstance(url, dict) else url
                        if isinstance(url, str) and url:
                            images = list(images) + [url]
                            url_pictures = True
            elif isinstance(content, str):
                texts.append(content)
            has_image = any(isinstance(img, str) and img for img in images)
            # A content list with no video and no images array stays empty text,
            # which is how this gateway already treated non-string content.
            if videos or url_pictures:
                text = "\n".join(piece for piece in texts if piece)
            elif isinstance(content, str):
                text = content
            else:
                text = ""
            if videos or has_image:
                parts = []
                if text:
                    parts.append({"type": "text", "text": text})
                for img in images:
                    if not isinstance(img, str) or not img:
                        continue
                    url = img if img.startswith("data:") else "data:image/jpeg;base64," + img
                    parts.append({"type": "image_url", "image_url": {"url": url}})
                parts.extend(videos)
                out.append({"role": role, "content": parts or text, **_tool_fields(item, role)})
            else:
                out.append({"role": role, "content": text, **_tool_fields(item, role)})
        return out
    prompt = payload.get("prompt")
    if isinstance(prompt, str):
        return [{"role": "user", "content": prompt}]
    return [{"role": "user", "content": ""}]


def _tool_fields(item: dict, role: str) -> dict:
    """Ollama tool history as OpenAI fields: assistant tool_calls (arguments as a JSON string) and a tool reply id."""
    extra: dict = {}
    if role == "assistant" and isinstance(item.get("tool_calls"), list):
        calls = []
        for n, call in enumerate(item["tool_calls"]):
            if not isinstance(call, dict) or not isinstance(call.get("function"), dict):
                continue
            fn = call["function"]
            args = fn.get("arguments")
            if not isinstance(args, str):
                args = json.dumps(args if isinstance(args, dict) else {})
            calls.append({
                "id": str(call.get("id") or "call_%d" % n),
                "type": "function",
                "function": {"name": str(fn.get("name") or ""), "arguments": args},
            })
        if calls:
            extra["tool_calls"] = calls
    if role == "tool":
        call_id = item.get("tool_call_id")
        if isinstance(call_id, str) and call_id:
            extra["tool_call_id"] = call_id
    return extra


def _tool_args(raw) -> dict:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw.strip():
        try:
            parsed = json.loads(raw)
        except ValueError:
            return {}
        return parsed if isinstance(parsed, dict) else {}
    return {}


def _ollama_tool_calls(calls) -> list:
    """OpenAI tool_calls to Ollama message.tool_calls (arguments as an object)."""
    out = []
    if not isinstance(calls, list):
        return out
    for call in calls:
        if not isinstance(call, dict) or not isinstance(call.get("function"), dict):
            continue
        name = str(call["function"].get("name") or "").strip()
        if not name:
            continue
        row = {"function": {"name": name, "arguments": _tool_args(call["function"].get("arguments"))}}
        if isinstance(call.get("id"), str) and call["id"]:
            row["id"] = call["id"]
        out.append(row)
    return out


def _message_tool_calls(obj: dict) -> list:
    choices = obj.get("choices") if isinstance(obj, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return []
    message = choices[0].get("message")
    if not isinstance(message, dict):
        return []
    return _ollama_tool_calls(message.get("tool_calls"))


def _fold_tool_deltas(pending: dict, obj: dict) -> None:
    """Join streamed delta.tool_calls by index. Arguments arrive in pieces."""
    choices = obj.get("choices") if isinstance(obj, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return
    delta = choices[0].get("delta")
    if not isinstance(delta, dict) or not isinstance(delta.get("tool_calls"), list):
        return
    for n, part in enumerate(delta["tool_calls"]):
        if not isinstance(part, dict):
            continue
        index = part.get("index") if isinstance(part.get("index"), int) else n
        row = pending.setdefault(index, {"id": "", "function": {"name": "", "arguments": ""}})
        if isinstance(part.get("id"), str) and part["id"]:
            row["id"] = part["id"]
        fn = part.get("function") if isinstance(part.get("function"), dict) else {}
        if isinstance(fn.get("name"), str) and fn["name"]:
            row["function"]["name"] = fn["name"]
        args = fn.get("arguments")
        if isinstance(args, str):
            row["function"]["arguments"] += args
        elif isinstance(args, dict):
            row["function"]["arguments"] = json.dumps(args)


def _llama_chat_body(payload: dict, raw: str, stream: bool) -> dict:
    body = {"model": raw, "messages": _ollama_messages(payload), "stream": stream}
    tools = payload.get("tools")
    if isinstance(tools, list):
        kept = [tool for tool in tools if isinstance(tool, dict)]
        if kept:
            body["tools"] = kept
            choice = payload.get("tool_choice")
            if isinstance(choice, (str, dict)) and choice:
                body["tool_choice"] = choice
    if stream:
        body["stream_options"] = {"include_usage": True}
    opts = payload.get("options") if isinstance(payload.get("options"), dict) else {}
    if "temperature" in opts:
        body["temperature"] = opts["temperature"]
    predict = opts.get("num_predict")
    if isinstance(predict, (int, float)) and not isinstance(predict, bool) and int(predict) > 0:
        body["max_tokens"] = int(predict)
    return body


def _usage_counts(obj: dict) -> tuple[int | None, int | None]:
    usage = obj.get("usage") if isinstance(obj, dict) else None
    if not isinstance(usage, dict):
        return None, None

    def num(value):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
        if value < 0:
            return None
        return int(value)

    return num(usage.get("prompt_tokens")), num(usage.get("completion_tokens"))


def _delta_text(obj: dict) -> str:
    choices = obj.get("choices") if isinstance(obj, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return ""
    choice = choices[0]
    delta = choice.get("delta") if isinstance(choice.get("delta"), dict) else None
    if delta is None and isinstance(choice.get("message"), dict):
        delta = choice["message"]
    if not isinstance(delta, dict):
        return ""
    content = delta.get("content")
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for part in content:
            if isinstance(part, str):
                parts.append(part)
            elif isinstance(part, dict) and isinstance(part.get("text"), str):
                parts.append(part["text"])
        return "".join(parts)
    text = delta.get("text")
    return text if isinstance(text, str) else ""


def _message_text(obj: dict) -> str:
    choices = obj.get("choices") if isinstance(obj, dict) else None
    if isinstance(choices, list) and choices and isinstance(choices[0], dict):
        message = choices[0].get("message")
        if isinstance(message, dict):
            content = message.get("content")
            if isinstance(content, str):
                return content
        text = choices[0].get("text")
        if isinstance(text, str):
            return text
    return _delta_text(obj)


def _finish_reason(obj: dict) -> str:
    choices = obj.get("choices") if isinstance(obj, dict) else None
    if isinstance(choices, list) and choices and isinstance(choices[0], dict):
        reason = choices[0].get("finish_reason")
        if isinstance(reason, str) and reason:
            return reason
    return "stop"


def _ollama_piece(bare: str, public: str, text: str, done: bool, extra: dict | None = None) -> dict:
    if bare == "/api/generate":
        obj = {"model": public, "created_at": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime()), "response": text, "done": done}
    else:
        obj = {
            "model": public,
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime()),
            "message": {"role": "assistant", "content": text},
            "done": done,
        }
    if extra:
        obj.update(extra)
    return obj


# SSE comment. OpenAI clients ignore a line that starts with ":".
SSE_PING = b": ping\n\n"


def _ollama_keepalive(bare: str, public: str) -> bytes:
    """One NDJSON line while llama-swap is quiet.

    litellm's OllamaChatCompletionResponseIterator.chunk_parser indexes
    chunk["message"], chunk["done"], and chunk["model"]. An empty assistant
    content with done false is a no-op delta. The generate parser indexes
    chunk["done"] and chunk["response"] the same way. A {"status": "keep-alive"}
    object raises KeyError: 'message'.
    """
    return (json.dumps(_ollama_piece(bare, public, "", False)) + "\n").encode()


def _timing(started: float, first: float | None, end: float, prompt_tokens, completion_tokens) -> dict:
    extra = {"done_reason": "stop"}
    if prompt_tokens is not None:
        extra["prompt_eval_count"] = prompt_tokens
    if completion_tokens is not None:
        extra["eval_count"] = completion_tokens
    if first is not None:
        extra["prompt_eval_duration"] = max(0, int((first - started) * 1e9))
        extra["eval_duration"] = max(1_000_000, int((end - first) * 1e9))
    elif completion_tokens:
        extra["eval_duration"] = max(1_000_000, int((end - started) * 1e9))
    return extra


def _iter_sse_chunks(resp):
    """SSE lines from llama-swap. None means the upstream was quiet and the caller should keep the client alive."""
    buf = b""
    quiet_since = time.monotonic()
    for kind, chunk in _iter_upstream(resp):
        if kind == "idle":
            if time.monotonic() - quiet_since >= STREAM_TIMEOUT:
                raise TimeoutError("upstream stream idle")
            yield None
            continue
        if kind == "eof":
            break
        quiet_since = time.monotonic()
        buf += chunk
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            yield line.decode("utf-8", "replace").rstrip("\r")
    tail = buf.decode("utf-8", "replace").strip()
    if tail:
        yield tail


def _upstream_reader(resp, out: queue.Queue) -> None:
    """Blocking reads. A socket timeout here ends the stream; it is not the keep-alive tick."""
    try:
        while True:
            chunk = resp.read(65536)
            if not chunk:
                out.put(("eof", b""))
                return
            out.put(("data", chunk))
    except Exception as exc:
        out.put(("err", exc))


def _iter_upstream(resp):
    """Yield ('data', bytes), ('idle', b''), then ('eof', b'') or raise the reader error.

    The keep-alive tick is the queue wait. Reading stays on a blocking socket so
    http.client is not marked dead by a short timeout.
    """
    out: queue.Queue = queue.Queue()
    threading.Thread(target=_upstream_reader, args=(resp, out), name="llama-read", daemon=True).start()
    wait = STREAM_KEEPALIVE if STREAM_KEEPALIVE > 0 else STREAM_TIMEOUT
    while True:
        try:
            kind, chunk = out.get(timeout=wait)
        except queue.Empty:
            yield "idle", b""
            continue
        if kind == "err":
            raise chunk
        yield kind, chunk
        if kind == "eof":
            return


_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
_MP4 = bytes.fromhex("00000018667479706d703432000000006d70343269736f6d")
_STUDIO_MODELS = {
    "wan-5b": "video",
    "wan-14b": "video",
    "z-image": "image",
    "ming": "image",
}
_VIDEO_SIZES = {(1280, 704), (832, 480)}
_IMAGE_SIZES = {(1024, 1024)}


class StudioError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def _studio_configured() -> bool:
    # The gateway never shells out to a command from the environment.
    # Tests use the in-process fake. Production writes the spool for comfy-runner.
    return bool(COMFY_FAKE or COMFY_SPOOL)


def _render_wait_message(kind: str, elapsed: int | None, eta: int | None) -> str:
    word = "image" if kind == "image" else "video"
    message = "Waiting for the GPU (%s render running)" % word
    if elapsed is not None:
        message += ", %s elapsed" % _format_clock(max(0, int(elapsed)))
    if eta is not None and eta >= 1:
        message += ", about %d s left" % int(eta)
    return message


class StudioBoard:
    """One studio job at a time. A chat cannot preempt the job that holds the card.

    The next spec is not started while a chat is waiting, so a render queued
    behind a chat yields between jobs. comfy-job itself takes the flock; the
    fake runner holds it so tests see the same wait.
    """

    def __init__(self) -> None:
        self.cv = threading.Condition()
        self.jobs: dict[str, dict] = {}
        self.queue: list[dict] = []
        self.running: dict | None = None
        self.chat_tickets: list[int] = []
        self._next_ticket = 1
        self.trace: list[str] = []
        self.gate_entered: threading.Event | None = None
        self.gate_release: threading.Event | None = None
        self.gate_used = False
        self.thread: threading.Thread | None = None
        self.stop = False

    def ensure(self) -> None:
        if self.thread and self.thread.is_alive():
            return
        self.stop = False
        self.thread = threading.Thread(target=self._loop, name="crok-studio", daemon=True)
        self.thread.start()

    def enter_chat(self) -> int:
        with self.cv:
            ticket = self._next_ticket
            self._next_ticket += 1
            self.chat_tickets.append(ticket)
            self.cv.notify_all()
            return ticket

    def leave_chat(self, ticket: int) -> None:
        with self.cv:
            self.chat_tickets = [item for item in self.chat_tickets if item != ticket]
            self.cv.notify_all()

    def chat_is_head(self, ticket: int) -> bool:
        with self.cv:
            return bool(self.chat_tickets) and self.chat_tickets[0] == ticket

    def chat_count(self) -> int:
        with self.cv:
            return len(self.chat_tickets)

    def blocks_chat(self) -> bool:
        """True when a studio render should keep a chat waiting instead of a 429."""
        with self.cv:
            if self.running is not None:
                return True
        report = _busy_report()
        return report.get("model") == "comfyui"

    def chat_wait_budget(self) -> float:
        now = time.time()
        with self.cv:
            running = self.running
        if running and running.get("until"):
            return max(0.0, float(running["until"]) - now) + 30.0
        report = _busy_report()
        if report.get("model") == "comfyui" and report.get("eta"):
            return float(report["eta"]) + 30.0
        return 0.0

    def queue_note(self, ticket: int) -> str:
        report = _busy_report()
        with self.cv:
            running = self.running
            pos = 1
            for item in self.chat_tickets:
                if item == ticket:
                    break
                pos += 1
            else:
                pos = 1
        if running is not None or report.get("model") == "comfyui":
            kind = "video"
            elapsed = report.get("elapsed")
            eta = report.get("eta")
            if running is not None:
                kind = "image" if running.get("kind") == "image" else "video"
                if running.get("started"):
                    elapsed = int(time.time() - float(running["started"]))
                if running.get("until"):
                    eta = max(1, int(float(running["until"]) - time.time()))
            message = _render_wait_message(kind, elapsed if isinstance(elapsed, int) else None, eta if isinstance(eta, int) else None)
            if pos > 1:
                message += ", you are %d in line" % pos
            return message
        message = str(report.get("message") or "GPU busy")
        if pos > 1:
            return "%s, you are %d in line" % (message, pos)
        return message

    def submit(self, body: dict) -> dict:
        if not _studio_configured():
            raise StudioError("ComfyUI is not configured. Set GATEWAY_COMFY_SPOOL for the runner.", 503)
        kind = body.get("kind")
        model = str(body.get("model") or "")
        if kind not in ("image", "video") or _STUDIO_MODELS.get(model) != kind:
            raise StudioError("Pick a studio model.")
        prompt = str(body.get("prompt") or "").strip()
        if not prompt:
            raise StudioError("A prompt is required.")
        if len(prompt) > 2000:
            raise StudioError("The prompt is too long.")
        negative = str(body.get("negative") or "").strip()
        if len(negative) > 1000:
            raise StudioError("The negative prompt is too long.")
        try:
            width = int(body.get("width"))
            height = int(body.get("height"))
        except (TypeError, ValueError):
            raise StudioError("Pick a size from the list.")
        allowed = _VIDEO_SIZES if kind == "video" else _IMAGE_SIZES
        if (width, height) not in allowed:
            raise StudioError("Pick a size from the list.")
        seconds = 0
        if kind == "video":
            try:
                seconds = int(body.get("seconds") or 3)
            except (TypeError, ValueError):
                raise StudioError("Pick 3 s or 5 s.")
            if seconds not in (3, 5):
                raise StudioError("Pick 3 s or 5 s.")
        if not isinstance(body.get("smooth", False), bool) or not isinstance(body.get("upscale", False), bool):
            raise StudioError("Smooth motion and Upscale must be on or off.")
        smooth = bool(body.get("smooth")) and kind == "video"
        upscale = bool(body.get("upscale")) and kind == "image"
        image = body.get("image_b64") or ""
        if image and kind != "video":
            raise StudioError("A starting image is only for video.")
        raw_image = b""
        if image:
            if isinstance(image, str) and image.strip().startswith("data:"):
                image = image.split(",", 1)[1]
            try:
                raw_image = base64.b64decode(str(image), validate=True)
            except Exception:
                raise StudioError("The starting image is not valid.")
            if len(raw_image) > 8 * 1024 * 1024:
                raise StudioError("The starting image is over 8 MB.", 413)
        eta = _studio_eta(model, seconds, width, height, smooth, upscale)
        job_id = secrets.token_hex(8)
        job = {
            "id": job_id,
            "kind": kind,
            "model": model,
            "prompt": prompt,
            "negative": negative,
            "seconds": seconds,
            "width": width,
            "height": height,
            "steps": int(body.get("steps") or (12 if model == "ming" else 8 if model == "z-image" else 20)),
            "smooth": smooth,
            "upscale": upscale,
            "image": raw_image,
            "status": "queued",
            "progress": 0,
            "eta": eta,
            "error": "",
            "sha256": "",
            "size": 0,
            "result": b"",
            "name": "result.mp4" if kind == "video" else "result.png",
            "content_type": "video/mp4" if kind == "video" else "image/png",
            "cancel": threading.Event(),
            "started": 0.0,
            "until": 0.0,
            "output": "",
        }
        with self.cv:
            if len(self.queue) + (1 if self.running else 0) >= 8:
                raise StudioError("Studio queue is full. Try again when a job finishes.", 429)
            self.jobs[job_id] = job
            self.queue.append(job)
            self.cv.notify_all()
        self.ensure()
        return self.view(job_id)

    def view(self, job_id: str) -> dict:
        with self.cv:
            job = self.jobs.get(job_id)
            if not job:
                raise StudioError("That studio job was not found.", 404)
            position = 0
            if job["status"] == "queued":
                position = 1
                for other in self.queue:
                    if other is job:
                        break
                    if other["status"] == "queued":
                        position += 1
            eta = None
            elapsed = None
            if job["status"] in ("queued", "waiting", "rendering"):
                eta = int(job["eta"])
                if job["status"] != "queued" and job.get("until"):
                    eta = max(1, int(job["until"] - time.time()))
                if job.get("started"):
                    elapsed = max(0, int(time.time() - job["started"]))
            return {
                "id": job["id"],
                "status": job["status"],
                "progress": job["progress"],
                "position": position,
                "eta_seconds": eta,
                "elapsed_seconds": elapsed,
                "kind": job["kind"],
                "model": job["model"],
                "error": job["error"],
                "sha256": job["sha256"],
                "size": job["size"],
                "output": job["output"],
            }

    def cancel(self, job_id: str) -> dict:
        with self.cv:
            job = self.jobs.get(job_id)
            if not job:
                raise StudioError("That studio job was not found.", 404)
            if job["status"] in ("queued", "waiting", "rendering"):
                job["cancel"].set()
                if job["status"] == "queued":
                    job["status"] = "canceled"
                    self.queue = [item for item in self.queue if item is not job]
            self.cv.notify_all()
        if COMFY_SPOOL:
            for folder in ("queue", "running"):
                marker = os.path.join(COMFY_SPOOL, folder, job_id + ".cancel")
                try:
                    os.makedirs(os.path.dirname(marker), exist_ok=True)
                    with open(marker, "a", encoding="utf-8"):
                        pass
                except OSError:
                    pass
        return self.view(job_id)

    def result(self, job_id: str) -> tuple[bytes, str, str, str, int]:
        with self.cv:
            job = self.jobs.get(job_id)
            if not job or job["status"] != "done" or not job["result"]:
                raise StudioError("The studio file is not ready.", 404)
            return job["result"], job["content_type"], job["name"], job["sha256"], job["size"]

    def cleanup(self, job_id: str) -> None:
        """Drop the working copy after My Files has a verified copy. Not a timer."""
        with self.cv:
            job = self.jobs.get(job_id)
            if not job:
                raise StudioError("That studio job was not found.", 404)
            output = job.get("output") or ""
            name = job.get("name") or ""
            job["result"] = b""
        if COMFY_SPOOL and output:
            path = os.path.join(COMFY_SPOOL, "done", job_id + ".cleanup")
            try:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "w", encoding="utf-8") as handle:
                    json.dump({"output": output, "file": name}, handle)
            except OSError as exc:
                _auth_log("studio cleanup note failed: %s" % exc)

    def _loop(self) -> None:
        while not self.stop:
            job = self._next()
            if job is None:
                continue
            if job["cancel"].is_set() or job["status"] == "canceled":
                continue
            self._run(job)

    def _next(self) -> dict | None:
        with self.cv:
            while not self.stop:
                if self.queue:
                    return self.queue[0]
                self.cv.wait(timeout=0.5)
        return None

    def _wait_for_chats(self, job: dict) -> bool:
        while not self.stop:
            with self.cv:
                if job["cancel"].is_set():
                    job["status"] = "canceled"
                    self.queue = [item for item in self.queue if item is not job]
                    return False
                if not self.chat_tickets:
                    return True
            time.sleep(0.05)
        return False

    def _run(self, job: dict) -> None:
        if not self._wait_for_chats(job):
            return
        with self.cv:
            if job["cancel"].is_set():
                job["status"] = "canceled"
                self.queue = [item for item in self.queue if item is not job]
                return
            self.queue = [item for item in self.queue if item is not job]
            job["status"] = "waiting"
            job["started"] = time.time()
            job["until"] = time.time() + float(job["eta"])
            self.running = job
            self.cv.notify_all()
        self.trace.append("start:" + job["id"])
        fd = None
        try:
            if COMFY_FAKE:
                fd = _acquire_gpu_lock(30)
                if fd not in (None, "busy"):
                    _publish_holder("image", "comfyui", "running", started=job["started"], eta=job["eta"])
                with self.cv:
                    job["status"] = "rendering"
                self._fake(job)
            elif COMFY_SPOOL:
                self._spool(job)
            else:
                raise StudioError("ComfyUI is not configured. Set GATEWAY_COMFY_SPOOL for the runner.", 503)
            with self.cv:
                if job["status"] not in ("canceled", "failed"):
                    job["status"] = "done"
                    job["progress"] = 0
        except StudioError as exc:
            with self.cv:
                job["status"] = "canceled" if job["cancel"].is_set() else "failed"
                job["error"] = "" if job["status"] == "canceled" else exc.message
        except Exception as exc:
            with self.cv:
                job["status"] = "failed"
                job["error"] = "Failed: workflow rejected"
            _auth_log("studio job failed: %s" % exc)
        finally:
            _clear_holder()
            _release_gpu_lock(fd)
            with self.cv:
                if self.running is job:
                    self.running = None
                self.trace.append("end:" + job["id"])
                self.cv.notify_all()

    def _fake(self, job: dict) -> None:
        if self.gate_release is not None and not self.gate_used:
            self.gate_used = True
            if self.gate_entered is not None:
                self.gate_entered.set()
            while not self.gate_release.is_set():
                if job["cancel"].is_set():
                    raise StudioError("Canceled")
                time.sleep(0.02)
        if job["cancel"].is_set():
            raise StudioError("Canceled")
        data = _MP4 if job["kind"] == "video" else _PNG
        digest = hashlib.sha256(data).hexdigest()
        with self.cv:
            job["result"] = data
            job["sha256"] = digest
            job["size"] = len(data)
            job["output"] = "crok/%s/%s" % (job["id"], job["name"])

    def _spool(self, job: dict) -> None:
        queue = os.path.join(COMFY_SPOOL, "queue")
        os.makedirs(queue, exist_ok=True)
        spec = {key: job[key] for key in ("kind", "model", "prompt", "negative", "seconds", "width", "height", "steps", "smooth", "upscale")}
        spec["seed"] = secrets.randbelow(2_000_000_000) + 1
        path = os.path.join(queue, job["id"] + ".json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(spec, handle)
        if job["image"]:
            with open(os.path.join(queue, job["id"] + ".img"), "wb") as handle:
                handle.write(job["image"])
        deadline = time.time() + float(job["eta"]) + 900
        while time.time() < deadline:
            if job["cancel"].is_set():
                raise StudioError("Canceled")
            done = os.path.join(COMFY_SPOOL, "done", job["id"] + ".json")
            status_path = os.path.join(COMFY_SPOOL, "running", job["id"] + ".status.json")
            if os.path.isfile(status_path):
                try:
                    with open(status_path, "r", encoding="utf-8") as handle:
                        row = json.load(handle)
                    if row.get("status") in ("waiting", "rendering"):
                        with self.cv:
                            job["status"] = row["status"]
                except (OSError, ValueError):
                    pass
            if os.path.isfile(done):
                with open(done, "r", encoding="utf-8") as handle:
                    row = json.load(handle)
                if not row.get("ok"):
                    raise StudioError(str(row.get("error") or "Failed: workflow rejected"))
                ext = os.path.splitext(str(row.get("file") or ""))[1] or (".mp4" if job["kind"] == "video" else ".png")
                blob_path = os.path.join(COMFY_SPOOL, "done", job["id"] + ext)
                with open(blob_path, "rb") as handle:
                    data = handle.read()
                digest = hashlib.sha256(data).hexdigest()
                if digest != str(row.get("sha256") or "") or len(data) != int(row.get("size") or -1):
                    raise StudioError("The studio file did not match the GPU copy.")
                with self.cv:
                    job["result"] = data
                    job["sha256"] = digest
                    job["size"] = len(data)
                    job["output"] = str(row.get("output") or "")
                    job["name"] = os.path.basename(blob_path)
                return
            time.sleep(0.5)
        raise StudioError("Failed: GPU stayed busy")


def _studio_eta(model: str, seconds: int, width: int, height: int, smooth: bool, upscale: bool) -> int:
    native = {"wan-5b": (1280, 704, 94, 73), "wan-14b": (832, 480, 206, 49), "z-image": (1024, 1024, 10, 0), "ming": (1024, 1024, 20, 0)}
    nw, nh, base, frames_at = native[model]
    pixels = (width * height) / float(nw * nh)
    if frames_at:
        fps = 24 if model == "wan-5b" else 16
        raw = max(1, fps * seconds)
        frames = 4 * max(1, round((raw - 1) / 4)) + 1
        estimate = base * (frames / float(frames_at)) * pixels
    else:
        estimate = float(base)
    if smooth:
        estimate += 13
    if upscale:
        estimate += 26
    return max(5, min(600, int(round(estimate))))


STUDIO = StudioBoard()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "crok-gpu-gateway/1"

    def setup(self):
        super().setup()
        _tune_socket(self.connection)

    def log_message(self, fmt, *args):  # one line per request to the journal
        # The request line can carry /b/<token>/. Redact before writing.
        sys.stderr.write("%s %s\n" % (self.client_address[0], _redact_log(fmt % args)))

    # ---------- helpers ----------
    def _local(self) -> bool:
        return self.client_address[0].startswith(LOCAL_NETS)

    def _auth(self) -> tuple[bool, str]:
        """Returns (token_ok, path_without_prefix).

        A match logs the caller name. A presented token that does not match
        logs a generic reject. The token itself is not written.
        """
        path = self.path
        presented = ""
        saw_prefix = False
        if path.startswith("/b/"):
            rest = path[3:]
            presented, _, tail = rest.partition("/")
            path = "/" + tail
            saw_prefix = True
        else:
            header = self.headers.get("Authorization", "")
            if header.startswith("Bearer "):
                presented = header[7:].strip()
        caller = match_caller(presented) if presented else None
        self._caller = caller or ""
        self._auth_logged = False
        if caller:
            _auth_log("gateway auth ok caller=%s" % caller)
            self._auth_logged = True
        elif presented or saw_prefix:
            _auth_log("gateway auth rejected")
            self._auth_logged = True
        return (caller is not None), path

    def _json(self, code: int, obj: dict, extra: dict | None = None) -> None:
        # An error response closes the socket. The body was either fully consumed
        # already, or it was not safe to read; either way it must not be the next request.
        if code >= 400:
            self.close_connection = True
        if code == 401 and not getattr(self, "_auth_logged", False):
            _auth_log("gateway auth rejected")
            self._auth_logged = True
        body = json.dumps(obj).encode()
        self._drop_card()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        if self.close_connection:
            self.send_header("Connection", "close")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _take_body(self) -> bytes | None:
        """Read this request's body before any route runs.

        Returns None when an error response was sent and the connection must close.
        Chunked requests are refused. Content-Length is read in full, up to MAX_BODY.
        """
        if (self.headers.get("Transfer-Encoding") or "").strip():
            self._json(400, {"error": "chunked transfer is not accepted"})
            return None
        lengths = self.headers.get_all("Content-Length") or []
        if len(lengths) > 1:
            self._json(400, {"error": "invalid content length"})
            return None
        if not lengths:
            return b""
        raw = lengths[0].strip()
        if not raw.isdigit():
            self._json(400, {"error": "invalid content length"})
            return None
        n = int(raw)
        # Read up to the larger cap. A non-video body still dies at MAX_BODY
        # after it is buffered, and the socket still closes so the leftover
        # bytes cannot be the next request.
        if n > max(MAX_BODY, VIDEO_MAX_BODY):
            self._json(413, {"error": "request body is too large"})
            return None
        if n == 0:
            return b""
        buf = bytearray()
        while len(buf) < n:
            try:
                chunk = self.rfile.read(n - len(buf))
            except (TimeoutError, socket.timeout, BrokenPipeError, ConnectionResetError):
                self.close_connection = True
                return None
            if not chunk:
                self._json(400, {"error": "incomplete body"})
                return None
            buf += chunk
        body = bytes(buf)
        if n > MAX_BODY or n > VIDEO_MAX_BODY:
            has_video = _bytes_have_video(body)
            if has_video and n > VIDEO_MAX_BODY:
                self._json(413, {"error": VIDEO_SIZE_MSG})
                return None
            if n > MAX_BODY and not has_video:
                self._json(413, {"error": "request body is too large"})
                return None
        return body

    def handle_one_request(self):
        """Parse one request, consume its body, then dispatch. Errors close the socket."""
        try:
            self.raw_requestline = self.rfile.readline(65537)
            if len(self.raw_requestline) > 65536:
                self.requestline = ""
                self.request_version = ""
                self.command = ""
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
            mname = "do_" + self.command
            if not hasattr(self, mname):
                self._json(501, {"error": "method not allowed"})
                return
            getattr(self, mname)()
            self.wfile.flush()
        except TimeoutError as e:
            self.log_error("Request timed out: %r", e)
            self.close_connection = True
        except ssl.SSLEOFError:
            self.log_error("client closed the stream")
            self.close_connection = True
        except (BrokenPipeError, ConnectionResetError, ssl.SSLZeroReturnError):
            self.close_connection = True

    # ---------- lease ----------
    def _lease(self, method: str, path: str, token_ok: bool) -> None:
        if not token_ok:
            return self._json(401, {"error": "token required"})
        with S.cv:
            if method == "DELETE" or path.endswith("/release"):
                lid = path.rsplit("/", 1)[-1] if method == "DELETE" else (self.headers.get("X-Lease") or "")
                if S.lease and hmac.compare_digest(S.lease[0], lid):
                    S.lease = None
                    S.cv.notify_all()
                return self._json(200, {"released": True})
            # Hold the card lock across the decision so a grant cannot land
            # while another job already has /run/lock/crok-gpu.lock.
            fd = _acquire_gpu_lock(0)
            if fd == "busy":
                S.stats["lease_refused"] += 1
                busy, extra = _gpu_busy_body()
                return self._json(429, busy, extra)
            try:
                if not S.gpu_free_for_batch():
                    S.stats["lease_refused"] += 1
                    wait = max(1, int(IDLE_SECS - min(S.idle_for(), IDLE_SECS)) + 1)
                    return self._json(429, {"error": "gpu busy with interactive work", "retry_after": wait,
                                            "interactive_inflight": S.interactive}, {"Retry-After": str(wait)})
                lid = secrets.token_urlsafe(16)
                S.lease = (lid, time.time() + LEASE_TTL)
                S.stats["lease_granted"] += 1
            finally:
                _release_gpu_lock(fd)
            return self._json(200, {"lease": lid, "ttl": LEASE_TTL})

    # ---------- main ----------
    def _handle(self, method: str) -> None:
        self._ndjson = False
        self._ndjson_closed = False
        self._client_gone = False
        token_ok, path = self._auth()
        bare = path.split("?", 1)[0].rstrip("/") or "/"
        if bare == "/health":
            if not self._local() and not token_ok:
                return self._json(401, {"error": "token required"})
            return self._json(200, {"ok": True, **S.snapshot()})
        if bare == "/lease" or bare.startswith("/lease/"):
            return self._lease(method, bare, token_ok)
        if bare == "/allowlist":
            if not self._local() and not token_ok:
                return self._json(401, {"error": "token required"})
            return self._json(200, {"models": _allowlist()})
        if bare == "/studio/jobs" or bare.startswith("/studio/jobs/"):
            if not token_ok:
                return self._json(401, {"error": "token required"})
            return self._studio(method, bare)
        if bare == "/gpu":
            if not self._local() and not token_ok:
                return self._json(401, {"error": "token required"})
            peek = _acquire_gpu_lock(0)
            if peek is None:
                return self._json(200, {"busy": False})
            if peek == "busy":
                report = _busy_report()
                body = {"busy": True, "message": report["message"], "retry_after": report["retry_after"]}
                if report["holder"]:
                    body["holder"] = report["holder"]
                if report["model"]:
                    body["model"] = report["model"]
                if report["elapsed"] is not None:
                    body["elapsed"] = report["elapsed"]
                if report["eta"] is not None:
                    body["eta"] = report["eta"]
                return self._json(200, body)
            _release_gpu_lock(peek)
            return self._json(200, {"busy": False})
        if (self.path.startswith("/b/") or not self._local()) and not token_ok:
            return self._json(401, {"error": "token required"})
        if bare.startswith(ADMIN) and not self._local():
            return self._json(403, {"error": "admin paths are local only"})
        body = getattr(self, "_inbound", b"")
        batch = path != self.path or (token_ok and (self.headers.get("X-Priority", "").lower() == "batch"))
        if bare not in INFER:
            if bare in READ or bare.startswith(ADMIN):
                if bare == "/api/tags" and _llama_on():
                    return self._merged_tags()
                if bare == "/v1/models" and _llama_on():
                    return self._merged_models()
                if bare == "/api/show" and method == "POST" and self._show_llama(body):
                    return
                return self._forward(method, path, body)
            return self._json(404, {"error": "not exposed by gateway"})
        try:
            payload = json.loads(body or b"{}")
        except ValueError:
            return self._json(400, {"error": "invalid json"})
        model = _norm(str(payload.get("model") or ""))
        if not _model_permitted(model):
            S.stats["blocked_model"] += 1
            return self._json(403, {"error": "model %s is not on the shared GPU allowlist" % model, "allowed": _allowlist()})
        # One resident instance: never let a caller change context or unload it.
        payload.pop("keep_alive", None)
        opts = payload.get("options") if isinstance(payload.get("options"), dict) else None
        if opts is not None:
            opts.pop("num_ctx", None)
        if batch and bare in ("/api/chat", "/api/generate"):
            opts = payload.setdefault("options", {}) if opts is None else opts
            for k, v in BATCH_DEFAULTS.items():
                opts.setdefault(k, v)
        if bare in ("/api/chat", "/api/generate", "/v1/chat/completions", "/v1/completions"):
            problem = _video_problem(payload)
            if problem:
                return self._json(problem[0], {"error": problem[1]})
        body = json.dumps(payload).encode()
        if batch:
            return self._batch(method, path if path == self.path else bare, body)
        return self._interactive(method, path, body)

    def _model_raw(self, body: bytes) -> str | None:
        try:
            payload = json.loads(body or b"{}")
        except ValueError:
            return None
        if not isinstance(payload, dict):
            return None
        return _llama_raw_for(str(payload.get("model") or ""))

    def _loading_sentence(self, raw: str) -> str:
        """Name the model that is loading. The eta file may not be visible yet."""
        report = _busy_report()
        if str(report["message"]).startswith("Loading "):
            return report["message"]
        elapsed = report["elapsed"] if isinstance(report.get("elapsed"), int) else 0
        return _busy_message("chat", _norm(raw), "loading", elapsed, None)

    def _loading_reply(self, raw: str | None) -> None:
        if raw and S.loading == raw:
            return self._json(503, {"error": self._loading_sentence(raw), "retry_after": 15, "loading": True}, {"Retry-After": "15"})
        if S.loading:
            return self._json(503, {"error": LOADING_OTHER, "retry_after": 15, "loading": True}, {"Retry-After": "15"})
        return self._json(503, {"error": LOADING_MSG, "retry_after": 15, "loading": True}, {"Retry-After": "15"})

    def _take_model_error(self, raw: str | None) -> str | None:
        with S.cv:
            err = S.loading_error
            if not err or not raw or err[0] != raw:
                return None
            S.loading_error = None
            return err[1]

    def _begin_ndjson(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()
        self._ndjson = True
        self._ndjson_closed = False

    def _ndjson_obj(self, obj: dict) -> None:
        self._write_chunk((json.dumps(obj) + "\n").encode())

    def _arm_card(self, fd) -> None:
        """Remember the card lock this request holds so the reply can drop it."""
        if fd in (None, "busy"):
            return
        self._card_fd = fd

    def _drop_card(self) -> None:
        """Unlock the card before the client can send the next request.

        The unlock used to run in `finally`, after the chunked terminator was
        flushed. ThreadingHTTPServer accepts the follow-up on another thread
        in that gap, so the next stream reported "waiting for GPU" for a chat
        that had already finished.
        """
        fd = getattr(self, "_card_fd", None)
        if fd in (None, "busy"):
            return
        self._card_fd = None
        _clear_holder()
        _release_gpu_lock(fd)

    def _end_ndjson(self) -> None:
        if getattr(self, "_ndjson_closed", False):
            return
        self._drop_card()
        self._ndjson_closed = True
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()

    def _fail_model(self, message: str, code: int = 502) -> None:
        if getattr(self, "_ndjson", False):
            try:
                self._ndjson_obj({"error": message})
                self._end_ndjson()
            except (BrokenPipeError, ConnectionResetError, socket.timeout):
                self.close_connection = True
            return
        self._json(code, {"error": message})

    def _wants_progress(self, path: str, body: bytes) -> bool:
        """Stream status while a llama-swap chat model is cold, or while the card lock is taken."""
        bare = path.split("?", 1)[0].rstrip("/") or "/"
        if bare not in ("/api/chat", "/api/generate"):
            return False
        if not _llama_on() or not self._model_raw(body):
            return False
        try:
            payload = json.loads(body or b"{}")
        except ValueError:
            return False
        if not isinstance(payload, dict) or payload.get("stream") is False:
            return False
        raw = self._model_raw(body)
        try:
            cold = _llama_state(raw or "") != "ready"
        except Exception:
            cold = True
        return cold or _gpu_locked()

    def _take_card(self, progress: bool):
        """Wait for this chat's turn, then the card lock. A studio render is not preempted."""
        ticket = getattr(self, "_studio_ticket", None)
        deadline = time.time() + max(0.0, self._card_wait())
        while True:
            head = ticket is None or STUDIO.chat_is_head(ticket)
            if head:
                fd = _acquire_gpu_lock(0)
                if fd != "busy":
                    return fd
            if time.time() >= deadline:
                return "busy"
            if progress and ticket is not None:
                try:
                    self._ndjson_obj({"status": "waiting for GPU", "message": STUDIO.queue_note(ticket)})
                except (BrokenPipeError, ConnectionResetError, socket.timeout):
                    self.close_connection = True
                    return "busy"
            time.sleep(0.05)

    def _note_holder(self, body: bytes, phase: str, started: float | None = None) -> None:
        kind, model = _payload_kind(body)
        _publish_holder(kind, model, phase, started=started)

    def _interactive(self, method, path, body):
        if _llama_on() and S.loading:
            return self._loading_reply(self._model_raw(body))
        raw = self._model_raw(body) if _llama_on() else None
        failed = self._take_model_error(raw)
        if failed:
            return self._json(502, {"error": failed})
        with S.cv:
            S.interactive += 1
            S.stats["interactive"] += 1
        flag = _hold_chat_flag()
        fd = None
        handed = False
        ticket = None
        self._ndjson = False
        self._ndjson_closed = False
        self._lane = "interactive"
        try:
            ticket = STUDIO.enter_chat()
            self._studio_ticket = ticket
            # Narrate only while a studio render holds the card. Another chat
            # in this process is not a reason to switch an Ollama reply to NDJSON.
            progress = self._wants_progress(path, body) or (STUDIO.blocks_chat() and self._can_narrate(path, body))
            if progress:
                try:
                    self._begin_ndjson()
                except (BrokenPipeError, ConnectionResetError, socket.timeout):
                    self.close_connection = True
                    return
                fd = self._take_card(True)
                if fd == "busy":
                    try:
                        self._ndjson_obj({"error": STUDIO.queue_note(ticket)})
                        self._end_ndjson()
                    except (BrokenPipeError, ConnectionResetError, socket.timeout):
                        self.close_connection = True
                    return
            else:
                fd = self._take_card(False)
                if fd == "busy":
                    if _llama_on() and S.loading:
                        return self._loading_reply(self._model_raw(body))
                    busy, extra = _gpu_busy_body()
                    if STUDIO.blocks_chat():
                        busy["error"] = STUDIO.queue_note(ticket)
                    return self._json(429, busy, extra)
            if fd not in (None, "busy"):
                self._arm_card(fd)
                self._note_holder(body, "running")
            handed = self._serve(method, path, body, "interactive", fd, flag)
        finally:
            if ticket is not None:
                STUDIO.leave_chat(ticket)
                self._studio_ticket = None
            self._lane = ""
            if not handed:
                self._drop_card()
                _drop_chat_flag(flag)
                with S.cv:
                    S.interactive -= 1
                    if fd != "busy":
                        S.last_interactive = time.time()
                    S.cv.notify_all()

    def _batch(self, method, path, body):
        self._lane = "batch"
        lid = self.headers.get("X-Lease", "")
        deadline = time.time() + BATCH_MAX_WAIT
        with S.cv:
            leased = bool(lid) and S._lease_live() and hmac.compare_digest(S.lease[0], lid)
            if not leased:
                S.batch_waiting += 1
                try:
                    while not S.gpu_free_for_batch():
                        left = deadline - time.time()
                        if left <= 0:
                            S.stats["batch_refused"] += 1
                            return self._json(429, {"error": "gpu busy with interactive work; batch waited %ss" % int(BATCH_MAX_WAIT)}, {"Retry-After": "30"})
                        S.cv.wait(timeout=min(1.0, left))
                finally:
                    S.batch_waiting -= 1
            S.batch_running += 1
            S.stats["batch"] += 1
        fd = None
        handed = False
        try:
            fd = _acquire_gpu_lock(self._card_wait())
            if fd == "busy":
                if _llama_on() and S.loading:
                    self._loading_reply(self._model_raw(body))
                else:
                    busy, extra = _gpu_busy_body()
                    self._json(429, busy, extra)
            else:
                self._arm_card(fd)
                if fd is not None:
                    self._note_holder(body, "running")
                handed = self._serve(method, path, body, "batch", fd, None)
        finally:
            if not handed:
                self._drop_card()
                with S.cv:
                    S.batch_running -= 1
                    S.cv.notify_all()

    def _serve(self, method, path, body: bytes, lane: str, fd, flag) -> bool:
        """Send the request. True means a background load owns the card lock and the lane count."""
        if not _llama_on():
            self._forward(method, path, body)
            return False
        bare = path.split("?", 1)[0].rstrip("/") or "/"
        try:
            payload = json.loads(body or b"{}")
        except ValueError:
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        raw = _llama_raw_for(str(payload.get("model") or ""))
        if raw is None:
            try:
                _ensure_backend("ollama")
            except RuntimeError as e:
                if getattr(self, "_ndjson", False):
                    self._fail_model(str(e), 502)
                else:
                    self._json(502, {"error": str(e)})
                return False
            self._forward(method, path, body)
            return False
        if bare not in ("/api/chat", "/api/generate", "/v1/chat/completions", "/v1/completions"):
            self._json(400, {"error": "That llama-swap model is only available for chat."})
            return False
        return self._serve_llama(bare, payload, raw, lane, fd, flag)

    def _serve_llama(self, bare: str, payload: dict, raw: str, lane: str, fd, flag) -> bool:
        """One request owns the load. A second request while that load runs does not start another."""
        del lane, fd, flag
        public = _norm(str(payload.get("model") or raw))
        kind, _model = _payload_holder(payload)
        try:
            ready = _llama_state(raw) == "ready"
        except Exception:
            ready = False
        if not ready:
            with S.cv:
                if S.loading and S.loading != raw:
                    self._fail_model(LOADING_OTHER, 503)
                    return False
                if S.loading == raw:
                    self._fail_model(self._loading_sentence(raw), 503)
                    return False
                _publish_holder(kind, public, "loading")
                S.loading = raw
                S.loading_error = None
            warm_error = None
            try:
                warm_error = self._warm_holding(raw, public, kind)
            finally:
                with S.cv:
                    if S.loading == raw:
                        S.loading = None
                    S.cv.notify_all()
            if warm_error:
                self._fail_model(warm_error, 502)
                return False
            if getattr(self, "_client_gone", False):
                return False
        try:
            _ensure_backend("llamaswap")
            _publish_holder(kind, public, "running")
            self._proxy_llama(bare, payload, raw, public)
        except RuntimeError as e:
            self._fail_model(str(e), 502)
        return False

    def _warm_holding(self, raw: str, public: str, kind: str) -> str | None:
        """Load weights on this request. None means ready. The caller clears the loading flag before any error reply."""
        started = time.time()
        _publish_holder(kind, public, "loading", started=started)
        err: list[str] = []
        if not getattr(self, "_ndjson", False):
            try:
                _ensure_backend("llamaswap")
                _warm_llama(raw)
                with S.cv:
                    S.resident = "llamaswap"
                return None
            except Exception as e:
                return _load_failure(e)

        done = threading.Event()

        def work() -> None:
            try:
                _ensure_backend("llamaswap")
                _warm_llama(raw)
                with S.cv:
                    S.resident = "llamaswap"
            except Exception as e:
                err.append(_load_failure(e))
            finally:
                done.set()

        threading.Thread(target=work, name="llama-load", daemon=True).start()

        def tell() -> bool:
            try:
                self._ndjson_obj({
                    "status": "loading model",
                    "message": _busy_message(kind, public, "loading", int(time.time() - started), None),
                })
                return True
            except (BrokenPipeError, ConnectionResetError, socket.timeout):
                self._client_gone = True
                self.close_connection = True
                return False

        if not tell():
            done.wait()
        else:
            while not done.wait(1.0):
                if not tell():
                    done.wait()
                    break
        if err:
            return err[0]
        return None

    def _proxy_llama(self, bare: str, payload: dict, raw: str, public: str) -> None:
        base = _llama_parsed()
        if base is None:
            return self._json(502, {"error": "llama-swap is not configured"})
        openai = bare.startswith("/v1/")
        if openai:
            body = dict(payload)
            body["model"] = raw
            body.pop("keep_alive", None)
            opts = body.get("options")
            if isinstance(opts, dict):
                opts = dict(opts)
                opts.pop("num_ctx", None)
                body["options"] = opts
            stream = bool(body.get("stream"))
        else:
            stream = payload.get("stream") is not False
            body = _llama_chat_body(payload, raw, stream)
        data = json.dumps(body).encode()
        started = time.monotonic()
        conn = _conn_for(base, STREAM_TIMEOUT)
        try:
            conn.request("POST", "/v1/chat/completions", body=data, headers={
                "Content-Type": "application/json",
                "Accept": "text/event-stream" if stream else "application/json",
                "Content-Length": str(len(data)),
                "Connection": "keep-alive",
            })
            resp = conn.getresponse()
        except ConnectionRefusedError:
            conn.close()
            return self._fail_model("llama-swap is not answering", 502)
        except (TimeoutError, socket.timeout, OSError) as e:
            conn.close()
            return self._fail_model("llama-swap is not answering: %s" % e, 502)
        try:
            if resp.status >= 400:
                raw_body = resp.read()
                try:
                    parsed = json.loads(raw_body or b"{}")
                except ValueError:
                    parsed = {}
                msg = _err_text(parsed) or "llama-swap answered %s" % resp.status
                code, text = _upstream_status(resp.status, msg)
                if code == 429 and not getattr(self, "_ndjson", False):
                    return self._json(429, {"error": text, "retry_after": 30}, {"Retry-After": "30"})
                return self._fail_model(text, code)
            if openai and stream:
                return self._pipe_upstream(resp)
            if openai:
                raw_body = resp.read()
                self.send_response(resp.status)
                self.send_header("Content-Type", resp.getheader("Content-Type") or "application/json")
                self.send_header("Content-Length", str(len(raw_body)))
                self.end_headers()
                self.wfile.write(raw_body)
                return
            if stream:
                return self._translate_stream(resp, bare, public, started)
            return self._translate_json(resp, bare, public, started)
        finally:
            conn.close()

    def _card_wait(self) -> float:
        """How long this caller waits for the card.

        The coder queues for a long completion. A studio render (comfy-job holds
        the card for minutes) extends a chat past the short image wait instead
        of answering GPU busy. Batch callers keep the short wait.
        """
        if getattr(self, "_caller", "") == "coder":
            base = max(GPU_WAIT, CODER_LOCK_WAIT)
        else:
            base = GPU_WAIT
        if getattr(self, "_lane", "") == "batch":
            return base
        extra = STUDIO.chat_wait_budget()
        if getattr(self, "_caller", "") == "coder":
            return max(base, extra)
        return min(900.0, max(base, extra))

    def _can_narrate(self, path: str, body: bytes) -> bool:
        bare = path.split("?", 1)[0].rstrip("/") or "/"
        if bare not in ("/api/chat", "/api/generate"):
            return False
        try:
            payload = json.loads(body or b"{}")
        except ValueError:
            return False
        return isinstance(payload, dict) and payload.get("stream") is not False

    def _llama_context(self, raw: str) -> int:
        return LLAMA_CONTEXT.get(raw) or LLAMA_CONTEXT.get(_upstream_id(raw)) or LLAMA_CONTEXT_DEFAULT

    def _show_llama(self, body: bytes) -> bool:
        """Ollama `/api/show` for a llama-swap id. False leaves the request on the Ollama path."""
        try:
            payload = json.loads(body or b"{}")
        except ValueError:
            return False
        if not isinstance(payload, dict):
            return False
        name = str(payload.get("name") or payload.get("model") or "").strip()
        if name.startswith("ollama_chat/"):
            name = name[len("ollama_chat/"):]
        raw = _llama_raw_for(name)
        if raw is None:
            return False
        ctx = self._llama_context(raw)
        public = _public_id(raw)
        self._json(200, {
            "model": public,
            "details": {"family": "llama-swap", "families": ["llama-swap"], "format": "gguf"},
            "model_info": {"llama.context_length": ctx},
            "capabilities": _llama_capabilities(raw),
        })
        return True

    def _write_upstream_chunks(self, resp, comment: bytes | None) -> None:
        """Copy a chunked upstream body. A quiet stream gets `comment` until STREAM_TIMEOUT."""
        quiet_since = time.monotonic()
        try:
            for kind, chunk in _iter_upstream(resp):
                if kind == "eof":
                    break
                if kind == "idle":
                    if time.monotonic() - quiet_since >= STREAM_TIMEOUT:
                        self.log_error("upstream stream idle")
                        self.close_connection = True
                        return
                    if comment:
                        self._write_chunk(comment)
                    continue
                quiet_since = time.monotonic()
                self._write_chunk(chunk)
            self._drop_card()
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, socket.timeout, ssl.SSLEOFError, ssl.SSLZeroReturnError):
            self.log_error("client closed the stream")
            self.close_connection = True

    def _pipe_upstream(self, resp) -> None:
        self.send_response(resp.status)
        for k, v in resp.getheaders():
            if k.lower() not in HOP:
                self.send_header(k, v)
        length = resp.getheader("Content-Length")
        if length is not None:
            payload = resp.read()
            self.send_header("Content-Length", length)
            self._drop_card()
            self.end_headers()
            self.wfile.write(payload)
        else:
            self.send_header("Transfer-Encoding", "chunked")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            self._write_upstream_chunks(resp, SSE_PING)
            return
        self.wfile.flush()

    def _write_chunk(self, payload: bytes) -> None:
        self.wfile.write(b"%x\r\n%s\r\n" % (len(payload), payload))
        self.wfile.flush()

    def _translate_stream(self, resp, bare: str, public: str, started: float) -> None:
        if not getattr(self, "_ndjson", False):
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            self._ndjson = True
            self._ndjson_closed = False
        first = None
        prompt_tokens = None
        completion_tokens = None
        reason = "stop"
        pending_tools: dict = {}
        try:
            for line in _iter_sse_chunks(resp):
                if line is None:
                    self._write_chunk(_ollama_keepalive(bare, public))
                    continue
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if not data or data == "[DONE]":
                    if data == "[DONE]":
                        break
                    continue
                try:
                    obj = json.loads(data)
                except ValueError:
                    continue
                if not isinstance(obj, dict):
                    continue
                pt, ct = _usage_counts(obj)
                if pt is not None:
                    prompt_tokens = pt
                if ct is not None:
                    completion_tokens = ct
                _fold_tool_deltas(pending_tools, obj)
                piece = _delta_text(obj)
                if _finish_reason(obj) != "stop" or (isinstance(obj.get("choices"), list) and obj["choices"] and isinstance(obj["choices"][0], dict) and obj["choices"][0].get("finish_reason")):
                    reason = _finish_reason(obj)
                if piece:
                    if first is None:
                        first = time.monotonic()
                    blob = (json.dumps(_ollama_piece(bare, public, piece, False)) + "\n").encode()
                    self._write_chunk(blob)
            calls = _ollama_tool_calls([pending_tools[k] for k in sorted(pending_tools)])
            if calls and bare == "/api/chat":
                row = _ollama_piece(bare, public, "", False)
                row["message"]["tool_calls"] = calls
                self._write_chunk((json.dumps(row) + "\n").encode())
            end = time.monotonic()
            extra = _timing(started, first, end, prompt_tokens, completion_tokens)
            extra["done_reason"] = reason or "stop"
            final = (json.dumps(_ollama_piece(bare, public, "", True, extra)) + "\n").encode()
            self._write_chunk(final)
            self._end_ndjson()
        except TimeoutError:
            self.log_error("upstream stream idle")
            self.close_connection = True
        except (BrokenPipeError, ConnectionResetError, socket.timeout, ssl.SSLEOFError, ssl.SSLZeroReturnError):
            self.log_error("client closed the stream")
            self.close_connection = True

    def _translate_json(self, resp, bare: str, public: str, started: float) -> None:
        raw_body = resp.read()
        try:
            data = json.loads(raw_body or b"{}")
        except ValueError:
            return self._json(502, {"error": "llama-swap returned a response that was not JSON"})
        if not isinstance(data, dict):
            data = {}
        end = time.monotonic()
        pt, ct = _usage_counts(data)
        extra = _timing(started, started, end, pt, ct)
        extra["done_reason"] = _finish_reason(data)
        # The whole answer is this one object. Duration is the request, not a stream gap.
        if ct is not None and "eval_duration" not in extra:
            extra["eval_duration"] = max(1_000_000, int((end - started) * 1e9))
        obj = _ollama_piece(bare, public, _message_text(data), True, extra)
        calls = _message_tool_calls(data)
        if calls and bare == "/api/chat":
            obj["message"]["tool_calls"] = calls
        body = json.dumps(obj).encode()
        self._drop_card()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _merged_tags(self) -> None:
        data: dict = {"models": []}
        try:
            status, parsed = _json_call(UPSTREAM, "GET", "/api/tags", None, 10)
            if status < 400 and isinstance(parsed, dict):
                data = parsed
        except (OSError, TimeoutError):
            data = {"models": []}
        models = list(data.get("models")) if isinstance(data.get("models"), list) else []
        have = set()
        for row in models:
            if isinstance(row, dict):
                have.add(_norm(str(row.get("name") or row.get("model") or "")))
        for configured in sorted(LLAMA_RAW):
            public = _public_id(configured)
            if public in have:
                continue
            models.append({
                "name": public,
                "model": public,
                "details": {"family": "llama-swap", "families": ["llama-swap"]},
                "capabilities": _llama_capabilities(configured),
            })
        self._json(200, {"models": models})

    def _merged_models(self) -> None:
        rows: list = []
        try:
            status, parsed = _json_call(UPSTREAM, "GET", "/v1/models", None, 10)
            if status < 400 and isinstance(parsed, dict) and isinstance(parsed.get("data"), list):
                rows = list(parsed["data"])
        except (OSError, TimeoutError):
            rows = []
        have = set()
        for row in rows:
            if isinstance(row, dict):
                have.add(_norm(str(row.get("id") or "")))
        for configured in sorted(LLAMA_RAW):
            public = _public_id(configured)
            if public in have:
                continue
            rows.append({"id": public, "object": "model", "owned_by": "llama-swap"})
        self._json(200, {"object": "list", "data": rows})

    def _forward(self, method: str, path: str, body: bytes) -> None:
        if path.startswith("/b/"):
            path = "/" + path[3:].partition("/")[2]
        conn = _conn_for(UPSTREAM, STREAM_TIMEOUT)
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP and k.lower() not in ("authorization", "x-priority", "x-lease")}
        if body:
            headers["Content-Length"] = str(len(body))
        try:
            conn.request(method, path, body=body or None, headers=headers)
            resp = conn.getresponse()
        except (OSError, http.client.HTTPException) as e:
            conn.close()
            return self._json(502, {"error": "upstream ollama unavailable: %s" % e})
        try:
            if getattr(self, "_ndjson", False):
                return self._forward_ndjson(resp)
            self.send_response(resp.status)
            for k, v in resp.getheaders():
                if k.lower() not in HOP:
                    self.send_header(k, v)
            length = resp.getheader("Content-Length")
            if length is not None:
                payload = resp.read()
                self.send_header("Content-Length", length)
                self._drop_card()
                self.end_headers()
                self.wfile.write(payload)
            else:
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()
                while True:
                    chunk = resp.read1(65536)
                    if not chunk:
                        break
                    self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                    self.wfile.flush()
                self._drop_card()
                self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, socket.timeout, ssl.SSLEOFError, ssl.SSLZeroReturnError):
            self.log_error("client closed the stream")
            self.close_connection = True
        finally:
            conn.close()

    def _forward_ndjson(self, resp) -> None:
        """The wait lines already went out. The Ollama body follows on the same stream."""
        try:
            if resp.status >= 400:
                raw = resp.read()
                try:
                    parsed = json.loads(raw or b"{}")
                except ValueError:
                    parsed = {}
                msg = _err_text(parsed) if isinstance(parsed, dict) else ""
                self._fail_model(msg or "upstream ollama answered %s" % resp.status, 502 if resp.status >= 500 else resp.status)
                return
            while True:
                line = resp.readline()
                if not line:
                    break
                if not line.endswith(b"\n"):
                    line += b"\n"
                self._write_chunk(line)
            self._end_ndjson()
        except (BrokenPipeError, ConnectionResetError, socket.timeout, ssl.SSLEOFError, ssl.SSLZeroReturnError):
            self.log_error("client closed the stream")
            self.close_connection = True

    def _studio(self, method: str, path: str) -> None:
        try:
            parts = [part for part in path.split("/") if part]
            if parts[:2] != ["studio", "jobs"]:
                return self._json(404, {"error": "not found"})
            if len(parts) == 2 and method == "POST":
                try:
                    body = json.loads(self._inbound or b"{}")
                except ValueError:
                    return self._json(400, {"error": "invalid json"})
                if not isinstance(body, dict):
                    return self._json(400, {"error": "invalid json"})
                return self._json(200, STUDIO.submit(body))
            if len(parts) == 3 and method == "GET":
                return self._json(200, STUDIO.view(parts[2]))
            if len(parts) == 4 and parts[3] == "cancel" and method == "POST":
                return self._json(200, STUDIO.cancel(parts[2]))
            if len(parts) == 4 and parts[3] == "result" and method == "GET":
                data, content_type, name, digest, size = STUDIO.result(parts[2])
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("X-Studio-Sha256", digest)
                self.send_header("X-Studio-Size", str(size))
                safe = name.replace('"', "")
                self.send_header("Content-Disposition", 'attachment; filename="%s"' % safe)
                self.end_headers()
                self.wfile.write(data)
                return
            if len(parts) == 4 and parts[3] == "result" and method == "DELETE":
                STUDIO.cleanup(parts[2])
                return self._json(200, {"ok": True})
            return self._json(404, {"error": "not found"})
        except StudioError as exc:
            return self._json(exc.status, {"error": exc.message})

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def do_DELETE(self):
        self._handle("DELETE")

    def do_HEAD(self):
        self._handle("HEAD")


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64
    address_family = socket.AF_INET


def _tls_server(listen: str, cert: str, key: str) -> Server:
    """TLS 1.2+ listener. The handshake runs in the request thread, so a slow client can't stall accept()."""
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.load_cert_chain(cert, key)
    host, _, port = listen.rpartition(":")
    srv = Server((host or "0.0.0.0", int(port)), Handler)
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True, do_handshake_on_connect=False)
    return srv


def main() -> int:
    global CALLERS
    if "--self-test" in sys.argv[1:]:
        return _self_test()
    if "--auth-self-test" in sys.argv[1:]:
        return _auth_self_test()
    _load_stream_limits()
    _load_video_limits()
    try:
        CALLERS = parse_token_config(os.environ)
    except TokenConfigError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    host, _, port = LISTEN.rpartition(":")
    srv = Server((host or "0.0.0.0", int(port)), Handler)
    if TLS_LISTEN:
        tls = _tls_server(TLS_LISTEN, TLS_CERT, TLS_KEY)
        threading.Thread(target=tls.serve_forever, daemon=True).start()
    studio_mode = "fake" if COMFY_FAKE else "spool" if COMFY_SPOOL else "off"
    print("crok-gpu-gateway on %s%s -> %s, allow=%s, llama=%s, idle=%ss, stream=%ss, video=%s, studio=%s, callers=%s" % (
        LISTEN, (" + tls " + TLS_LISTEN) if TLS_LISTEN else "", UPSTREAM.geturl(), _allowlist(),
        "on" if _llama_on() else "off", IDLE_SECS, int(STREAM_TIMEOUT), _video_cap_label(), studio_mode,
        ",".join(name for name, _digest in CALLERS)),
        file=sys.stderr, flush=True)
    srv.serve_forever()
    return 0


def _tls_self_test(auth: dict) -> None:
    import shutil
    import subprocess
    import tempfile

    if not shutil.which("openssl"):
        print("tls self-test skipped (no openssl)", file=sys.stderr)
        return
    with tempfile.TemporaryDirectory() as d:
        ca, crt, key = (os.path.join(d, n) for n in ("ca.crt", "tls.crt", "tls.key"))
        run = lambda *a: subprocess.run(a, check=True, capture_output=True)  # noqa: E731
        run("openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "1",
            "-subj", "/CN=test-ca", "-keyout", os.path.join(d, "ca.key"), "-out", ca)
        run("openssl", "req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-subj", "/CN=127.0.0.1",
            "-keyout", key, "-out", os.path.join(d, "tls.csr"))
        with open(os.path.join(d, "ext"), "w") as f:
            f.write("subjectAltName=IP:127.0.0.1\n")
        run("openssl", "x509", "-req", "-in", os.path.join(d, "tls.csr"), "-CA", ca, "-CAkey", os.path.join(d, "ca.key"),
            "-CAcreateserial", "-days", "1", "-extfile", os.path.join(d, "ext"), "-out", crt)
        srv = _tls_server("127.0.0.1:0", crt, key)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        port = srv.server_address[1]
        pinned = ssl.create_default_context(cafile=ca)
        c = http.client.HTTPSConnection("127.0.0.1", port, context=pinned, timeout=5)
        c.request("GET", "/health", headers=auth)
        assert c.getresponse().status == 200, "pinned TLS health"
        c.close()
        try:
            c = http.client.HTTPSConnection("127.0.0.1", port, context=ssl.create_default_context(), timeout=5)
            c.request("GET", "/health")
            raise AssertionError("unpinned client must reject the self-signed cert")
        except ssl.SSLError:
            pass
        srv.shutdown()


def _self_test() -> int:
    """Spin a fake Ollama and the gateway on loopback; check lanes, lease, allowlist."""
    import tempfile
    import urllib.request
    global ALLOWED, IDLE_SECS, BATCH_MAX_WAIT, UPSTREAM, MAX_BODY, VIDEO_MAX_BODY, VISION_MODELS, GPU_LOCK, GPU_WAIT
    global LLAMA_URL, LLAMA_RAW, SLOW_MODELS, LOAD_TIMEOUT, UNLOAD_TIMEOUT, STREAM_KEEPALIVE
    global _release_gpu_lock
    GPU_LOCK = os.path.join(tempfile.mkdtemp(), "gpu.lock")
    GPU_WAIT = 30
    LLAMA_URL, LLAMA_RAW, SLOW_MODELS = "", set(), set()
    VISION_MODELS = set()
    seen = []
    ollama_ps = [{"name": "m:latest"}]
    handoff = []
    chat_entered = threading.Event()
    chat_release = threading.Event()

    class Fake(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/api/ps":
                body = json.dumps({"models": list(ollama_ps)}).encode()
                code = 200
            elif path == "/api/tags":
                body = json.dumps({"models": [{"name": "m:latest", "model": "m:latest", "capabilities": ["completion"]}]}).encode()
                code = 200
            elif path == "/v1/models":
                body = json.dumps({"object": "list", "data": [{"id": "m:latest", "object": "model"}]}).encode()
                code = 200
            else:
                body, code = b"{}", 404
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            n = int(self.headers.get("Content-Length") or 0)
            p = json.loads(self.rfile.read(n) or b"{}")
            if p.get("keep_alive") == 0:
                ollama_ps.clear()
                handoff.append(("ollama-unload", p.get("model")))
                body = json.dumps({"done": True}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            seen.append(p)
            if p.get("hold"):
                chat_entered.set()
                if not chat_release.wait(5):
                    raise RuntimeError("chat hold was not released")
            body = json.dumps({"message": {"content": "ok"}, "done": True}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    fake = Server(("127.0.0.1", 0), Fake)
    threading.Thread(target=fake.serve_forever, daemon=True).start()
    global LOCAL_NETS
    _install_callers([("default", "t0k")])
    ALLOWED, IDLE_SECS, BATCH_MAX_WAIT = {"m:latest"}, 0.5, 1.5
    UPSTREAM = urllib.parse.urlparse("http://127.0.0.1:%d" % fake.server_address[1])
    gw = Server(("127.0.0.1", 0), Handler)
    threading.Thread(target=gw.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d" % gw.server_address[1]

    def call(path, payload=None, headers=None, method=None):
        data = json.dumps(payload).encode() if payload is not None else None
        req = urllib.request.Request(base + path, data=data, headers={"Content-Type": "application/json", **(headers or {})}, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    assert call("/api/chat", {"model": "big"})[0] == 403, "allowlist"
    st, allow = call("/allowlist")
    assert st == 200 and allow.get("models") == ["m:latest"], allow
    st, _ = call("/api/chat", {"model": "m", "keep_alive": 0, "options": {"num_ctx": 4096}})
    assert st == 200 and "keep_alive" not in seen[-1] and "num_ctx" not in seen[-1]["options"], seen[-1]
    assert call("/lease")[0] == 401
    auth = {"Authorization": "Bearer t0k"}
    assert call("/lease", {}, auth)[0] == 429, "lease refused inside idle window"
    t = threading.Thread(target=call, args=("/api/chat", {"model": "m", "hold": True}))
    t.start()
    assert chat_entered.wait(5), "chat did not reach the model"
    assert call("/lease", {}, auth)[0] == 429, "lease refused while chat runs"
    saved_batch_wait = BATCH_MAX_WAIT
    BATCH_MAX_WAIT = 0
    try:
        st, _ = call("/b/t0k/api/chat", {"model": "m"})
    finally:
        BATCH_MAX_WAIT = saved_batch_wait
    assert st == 429, "unleased batch gives up while chat runs"
    chat_release.set()
    t.join(5)
    assert not t.is_alive(), "held chat did not finish"
    with S.cv:
        assert S.cv.wait_for(lambda: S.interactive == 0, timeout=5), S.interactive
        S.last_interactive = time.time() - IDLE_SECS - 1
    st, lease = call("/lease", {}, auth)
    assert st == 200 and lease.get("lease"), lease
    st, _ = call("/api/chat", {"model": "m"}, {**auth, "X-Priority": "batch", "X-Lease": lease["lease"]})
    assert st == 200 and seen[-1]["options"]["repeat_penalty"] == 1.15
    assert call("/lease/" + lease["lease"], None, auth, method="DELETE")[0] == 200
    assert call("/b/wrong/api/chat", {"model": "m"})[0] == 401, "bad path token"
    st, h = call("/health")
    assert st == 200 and h["lease_active"] is False, h
    LOCAL_NETS = ()  # pretend every caller is remote: everything needs the token
    assert call("/health")[0] == 401, "remote health needs token"
    assert call("/allowlist")[0] == 401, "remote allowlist needs token"
    assert call("/allowlist", None, auth)[1].get("models") == ["m:latest"]
    assert call("/api/version")[0] == 401, "remote read needs token"
    assert call("/api/chat", {"model": "m"})[0] == 401, "remote chat needs token"
    assert call("/health", None, auth)[0] == 200
    before = S.stats["batch"]
    st, _ = call("/api/chat", {"model": "m"}, {**auth, "X-Priority": "batch"})
    assert st == 200 and S.stats["batch"] == before + 1, "token + X-Priority rides batch lane"
    LOCAL_NETS = ("127.", "::1", "::ffff:127.")
    # The lane count drops after the response is written. Wait, or the next lease sees a busy GPU.
    with S.cv:
        assert S.cv.wait_for(lambda: S.interactive == 0 and S.batch_running == 0, timeout=5), (
            S.interactive,
            S.batch_running,
        )
        S.last_interactive = time.time() - IDLE_SECS - 1

    class Pipe:
        """One keep-alive connection. Responses are split on Content-Length."""

        def __init__(self):
            self.sock = socket.create_connection(("127.0.0.1", gw.server_address[1]), timeout=5)
            self.buf = b""

        def send(self, data: bytes) -> None:
            self.sock.sendall(data)

        def response(self):
            while b"\r\n\r\n" not in self.buf:
                chunk = self.sock.recv(65536)
                if not chunk:
                    break
                self.buf += chunk
            assert b"\r\n\r\n" in self.buf, self.buf[:300]
            head, self.buf = self.buf.split(b"\r\n\r\n", 1)
            status = int(head.split(b"\r\n", 1)[0].split(b" ", 2)[1])
            headers = {}
            for line in head.split(b"\r\n")[1:]:
                k, _, v = line.partition(b":")
                headers[k.strip().lower()] = v.strip()
            n = int(headers.get(b"content-length", b"0"))
            while len(self.buf) < n:
                chunk = self.sock.recv(65536)
                if not chunk:
                    break
                self.buf += chunk
            body, self.buf = self.buf[:n], self.buf[n:]
            return status, json.loads(body or b"{}"), headers

        def close(self) -> None:
            self.sock.close()

    poison = b'{"model":"m","poison":"smuggle"}'
    smuggle = (
        b"POST /api/chat HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n"
        b"Content-Length: %d\r\n\r\n%s" % (len(poison), poison)
    )
    pipe = Pipe()
    pipe.send(
        b"POST /lease HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer t0k\r\n"
        b"Content-Length: 2\r\nConnection: keep-alive\r\n\r\n{}"
        b"GET /health HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer t0k\r\nConnection: close\r\n\r\n"
    )
    st, leased, _ = pipe.response()
    st2, health, _ = pipe.response()
    pipe.close()
    assert st == 200 and leased.get("lease"), leased
    assert st2 == 200 and health.get("ok") is True, health

    before = list(seen)
    pipe = Pipe()
    pipe.send(
        b"DELETE /lease/%s HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer t0k\r\n" % leased["lease"].encode()
        + b"Content-Length: %d\r\nConnection: keep-alive\r\n\r\n" % len(smuggle)
        + smuggle
        + b"GET /health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"
    )
    st, released, _ = pipe.response()
    st2, health, _ = pipe.response()
    pipe.close()
    assert st == 200 and released.get("released") is True, released
    assert st2 == 200 and health.get("ok") is True and health.get("lease_active") is False, health
    assert seen == before, "a request line inside a body must not run"

    pipe = Pipe()
    pipe.send(
        b"POST /lease HTTP/1.1\r\nHost: x\r\nContent-Length: %d\r\nConnection: keep-alive\r\n\r\n" % len(smuggle)
        + smuggle
        + b"GET /health HTTP/1.1\r\nHost: x\r\n\r\n"
    )
    st, denied, _ = pipe.response()
    assert st == 401, denied
    assert pipe.buf == b"", pipe.buf
    pipe.sock.settimeout(1)
    assert pipe.sock.recv(1024) == b"", "an error must close the connection"
    pipe.close()
    assert seen == before, "a body on a refused lease must not run"

    pipe = Pipe()
    pipe.send(
        b"POST /lease HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer t0k\r\n"
        b"Transfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n"
        b"5\r\nhello\r\n0\r\n\r\n"
        b"GET /health HTTP/1.1\r\nHost: x\r\n\r\n"
    )
    st, chunked, hdrs = pipe.response()
    assert st == 400 and "chunked" in chunked.get("error", ""), chunked
    assert hdrs.get(b"connection") == b"close"
    assert pipe.buf == b""
    pipe.sock.settimeout(1)
    assert pipe.sock.recv(1024) == b""
    pipe.close()

    pipe = Pipe()
    pipe.send(
        b"POST /lease HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer t0k\r\n"
        b"Content-Length: 10\r\nConnection: keep-alive\r\n\r\n{}"
    )
    pipe.sock.shutdown(socket.SHUT_WR)
    st, partial, _ = pipe.response()
    assert st == 400 and partial.get("error") == "incomplete body", partial
    pipe.close()

    saved_cap = MAX_BODY
    MAX_BODY = 8
    try:
        pipe = Pipe()
        pipe.send(
            b"POST /lease HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer t0k\r\n"
            b"Content-Length: %d\r\nConnection: keep-alive\r\n\r\n" % len(smuggle)
            + smuggle
            + b"GET /health HTTP/1.1\r\nHost: x\r\n\r\n"
        )
        st, huge, _ = pipe.response()
        assert st == 413, huge
        assert pipe.buf == b""
        pipe.sock.settimeout(1)
        assert pipe.sock.recv(1024) == b""
        pipe.close()
        assert seen == before, "an oversized body must not be parsed as a request"
    finally:
        MAX_BODY = saved_cap

    open(GPU_LOCK, "a").close()
    os.chmod(GPU_LOCK, 0o660)
    for suffix in (".chat", ".eta"):
        open(GPU_LOCK + suffix, "a").close()
        os.chmod(GPU_LOCK + suffix, 0o660)
    with open(GPU_LOCK + ".eta", "w") as eta:
        json.dump({"until": time.time() + 17, "seconds": 17}, eta)
    held = os.open(GPU_LOCK, os.O_RDWR)
    fcntl.flock(held, fcntl.LOCK_EX)
    saved_wait = GPU_WAIT
    GPU_WAIT = 0
    try:
        st, busy = call("/api/chat", {"model": "m"})
        assert st == 429 and busy.get("error", "").startswith("GPU busy with image"), busy
        assert "making an image" not in busy.get("error", ""), busy
        assert "about " in busy.get("error", "") and busy.get("error", "").endswith(" s left"), busy
        assert busy.get("holder") == "image", busy
        assert busy.get("waiting") is True, busy
        assert 1 <= int(busy.get("retry_after") or 0) <= 17, busy
        assert busy.get("elapsed") in (None,), busy
        st, peek = call("/gpu")
        assert st == 200 and peek.get("busy") is True, peek
        assert peek.get("message", "").startswith("GPU busy with image"), peek
        assert "making an image" not in peek.get("message", ""), peek
        lease_box = {}
        lease_done = threading.Event()

        def ask_lease():
            lease_box["pair"] = call("/lease", {}, {"Authorization": "Bearer t0k"})
            lease_done.set()

        asker = threading.Thread(target=ask_lease)
        asker.start()
        assert lease_done.wait(5), "lease waited on a lock it should have refused"
        asker.join(5)
        st, leased = lease_box["pair"]
        assert st == 429 and leased.get("holder") == "image", leased
        assert leased.get("error", "").startswith("GPU busy with image"), leased
        assert leased.get("waiting") is True, leased
        for _ in range(8):
            st, row = call("/lease", {}, {"Authorization": "Bearer t0k"})
            assert st == 429 and row.get("holder") == "image" and row.get("error", "").startswith("GPU busy with image"), row

        open(GPU_LOCK + ".eta", "w").close()
        st, empty = call("/api/chat", {"model": "m"})
        assert st == 429 and empty.get("error") == "GPU busy", empty
        assert "image" not in empty.get("error", ""), empty
        assert "30" not in empty.get("error", ""), empty
        st, peek = call("/gpu")
        assert peek.get("message") == "GPU busy", peek

        _publish_holder("chat", "gpt-oss-120b-mxfp4:latest", "loading", started=time.time() - 125)
        st, peek = call("/gpu")
        assert peek.get("holder") == "chat", peek
        assert peek.get("message", "").startswith("Loading gpt-oss-120b-mxfp4:latest... (2:"), peek
        assert "making an image" not in peek.get("message", ""), peek
        assert peek.get("eta") in (None,), peek

        _publish_holder("vision", "qwen3-vl:30b", "running", started=time.time() - 40)
        st, peek = call("/gpu")
        assert peek.get("message", "").startswith("GPU busy with vision, 0:"), peek
        assert "about " not in peek.get("message", ""), peek

        _publish_holder("image", "", "running", started=time.time() - 4, eta=13)
        st, peek = call("/gpu")
        assert peek.get("message", "").startswith("GPU busy with image, 0:"), peek
        assert "elapsed" in peek.get("message", "") and "about " in peek.get("message", "") and peek.get("message", "").endswith(" s left"), peek
    finally:
        GPU_WAIT = saved_wait
        fcntl.flock(held, fcntl.LOCK_UN)
        os.close(held)
    st, free = call("/gpu")
    assert st == 200 and free.get("busy") is False, free
    with S.cv:
        S.last_interactive = 0
        S.interactive = 0
        S.batch_running = 0
        S.loading = None
        S.lease = None
    st, granted = call("/lease", {}, {"Authorization": "Bearer t0k"})
    assert st == 200 and granted.get("lease"), granted
    assert call("/lease/" + granted["lease"], None, {"Authorization": "Bearer t0k"}, method="DELETE")[0] == 200
    st, _ = call("/api/chat", {"model": "m"})
    assert st == 200, "chat runs after the image lock is released"

    # llama-swap shares the card. A fake stands in for /v1 and /unload.
    llama_state = {"ready": set(), "unloads": 0, "fail_unload": False, "fail_load": False, "chats": [], "hold_warm": None, "warm_entered": threading.Event()}

    class Llama(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def _send(self, code, payload):
            raw = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path == "/unload":
                if llama_state["fail_unload"]:
                    return self._send(500, {"error": "busy"})
                llama_state["unloads"] += 1
                llama_state["ready"].clear()
                return self._send(200, {"unloaded": True})
            if path == "/running":
                running = [{"model": name, "state": "ready"} for name in sorted(llama_state["ready"])]
                return self._send(200, {"running": running})
            if path == "/v1/models":
                data = [{"id": "qwen3-coder-30b-q4", "object": "model"}, {"id": "qwen3-coder-480b-udq2", "object": "model"}]
                return self._send(200, {"object": "list", "data": data})
            return self._send(404, {"error": "missing"})

        def do_POST(self):
            n = int(self.headers.get("Content-Length") or 0)
            p = json.loads(self.rfile.read(n) or b"{}")
            if self.path.split("?", 1)[0] != "/v1/chat/completions":
                return self._send(404, {"error": "missing"})
            if p.get("max_tokens") == 1 and llama_state.get("fail_load"):
                return self._send(500, {"error": "timed out"})
            blob = json.dumps(p)
            if "OVERFLOW" in blob:
                return self._send(400, {"error": {"message": "request exceeds the available context size (n_ctx)"}})
            if p.get("max_tokens") == 7:
                return self._send(500, {"error": "backend exploded"})
            llama_state["chats"].append(p)
            if p.get("max_tokens") == 1 and llama_state.get("hold_warm") is not None:
                llama_state["warm_entered"].set()
                if not llama_state["hold_warm"].wait(5):
                    return self._send(500, {"error": "warm was not released"})
            llama_state["ready"].add(p.get("model"))
            if "TOOLCALL" in blob and p.get("tools"):
                if p.get("stream"):
                    first = {"index": 0, "id": "call_a", "type": "function", "function": {"name": "generate_image", "arguments": "{\"prompt\": \"a gi"}}
                    rest = {"index": 0, "function": {"arguments": "rl with a flower\"}"}}
                    parts = [
                        "data: %s\n\n" % json.dumps({"choices": [{"delta": {"tool_calls": [first]}, "finish_reason": None}]}),
                        "data: %s\n\n" % json.dumps({"choices": [{"delta": {"tool_calls": [rest]}, "finish_reason": "tool_calls"}], "usage": {"prompt_tokens": 9, "completion_tokens": 5}}),
                        "data: [DONE]\n\n",
                    ]
                    raw = "".join(parts).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                    return
                call = {"id": "call_b", "type": "function", "function": {"name": "generate_image", "arguments": "{\"prompt\": \"a girl with a flower\", \"model\": \"z-image\"}"}}
                return self._send(200, {"choices": [{"message": {"role": "assistant", "content": "", "tool_calls": [call]}, "finish_reason": "tool_calls"}], "usage": {"prompt_tokens": 9, "completion_tokens": 5}})
            if p.get("stream") and "HOLDSTREAM" in blob:
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()
                try:
                    self.wfile.flush()
                    time.sleep(float(llama_state.get("hold_stream_secs") or 0.5))
                    held = "".join([
                        "data: %s\n\n" % json.dumps({"choices": [{"delta": {"content": "Hi"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 1, "completion_tokens": 1}}),
                        "data: [DONE]\n\n",
                    ]).encode()
                    self.wfile.write(b"%x\r\n%s\r\n" % (len(held), held))
                    self.wfile.write(b"0\r\n\r\n")
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    pass
                return
            if p.get("stream"):
                parts = [
                    "data: %s\n\n" % json.dumps({"choices": [{"delta": {"content": "Hi"}, "finish_reason": None}]}),
                    "data: %s\n\n" % json.dumps({"choices": [{"delta": {"content": " there"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 4, "completion_tokens": 2}}),
                    "data: [DONE]\n\n",
                ]
                raw = "".join(parts).encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                try:
                    self.wfile.write(raw)
                except (BrokenPipeError, ConnectionResetError):
                    pass
                return
            try:
                self._send(200, {"choices": [{"message": {"role": "assistant", "content": "plain"}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 2, "completion_tokens": 1}})
            except (BrokenPipeError, ConnectionResetError):
                pass

    llama = Server(("127.0.0.1", 0), Llama)
    threading.Thread(target=llama.serve_forever, daemon=True).start()
    LLAMA_URL = "http://127.0.0.1:%d" % llama.server_address[1]
    LLAMA_RAW = {"qwen3-coder-30b-q4", "qwen3-coder-480b-udq2"}
    S.resident = None
    S.loading = None
    S.loading_error = None
    ollama_ps[:] = [{"name": "m:latest"}]
    handoff.clear()

    st, allow = call("/allowlist")
    assert st == 200 and allow.get("models") == ["m:latest", "qwen3-coder-30b-q4:latest", "qwen3-coder-480b-udq2:latest"], allow
    st, denied = call("/api/chat", {"model": "nope"})
    assert st == 403 and "qwen3-coder-480b-udq2:latest" in denied.get("allowed", []), denied
    st, tags = call("/api/tags")
    assert st == 200, tags
    listed = {row.get("name"): row for row in tags.get("models", []) if isinstance(row, dict)}
    assert "m:latest" in listed and "qwen3-coder-30b-q4:latest" in listed, listed
    assert "completion" in (listed["qwen3-coder-30b-q4:latest"].get("capabilities") or []), listed
    st, v1 = call("/v1/models")
    assert st == 200 and any(row.get("id") == "qwen3-coder-480b-udq2:latest" for row in v1.get("data", [])), v1

    before_seen = len(seen)
    st, plain = call("/api/chat", {
        "model": "qwen3-coder-30b-q4",
        "stream": False,
        "messages": [{"role": "user", "content": "panel"}],
        "keep_alive": "10m",
        "options": {"num_predict": 12, "num_ctx": 4096, "temperature": 0.2},
    })
    assert st == 200 and plain.get("message", {}).get("content") == "plain", plain
    assert plain.get("done") is True and plain.get("eval_count") == 1, plain
    assert "UTC" not in json.dumps(plain)
    sent = llama_state["chats"][-1]
    assert sent["model"] == "qwen3-coder-30b-q4" and sent.get("max_tokens") == 12 and sent.get("temperature") == 0.2, sent
    assert "keep_alive" not in sent and "num_ctx" not in json.dumps(sent), sent
    assert handoff and handoff[0][0] == "ollama-unload", handoff
    assert len(seen) == before_seen, "ollama must be unloaded, not asked to run the llama-swap model"

    def read_lines(path, payload):
        data = json.dumps(payload).encode()
        req = urllib.request.Request(base + path, data=data, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=10) as r:
            text = r.read().decode()
        return [json.loads(line) for line in text.splitlines() if line.strip()]

    streamed = read_lines("/api/chat", {"model": "qwen3-coder-30b-q4:latest", "messages": [{"role": "user", "content": "wire"}]})
    text = "".join((row["message"].get("content") or "") for row in streamed if isinstance(row.get("message"), dict))
    assert text == "Hi there", streamed
    done = streamed[-1]
    assert done.get("done") is True and done.get("eval_count") == 2 and done.get("prompt_eval_count") == 4, done
    assert llama_state["chats"][-1]["model"] == "qwen3-coder-30b-q4", llama_state["chats"][-1]
    assert llama_state["chats"][-1].get("stream") is True

    # A quiet upstream must not emit {"status":"keep-alive"}. Chat and generate
    # keep-alives are empty Ollama chunks. The OpenAI stream uses an SSE comment.
    chat_ping = json.loads(_ollama_keepalive("/api/chat", "glm-4.5-air-q4:latest"))
    assert chat_ping["message"] == {"role": "assistant", "content": ""} and chat_ping["done"] is False and chat_ping["model"], chat_ping
    gen_ping = json.loads(_ollama_keepalive("/api/generate", "glm-4.5-air-q4:latest"))
    assert gen_ping["response"] == "" and gen_ping["done"] is False and "message" not in gen_ping, gen_ping
    saved_ka = STREAM_KEEPALIVE
    STREAM_KEEPALIVE = 0.15
    llama_state["hold_stream_secs"] = 0.5
    # Unlock still holds the card for a moment. A release that happens after the
    # terminator lets the next stream observe "waiting for GPU" and fail below.
    previous_release = _release_gpu_lock

    def release_after_gap(fd):
        if fd not in (None, "busy"):
            time.sleep(0.25)
        previous_release(fd)

    _release_gpu_lock = release_after_gap
    try:
        def read_body(path, payload):
            data = json.dumps(payload).encode()
            req = urllib.request.Request(base + path, data=data, headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.read()

        openai = read_body("/v1/chat/completions", {
            "model": "qwen3-coder-30b-q4",
            "stream": True,
            "messages": [{"role": "user", "content": "HOLDSTREAM"}],
        })
        assert b": ping" in openai and b"Hi" in openai and b'"status"' not in openai, openai

        chat = read_lines("/api/chat", {
            "model": "qwen3-coder-30b-q4",
            "stream": True,
            "messages": [{"role": "user", "content": "HOLDSTREAM"}],
        })
        blanks = [row for row in chat if row.get("done") is False and isinstance(row.get("message"), dict) and row["message"].get("content") == ""]
        assert blanks, chat
        for row in blanks:
            row["message"].get("tool_calls")
            assert row["done"] is False and row.get("model")
        assert all("status" not in row for row in chat), chat
        assert "".join((row["message"].get("content") or "") for row in chat if isinstance(row.get("message"), dict)) == "Hi", chat

        gen = read_lines("/api/generate", {
            "model": "qwen3-coder-30b-q4",
            "stream": True,
            "prompt": "HOLDSTREAM",
        })
        pauses = [row for row in gen if row.get("done") is False and row.get("response") == ""]
        assert pauses, gen
        for row in pauses:
            assert "response" in row and row["done"] is False
        assert "".join(row.get("response") or "" for row in gen) == "Hi", gen
        assert all("status" not in row for row in gen), gen
    finally:
        STREAM_KEEPALIVE = saved_ka
        _release_gpu_lock = previous_release

    unloads_before = llama_state["unloads"]
    seen_before = len(seen)
    st, _ = call("/api/chat", {"model": "m", "stream": False})
    assert st == 200, "ollama chat after llama-swap"
    assert llama_state["unloads"] == unloads_before + 1, "switching back unloads llama-swap"
    assert len(seen) == seen_before + 1

    llama_state["fail_unload"] = True
    S.resident = "llamaswap"
    st, blocked = call("/api/chat", {"model": "m"})
    assert st == 502 and "Could not unload llama-swap" in blocked.get("error", ""), blocked
    llama_state["fail_unload"] = False
    S.resident = "ollama"

    llama_state["ready"].clear()
    hold_warm = threading.Event()
    llama_state["hold_warm"] = hold_warm
    llama_state["warm_entered"] = threading.Event()
    llama_state["fail_load"] = False
    S.loading = None
    S.loading_error = None
    seen_before = len(seen)
    chats_before = len(llama_state["chats"])
    box = {}
    crashed = []
    finished = threading.Event()

    def owner():
        try:
            box["lines"] = read_lines("/api/chat", {"model": "qwen3-coder-480b-udq2", "messages": [{"role": "user", "content": "write a loop"}]})
        except Exception as exc:
            crashed.append(exc)
        finally:
            finished.set()

    threading.Thread(target=owner, daemon=True).start()
    assert llama_state["warm_entered"].wait(5), (crashed, box, S.loading)
    assert S.loading == "qwen3-coder-480b-udq2", (S.loading, crashed, box)
    st, other = call("/api/chat", {"model": "m"})
    assert st == 503 and other.get("error") == "A model is loading on the GPU. Try again shortly.", other
    assert len(seen) == seen_before, "ollama does not run while llama-swap is loading"
    st, again = call("/api/chat", {"model": "qwen3-coder-480b-udq2:latest"})
    assert st == 503 and str(again.get("error", "")).startswith("Loading qwen3-coder-480b-udq2:latest..."), again
    st, lease = call("/lease", {}, {"Authorization": "Bearer t0k"})
    assert st == 429 and str(lease.get("error", "")).startswith("Loading qwen3-coder-480b-udq2:latest..."), lease
    assert lease.get("holder") == "chat", lease
    hold_warm.set()
    assert finished.wait(5), (crashed, box)
    assert not crashed, crashed
    loaded = box["lines"]
    assert any(row.get("status") == "loading model" and str(row.get("message", "")).startswith("Loading qwen3-coder-480b-udq2:latest...") for row in loaded), loaded
    assert "".join((row["message"].get("content") or "") for row in loaded if isinstance(row.get("message"), dict)) == "Hi there", loaded
    assert "qwen3-coder-480b-udq2" in llama_state["ready"] and not S.loading, (llama_state["ready"], S.loading)
    added = llama_state["chats"][chats_before:]
    assert sum(1 for row in added if row.get("max_tokens") == 1) == 1, added
    assert sum(1 for row in added if row.get("max_tokens") != 1) == 1, added

    assert STREAM_TIMEOUT >= 1800, STREAM_TIMEOUT
    assert CODER_LOCK_WAIT >= 1800, CODER_LOCK_WAIT
    assert _is_context_limit("request exceeds the available context size (n_ctx)")
    assert "context window" in _context_limit_message("n_ctx")
    st, limited = call("/v1/chat/completions", {
        "model": "qwen3-coder-30b-q4",
        "messages": [{"role": "user", "content": "OVERFLOW"}],
    })
    assert st == 400 and "context window" in limited.get("error", "") and "n_ctx" in limited.get("error", ""), limited
    st, exploded = call("/v1/chat/completions", {
        "model": "qwen3-coder-30b-q4",
        "messages": [{"role": "user", "content": "ping"}],
        "max_tokens": 7,
    })
    assert st == 502 and "exploded" in exploded.get("error", ""), exploded
    st, shown = call("/api/show", {"name": "qwen3-coder-30b-q4"})
    assert st == 200 and shown.get("model_info", {}).get("llama.context_length") == LLAMA_CONTEXT_DEFAULT, shown
    assert shown.get("model") == "qwen3-coder-30b-q4:latest", shown

    llama_state["ready"].discard("qwen3-coder-480b-udq2")
    llama_state["hold_warm"] = None
    llama_state["fail_load"] = True
    S.resident = "ollama"
    S.loading = None
    S.loading_error = None
    gave_up = read_lines("/api/chat", {"model": "qwen3-coder-480b-udq2"})
    assert any(row.get("error") == "The model did not finish loading." for row in gave_up), gave_up
    assert not S.loading

    # Video parts. A vision model is forwarded. A text model is refused in words.
    # The size cap is the video cap only when the body actually carries video.
    LLAMA_RAW.add("qwen4-vision")
    LLAMA_RAW.add("shop-cam")
    VISION_MODELS.add("shop-cam")
    llama_state["ready"].update(("qwen4-vision", "shop-cam"))
    assert _model_sees_video("qwen4-vision")
    assert _model_sees_video("shop-cam")
    assert not _model_sees_video("qwen3-coder-30b-q4")
    built = _ollama_messages({"messages": [{"role": "user", "content": "see", "images": ["abc"]}]})
    assert built[0]["content"][0] == {"type": "text", "text": "see"}, built
    assert built[0]["content"][1]["image_url"]["url"] == "data:image/jpeg;base64,abc", built
    dropped = _ollama_messages({"messages": [{"role": "user", "content": [{"type": "text", "text": "hidden"}]}]})
    assert dropped[0]["content"] == "", dropped
    st, tags = call("/api/tags")
    assert st == 200, tags
    by_name = {row.get("name"): row for row in tags.get("models", []) if isinstance(row, dict)}
    assert "vision" in (by_name["qwen4-vision:latest"].get("capabilities") or []), by_name.get("qwen4-vision:latest")
    assert "video" in (by_name["qwen4-vision:latest"].get("capabilities") or [])
    assert "video" in (by_name["shop-cam:latest"].get("capabilities") or []), by_name.get("shop-cam:latest")
    assert "vision" not in (by_name["qwen3-coder-30b-q4:latest"].get("capabilities") or [])
    clip = "data:video/mp4;base64,AAAA"
    st, forwarded = call("/api/chat", {
        "model": "qwen4-vision",
        "stream": False,
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": "What moved?"},
            {"type": "video_url", "video_url": {"url": clip}},
        ]}],
    })
    assert st == 200, forwarded
    sent = llama_state["chats"][-1]
    parts = sent["messages"][-1]["content"]
    assert isinstance(parts, list), sent
    assert {"type": "text", "text": "What moved?"} in parts, parts
    assert {"type": "video_url", "video_url": {"url": clip}} in parts, parts
    webm = {"type": "input_video", "input_video": {"data": "AAAA", "format": "webm"}}
    st, also = call("/api/chat", {
        "model": "shop-cam",
        "stream": False,
        "messages": [{"role": "user", "content": [webm]}],
    })
    assert st == 200, also
    assert webm in llama_state["chats"][-1]["messages"][-1]["content"], llama_state["chats"][-1]
    before_chats = len(llama_state["chats"])
    before_seen = len(seen)
    st, refused = call("/api/chat", {
        "model": "qwen3-coder-30b-q4",
        "stream": False,
        "messages": [{"role": "user", "content": [
            {"type": "text", "text": "watch"},
            {"type": "video_url", "video_url": {"url": clip}},
        ]}],
    })
    assert st == 400 and refused.get("error") == VIDEO_MODEL_MSG, refused
    assert len(llama_state["chats"]) == before_chats, "a text model must not receive the video"
    assert len(seen) == before_seen
    st, bad_mime = call("/api/chat", {
        "model": "qwen4-vision",
        "stream": False,
        "messages": [{"role": "user", "content": [
            {"type": "video_url", "video_url": {"url": "data:video/avi;base64,AAAA"}},
        ]}],
    })
    assert st == 415 and bad_mime.get("error") == VIDEO_MIME_MSG, bad_mime
    st, bad_ext = call("/api/chat", {
        "model": "qwen4-vision",
        "stream": False,
        "messages": [{"role": "user", "content": [
            {"type": "video_url", "video_url": {"url": "https://files.example/clip.avi"}},
        ]}],
    })
    assert st == 415 and "MP4" in bad_ext.get("error", ""), bad_ext
    assert len(llama_state["chats"]) == before_chats
    saved_body, saved_video = MAX_BODY, VIDEO_MAX_BODY
    try:
        MAX_BODY = 120
        VIDEO_MAX_BODY = 4000
        fat = {"model": "m", "stream": False, "messages": [{"role": "user", "content": "y" * 200}]}
        assert len(json.dumps(fat)) > MAX_BODY
        st, huge = call("/api/chat", fat)
        assert st == 413 and huge.get("error") == "request body is too large", huge
        assert len(seen) == before_seen, "an oversized text body must not reach Ollama"
        clip_body = {
            "model": "qwen4-vision",
            "stream": False,
            "messages": [{"role": "user", "content": [
                {"type": "text", "text": "x" * 40},
                {"type": "video_url", "video_url": {"url": "data:video/mp4;base64," + ("A" * 80)}},
            ]}],
        }
        raw_len = len(json.dumps(clip_body))
        assert MAX_BODY < raw_len < VIDEO_MAX_BODY, raw_len
        st, sized = call("/api/chat", clip_body)
        assert st == 200, sized
        assert llama_state["chats"][-1]["messages"][-1]["content"][-1]["type"] == "video_url"
        VIDEO_MAX_BODY = 80
        MAX_BODY = 4000
        over = {
            "model": "qwen4-vision",
            "stream": False,
            "messages": [{"role": "user", "content": [
                {"type": "video_url", "video_url": {"url": "data:video/mp4;base64," + ("B" * 120)}},
            ]}],
        }
        assert VIDEO_MAX_BODY < len(json.dumps(over)) < MAX_BODY
        st, over_video = call("/api/chat", over)
        assert st == 413 and over_video.get("error") == VIDEO_SIZE_MSG, over_video
    finally:
        MAX_BODY = saved_body
        VIDEO_MAX_BODY = saved_video

    # Studio: a render is not preempted, a chat waits it out, and the next render yields.
    globals()["COMFY_FAKE"] = True
    globals()["COMFY_SPOOL"] = ""
    globals()["COMFY_CMD"] = ""
    assert _render_wait_message("video", 80, 90) == "Waiting for the GPU (video render running), 1:20 elapsed, about 90 s left"
    saved_fake = COMFY_FAKE
    globals()["COMFY_FAKE"] = False
    try:
        st, missing = call("/studio/jobs", {"kind": "image", "model": "z-image", "prompt": "pump", "width": 1024, "height": 1024}, auth)
    finally:
        globals()["COMFY_FAKE"] = saved_fake
    assert st == 503 and "GATEWAY_COMFY_SPOOL" in missing.get("error", ""), missing
    assert call("/studio/jobs", {"kind": "image", "model": "z-image", "prompt": "pump", "width": 1024, "height": 1024})[0] == 401
    globals()["COMFY_FAKE"] = True
    STUDIO.gate_entered = threading.Event()
    STUDIO.gate_release = threading.Event()
    STUDIO.gate_used = False
    STUDIO.trace.clear()
    orig_post = Fake.do_POST

    def wrapped_post(self):
        before = len(seen)
        orig_post(self)
        if len(seen) > before and isinstance(seen[-1], dict) and seen[-1].get("marker") == "chat-wait":
            STUDIO.trace.append("chat")

    Fake.do_POST = wrapped_post
    st, first = call("/studio/jobs", {"kind": "image", "model": "z-image", "prompt": "a pump", "width": 1024, "height": 1024, "upscale": True}, auth)
    assert st == 200 and first.get("status") in ("queued", "waiting", "rendering"), first
    assert STUDIO.gate_entered.wait(5), "studio job did not start"
    assert any(line == "start:" + first["id"] for line in STUDIO.trace)
    st, second = call("/studio/jobs", {"kind": "video", "model": "wan-14b", "prompt": "a reel", "width": 832, "height": 480, "seconds": 3}, auth)
    assert st == 200 and second.get("status") == "queued", second
    chat_box = {}

    def wait_chat():
        data = json.dumps({"model": "m", "stream": True, "marker": "chat-wait", "messages": [{"role": "user", "content": "hi"}]}).encode()
        req = urllib.request.Request(base + "/api/chat", data=data, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                chat_box["pair"] = (res.status, res.read())
        except urllib.error.HTTPError as exc:
            chat_box["pair"] = (exc.code, exc.read())

    waiter = threading.Thread(target=wait_chat)
    waiter.start()
    for _ in range(40):
        if STUDIO.chat_count() >= 1:
            break
        time.sleep(0.05)
    assert STUDIO.chat_count() >= 1, "chat did not queue behind the render"
    assert "chat" not in STUDIO.trace, "chat reached the model during the render"
    assert not any(line.startswith("start:" + second["id"]) for line in STUDIO.trace)
    STUDIO.gate_release.set()
    waiter.join(10)
    assert not waiter.is_alive(), "chat did not finish after the render"
    status, body = chat_box["pair"]
    assert status == 200, body[:300]
    assert b"Waiting for the GPU (image render running)" in body, body[:400]
    assert b"ok" in body
    for _ in range(50):
        if any(line.startswith("start:" + second["id"]) for line in STUDIO.trace):
            break
        time.sleep(0.05)
    assert STUDIO.trace.index("chat") < next(i for i, line in enumerate(STUDIO.trace) if line.startswith("start:" + second["id"]))
    st, canceled = call("/studio/jobs/%s/cancel" % second["id"], {}, auth)
    assert st == 200 and canceled.get("status") in ("canceled", "rendering", "waiting", "done"), canceled
    STUDIO.gate_used = False
    STUDIO.gate_entered = threading.Event()
    STUDIO.gate_release = threading.Event()
    st, held = call("/studio/jobs", {"kind": "image", "model": "ming", "prompt": "a plate", "width": 1024, "height": 1024}, auth)
    assert st == 200, held
    assert STUDIO.gate_entered.wait(5)
    st, stopped = call("/studio/jobs/%s/cancel" % held["id"], {}, auth)
    assert st == 200, stopped
    STUDIO.gate_release.set()
    for _ in range(50):
        st, view = call("/studio/jobs/" + held["id"], None, auth)
        if view.get("status") in ("canceled", "done", "failed"):
            break
        time.sleep(0.05)
    assert view.get("status") == "canceled", view
    STUDIO.gate_release = None
    STUDIO.gate_entered = None
    STUDIO.gate_used = True
    st, quick = call("/studio/jobs", {"kind": "image", "model": "z-image", "prompt": "a bolt", "width": 1024, "height": 1024}, auth)
    assert st == 200, quick
    view = {}
    for _ in range(50):
        st, view = call("/studio/jobs/" + quick["id"], None, auth)
        if view.get("status") == "done":
            break
        time.sleep(0.05)
    assert view.get("status") == "done", view
    req = urllib.request.Request(base + "/studio/jobs/%s/result" % quick["id"], headers=auth)
    with urllib.request.urlopen(req, timeout=5) as res:
        payload = res.read()
        digest = res.headers.get("X-Studio-Sha256")
    assert payload.startswith(b"\x89PNG"), payload[:8]
    assert digest == hashlib.sha256(payload).hexdigest()
    Fake.do_POST = orig_post

    # Tools reach llama-swap, and tool_calls come back in Ollama shape.
    llama_state["fail_load"] = False
    llama_state["hold_warm"] = None
    S.loading = None
    S.loading_error = None
    tool = {"type": "function", "function": {"name": "generate_image", "parameters": {"type": "object", "properties": {"prompt": {"type": "string"}}}}}
    st, out = call("/api/chat", {"model": "qwen3-coder-30b-q4", "stream": False, "tools": [tool], "tool_choice": "auto",
                                 "messages": [{"role": "user", "content": "TOOLCALL make a picture"}]}, auth)
    assert st == 200, out
    sent = llama_state["chats"][-1]
    assert sent.get("tools") == [tool] and sent.get("tool_choice") == "auto", sent
    calls = out["message"].get("tool_calls")
    assert calls and calls[0]["function"] == {"name": "generate_image", "arguments": {"prompt": "a girl with a flower", "model": "z-image"}}, out
    assert out.get("done_reason") == "tool_calls", out
    lines = read_lines("/api/chat", {"model": "qwen3-coder-30b-q4", "stream": True, "tools": [tool],
                                     "messages": [{"role": "user", "content": "TOOLCALL stream"}]})
    streamed = [row["message"]["tool_calls"] for row in lines if isinstance(row.get("message"), dict) and row["message"].get("tool_calls")]
    assert streamed and streamed[0][0]["function"] == {"name": "generate_image", "arguments": {"prompt": "a girl with a flower"}}, lines
    assert lines[-1].get("done") is True, lines
    # Assistant tool history goes upstream with string arguments and the reply id.
    st, _ = call("/api/chat", {"model": "qwen3-coder-30b-q4", "stream": False, "messages": [
        {"role": "user", "content": "make a picture"},
        {"role": "assistant", "content": "", "tool_calls": [{"id": "call_z", "function": {"name": "generate_image", "arguments": {"prompt": "p"}}}]},
        {"role": "tool", "content": "queued", "tool_call_id": "call_z"},
    ]}, auth)
    assert st == 200
    hist = llama_state["chats"][-1]["messages"]
    assert hist[1]["tool_calls"][0]["function"]["arguments"] == json.dumps({"prompt": "p"}), hist
    assert hist[2] == {"role": "tool", "content": "queued", "tool_call_id": "call_z"}, hist
    st, _ = call("/api/chat", {"model": "qwen3-coder-30b-q4", "stream": False, "messages": [{"role": "user", "content": "no tools"}]}, auth)
    assert "tools" not in llama_state["chats"][-1]
    # GATEWAY_LLAMASWAP_CAPS sets the real capability list for an id.
    global LLAMA_CAPS
    saved_caps = LLAMA_CAPS
    LLAMA_CAPS = _parse_llama_caps("qwen4-vision=vision+video+tools+thinking, qwen4-code=tools+thinking,plain-vl=,bad=wings")
    assert _llama_capabilities("qwen4-vision") == ["completion", "vision", "video", "tools", "thinking"], _llama_capabilities("qwen4-vision")
    assert _llama_capabilities("qwen4-code:latest") == ["completion", "tools", "thinking"]
    assert _llama_capabilities("plain-vl") == ["completion"] and not _model_sees_video("plain-vl")
    assert _llama_capabilities("bad") == ["completion"]
    assert "vision" in _llama_capabilities("other-vision")
    LLAMA_CAPS = saved_caps
    # An OpenAI image_url part in an Ollama body still reaches llama-swap as a picture.
    st, _ = call("/api/chat", {"model": "qwen3-coder-30b-q4", "stream": False, "messages": [
        {"role": "user", "content": [{"type": "text", "text": "what is this"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,QUJD"}}]},
    ]}, auth)
    assert st == 200
    parts = llama_state["chats"][-1]["messages"][0]["content"]
    assert parts == [{"type": "text", "text": "what is this"}, {"type": "image_url", "image_url": {"url": "data:image/png;base64,QUJD"}}], parts

    llama.shutdown()
    gw.shutdown()
    fake.shutdown()
    print("self-test ok")
    return 0


def _auth_self_test() -> int:
    """Caller tokens: several accepted, unknown refused, legacy var, timing-safe compare, bad pairs."""
    import io
    import subprocess
    import urllib.error
    import urllib.request
    from contextlib import redirect_stderr

    def must_fail(env, label: str) -> TokenConfigError:
        try:
            parse_token_config(env)
        except TokenConfigError as exc:
            text = str(exc)
            for secret in ("p!1", "s!2", "c!3", "d!4",
                           "k!7", "a!1", "b!2", "a=b"):
                assert secret not in text, label
            return exc
        raise AssertionError(label)

    rows = parse_token_config({
        "LOCAL_AI_GATEWAY_TOKENS": "prod=p!1,staging=s!2,coder=c!3",
    })
    assert [name for name, _digest in rows] == ["prod", "staging", "coder"]
    assert match_caller("p!1", rows) == "prod"
    assert match_caller("s!2", rows) == "staging"
    assert match_caller("c!3", rows) == "coder"
    assert match_caller("z!9", rows) is None
    assert match_caller("", rows) is None
    assert match_caller("   ", rows) is None
    assert match_caller("p!1 ", rows) is None

    legacy = parse_token_config({"GATEWAY_TOKEN": "  d!4  "})
    assert [name for name, _digest in legacy] == ["default"]
    assert match_caller("d!4", legacy) == "default"
    spaced = parse_token_config({"GATEWAY_TOKEN": "d x"})
    assert match_caller("d x", spaced) == "default"
    assert match_caller("d!4", parse_token_config({"LOCAL_AI_GATEWAY_TOKEN": "d!4"})) == "default"
    both = parse_token_config({"GATEWAY_TOKEN": "d!4", "LOCAL_AI_GATEWAY_TOKEN": "d!4"})
    assert [name for name, _digest in both] == ["default"]
    blank_multi = parse_token_config({"GATEWAY_TOKEN": "d!4", "LOCAL_AI_GATEWAY_TOKENS": "   "})
    assert match_caller("d!4", blank_multi) == "default"
    trailed = parse_token_config({"LOCAL_AI_GATEWAY_TOKENS": "prod=p!1,"})
    assert [name for name, _digest in trailed] == ["prod"]
    equals = parse_token_config({"LOCAL_AI_GATEWAY_TOKENS": "prod=a=b"})
    assert match_caller("a=b", equals) == "prod"

    assert str(must_fail({}, "empty config accepted")) == "no gateway token is configured"
    assert "whitespace" in str(must_fail({"GATEWAY_TOKEN": "   "}, "blank GATEWAY_TOKEN accepted"))
    assert "whitespace" in str(must_fail({"LOCAL_AI_GATEWAY_TOKEN": ""}, "blank LOCAL_AI_GATEWAY_TOKEN accepted"))
    assert "disagree" in str(must_fail(
        {"GATEWAY_TOKEN": "a!1", "LOCAL_AI_GATEWAY_TOKEN": "b!2"},
        "disagreeing legacy tokens accepted",
    ))
    for bad in (
        "prod",
        "prod=",
        "=p!1",
        "prod=   ",
        "prod= p!1",
        "prod=prod token",
        "bad name=p!1",
        "1prod=p!1",
        "prod=p!1,prod=s!2",
        "prod=k!7,staging=k!7",
    ):
        must_fail({"LOCAL_AI_GATEWAY_TOKENS": bad}, "malformed pair accepted: " + bad.split("=", 1)[0])
    must_fail(
        {"GATEWAY_TOKEN": "d!4", "LOCAL_AI_GATEWAY_TOKENS": "prod=d!4"},
        "duplicate of the legacy token accepted",
    )
    must_fail(
        {"GATEWAY_TOKEN": "d!4", "LOCAL_AI_GATEWAY_TOKENS": "default=p!1"},
        "duplicate caller name accepted",
    )
    assert "p!1" not in _redact_log('"GET /b/p!1/health HTTP/1.1" 200 -')
    assert _redact_log("/b/p!1/health") == "/b/*/health"

    compares: list[tuple[bytes, bytes]] = []
    real_compare = hmac.compare_digest

    def spy(left, right, _real=real_compare):
        compares.append((bytes(left), bytes(right)))
        return _real(left, right)

    hmac.compare_digest = spy
    try:
        assert match_caller("z!9", rows) is None
        assert len(compares) == len(rows), "unknown token did not compare every digest"
        assert all(len(left) == len(right) == 32 for left, right in compares), "compare was not over equal-length digests"
        raw = b"z!9"
        assert all(left != raw and right != raw for left, right in compares)
        compares.clear()
        assert match_caller("s!2", rows) == "staging"
        assert len(compares) == len(rows), "compare stopped at the first match"
        want = hashlib.sha256(b"s!2").digest()
        assert any(real_compare(left, want) and real_compare(right, want) for left, right in compares)
    finally:
        hmac.compare_digest = real_compare

    global CALLERS, LOCAL_NETS
    saved_nets = LOCAL_NETS
    logged: list[str] = []
    orig_log = _auth_log

    def capture(line: str) -> None:
        logged.append(line)
        orig_log(line)

    # Rebind the name _auth reads. A local function would not.
    globals()["_auth_log"] = capture
    CALLERS = parse_token_config({
        "GATEWAY_TOKEN": "d!4",
        "LOCAL_AI_GATEWAY_TOKENS": "prod=p!1,staging=s!2,coder=c!3",
    })
    gw = None
    try:
        gw = Server(("127.0.0.1", 0), Handler)
        threading.Thread(target=gw.serve_forever, daemon=True).start()
        base = "http://127.0.0.1:%d" % gw.server_address[1]

        def call(path, headers=None):
            req = urllib.request.Request(base + path, headers=headers or {})
            try:
                with urllib.request.urlopen(req, timeout=5) as res:
                    return res.status, res.read()
            except urllib.error.HTTPError as exc:
                return exc.code, exc.read()

        LOCAL_NETS = ()
        err_buf = io.StringIO()
        with redirect_stderr(err_buf):
            assert call("/health", {"Authorization": "Bearer p!1"})[0] == 200
            assert call("/health", {"Authorization": "Bearer s!2"})[0] == 200
            assert call("/health", {"Authorization": "Bearer c!3"})[0] == 200
            assert call("/health", {"Authorization": "Bearer d!4"})[0] == 200
            assert call("/b/p!1/health")[0] == 200
            unknown = call("/health", {"Authorization": "Bearer z!9"})
            bad_path = call("/b/z!9/health")
            missing = call("/health")
        assert unknown[0] == 401, unknown
        assert bad_path[0] == 401, bad_path
        assert missing[0] == 401, missing
        journal = err_buf.getvalue()
        for secret in ("p!1", "s!2", "c!3", "d!4", "z!9"):
            assert secret not in journal, secret
        assert "/b/*/" in journal or "/b/* " in journal or '"/b/*/health' in journal
        assert logged.count("gateway auth ok caller=prod") == 2
        assert "gateway auth ok caller=staging" in logged
        assert "gateway auth ok caller=coder" in logged
        assert "gateway auth ok caller=default" in logged
        assert logged.count("gateway auth rejected") == 3
        assert all(line.startswith("gateway auth ok caller=") or line == "gateway auth rejected" for line in logged)
    finally:
        globals()["_auth_log"] = orig_log
        LOCAL_NETS = saved_nets
        hmac.compare_digest = real_compare
        if gw is not None:
            gw.shutdown()

    clean = {"PATH": os.environ.get("PATH", "/usr/bin")}
    proc = subprocess.run(
        [sys.executable, os.path.abspath(__file__)],
        env=clean,
        capture_output=True,
        text=True,
        timeout=5,
    )
    assert proc.returncode == 2, (proc.returncode, proc.stderr)
    assert proc.stderr.strip() == "no gateway token is configured", proc.stderr
    print("auth-self-test ok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

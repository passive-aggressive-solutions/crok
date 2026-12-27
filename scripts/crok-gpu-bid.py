#!/usr/bin/env python3
"""Pull one queued bid from CROK and score it on the local 4090.

Runs on node1 from crok-gpu-bid.timer. It does not run on the GPU container.

Idle watts mean this process is not running. Ollama has to be on this host.
"""
from __future__ import annotations

import base64
import fcntl
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

_here = str(Path(__file__).resolve().parent)
if _here not in sys.path:
    sys.path.insert(0, _here)
import crok_http

CROK = (os.environ.get("CROK_DESK_URL") or "https://crok.us.com").rstrip("/")
# Shared with crok-gpu-receipt.py: one Ollama job on the 4090 at a time. Keep the two names identical.
OLLAMA_LOCK = "/tmp/crok-gpu-ollama.lock"
OWN_LOCK = "/tmp/crok-gpu-bid.lock"
TOKEN = (os.environ.get("UPS_INGEST_TOKEN") or os.environ.get("INGEST_TOKEN") or "").strip()
MODEL = (os.environ.get("GPU_BID_MODEL") or "qwen2.5:14b").strip()
OLLAMA = (os.environ.get("OLLAMA_URL") or "http://127.0.0.1:11434").rstrip("/")

# Optional crok-gpu-gateway on the GPU container (the one Ollama that owns the 4090). When GPU_GATEWAY_URL and
# GPU_GATEWAY_TOKEN are set, take a lease BEFORE claiming, so a job never sits claimed while people chat.
# Unset: behaves exactly as before.
GATEWAY = (os.environ.get("GPU_GATEWAY_URL") or "").rstrip("/")
GATEWAY_TOKEN = (os.environ.get("GPU_GATEWAY_TOKEN") or "").strip()
LEASE = ""

# The shared 4090 runs 16k context with up to 3072 output tokens, and VRAM is too tight to raise num_ctx.
# Keep the whole prompt (instructions + criteria + packet) under this many characters.
PROMPT_CHARS = int(os.environ.get("GPU_BID_PROMPT_CHARS") or 36000)


def _gateway(method: str, path: str, timeout: int = 10) -> tuple[int, bytes]:
    req = urllib.request.Request(
        GATEWAY + path,
        method=method,
        headers={"Authorization": "Bearer " + GATEWAY_TOKEN},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def _take_lease() -> tuple[str | None, str]:
    """("", "off") with no gateway, (id, "ok") when granted, (None, why) when busy or unreachable."""
    if not (GATEWAY and GATEWAY_TOKEN):
        return "", "off"
    try:
        code, body = _gateway("POST", "/lease")
    except (OSError, urllib.error.URLError) as e:
        return None, "gateway unreachable: %s" % getattr(e, "reason", e)
    if code == 200:
        lease = str(json.loads(body.decode() or "{}").get("lease") or "")
        return (lease, "ok") if lease else (None, "gateway gave no lease")
    if code == 429:
        return None, "busy"
    return None, "gateway %s" % code


def _release_lease(lease: str) -> None:
    if lease and GATEWAY:
        try:
            _gateway("DELETE", "/lease/" + lease)
        except Exception:
            pass


def _ollama_headers() -> dict:
    headers = {"Content-Type": "application/json"}
    if LEASE:
        headers.update({"Authorization": "Bearer " + GATEWAY_TOKEN, "X-Priority": "batch", "X-Lease": LEASE})
    return headers


def _lease_self_test() -> None:
    """Fake gateway on loopback: 429 means no claim, 200 gives a lease and batch headers."""
    global GATEWAY, GATEWAY_TOKEN, LEASE
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    answers = [429, 200]
    seen = []

    class Fake(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def _send(self, code: int, obj: dict) -> None:
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            assert int(self.headers.get("Content-Length") or 0) == 0, "lease POST sends no body"
            seen.append(("POST", self.path, self.headers.get("Authorization")))
            code = answers.pop(0)
            self._send(code, {"lease": "L1"} if code == 200 else {"error": "busy"})

        def do_DELETE(self):
            seen.append(("DELETE", self.path, self.headers.get("Authorization")))
            self._send(200, {"released": True})

    saved = (GATEWAY, GATEWAY_TOKEN, LEASE)
    GATEWAY, GATEWAY_TOKEN = "", ""
    assert _take_lease() == ("", "off") and "X-Lease" not in _ollama_headers()
    srv = HTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    GATEWAY, GATEWAY_TOKEN = "http://127.0.0.1:%d" % srv.server_address[1], "t"
    assert _take_lease() == (None, "busy"), "429 must not claim"
    lease, why = _take_lease()
    assert (lease, why) == ("L1", "ok"), (lease, why)
    LEASE = lease
    h = _ollama_headers()
    assert h["X-Lease"] == "L1" and h["X-Priority"] == "batch" and h["Authorization"] == "Bearer t", h
    _release_lease(lease)
    assert seen[-1][:2] == ("DELETE", "/lease/L1"), seen
    srv.shutdown()
    GATEWAY, GATEWAY_TOKEN, LEASE = saved


def _card_busy() -> bool:
    """True when the shared card lock is held. A missing file means it is not installed."""
    path = os.environ.get("CROK_GPU_LOCK") or "/run/lock/crok-gpu.lock"
    try:
        fd = os.open(path, os.O_RDWR)
    except OSError:
        return False
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        return True
    fcntl.flock(fd, fcntl.LOCK_UN)
    os.close(fd)
    return False


def _desks() -> list[tuple[str, str]]:
    """Primary desk, then an optional second desk. One ingest token cannot open both."""
    desks = [(CROK, TOKEN)]
    extra = (os.environ.get("CROK_EXTRA_DESK_URL") or "").rstrip("/")
    extra_token = (os.environ.get("CROK_EXTRA_INGEST_TOKEN") or "").strip()
    if extra and extra_token and extra != CROK:
        desks.append((extra, extra_token))
    elif extra or extra_token:
        print("Set both CROK_EXTRA_DESK_URL and CROK_EXTRA_INGEST_TOKEN", file=sys.stderr)
    return desks


def _req(url: str, data: bytes | None = None, timeout: int = 60, token: str | None = None) -> tuple[int, bytes]:
    headers = {"Authorization": "Bearer " + (TOKEN if token is None else token)}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = crok_http.request(url, data=data, method="POST" if data is not None else "GET", headers=headers, sender="gpu-bid")
    try:
        return crok_http.exchange(req, timeout=timeout)
    except crok_http.AccessAuthError as e:
        return 403, crok_http.safe_error(e).encode()


def _progress(doc_id: int, shop_id: str, pct: int, stage: str, desk: str | None = None, token: str | None = None, claim: str = "") -> None:
    body = json.dumps({"id": doc_id, "shopId": shop_id, "progress": pct, "stage": stage, "claim": claim}).encode()
    _req((desk or CROK) + "/api/gpu-queue", body, timeout=20, token=token)


def _fail(doc_id: int, shop_id: str, message: str, desk: str | None = None, token: str | None = None, claim: str = "") -> None:
    body = json.dumps({"id": doc_id, "shopId": shop_id, "error": message[:500], "claim": claim}).encode()
    _req((desk or CROK) + "/api/gpu-queue", body, timeout=30, token=token)
    print(message, file=sys.stderr)


def _text(raw: bytes, filename: str) -> str:
    name = (filename or "").lower()
    if not name.endswith(".pdf"):
        try:
            return raw.decode("utf-8", errors="replace")
        except Exception:
            return ""
    try:
        proc = subprocess.run(
            ["pdftotext", "-layout", "-", "-"],
            input=raw,
            capture_output=True,
            timeout=180,
            check=False,
        )
    except FileNotFoundError:
        raise RuntimeError("pdftotext is missing. apt-get install -y poppler-utils")
    if proc.returncode != 0:
        err = proc.stderr.decode(errors="replace")[:200]
        raise RuntimeError("pdftotext failed: " + err)
    return proc.stdout.decode(errors="replace")


def _pages(text: str) -> list:
    parts = [part.strip() for part in text.split("\f")]
    parts = [part for part in parts if part]
    if not parts and text.strip():
        parts = [text.strip()]
    out = []
    total = 0
    for part in parts[:250]:
        chunk = part[:20000]
        if total + len(chunk) > 1500000:
            out.append("[truncated]")
            break
        out.append(chunk)
        total += len(chunk)
    return out


def _clip(text: str) -> str:
    text = re.sub(r"[ \t]+\n", "\n", text).strip()
    if len(text) <= 50000:
        return text
    return text[:35000] + "\n\n[...]\n\n" + text[-12000:]


def _prompt(text: str, job: dict, limit: int | None = None) -> str:
    """Instructions and criteria stay whole at the top; only the packet is trimmed (head + tail) to fit."""
    limit = PROMPT_CHARS if limit is None else limit
    lines = job.get("lines") or []
    criteria = "\n".join(
        "- %s (id %s, weight %s)" % (line.get("name"), line.get("id"), line.get("weight"))
        for line in lines
    )
    head = (
        "Score this construction bid packet from 0 to 10 on each criterion. "
        "0 is absent, 10 is complete and low risk. Use only the packet text. "
        "Return JSON with keys summary, matched, gaps, and scores. "
        "matched is what the packet contains that supports a criterion. Quote a short phrase from the packet. "
        "gaps is what this score card expects that is missing, contradicted, or too thin to bid. Name the criterion. "
        "Do not put a match in gaps. "
        "Each score has lineId, name, score, notes. notes is the evidence in one sentence.\n\n"
        "Bid: %s\nClient: %s\nIndustry: %s\nCard: %s\n\nCriteria:\n%s\n\nPacket:\n"
        % (
            job.get("bidName") or "",
            job.get("client") or "",
            job.get("industry") or "",
            job.get("card") or "",
            criteria or "(none)",
        )
    )
    packet = text or "(no extractable text)"
    room = max(2000, limit - len(head))
    if len(packet) > room:
        gap = "\n\n[... packet trimmed to fit the 4090 context ...]\n\n"
        keep = max(0, room - len(gap))
        front = keep * 3 // 4
        packet = packet[:front] + gap + packet[len(packet) - (keep - front):]
    return head + packet


def _gpu_wait_seconds(message: str) -> int | None:
    """Seconds to wait when a picture still has the card. A chat load is not that wait."""
    text = (message or "").strip()
    legacy = re.match(r"^GPU busy making an image, about (\d+) s$", text)
    if legacy:
        return int(legacy.group(1))
    named = re.match(r"^GPU busy with image(?:, \d+:\d{2} elapsed)?, about (\d+) s left$", text)
    if named:
        return int(named.group(1))
    return None


def _read_ollama(req: urllib.request.Request, attempts: int = 3, pause=None) -> bytes:
    """Read one gateway chat. A picture's 429 is the friendly wait, then the same call tries again.

    The claimed bid stays on this process. The gateway lock is not touched here.
    """
    if pause is None:
        pause = time.sleep
    prefix = "Ollama is not answering on %s. The 4090 stays idle until a model is running." % OLLAMA
    last = ""
    for attempt in range(attempts):
        try:
            return urllib.request.urlopen(req, timeout=600).read()
        except urllib.error.HTTPError as e:
            message = ""
            try:
                data = json.loads(e.read().decode("utf-8", "replace") or "{}")
                if isinstance(data, dict):
                    message = str(data.get("error") or "").strip()
            except Exception:
                message = ""
            wait = _gpu_wait_seconds(message) if e.code == 429 else None
            if wait is None:
                raise RuntimeError("%s %s" % (prefix, message or e)) from e
            last = message
            if attempt + 1 >= attempts:
                raise RuntimeError(message) from e
            pause(min(int(wait), 30))
        except urllib.error.URLError as e:
            raise RuntimeError("%s %s" % (prefix, e)) from e
    raise RuntimeError(last or "GPU busy making an image, about 30 s")


def _score(text: str, job: dict) -> tuple[str, list, list, list]:
    prompt = _prompt(text, job)
    payload = json.dumps(
        {
            "model": MODEL,
            "stream": False,
            "format": "json",
            "messages": [{"role": "user", "content": prompt}],
        }
    ).encode()
    req = urllib.request.Request(
        OLLAMA + "/api/chat",
        data=payload,
        method="POST",
        headers=_ollama_headers(),
    )
    raw = _read_ollama(req).decode()
    chat = json.loads(raw)
    content = ((chat.get("message") or {}).get("content")) or ""
    if not content:
        raise RuntimeError("Ollama returned an empty score")
    match = re.search(r"\{[\s\S]*\}", content)
    parsed = json.loads(match.group()) if match else {}
    summary = str(parsed.get("summary") or "")[:500]
    scores = parsed.get("scores") if isinstance(parsed.get("scores"), list) else []

    def rows(key: str) -> list:
        raw_rows = parsed.get(key)
        if not isinstance(raw_rows, list):
            return []
        return [str(row).strip()[:240] for row in raw_rows if str(row).strip()][:12]

    return summary, scores, rows("matched"), rows("gaps")


def _prompt_self_test() -> None:
    job = {"bidName": "Pump Station", "client": "City", "lines": [{"name": "Schedule", "id": 1, "weight": 2}]}
    short = _prompt("Section 1 scope", job)
    assert short.endswith("Packet:\nSection 1 scope") and "- Schedule (id 1, weight 2)" in short
    big = "HEAD-MARK " + "x" * 49970 + " TAIL-MARK"
    p = _prompt(_clip(big), job)
    assert len(p) <= PROMPT_CHARS, len(p)
    assert p.startswith("Score this construction bid packet") and "- Schedule (id 1, weight 2)" in p
    assert "HEAD-MARK" in p and p.endswith("TAIL-MARK") and "packet trimmed" in p
    assert len(_prompt(big, job, limit=20000)) <= 20000


def _gpu_busy_self_test() -> None:
    """A raw 429 while a picture draws becomes the friendly wait, then the same call retries."""
    assert _gpu_wait_seconds("GPU busy making an image, about 4 s") == 4
    assert _gpu_wait_seconds("GPU busy with image, 0:04 elapsed, about 13 s left") == 13
    assert _gpu_wait_seconds("Loading gpt-oss-120b-mxfp4:latest... (2:05)") is None
    assert _gpu_wait_seconds("GPU busy") is None
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    plan = [429, 429, 200, 429, 429, 429, 500]

    class Fake(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            n = int(self.headers.get("Content-Length") or 0)
            if n:
                self.rfile.read(n)
            code = plan.pop(0)
            if code == 429:
                body = json.dumps({
                    "error": "GPU busy making an image, about 4 s",
                    "retry_after": 4,
                    "waiting": True,
                }).encode()
            elif code == 500:
                body = json.dumps({"error": "model missing"}).encode()
            else:
                body = json.dumps({"message": {"content": "{\"summary\":\"ok\"}"}}).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    srv = HTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:%d/api/chat" % srv.server_address[1]
    slept = []

    def req():
        return urllib.request.Request(base, data=b"{}", method="POST")

    try:
        raw = _read_ollama(req(), pause=lambda s: slept.append(s))
        assert b"summary" in raw, raw
        assert slept == [4, 4], slept
        try:
            _read_ollama(req(), pause=lambda s: slept.append(s))
            raise AssertionError("three image waits must raise")
        except RuntimeError as e:
            assert str(e) == "GPU busy making an image, about 4 s", e
            assert "HTTP Error" not in str(e) and "4090 stays idle" not in str(e)
        try:
            _read_ollama(req(), pause=lambda _s: (_ for _ in ()).throw(AssertionError("must not retry")))
            raise AssertionError("model missing must raise")
        except RuntimeError as e:
            assert "model missing" in str(e) and "4090 stays idle" in str(e), e
    finally:
        srv.shutdown()


def _self_test() -> int:
    assert OLLAMA_LOCK == "/tmp/crok-gpu-ollama.lock" and OWN_LOCK == "/tmp/crok-gpu-bid.lock"
    assert CROK.startswith("https://")
    _prompt_self_test()
    _lease_self_test()
    _gpu_busy_self_test()
    print("self-test ok")
    return 0


def main() -> int:
    if "--self-test" in sys.argv[1:]:
        return _self_test()
    if not TOKEN:
        print("Set UPS_INGEST_TOKEN")
        return 1
    own = open(OWN_LOCK, "w")
    try:
        fcntl.flock(own, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("already scoring")
        return 0
    shared = open(OLLAMA_LOCK, "w")
    try:
        fcntl.flock(shared, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        print("4090 is on another job")
        return 0
    global LEASE
    lease, why = _take_lease()
    if lease is None:
        # Checked before claiming: a refused lease leaves the job queued.
        print('4090 busy with chat; lease refused, bid left queued' if why == "busy" else "not claiming: " + why)
        return 0 if why == "busy" else 1
    LEASE = lease
    try:
        if _card_busy():
            print("waiting for GPU (busy with the card lock)")
            return 0
        return _run_desks()
    finally:
        _release_lease(lease)
        LEASE = ""


def _run_desks() -> int:
    return crok_http.run_desks(_desks(), _claim_and_run)


def _claim_and_run(desk: str | None = None, token: str | None = None) -> int:
    desk = desk or CROK
    extra = desk.rstrip("/") != CROK
    try:
        code, body = _req(desk + "/api/gpu-queue", timeout=60, token=token)
    except Exception as e:
        skipped = crok_http.prod_restart_skip(extra, exc=e)
        if skipped is None:
            raise
        return skipped
    if code != 200:
        skipped = crok_http.prod_restart_skip(extra, code=code)
        if skipped is not None:
            return skipped
        line = "queue %s %s" % (code, crok_http.preview(body))
        if extra:
            print("extra desk skipped: %s" % line, file=sys.stderr)
        else:
            print(line)
        return 1
    job = json.loads(body.decode() or "{}")
    if job.get("empty", True):
        busy = str(job.get("busyWith") or "")
        print("waiting for GPU (busy with %s)" % busy if busy else "no bid waiting")
        return 0
    doc_id = int(job["id"])
    shop_id = str(job.get("shopId") or "")
    claim = str(job.get("claim") or "")
    print("scoring", doc_id, job.get("bidName") or job.get("filename"))
    _progress(doc_id, shop_id, 20, "4090 claimed the packet", desk, token, claim)
    raw = b""
    if job.get("file"):
        raw = base64.b64decode(job["file"])
    elif int(job.get("bytes") or 0) > 0:
        fcode, fbody = _req(desk + "/api/gpu-queue?file=%s&shopId=%s" % (doc_id, urllib.parse.quote(shop_id)), timeout=120, token=token)
        if fcode != 200:
            _fail(doc_id, shop_id, "Could not download the packet (%s)" % fcode, desk, token, claim)
            return 1
        raw = fbody
    if not raw:
        _fail(doc_id, shop_id, "The packet has no file stored", desk, token, claim)
        return 1
    try:
        raw_text = _text(raw, str(job.get("filename") or ""))
        pages = _pages(raw_text)
        text = _clip(raw_text)
        _progress(doc_id, shop_id, 45, "Reading the packet", desk, token, claim)
        if len(text.strip()) < 40:
            _fail(doc_id, shop_id, "No text in the packet. Drawings need a vision pass, which is not wired yet.", desk, token, claim)
            return 1
        _progress(doc_id, shop_id, 70, "Scoring on the 4090", desk, token, claim)
        summary, scores, matched, gaps = _score(text, job)
    except Exception as e:
        _fail(doc_id, shop_id, str(e), desk, token, claim)
        return 1
    done = json.dumps(
        {"id": doc_id, "shopId": shop_id, "summary": summary, "scores": scores, "matched": matched, "gaps": gaps, "pages": pages, "claim": claim}
    ).encode()
    pcode, pres = _req(desk + "/api/gpu-queue", done, timeout=60, token=token)
    print(pcode, pres[:200])
    return 2 if pcode == 200 else 1


if __name__ == "__main__":
    raise SystemExit(main())

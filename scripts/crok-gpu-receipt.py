#!/usr/bin/env python3
"""Pull one queued receipt and copy it on the local 4090.

Runs on node1 from crok-gpu-receipt.timer. It does not run on the GPU container.

The slip is often photographed sideways, and a fold splits the white paper
into pieces. A shaded half is still paper: a fixed "brighter than 200" crop
kept only the lit footer. Join the sheet, turn the logo to the top, and send
the page once. qwen3-vl:30b-a3b-instruct copies lines with thinking off.
qwen2.5vl does too.
"""
from __future__ import annotations

import base64
import fcntl
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from collections import deque
from pathlib import Path

_here = str(Path(__file__).resolve().parent)
if _here not in sys.path:
    sys.path.insert(0, _here)
import crok_http

CROK = (os.environ.get("CROK_DESK_URL") or "https://crok.us.com").rstrip("/")
# Shared with crok-gpu-bid.py: one Ollama job on the 4090 at a time. Keep the two names identical.
OLLAMA_LOCK = "/tmp/crok-gpu-ollama.lock"
OWN_LOCK = "/tmp/crok-gpu-receipt.lock"
TOKEN = (os.environ.get("UPS_INGEST_TOKEN") or os.environ.get("INGEST_TOKEN") or "").strip()
# Resident vision model on the 4090. GPU_RECEIPT_MODEL overrides this on the host.
_DEFAULT_MODEL = "qwen3-vl:30b-a3b-instruct"
MODEL = (os.environ.get("GPU_RECEIPT_MODEL") or _DEFAULT_MODEL).strip()
OLLAMA = (os.environ.get("OLLAMA_URL") or "http://127.0.0.1:11434").rstrip("/")

# Optional crok-gpu-gateway on the GPU container (the one Ollama that owns the 4090). When GPU_GATEWAY_URL and
# GPU_GATEWAY_TOKEN are set, take a lease BEFORE claiming, so a job never sits claimed while people chat.
# Unset: behaves exactly as before.
GATEWAY = (os.environ.get("GPU_GATEWAY_URL") or "").rstrip("/")
GATEWAY_TOKEN = (os.environ.get("GPU_GATEWAY_TOKEN") or "").strip()
LEASE = ""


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
# Totals come first so a long item list still reaches TOTAL if the copy is cut short.
PROMPT = (
    "Copy every printed line, starting with the shop name, the date, the subtotal, "
    "the tax, the total, and how it was paid. Then copy the remaining lines. "
    "Keep the words and the amount on the same line. No introduction. Do not invent a number."
)
# Client value wins over the gateway's fill-only batch default, so this has to be
# long enough for a full page. 700 stopped before TOTAL. 3072 is the same cap the
# gateway uses for this model when the caller leaves num_predict unset.
NUM_PREDICT = 3072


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
    req = crok_http.request(url, data=data, method="POST" if data is not None else "GET", headers=headers, sender="gpu-receipt")
    try:
        return crok_http.exchange(req, timeout=timeout)
    except crok_http.AccessAuthError as e:
        return 403, crok_http.safe_error(e).encode()


def _lock(path: str):
    handle = open(path, "w")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        handle.close()
        return None
    return handle


# A crop that keeps less of the sheet than this is the footer, not the slip.
PAPER_KEEP = 0.60


def _otsu(hist: list[int], total: int) -> int:
    sum_all = sum(i * hist[i] for i in range(256))
    sum_b = 0
    w_b = 0
    best = -1.0
    threshold = 0
    for t in range(256):
        w_b += hist[t]
        if w_b == 0:
            continue
        w_f = total - w_b
        if w_f == 0:
            break
        sum_b += t * hist[t]
        mb = sum_b / w_b
        mf = (sum_all - sum_b) / w_f
        var = w_b * w_f * (mb - mf) ** 2
        if var >= best:
            best = var
            threshold = t
    return threshold


def _percentile(hist: list[int], total: int, pct: float) -> int:
    need = total * pct
    run = 0
    for i, n in enumerate(hist):
        run += n
        if run >= need:
            return i
    return 255


def _paper_cutoff(pixels: list[int]) -> int:
    """Grey level that still counts as paper.

    A fixed 200 dropped a folded slip: the shaded half averaged about 180
    (nothing above 200) and the lit half averaged about 215. Otsu separates a
    dark table from the sheet. When that split lands in the lit paper, the
    bright peak and the 25th percentile pull the cutoff down so the shade stays.
    """
    hist = [0] * 256
    for p in pixels:
        if 0 <= p <= 255:
            hist[p] += 1
    total = len(pixels) or 1
    otsu = _otsu(hist, total)
    if otsu < 160:
        return otsu
    p25 = _percentile(hist, total, 0.25)
    peak = 150
    best = 0
    for i in range(150, 256):
        if hist[i] >= best:
            best = hist[i]
            peak = i
    return max(90, min(otsu, peak - 50, p25))


def _paper_mask(pixels: list[int], w: int, h: int) -> list[bool]:
    """Paper fill, plus ink sitting on it (local contrast). Flat dark table stays out."""
    cutoff = _paper_cutoff(pixels)
    mask = [False] * (w * h)
    for y in range(h):
        row = y * w
        for x in range(w):
            i = row + x
            v = pixels[i]
            lo = hi = v
            for dy in (-1, 0, 1):
                yy = y + dy
                if yy < 0 or yy >= h:
                    continue
                for dx in (-1, 0, 1):
                    xx = x + dx
                    if 0 <= xx < w:
                        q = pixels[yy * w + xx]
                        lo = min(lo, q)
                        hi = max(hi, q)
            if v >= cutoff or (hi - lo >= 40 and hi >= max(140, cutoff - 40)):
                mask[i] = True
    return mask


def _components(mask: list[bool], w: int, h: int, min_area: int = 400) -> list[tuple[int, int, int, int, int]]:
    seen = [False] * (w * h)
    comps = []
    for y in range(h):
        for x in range(w):
            i = y * w + x
            if seen[i] or not mask[i]:
                continue
            q = deque([(x, y)])
            seen[i] = True
            minx = maxx = x
            miny = maxy = y
            area = 0
            while q:
                cx, cy = q.popleft()
                area += 1
                minx, maxx = min(minx, cx), max(maxx, cx)
                miny, maxy = min(miny, cy), max(maxy, cy)
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < w and 0 <= ny < h:
                        j = ny * w + nx
                        if not seen[j] and mask[j]:
                            seen[j] = True
                            q.append((nx, ny))
            if area > min_area:
                comps.append((area, minx, miny, maxx, maxy))
    return comps


def _group_components(comps: list[tuple[int, int, int, int, int]], gap: int = 50) -> list[list]:
    """Pieces a fold split, when they still sit near each other."""
    parent = list(range(len(comps)))

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def near(a, b) -> bool:
        return not (a[3] + gap < b[1] or b[3] + gap < a[1] or a[4] + gap < b[2] or b[4] + gap < a[2])

    for i in range(len(comps)):
        for j in range(i + 1, len(comps)):
            if near(comps[i], comps[j]):
                parent[find(j)] = find(i)
    groups: dict[int, list] = {}
    for i, c in enumerate(comps):
        groups.setdefault(find(i), []).append(c)
    return list(groups.values())


def _span(comps: list) -> tuple[int, int, int, int]:
    return (
        min(c[1] for c in comps),
        min(c[2] for c in comps),
        max(c[3] for c in comps),
        max(c[4] for c in comps),
    )


def _px_box(box: tuple[int, int, int, int], s: int, w: int, h: int) -> tuple[int, int, int, int]:
    minx, miny, maxx, maxy = box
    return (
        max(0, (minx - 2) * s),
        max(0, (miny - 2) * s),
        min(w, (maxx + 3) * s),
        min(h, (maxy + 3) * s),
    )


def _box_area(box: tuple[int, int, int, int]) -> int:
    return max(0, box[2] - box[0]) * max(0, box[3] - box[1])


def _keeps_paper(crop_area: int, paper_area: int) -> bool:
    if paper_area <= 0:
        return True
    return crop_area >= PAPER_KEEP * paper_area


def _downsample(pixels: list[int], w: int, h: int, s: int = 8) -> tuple[list[int], int, int]:
    sw, sh = max(1, w // s), max(1, h // s)
    out = [0] * (sw * sh)
    for y in range(sh):
        y0 = y * s
        for x in range(sw):
            x0 = x * s
            acc = 0
            n = 0
            for dy in range(s):
                yy = y0 + dy
                if yy >= h:
                    break
                row = yy * w + x0
                for dx in range(s):
                    if x0 + dx >= w:
                        break
                    acc += pixels[row + dx]
                    n += 1
            out[y * sw + x] = acc // n if n else 0
    return out, sw, sh


def _sheet_boxes(
    pixels: list[int], sw: int, sh: int, s: int, full_w: int, full_h: int
) -> tuple[tuple[int, int, int, int], tuple[int, int, int, int]]:
    """Crop box and detected-paper box, in full-image pixels. The paper box is every piece."""
    comps = _components(_paper_mask(pixels, sw, sh), sw, sh)
    full = (0, 0, full_w, full_h)
    if not comps:
        return full, full
    groups = _group_components(comps)
    best = max(groups, key=lambda grp: sum(c[0] for c in grp))
    union = [c for grp in groups for c in grp]
    return _px_box(_span(best), s, full_w, full_h), _px_box(_span(union), s, full_w, full_h)


def _crop_image(im):
    """Return (cropped image, crop box, paper box). Paper includes a shaded half."""
    g = im.convert("L")
    w, h = g.size
    small, sw, sh = _downsample(g.tobytes(), w, h, 8)
    crop_box, paper_box = _sheet_boxes(small, sw, sh, 8, w, h)
    return im.crop(crop_box), crop_box, paper_box


def _pieces(im):
    """Largest paper region, including a fold and a half that is only grey ~180."""
    crop, _box, _paper = _crop_image(im)
    return crop


def _blank_runs(im):
    """Share of blank rows and blank columns inside the inked area.
    Text lines leave blank rows between them; columns cross every line, so they rarely go blank."""
    g = im.convert("L")
    W, H = g.size
    g = g.crop((int(W * 0.04), int(H * 0.04), max(int(W * 0.04) + 1, int(W * 0.96)), max(int(H * 0.04) + 1, int(H * 0.96))))
    g.thumbnail((600, 600))
    w, h = g.size
    px = g.load()
    rows = [0] * h
    cols = [0] * w
    for y in range(h):
        for x in range(w):
            if px[x, y] < 128:
                rows[y] += 1
                cols[x] += 1

    def frac(p, lim):
        p = [0 if v <= lim else v for v in p]
        idx = [i for i, v in enumerate(p) if v > 0]
        if not idx:
            return 0.0
        seg = p[idx[0]: idx[-1] + 1]
        return sum(1 for v in seg if v == 0) / len(seg)

    return frac(rows, 0.01 * w), frac(cols, 0.01 * h)


def _sideways(im) -> bool:
    """True only when the text runs up/down the page. A wide slip with level text stays as it is."""
    rows, cols = _blank_runs(im)
    return cols > rows


def _ink_top(im) -> int:
    g = im.convert("L")
    w, h = g.size
    band = g.crop((int(w * 0.04), int(h * 0.04), max(int(w * 0.04) + 1, int(w * 0.96)), max(2, h // 4)))
    return sum(band.histogram()[:110])


def _orient(im):
    if not _sideways(im):
        return im
    clockwise = im.rotate(-90, expand=True)
    counter = im.rotate(90, expand=True)
    return clockwise if _ink_top(clockwise) >= _ink_top(counter) else counter


# Second pass when the money does not add up. Larger than the 900px first read.
HIRES = (1600, 3200)


def _page_jpegs(image: bytes) -> tuple[bytes, bytes, bytes, bool]:
    """(primary jpeg, full-frame jpeg, higher-res jpeg, skip_retry).

    The primary frame is the sheet. If that crop keeps under 60% of the detected
    paper, the primary frame is the whole photo instead. skip_retry means a second
    read of the same size would be the same pixels. The higher-res frame is still
    a different pass.
    """
    from PIL import Image, ImageOps

    im = ImageOps.exif_transpose(Image.open(io.BytesIO(image))).convert("RGB")
    cropped, crop_box, paper_box = _crop_image(im)
    send_full = not _keeps_paper(_box_area(crop_box), _box_area(paper_box))
    if send_full:
        base = _orient(im)
        primary = base.copy()
        full = base.copy()
    else:
        primary = _orient(cropped).copy()
        full = _orient(im).copy()
    sharp = primary.copy() if not send_full else full.copy()
    primary.thumbnail((900, 1800))
    full.thumbnail((900, 1800))
    sharp.thumbnail(HIRES)
    whole = _box_area(crop_box) >= 0.90 * im.size[0] * im.size[1]
    return _jpeg(primary), _jpeg(full), _jpeg(sharp, 92), send_full or whole


def _jpeg(im, quality: int = 85) -> bytes:
    out = io.BytesIO()
    im.save(out, format="JPEG", quality=quality)
    return out.getvalue()


def _chat_payload(image_b64: str) -> dict:
    return {
        "model": MODEL,
        "stream": False,
        # qwen3-vl would otherwise spend the token budget in a think block. qwen2.5vl ignores this.
        "think": False,
        "messages": [{
            "role": "user",
            "content": PROMPT,
            "images": [image_b64],
        }],
        "options": {"temperature": 0, "num_ctx": 4096, "num_predict": NUM_PREDICT, "repeat_penalty": 1.15},
    }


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


def _ollama_failure(prefix: str, err: BaseException) -> RuntimeError:
    return RuntimeError("%s %s" % (prefix, err))


def _read_ollama(req: urllib.request.Request, attempts: int = 3, pause=None) -> bytes:
    """Read one gateway chat. A picture's 429 is the friendly wait, then the same call tries again.

    The claimed job stays on this process, so it does not drop behind the next receipt.
    The gateway lock is not touched here.
    """
    if pause is None:
        pause = time.sleep
    prefix = "Ollama is not answering on %s." % OLLAMA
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
                raise _ollama_failure(prefix, message or e) from e
            last = message
            if attempt + 1 >= attempts:
                raise RuntimeError(message) from e
            pause(min(int(wait), 30))
        except urllib.error.URLError as e:
            raise _ollama_failure(prefix, e) from e
    raise RuntimeError(last or "GPU busy making an image, about 30 s")


def _ask_model(jpeg: bytes) -> str:
    payload = json.dumps(_chat_payload(base64.b64encode(jpeg).decode())).encode()
    req = urllib.request.Request(
        OLLAMA + "/api/chat",
        data=payload,
        method="POST",
        headers=_ollama_headers(),
    )
    raw = _read_ollama(req)
    chat = json.loads(raw.decode())
    return str(((chat.get("message") or {}).get("content")) or "")


_MONEY_AMT = re.compile(r"\d+\.\d{2}")
_TOTAL_WORD = re.compile(
    r"\b(sub\s*-?\s*total|grand\s*total|amount\s*due|balance\s*due|total\s*due|total)\b",
    re.I,
)


def _transcript_misses_total(text: str) -> bool:
    """True when the copy has no dollar amount, or no total line."""
    if not _MONEY_AMT.search(text or ""):
        return True
    return _TOTAL_WORD.search(text or "") is None


def _prefer_transcript(primary: str, full: str) -> str:
    """Keep the copy that reached a total. The cropped read wins when both do."""
    if not _transcript_misses_total(primary):
        return primary
    if not _transcript_misses_total(full):
        return full
    return primary


def _prefer_checked(primary: str, second: str) -> str:
    """Keep a read whose total, tax, and card line agree. One re-read, then stop."""

    def ok(text: str) -> bool:
        return not _transcript_misses_total(text) and not _money_inconsistent(text)

    if ok(second):
        return second
    if ok(primary):
        return primary
    if _transcript_misses_total(second) and not _transcript_misses_total(primary):
        return primary
    return second


def _read_with_retry(primary: bytes, full: bytes, copy_fn, skip_retry: bool, sharp: bytes | None = None) -> str:
    text = _clean(copy_fn(primary))
    missed = _transcript_misses_total(text)
    bad = _money_inconsistent(text)
    if not missed and not bad:
        return text
    if bad:
        blob = sharp if sharp is not None else full
        if blob == primary or (skip_retry and sharp is None):
            return text
        return _prefer_checked(text, _clean(copy_fn(blob)))
    if skip_retry:
        return text
    return _prefer_transcript(text, _clean(copy_fn(full)))


def _copy(image: bytes) -> str:
    primary, full, sharp, skip_retry = _page_jpegs(image)
    return _read_with_retry(primary, full, _ask_model, skip_retry, sharp)


_CHATTER = re.compile(
    r"^(here(?:'|\u2019)?s|here is|here are|below is|sure\b|certainly\b|okay\b|ok\b|of course\b|let me know|each line"
    r"|i (?:have|'ve) (?:transcribed|copied)|the (?:receipt|text) (?:reads|says))",
    re.I,
)
_THINK = re.compile(r"<think\b[^>]*>.*?</think\s*>", re.I | re.S)
_PROMPT_LINE = re.compile(
    r"^(?:copy every printed line\b|keep the words and the amount\b|then copy the remaining lines\b"
    r"|starting with the shop name\b|no introduction\b|do not invent a number\b)",
    re.I,
)


def _clean(text: str) -> str:
    """Model copy -> plain receipt lines. Markdown (code fences, **bold**, | tables |, # headings),
    a qwen3 think block, an echoed prompt, and chatty preambles ("Here's the text...") are removed
    so they can never become the vendor."""
    text = _THINK.sub("", text)
    # A think block that ran out of tokens never closes. Drop it so it cannot become the vendor.
    text = re.sub(r"<think\b[^>]*>.*", "", text, flags=re.I | re.S)
    out = []
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("```") or s.startswith("~~~"):
            continue  # fence line, with or without a language tag
        s = s.replace("**", "").replace("__", "").replace("`", "")
        if "|" in s:
            if re.fullmatch(r"[|:\-\s]+", s):
                continue  # markdown table separator row
            s = " ".join(cell.strip() for cell in s.strip("|").split("|") if cell.strip())
        s = re.sub(r"^#{1,6}\s+", "", s)
        s = re.sub(r"^[-*\u2022]\s+(?![-+]?\$?\s?\d)", "", s)  # bullet marker only; "- 2.00" keeps its minus
        s = re.sub(r"\s{2,}", "  ", s).strip()
        if not s or _PROMPT_LINE.match(s):
            continue
        low = s.lower()
        if low.startswith(("here is", "let me know", "each line")):
            continue  # always dropped (unchanged behaviour)
        if _CHATTER.match(s) and (s.endswith((":", "!")) or len(s) > 25 or re.match(r"^[\w'\u2019]+[!,.]", s)):
            continue  # chatty preamble; short shop names like "OK FOODS" survive
        if out and s == out[-1]:
            continue
        out.append(s)
    return "\n".join(out)


_MONTH = (
    r"jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|"
    r"aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"
)
_MONTH_NUM = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12}


def _named_date(text: str) -> str:
    """Paid September 9, 2026 / 9 Sept 2026. Empty when it is not a real date."""
    import datetime

    m = re.search(rf"\b({_MONTH})\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?\s*,?\s+(20\d{{2}})\b", text, re.I)
    if m:
        mo, d, y = _MONTH_NUM[m.group(1).lower()[:3]], int(m.group(2)), int(m.group(3))
    else:
        m = re.search(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?\s+({_MONTH})\.?\s*,?\s+(20\d{{2}})\b", text, re.I)
        if not m:
            return ""
        d, mo, y = int(m.group(1)), _MONTH_NUM[m.group(2).lower()[:3]], int(m.group(3))
    try:
        return datetime.date(y, mo, d).isoformat()
    except ValueError:
        return ""


def _date(text: str) -> str:
    """YYYY-MM-DD from ISO (2026-10-02, time may be glued on), US (10/2/26), or 'Paid September 9, 2026'."""
    import datetime

    m = re.search(r"(20\d{2})[-/.](\d{1,2})[-/.](\d{2})", text) or re.search(r"(20\d{2})[-/.](\d{1,2})[-/.](\d)(?!\d)", text)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        m = re.search(r"\b(\d{1,2})/(\d{1,2})/(\d{4}|\d{2})\b", text)
        if not m:
            return _named_date(text)
        mo, d, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
        y = y + 2000 if y < 100 else y
    try:
        return datetime.date(y, mo, d).isoformat()
    except ValueError:
        return ""


# Whole-token header/footer words. A line is noise only when nothing else is left after removing these,
# numbers/ids, dates and times, so real names that contain them survive ("Total Wine", "Rite Aid",
# "Cardinal Hardware", "Modern Supply").
_NOISE_WORDS = frozenset(
    """total subtotal sub amount network mode entry type tender card result chip item items count aid sequence seq
    author auth authorization approval approved code sold to job cashier reg register cash check change tax balance
    due paid payment visa mastercard amex discover debit credit contactless tap swipe ref trans transaction terminal
    term id no number date time of""".split()
)
_NOISE_LINE = re.compile(
    r"^(?:received|rec'?d)(?:\s+by)?\s+[A-Za-z.'-]+(?:\s+[A-Za-z.'-]+)?$"  # "received Mike"
    r"|^thank\s*(?:you|u)\b|^please\s+come\s+again",
    re.I,
)
_DATE_TIME = re.compile(
    r"\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}/\d{1,2}/\d{2,4}\b|\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?(?![\w])"
    + rf"|\b(?:{_MONTH})\.?\s+\d{{1,2}}(?:st|nd|rd|th)?\s*,?\s+20\d{{2}}\b"
    + rf"|\b\d{{1,2}}(?:st|nd|rd|th)?\s+(?:{_MONTH})\.?\s*,?\s+20\d{{2}}\b",
    re.I,
)


# Header/footer phrases that never occur in shop names: matched as substrings, so OCR-glued or oddly
# spaced forms ("soldtojob26-7164", "sold tojob", "receivedDana", "REG#3", "CASHIER: MIKE") are caught.
_NOISE_PHRASE = re.compile(
    r"sold\s*to|^\s*(?:received|rec'?d\b)|cashier|\breg(?:ister)?\s*#?\s*\d"
    r"|^\s*thank\s*(?:you|u)\b|^\s*please\s*come\s*again|item\s*count"
    r"|download\s+(?:invoice|receipt)|receipt\s*number|invoice\s*number|payment\s*method",
    re.I,
)


def _noise_line(s: str) -> bool:
    if _NOISE_PHRASE.search(s) or _NOISE_LINE.search(s):
        return True
    rest = _DATE_TIME.sub(" ", s)
    words = [w for w in re.findall(r"[A-Za-z][A-Za-z'&.-]*|\S*\d\S*", rest)]
    left = [w for w in words if not any(c.isdigit() for c in w) and w.lower().strip(".'-") not in _NOISE_WORDS]
    return not any(re.search(r"[A-Za-z]{2}", w) for w in left)


_PRICE = re.compile(r"\$|\b\d+[.,]\d{2}\b")
_QTY = re.compile(r"^\s*\d+(?:\.\d+)?\s*(?:x|@|ea\b|pcs?\b|qty\b)?\s+\S", re.I)


def _item_names(text: str) -> set:
    """Descriptions of the priced item lines ("12 2x4 8ft $54.00" -> "2x4 8ft")."""
    names = set()
    for ln in text.splitlines():
        s = ln.strip()
        if not _PRICE.search(s) or re.search(r"total|tax|change|due", s, re.I):
            continue
        d = re.sub(r"^\s*\d+(?:\.\d+)?\s*(?:x|@)?\s+", "", s)
        d = re.sub(r"\$?\s*\d[\d,]*[.,]\d{2}", " ", d)
        d = re.sub(r"\s+\d+\s*$", "", re.sub(r"\s+", " ", d)).strip(" -:@").lower()
        if d:
            names.add(d)
    return names


def _present_vendor(s: str) -> str:
    """'Receipt from Grok xAI' -> 'Grok xAI'. Other shop names stay as printed."""
    s = re.sub(r"^\s*receipt\s+from\s*:\s+", "", s or "", count=1, flags=re.I)
    s = re.sub(r"^\s*receipt\s+from\s+", "", s, count=1, flags=re.I)
    return s.strip()


def _vendor(text: str) -> str:
    """First line that can be a shop name. Never an item line, a price, a quantity line, a date,
    a total or header noise ("sold to job", "received Mike"). Empty when none is left, so a person
    picks the vendor in CROK instead of a line item being posted as one.
    A leading 'Receipt from ' is not part of the shop name."""
    items = _item_names(text)
    for ln in text.splitlines():
        s = ln.strip()
        if not re.search(r"[A-Za-z]{3}", s) or _noise_line(s):
            continue
        if _PRICE.search(s) or _QTY.match(s):
            continue
        low = re.sub(r"\s+", " ", s).lower()
        if any(low == n or (len(low) >= 4 and low in n) for n in items):
            continue
        name = _present_vendor(s)
        if not name or _noise_line(name) or _PRICE.search(name):
            continue
        return name[:200]
    return ""


SUBTOTAL_DERIVED = "subtotal was derived"
TOTAL_CONFLICT = "totals do not match"
_CENT_TOLERANCE = 1
_PAYMENT_LINE = re.compile(
    r"\b(debit|visa|mastercard|amex|discover|approved|approval|authori[sz]ation|authori[sz]ed)\b",
    re.I,
)
_NOT_PAYMENT = re.compile(
    r"\b(change|tender(?:ed)?|cash\s*back|sub\s*-?\s*total|\btax\b|sav(?:e|ed|ing|ings)|discount|coupon)\b",
    re.I,
)
_LONE_MONEY = re.compile(r"^[$€£]?\s*([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2}|[0-9]+\.[0-9]{2})$")
_PAYABLE_TOTAL = re.compile(
    r"^\s*(grand\s+total|amount\s+due|balance\s+due|total\s+due|total)\s*:?\s*[$€£]?\s*"
    r"([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2}|[0-9]+\.[0-9]{2})\b",
    re.I,
)


def _payable_total_line(line: str) -> bool:
    return _PAYABLE_TOTAL.match(line or "") is not None


def _has_grand(text: str) -> bool:
    return any(_payable_total_line(ln) for ln in (text or "").splitlines())


def _payment_amounts(text: str) -> list:
    """Card or approval amounts. A lone figure just above US Debit / APPROVED counts."""
    lines = (text or "").splitlines()
    found = []

    def push(n: float) -> None:
        if n > 0 and not any(_cents(x) == _cents(n) for x in found):
            found.append(n)

    for i, line in enumerate(lines):
        if _payable_total_line(line) or re.search(r"\bsub\s*-?\s*total\b", line, re.I) or _NOT_PAYMENT.search(line):
            continue
        if _PAYMENT_LINE.search(line):
            hits = re.findall(r"[0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2}|[0-9]+\.[0-9]{2}", line)
            if hits:
                push(float(hits[-1].replace(",", "")))
            continue
        lone = _LONE_MONEY.match(line.strip())
        if not lone:
            continue
        ahead = lines[i + 1:i + 4]
        if any(
            _PAYMENT_LINE.search(n)
            and not _payable_total_line(n)
            and not _NOT_PAYMENT.search(n)
            and not re.search(r"\bsub\s*-?\s*total\b", n, re.I)
            for n in ahead
        ):
            push(float(lone.group(1).replace(",", "")))
    return found


def _conflict_detail(text: str, amount, subtotal, tax, evidence: str):
    """Same check as receiptMoneyConflict in src/lib/receipt-rules.ts."""
    if not amount:
        return None
    parts = []
    evidence = evidence or ""
    subtotal_only = re.search(r"\bsub\s*-?\s*total\b", evidence, re.I) and not _has_grand(text)
    if (
        subtotal is not None
        and tax is not None
        and not subtotal_only
        and _tax_checked(float(tax), text)
        and abs(_cents(float(subtotal)) + _cents(float(tax)) - _cents(float(amount))) > _CENT_TOLERANCE
    ):
        parts.append("subtotal+tax %.2f" % ((_cents(float(subtotal)) + _cents(float(tax))) / 100))
    cards = _payment_amounts(text)
    if any(abs(_cents(c) - _cents(float(amount))) > _CENT_TOLERANCE for c in cards):
        parts.append("card " + ", ".join("%.2f" % c for c in cards))
    if not parts:
        return None
    return TOTAL_CONFLICT + ("; total %.2f; " % float(amount)) + "; ".join(parts)


def _money_inconsistent(text: str) -> bool:
    facts = _facts(text, "")
    return bool(facts.get("needsReview")) and TOTAL_CONFLICT in str(facts.get("reviewReason") or "")


def _cents(n: float) -> int:
    return int(round(float(n) * 100))


def _line_has_money(line: str, amount: float) -> bool:
    cents = f"{float(amount):.2f}"
    compact = re.sub(r"[^0-9.]", "", line)
    return cents in line or cents in compact


def _tax_checked(tax: float, text: str) -> bool:
    """The tax figure is on its own tax line. A total line that mentions tax does not count."""
    if tax is None or tax < 0:
        return False
    for line in text.splitlines():
        if not re.search(r"\btax\b", line, re.I):
            continue
        if re.search(r"\bsub\s*-?\s*total\b", line, re.I):
            continue
        if re.search(r"\b(grand\s*total|total\s*due|amount\s*due|balance\s*due|total)\b", line, re.I):
            continue
        if tax == 0 and re.search(r"\b0\.00\b|\btax\b\s*[:-]?\s*0\b", line, re.I):
            return True
        if _line_has_money(line, tax):
            return True
    return False


def _apply_subtotal_guard(facts: dict, text: str) -> dict:
    """Subtotal + tax must equal the total, to the cent.

    When the total line and the tax line already check out and the subtotal does not,
    the subtotal becomes total minus tax. The total and the tax are left as read.
    """
    amount = facts.get("amount") or 0
    tax = facts.get("tax")
    sub = facts.get("subtotal")
    if tax == "":
        tax = None
    if sub == "":
        sub = None
    evidence = str(facts.get("evidence") or "")
    if not amount or tax is None:
        return facts
    if re.search(r"\bsub\s*-?\s*total\b", evidence, re.I):
        return facts
    if not re.search(r"\btotal\b", evidence, re.I) or not _line_has_money(evidence, float(amount)):
        return facts
    if not _tax_checked(float(tax), text) or float(amount) < float(tax):
        return facts
    derived = (_cents(float(amount)) - _cents(float(tax))) / 100
    if sub is not None and _cents(float(sub)) + _cents(float(tax)) == _cents(float(amount)):
        return facts
    facts["subtotal"] = derived
    facts["needsReview"] = True
    prior = str(facts.get("reviewReason") or "").strip()
    facts["reviewReason"] = f"{prior}; {SUBTOTAL_DERIVED}" if prior else SUBTOTAL_DERIVED
    return facts


_SKIP_FALLBACK = re.compile(
    r"sav(?:e|ed|ing|ings)|markdown|discount|coupon|\bchange\b|\btax\b|\btender(?:ed)?\b"
    r"|\bqty\b|\bitems?\b|\bcash\s*back\b|receipt\s*number|invoice\s*number|payment\s*method|\bdownload\b"
    r"|\btotal\s+cash\b",
    re.I,
)
_BAD_TOTAL = re.compile(r"\btotal\s+cash\b|\btender(?:ed)?\b|\bqty\b|\bitems?\b", re.I)
SUGGESTED_TOTAL = "suggested total, confirm it"


def _pay_details(text: str) -> tuple[str, str]:
    """Pay method and the card last-4, when the slip printed them."""
    low = text.lower()
    if re.search(r"(?<![a-z])debit", low):
        pay = "debit"
    elif re.search(r"(?<![a-z])cash(?![a-z])", low):
        pay = "cash"
    elif re.search(r"(?<![a-z])(che(ck|que)|chk)(?![a-z])", low):
        pay = "check"
    elif re.search(r"american\s*express|(?<![a-z])(card|visa|mastercard|amex|discover|credit)", low):
        pay = "card"
    else:
        pay = ""
    last4 = ""
    for line in text.splitlines():
        if not re.search(r"american\s*express|\bamex\b|\bvisa\b|mastercard|master\s*card|\bdiscover\b|\bdebit\b|payment\s*method", line, re.I):
            continue
        mask = re.search(r"[xX*•]{2,}[\s-]*(\d{4})\b", line)
        tail = re.search(r"(?:-|–|—|\bending\b|\blast\s*4\b)\s*(\d{4})\b", line, re.I)
        brand = re.search(
            r"(?:american\s*express|amex|visa|mastercard|master\s*card|discover|debit)\b[^\d\n]{0,24}(\d{4})\b(?!\d)",
            line,
            re.I,
        )
        hit = (mask or tail or brand)
        if hit:
            last4 = hit.group(1)
            break
    return pay, last4


def _fallback_amount(text: str, money: re.Pattern[str]) -> tuple[float, str] | None:
    """The only currency amount, or the largest when several unlabeled amounts are printed."""
    found = []
    for body in [ln.strip() for ln in text.splitlines() if ln.strip()]:
        if _SKIP_FALLBACK.search(body) or re.search(r"\bsub\s*-?\s*total\b", body, re.I):
            continue
        for hit in money.findall(body):
            n = float(hit.replace(",", ""))
            if n > 0:
                found.append((n, body))
    if not found:
        return None
    best = max(found, key=lambda pair: pair[0])
    return best


def _facts(text: str, job: str) -> dict:
    money = re.compile(r"([0-9]{1,3}(?:,[0-9]{3})*\.[0-9]{2}|[0-9]+\.[0-9]{2})")
    saving = re.compile(r"sav(?:e|ed|ing|ings)|markdown|discount|coupon", re.I)
    labeled = ""
    rank = 9
    subtotal = tax = None
    # Lower rank wins. TOTAL / amount due beat amount paid, which beats a bare total, then subtotal.
    for body in [ln.strip() for ln in text.splitlines() if ln.strip()]:
        if not money.search(body) or saving.search(body):
            continue
        if re.search(r"\bsub\s*-?\s*total", body, re.I):
            subtotal = float(money.findall(body)[-1].replace(",", ""))
            score = 4
        elif re.search(r"\btax\b", body, re.I) and not re.search(r"total", body, re.I):
            tax = float(money.findall(body)[-1].replace(",", ""))
            continue
        elif re.search(r"total\s*sales", body, re.I):
            score = 0
        elif re.search(r"grand\s*total|amount\s*due|balance\s*due|total\s*due", body, re.I):
            score = 1
        elif re.search(r"amount\s*paid|amt\.?\s*paid|total\s*paid", body, re.I):
            score = 2
        elif re.search(r"\btotal\b", body, re.I) and not _BAD_TOTAL.search(body):
            score = 3
        elif re.search(r"\bamount\b", body, re.I) and not re.search(r"\btender(?:ed)?\b", body, re.I):
            score = 5
        else:
            continue
        if score < rank:
            rank = score
            labeled = body
    vendor = _vendor(text)
    pay, last4 = _pay_details(text)
    facts = {
        "vendor": vendor[:200],
        "amount": 0,
        "evidence": "",
        "date": _date(text),
        "subtotal": subtotal if subtotal is not None else "",
        "tax": tax if tax is not None else "",
        "pay": pay,
        "payLast4": last4,
        "notes": text[:500],
        "job": job,
        "source": "4090",
    }
    if labeled:
        amounts = [float(hit.replace(",", "")) for hit in money.findall(labeled)]
        if amounts:
            facts["amount"] = amounts[-1]
            facts["evidence"] = labeled[:200]
    else:
        fallback = _fallback_amount(text, money)
        if fallback:
            facts["amount"] = fallback[0]
            facts["evidence"] = fallback[1][:200]
            facts["suggested"] = True
            facts["needsReview"] = True
            facts["reviewReason"] = SUGGESTED_TOTAL
    detail = _conflict_detail(text, facts["amount"], subtotal, tax, str(facts.get("evidence") or ""))
    if detail:
        facts["amount"] = 0
        facts["needsReview"] = True
        facts["reviewReason"] = detail[:120]
        facts["evidence"] = detail[:200]
        return facts
    return _apply_subtotal_guard(facts, text)


def _region_stats(pixels: list[int], w: int, y0: int, y1: int) -> tuple[float, float]:
    vals = []
    for y in range(y0, y1):
        row = y * w
        vals.extend(pixels[row : row + w])
    n = len(vals) or 1
    return sum(vals) / n, sum(1 for v in vals if v > 200) / n


def _synthetic_folded_slip() -> tuple[list[int], int, int, int, int]:
    """Generated folded slip: shaded top (grey 180), lit footer (mean 215, 90% above 200).

    Not a photograph. A printed line sits in the shade so a footer-only crop fails the test.
    """
    w, h = 640, 1280
    pixels = [180] * (w * h)
    mid = h // 2
    mark_y = 96
    for y in range(mid, h):
        row = y * w
        for x in range(w):
            pixels[row + x] = 170 if (x + y) % 10 == 0 else 220
    for x in range(48, w - 48):
        pixels[mark_y * w + x] = 0
        pixels[(mid + 96) * w + x] = 0
    return pixels, w, h, mark_y, mid


def _bright_only_box(pixels: list[int], sw: int, sh: int, s: int, full_w: int, full_h: int):
    """The old crop: largest region brighter than a fixed 200."""
    comps = _components([p > 200 for p in pixels], sw, sh)
    if not comps:
        return (0, 0, 0, 0)
    best = max(_group_components(comps), key=lambda grp: sum(c[0] for c in grp))
    return _px_box(_span(best), s, full_w, full_h)


def _self_test_shadow() -> None:
    pixels, w, h, mark_y, mid = _synthetic_folded_slip()
    top_mean, top_above = _region_stats(pixels, w, 0, mid)
    bot_mean, bot_above = _region_stats(pixels, w, mid + 110, h)
    assert 170 <= top_mean <= 185 and top_above == 0, (top_mean, top_above)
    assert abs(bot_mean - 215) < 1 and bot_above >= 0.89, (bot_mean, bot_above)
    small, sw, sh = _downsample(pixels, w, h, 8)
    crop, paper = _sheet_boxes(small, sw, sh, 8, w, h)
    assert crop[1] <= mark_y < crop[3] and crop[3] > mid, crop
    assert _keeps_paper(_box_area(crop), _box_area(paper)), (crop, paper)
    old = _bright_only_box(small, sw, sh, 8, w, h)
    assert old[1] > mark_y, old
    assert not _keeps_paper(_box_area(old), _box_area(paper)), (old, paper, _box_area(old), _box_area(paper))
    footer = "Guest Copy\nSign Up Today\n09/25/26"
    full = (
        "THORNTONS #95\n09/25/26\n2x FIREWOOD 8.99\nSUBTOTAL 17.98\nTAX 1.08\n"
        "TOTAL 19.06\nAMEX XXXXXXXXXXX5735"
    )
    assert _transcript_misses_total(footer) and not _transcript_misses_total(full)
    assert _prefer_transcript(footer, full) == full
    calls = []

    def fake(blob):
        calls.append(blob)
        return footer if blob == b"crop" else full

    assert _read_with_retry(b"crop", b"full", fake, False) == full and calls == [b"crop", b"full"]
    calls.clear()

    def footer_only(blob):
        calls.append(blob)
        return footer

    assert _read_with_retry(b"frame", b"other", footer_only, True) == footer and calls == [b"frame"]
    calls.clear()

    def already(blob):
        calls.append(blob)
        return full

    assert _read_with_retry(b"crop", b"full", already, False) == full and calls == [b"crop"]
    facts = _facts(full, "")
    assert facts["vendor"] == "THORNTONS #95" and facts["amount"] == 19.06, facts
    assert facts["subtotal"] == 17.98 and facts["tax"] == 1.08 and facts["pay"] == "card" and facts["date"] == "2026-09-25", facts
    assert "needsReview" not in facts
    # One of the two FIREWOOD 8.99 lines was missed, so subtotal + tax is not the total.
    missed = (
        "THORNTONS #95\n09/25/26\nFIREWOOD 8.99\nSUBTOTAL 8.99\nTAX 1.08\n"
        "TOTAL 19.06\nAMEX XXXXXXXXXXX5735"
    )
    bad = _facts(missed, "")
    assert bad["amount"] == 0 and bad["tax"] == 1.08 and bad["subtotal"] == 8.99, bad
    assert bad.get("needsReview") is True and "totals do not match" in bad.get("reviewReason", ""), bad
    assert "19.06" in bad["reviewReason"] and "10.07" in bad["reviewReason"], bad
    only_sub = _facts("SHOP\nSUBTOTAL 8.99\nTAX 1.08\nCASH", "")
    assert only_sub["amount"] == 8.99 and only_sub["subtotal"] == 8.99 and "needsReview" not in only_sub, only_sub
    no_tax = _facts("THORNTONS #95\nFIREWOOD 8.99\nSUBTOTAL 8.99\nTOTAL 19.06\nVISA", "")
    assert no_tax["amount"] == 19.06 and no_tax["tax"] == "" and no_tax["subtotal"] == 8.99, no_tax
    assert "needsReview" not in no_tax
    # Pieces too far apart to merge: the largest one is under 60% of the sheet.
    sw, sh = 40, 220
    apart = [30] * (sw * sh)
    for y in range(10, 50):
        for x in range(4, 36):
            apart[y * sw + x] = 220
    for y in range(160, 200):
        for x in range(4, 36):
            apart[y * sw + x] = 220
    far_crop, far_paper = _sheet_boxes(apart, sw, sh, 1, sw, sh)
    assert not _keeps_paper(_box_area(far_crop), _box_area(far_paper)), (far_crop, far_paper)
    # A dark table around the same slip is not the sheet, and the shade stays in the crop.
    bw, bh, border = 640, 1280, 64
    framed = [35] * (bw * bh)
    for y in range(border, bh - border):
        row = y * bw
        for x in range(border, bw - border):
            framed[row + x] = 180 if y < bh // 2 else (170 if (x + y) % 10 == 0 else 220)
    fsmall, fsw, fsh = _downsample(framed, bw, bh, 8)
    fcrop, fpaper = _sheet_boxes(fsmall, fsw, fsh, 8, bw, bh)
    assert fcrop[1] < bh // 2 < fcrop[3], fcrop
    assert fcrop[0] > 0 and fcrop[1] > 0, fcrop
    assert _keeps_paper(_box_area(fcrop), _box_area(fpaper)), (fcrop, fpaper)
    try:
        from PIL import Image
    except ImportError:
        return
    im = Image.frombytes("L", (w, h), bytes(pixels)).convert("RGB")
    _cropped, cbox, pbox = _crop_image(im)
    assert cbox == crop and pbox == paper, (cbox, crop, pbox, paper)
    assert cbox[1] <= mark_y < cbox[3]


def _gpu_busy_self_test() -> None:
    """A raw 429 while a picture draws becomes the friendly wait, then the same call retries."""
    assert _gpu_wait_seconds("GPU busy making an image, about 4 s") == 4
    assert _gpu_wait_seconds("GPU busy with image, about 9 s left") == 9
    assert _gpu_wait_seconds("GPU busy with chat (gpt-oss-120b-mxfp4:latest), 1:05 elapsed") is None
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
                body = json.dumps({"message": {"content": "TOTAL 1.00"}}).encode()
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
        assert json.loads(raw.decode())["message"]["content"] == "TOTAL 1.00", raw
        assert slept == [4, 4], slept
        try:
            _read_ollama(req(), pause=lambda s: slept.append(s))
            raise AssertionError("three image waits must raise")
        except RuntimeError as e:
            assert str(e) == "GPU busy making an image, about 4 s", e
            assert "HTTP Error" not in str(e)
        try:
            _read_ollama(req(), pause=lambda _s: (_ for _ in ()).throw(AssertionError("must not retry")))
            raise AssertionError("model missing must raise")
        except RuntimeError as e:
            assert "model missing" in str(e) and "HTTP Error" not in str(e), e
    finally:
        srv.shutdown()


def _self_test() -> int:
    ace = "ACE HARDWARE #441\n2026-10-02 14:18\nTeflon tape  1.29\nSUBTOTAL  13.94\nTAX  0.84\nTOTAL  14.78\nCARD"
    f = _facts(ace, "26-7164")
    assert f["amount"] == 14.78 and f["evidence"].startswith("TOTAL"), f
    assert f["subtotal"] == 13.94 and f["tax"] == 0.84 and f["pay"] == "card", f
    assert f["date"] == "2026-10-02", f
    assert OLLAMA_LOCK == "/tmp/crok-gpu-ollama.lock"
    assert _facts("SHOP\n10/4/26\nSUBTOTAL 5.00\nCASH", "")["amount"] == 5.0
    assert _facts("SHOP\nGRAND TOTAL 9.10\nTOTAL SAVINGS 2.00\nSUBTOTAL 8.50", "")["amount"] == 9.10
    messy = (
        "Here's the text from the receipt:\n```text\n**ACE HARDWARE #441**\n2026-10-02\n"
        "| Item | Price |\n|---|---|\n| Teflon tape | 1.29 |\n**TOTAL** | 14.78\nCARD\n```\nLet me know if you need more."
    )
    c = _clean(messy)
    assert "```" not in c and "**" not in c and "|" not in c and "Here" not in c, c
    m = _facts(c, "")
    assert m["vendor"] == "ACE HARDWARE #441" and m["amount"] == 14.78 and m["pay"] == "card", m
    assert _facts(_clean("Sure! Here is the copy:\n```\nKROGER J-482\nTOTAL 12.35\nDEBIT\n```"), "")["vendor"] == "KROGER J-482"
    assert _clean("```\nOK FOODS\nREFUND -12.00\n```") == "OK FOODS\nREFUND -12.00"
    assert _clean("Okay, here's what it says:\nSHELL 4182") == "SHELL 4182"
    # Handwritten slips (4090 transcripts of job-lumber, truck-wash, parts-counter, site-lunch): the shop name
    # is a scribble, so no line may become the vendor. Total, date and pay must still be right.
    slips = [
        ("2026-10-01\nsold to job 26-7164\n12 2x4 8ft $54.00\n1 Deck screws $9.80\ntotal $63.80 cash\nreceived Mike",
         "2026-10-01", 63.80, "cash"),
        ("2026-10-04\nsold to job 26-7164\n1 Cab wash $25.00\n1 Vacuum $5.00\ntotal $30.00 cash\nreceived Frank",
         "2026-10-04", 30.00, "cash"),
        ("2026-10-06\nsold to job 26-7164\n1 Napa oil filter $12.00\n1 5 qt 15w40 $28.00\ntotal $40.00 check\nreceived Dana",
         "2026-10-06", 40.00, "check"),
        ("2026-10-08\nsold to job 26-7164\n4 Box lunches $44.00\n4 Tea $6.00\ntotal $50.00 cash\nreceived Pat",
         "2026-10-08", 50.00, "cash"),
    ]
    for slip, day, total, pay in slips:
        for wrapped in (slip, "Here's the transcription:\n```text\n" + slip.replace("total", "**total**") + "\n```"):
            h = _facts(_clean(wrapped), "26-7164")
            assert h["vendor"] == "" and h["date"] == day and h["amount"] == total and h["pay"] == pay, (wrapped, h)
    # An item name on its own line, a quantity line, a bare price or a US date is never the vendor.
    assert _vendor("Deck screws\n1 Deck screws $9.80\nTOTAL 9.80") == ""
    assert _vendor("2 x Gloves\n10/04/26\n$12.00\nTOTAL 12.00") == ""
    assert _vendor("McCOY LUMBER\n12 2x4 8ft $54.00\nTOTAL 54.00") == "McCOY LUMBER"
    # Real names that contain noise words stay; lines that are only noise do not.
    for name in ("Modern Supply", "Cardinal Hardware", "Total Wine", "Rite Aid", "TOTAL WINE & MORE #1205"):
        assert _vendor("%s\n2026-10-05 14:02\nItem 1 9.99\nTOTAL 9.99\nCARD" % name) == name, name
    for noise in ("TOTAL", "CARD TYPE: VISA", "ENTRY MODE CHIP", "AID A0000000031010", "REG 3 CASHIER 14",
                  "2026-10-07 11:03", "Sold to job 26-7164", "received Mike", "Thank you for shopping", "ITEM COUNT 3"):
        assert _vendor(noise + "\nModern Supply") == "Modern Supply", noise
    # OCR-glued / oddly spaced header lines (RapidOCR, Modalix, Tesseract) are noise, not vendors.
    for glued in ("soldtojob26-7164", "soldto job26-7164", "sold tojob26-7164", "SOLD TO: Pat Sample",
                  "Sold to job 26-7164 Sample Construction", "CASHIER: MIKE", "Received by Mike Jones Sr",
                  "Rec'd from Dana Lee Smith", "receivedDana", "received Sherry!", "REG#3 CASHIER14", "ITEMCOUNT 3",
                  "Thankyou for shopping", "PLEASE COME AGAIN"):
        assert _vendor(glued + "\nModern Supply") == "Modern Supply", glued
    assert _vendor("2026-10-01\nsoldtojob26-7164\n12 2x4 8ft $54.00\ntotal $63.80 cash\nreceivedMike") == ""
    # A negative line keeps its sign; a real bullet still loses its marker.
    assert _clean("Coupon\n- 2.00\n-$3.50\n- Gloves 4.00") == "Coupon\n- 2.00\n-$3.50\nGloves 4.00"
    # qwen3-vl may open a think block and echo the prompt. Neither becomes the vendor.
    thought = (
        "<think>\nCopy every printed line. Do not invent a number.\n</think>\n"
        + PROMPT
        + "\nACE HARDWARE #441\n2026-10-02\nSUBTOTAL 13.94\nTAX 0.84\nTOTAL 14.78\nCARD"
    )
    thought_clean = _clean(thought)
    assert "think" not in thought_clean.lower() and "invent" not in thought_clean.lower(), thought_clean
    tf = _facts(thought_clean, "")
    assert tf["vendor"] == "ACE HARDWARE #441" and tf["amount"] == 14.78 and tf["pay"] == "card", tf
    assert _clean("<think>\nThe total might be 99.99 and I should not invent") == ""
    # A long itemized slip still parses TOTAL at the end, past rules and a masked card.
    long_lines = ["HARBOR LUMBER", "2026-10-02"]
    long_lines += ["Board %d  1.25" % i for i in range(40)]
    long_lines += [
        "----------------",
        "================",
        "VISA XXXXXXXXXXXX1234",
        "SUBTOTAL  50.00",
        "TAX  3.00",
        "TOTAL  53.00",
    ]
    lf = _facts("\n".join(long_lines), "26-7164")
    assert lf["vendor"] == "HARBOR LUMBER" and lf["amount"] == 53.0, lf
    assert lf["subtotal"] == 50.0 and lf["tax"] == 3.0 and lf["pay"] == "card" and lf["date"] == "2026-10-02", lf
    assert lf["payLast4"] == "1234", lf
    # Screenshot layout: no Total label, one $ amount, Paid <month day, year>, card last-4.
    grok = (
        "Receipt from Grok xAI\n$300.00\nPaid September 9, 2026\n"
        "Download invoice Download receipt\nReceipt number 2338-3362\n"
        "Invoice number KTACVS5A-0002\nPayment method AMERICAN EXPRESS - 5735"
    )
    gf = _facts(grok, "000002-2026")
    assert gf["vendor"] == "Grok xAI" and gf["amount"] == 300.0, gf
    assert gf["date"] == "2026-09-09" and gf["pay"] == "card" and gf["payLast4"] == "5735", gf
    assert gf.get("suggested") is True and gf.get("reviewReason") == SUGGESTED_TOTAL, gf
    assert _facts("ONLINE DESK\nSeat 1 48.10\nAmount paid $48.10\nVISA", "")["amount"] == 48.10
    assert "suggested" not in _facts("ONLINE DESK\nAmount paid $48.10\nVISA", "")
    assert _facts("HARBOR SUPPLY\nBolt 4.50\nAmount due: $42.00", "")["amount"] == 42.0
    assert _facts("PARTS COUNTER\nNut 1.25\nBolt 2.50\n$18.75", "")["amount"] == 18.75
    assert _facts("MARKET\nBREAD 12.99\nMILK 3.00\nSUBTOTAL 15.99\nTAX 0.96\nTOTAL 16.95\nVISA", "")["amount"] == 16.95
    assert _vendor("Receipt from: Grok xAI\n$300.00") == "Grok xAI"
    assert _date("Paid Sept. 9, 2026") == "2026-09-09"
    # 5 read as 6: the total says 68.66, the card line and subtotal + tax say 58.65.
    misread = (
        "RIVER DRUG\n2026-10-29\nVitamin 12.00\nTissue 42.12\n"
        "SUBTOTAL 54.12\nTAX 4.53\nTOTAL 68.66\n58.65\n*1001\nUS Debit\n"
        "APPROVED# 100001\nPIN VERIFIED\nCHANGE"
    )
    clean_slip = misread.replace("TOTAL 68.66", "TOTAL 58.65")
    wrong = _facts(misread, "")
    assert wrong["amount"] == 0 and wrong.get("needsReview") is True, wrong
    assert "68.66" in wrong["reviewReason"] and "58.65" in wrong["reviewReason"], wrong
    assert "subtotal+tax 58.65" in wrong["reviewReason"] and "card 58.65" in wrong["reviewReason"], wrong
    right = _facts(clean_slip, "")
    assert right["amount"] == 58.65 and right["subtotal"] == 54.12 and right["tax"] == 4.53, right
    assert "needsReview" not in right, right
    # The sum was shifted to match the bad total. The card line still says 58.65.
    shifted = misread.replace("SUBTOTAL 54.12", "SUBTOTAL 64.13")
    card_only = _facts(shifted, "")
    assert card_only["amount"] == 0 and "card 58.65" in card_only["reviewReason"], card_only
    calls = []

    def reread(blob):
        calls.append(blob)
        return misread if blob == b"first" else clean_slip

    assert _read_with_retry(b"first", b"full", reread, False, b"sharp") == _clean(clean_slip)
    assert calls == [b"first", b"sharp"], calls
    calls.clear()

    def consistent(blob):
        calls.append(blob)
        return clean_slip

    assert _read_with_retry(b"first", b"full", consistent, False, b"sharp") == _clean(clean_slip)
    assert calls == [b"first"], calls
    calls.clear()

    def still_wrong(blob):
        calls.append(blob)
        return misread

    assert _money_inconsistent(_read_with_retry(b"first", b"full", still_wrong, False, b"sharp"))
    assert calls == [b"first", b"sharp"], calls
    body = _chat_payload("abc")
    assert body["think"] is False and body["options"]["num_predict"] == NUM_PREDICT == 3072, body
    assert "Do not invent a number" in body["messages"][0]["content"]
    assert "starting with the shop name" in body["messages"][0]["content"]
    assert _DEFAULT_MODEL == "qwen3-vl:30b-a3b-instruct"
    _self_test_shadow()
    _gpu_busy_self_test()
    try:
        from PIL import Image, ImageDraw
    except ImportError:
        print("self-test ok (PIL missing: rotation check skipped)")
        return 0
    im = Image.new("RGB", (640, 400), "white")
    d = ImageDraw.Draw(im)
    for i, line in enumerate(["ACE HARDWARE 441", "2026-10-02 14:18", "Teflon tape     1.29",
                              "Hose clamp      5.67", "SUBTOTAL       13.94", "TAX             0.84",
                              "TOTAL          14.78", "CARD"]):
        d.text((30, 30 + i * 42), line, fill="black")
    assert not _sideways(im), "wide upright slip would be turned"
    assert _sideways(im.rotate(90, expand=True)) and _sideways(im.rotate(-90, expand=True))
    _lease_self_test()
    print("self-test ok")
    return 0


def main() -> int:
    if "--self-test" in sys.argv[1:]:
        return _self_test()
    if not TOKEN:
        print("Set UPS_INGEST_TOKEN")
        return 1
    own = _lock(OWN_LOCK)
    if own is None:
        print("already reading a receipt")
        return 0
    shared = _lock(OLLAMA_LOCK)
    if shared is None:
        print("4090 is on another job")
        return 0
    global LEASE
    lease, why = _take_lease()
    if lease is None:
        # Checked before claiming: a refused lease leaves the job queued.
        print('4090 busy with chat; lease refused, receipt left queued' if why == "busy" else "not claiming: " + why)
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
        code, body = _req(desk + "/api/edgekit-queue", timeout=40, token=token)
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
    if job.get("empty"):
        busy = str(job.get("busyWith") or "")
        print("waiting for GPU (busy with %s)" % busy if busy else "empty")
        return 0
    doc_id = int(job["id"])
    shop_id = str(job.get("shopId") or "")
    claim = str(job.get("claim") or "")
    print("claim", doc_id, job.get("filename"), job.get("jobNumber"))
    try:
        raw = base64.b64decode(job.get("image") or "")
        text = _copy(raw)
        facts = _facts(text, str(job.get("jobNumber") or ""))
        print(text[:800] or "(no transcript)")
        if not facts["vendor"]:
            # /api/edgekit-queue has no review flag; an empty vendor leaves the pick to a person.
            print("no clean vendor line; sent empty vendor for a person to pick")
        payload = json.dumps({"id": doc_id, "shopId": shop_id, "facts": facts, "raw": text, "claim": claim}).encode()
    except Exception as e:
        payload = json.dumps({"id": doc_id, "shopId": shop_id, "error": str(e)[:400], "claim": claim}).encode()
        print("read fail", e)
    code, body = _req(desk + "/api/edgekit-queue", data=payload, timeout=40, token=token)
    print("result", code, body[:200])
    return 2 if code == 200 else 1


if __name__ == "__main__":
    sys.exit(main())

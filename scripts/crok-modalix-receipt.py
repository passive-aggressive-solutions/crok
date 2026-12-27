#!/usr/bin/env python3
"""Read expense receipts on the EdgeKit Modalix and post the result to CROK.

Long-running loop (systemd: crok-modalix-receipt.service). Each pass:
  GET  $CROK_URL/api/edgekit-queue?device=edgekit   -> next receipt (peek in shadow mode, claim in live mode)
  prep the photo (find the paper, turn it only if the text runs sideways)
  OCR with RapidOCR (PaddleOCR PP-OCR det+rec as ONNX, Apache-2.0) on the ARM CPU
  parse vendor/date/subtotal/tax/total/pay with rules, run the gate
  POST $CROK_URL/api/edgekit-queue  {id, device:"edgekit", facts, raw, confidence, pass, why, ms}
The server does not hand receipts to this worker. The 4090 reads them. A poll comes back empty.

Env (from /etc/crok-ingest.env): UPS_INGEST_TOKEN or INGEST_TOKEN, CROK_URL (default https://crok.us.com),
CROK_RECEIPT_IDLE_SEC (default 10).

  crok-modalix-receipt.py               run the loop
  crok-modalix-receipt.py --once        one pass, then exit
  crok-modalix-receipt.py --file X.jpg  read a local photo, print the result, post nothing
  crok-modalix-receipt.py --self-test   parser and gate checks (no OCR, no network)
"""
from __future__ import annotations

import base64
import io
import json
import os
import re
import signal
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

VERSION = "crok-modalix-receipt/1"
CROK = (os.environ.get("CROK_URL") or "https://crok.us.com").rstrip("/")
TOKEN = (os.environ.get("UPS_INGEST_TOKEN") or os.environ.get("INGEST_TOKEN") or "").strip()
IDLE = max(2.0, float(os.environ.get("CROK_RECEIPT_IDLE_SEC") or 10))
MIN_OCR_CONF = 0.6
PAY = ("card", "debit", "cash", "check")
MONEY = re.compile(r"\$?\s*(\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})")
_stop = False


# ---------------------------------------------------------------- image prep

def _pieces(im):
    """Largest white region, including pieces a fold split apart."""
    g = im.convert("L")
    w, h = g.size
    s = 8
    sw, sh = max(1, w // s), max(1, h // s)
    small = g.resize((sw, sh))
    px = small.load()
    mask = [[px[x, y] > 200 for x in range(sw)] for y in range(sh)]
    seen = [[False] * sw for _ in range(sh)]
    comps = []
    for y in range(sh):
        for x in range(sw):
            if seen[y][x] or not mask[y][x]:
                continue
            q = deque([(x, y)])
            seen[y][x] = True
            minx = maxx = x
            miny = maxy = y
            area = 0
            while q:
                cx, cy = q.popleft()
                area += 1
                minx, maxx = min(minx, cx), max(maxx, cx)
                miny, maxy = min(miny, cy), max(maxy, cy)
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < sw and 0 <= ny < sh and not seen[ny][nx] and mask[ny][nx]:
                        seen[ny][nx] = True
                        q.append((nx, ny))
            if area > 400:
                comps.append([area, minx, miny, maxx, maxy])
    if not comps:
        return im
    gap = 50
    parent = list(range(len(comps)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def near(a, b):
        return not (a[3] + gap < b[1] or b[3] + gap < a[1] or a[4] + gap < b[2] or b[4] + gap < a[2])

    for i in range(len(comps)):
        for j in range(i + 1, len(comps)):
            if near(comps[i], comps[j]):
                parent[find(j)] = find(i)
    groups = {}
    for i, c in enumerate(comps):
        groups.setdefault(find(i), []).append(c)
    best = max(groups.values(), key=lambda grp: sum(c[0] for c in grp))
    minx = min(c[1] for c in best)
    miny = min(c[2] for c in best)
    maxx = max(c[3] for c in best)
    maxy = max(c[4] for c in best)
    return im.crop((max(0, (minx - 2) * s), max(0, (miny - 2) * s), min(w, (maxx + 3) * s), min(h, (maxy + 3) * s)))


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


def sideways(im) -> bool:
    rows, cols = _blank_runs(im)
    return cols > rows


def _ink_top(im) -> int:
    g = im.convert("L")
    w, h = g.size
    band = g.crop((int(w * 0.04), int(h * 0.04), max(int(w * 0.04) + 1, int(w * 0.96)), max(2, h // 4)))
    return sum(band.histogram()[:110])


def upright(image: bytes):
    from PIL import Image, ImageOps

    im = ImageOps.exif_transpose(Image.open(io.BytesIO(image))).convert("RGB")
    paper = _pieces(im)
    if sideways(paper):
        cw = paper.rotate(-90, expand=True)
        ccw = paper.rotate(90, expand=True)
        paper = cw if _ink_top(cw) >= _ink_top(ccw) else ccw
    paper.thumbnail((1600, 1600))
    return paper


# ---------------------------------------------------------------- OCR

_ENGINE = None


def ocr(image_bytes: bytes) -> tuple[str, list[float]]:
    global _ENGINE
    from rapidocr_onnxruntime import RapidOCR

    if _ENGINE is None:
        _ENGINE = RapidOCR()
    paper = upright(image_bytes)
    buf = io.BytesIO()
    paper.save(buf, format="JPEG", quality=92)
    res, _ = _ENGINE(buf.getvalue())
    items = []
    for box, text, conf in res or []:
        ys = [p[1] for p in box]
        xs = [p[0] for p in box]
        items.append(((min(ys) + max(ys)) / 2, max(ys) - min(ys), min(xs), str(text), float(conf)))
    items.sort()
    lines, cur = [], []
    for it in items:
        if cur and abs(it[0] - cur[-1][0]) > 0.5 * max(it[1], cur[-1][1]):
            lines.append(cur)
            cur = []
        cur.append(it)
    if cur:
        lines.append(cur)
    out, confs = [], []
    for ln in lines:
        ln.sort(key=lambda t: t[2])
        out.append("  ".join(t[3] for t in ln))
        confs.append(min(t[4] for t in ln))
    return "\n".join(out), confs


# ---------------------------------------------------------------- parse + gate

def iso_date(text: str) -> str:
    m = re.search(r"(20\d{2})[-/.](\d{1,2})[-/.](\d{2})", text) or re.search(r"(20\d{2})[-/.](\d{1,2})[-/.](\d)(?!\d)", text)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        m = re.search(r"\b(\d{1,2})/(\d{1,2})/(\d{4}|\d{2})\b", text)
        if not m:
            return ""
        mo, d, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
        y = y + 2000 if y < 100 else y
    import datetime

    try:
        return datetime.date(y, mo, d).isoformat()
    except ValueError:
        return ""


def clean_vendor(raw: str) -> str:
    s = re.sub(r"\s+", " ", raw or "").strip()
    s = re.sub(r"(?<=[A-Za-z])0(?=[A-Za-z])|(?<=[A-Za-z]{2})0\b|\b0(?=[A-Za-z]{2})", "O", s)
    s = re.sub(r"(?<=\d)(?=[A-Za-z]{3})|(?<=[A-Za-z]{3})(?=\d)", " ", s)
    return re.sub(r"\s+", " ", s).strip()[:200]


def vendor_legible(v: str) -> bool:
    v = (v or "").strip()
    if len(v) < 3 or not re.search(r"[A-Za-z]{3,}", v):
        return False
    chars = v.replace(" ", "")
    if sum(c.isalpha() for c in chars) < 0.6 * len(chars):
        return False
    return not re.search(r"sold\s*to|received|\btotal\b|\bsubtotal\b", v, re.I)


def _amt(line: str):
    hits = MONEY.findall(line)
    return float(hits[-1].replace(",", "")) if hits else None


def parse(text: str) -> dict:
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    low = text.lower()
    f = {"kind": "", "vendor": "", "date": "", "subtotal": None, "tax": None, "total": None, "pay": "", "evidence": ""}
    f["kind"] = "handwritten" if re.search(r"sold\s*to\s*job|received\s*\w+", low) else "printed"
    f["date"] = iso_date(text)
    sub = tax = tot = None
    for ln in lines:
        ll = ln.lower()
        a = _amt(ln)
        if a is None:
            continue
        if re.search(r"sub\s*-?\s*total", ll):
            sub = a
        elif re.search(r"\btax\b", ll):
            tax = a
        elif re.search(r"(total|amount\s*due|balance\s*due|grand)", ll) and not re.search(r"sav|discount|change|coupon", ll):
            tot = a
            f["evidence"] = ln[:200]
    if sub is None and tot is not None:
        sub = round(tot - (tax or 0), 2)
    if tax is None and sub is not None and tot is not None:
        tax = round(tot - sub, 2)
    f["subtotal"], f["tax"], f["total"] = sub, tax, tot
    w = r"(?<![a-z])"
    if re.search(w + r"debit", low):
        f["pay"] = "debit"
    elif re.search(w + r"cash(?![a-z])", low):
        f["pay"] = "cash"
    elif re.search(w + r"(che(ck|que)|chk)(?![a-z])", low):
        f["pay"] = "check"
    elif re.search(w + r"(card|visa|mastercard|amex|discover|credit|chip|contactless)", low):
        f["pay"] = "card"
    skip = re.compile(r"\d{4}-\d|sold\s*to|received|reg\b|cashier|total|tax|receipt|thank", re.I)
    for ln in lines[:3]:
        if re.search(r"[A-Za-z]{3}", ln) and not skip.search(ln) and not MONEY.search(ln):
            f["vendor"] = clean_vendor(ln)
            break
    return f


def gate(f: dict, confs: list[float], text: str) -> tuple[float, bool, list[str]]:
    why = []
    tot = f.get("total")
    if not tot or tot <= 0:
        why.append("no total")
    else:
        compact = re.sub(r"[^0-9.]", "", text)
        if "%.2f" % tot not in text and "%.2f" % tot not in compact:
            why.append("total not in the text")
    sub, tax = f.get("subtotal"), f.get("tax")
    if sub is None or tax is None:
        why.append("missing subtotal or tax")
    elif tot and abs(sub + tax - tot) > 0.011:
        why.append("subtotal+tax!=total")
    if not f.get("date"):
        why.append("no date")
    if f.get("pay") not in PAY:
        why.append("no pay method")
    if not vendor_legible(f.get("vendor", "")):
        why.append("vendor illegible")
    if confs and min(confs) < MIN_OCR_CONF:
        why.append("low OCR conf %.2f" % min(confs))
    conf = max(0.0, 1.0 - 0.25 * len(why))
    return conf, not why, why


def read_receipt(image_bytes: bytes) -> dict:
    t0 = time.time()
    text, confs = ocr(image_bytes)
    f = parse(text)
    conf, ok, why = gate(f, confs, text)
    return {"facts": f, "raw": text[:4000], "confidence": conf, "pass": ok, "why": why,
            "ms": int((time.time() - t0) * 1000), "version": VERSION}


# ---------------------------------------------------------------- CROK

def _req(url: str, data: bytes | None = None, timeout: int = 60):
    headers = {"Authorization": "Bearer " + TOKEN}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = crok_http.request(url, data=data, method="POST" if data is not None else "GET", headers=headers, sender="modalix-receipt")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def one_pass() -> str:
    code, body = _req(CROK + "/api/edgekit-queue?device=edgekit", timeout=60)
    if code != 200:
        raise RuntimeError("queue HTTP %s %s" % (code, body[:200]))
    job = json.loads(body.decode() or "{}")
    if job.get("empty"):
        return "empty (%s)" % job.get("mode", "?")
    doc_id = int(job["id"])
    try:
        out = read_receipt(base64.b64decode(job.get("image") or ""))
        payload = {"id": doc_id, "shopId": str(job.get("shopId") or ""), "device": "edgekit", **out}
    except Exception as e:  # report and let the server route it
        payload = {"id": doc_id, "shopId": str(job.get("shopId") or ""), "device": "edgekit", "error": ("%s: %s" % (type(e).__name__, e))[:400], "version": VERSION}
    code, body = _req(CROK + "/api/edgekit-queue", data=json.dumps(payload).encode(), timeout=60)
    f = payload.get("facts") or {}
    return "doc %s %s total=%s pass=%s %sms -> HTTP %s %s" % (
        doc_id, "claimed" if job.get("claimed") else "peek", f.get("total"), payload.get("pass"),
        payload.get("ms"), code, body[:160].decode(errors="replace"))


def loop() -> int:
    def _term(*_):
        global _stop
        _stop = True

    signal.signal(signal.SIGTERM, _term)
    signal.signal(signal.SIGINT, _term)
    back = IDLE
    print("%s -> %s every %ss when idle" % (VERSION, CROK, IDLE), flush=True)
    while not _stop:
        try:
            msg = one_pass()
            print(msg, flush=True)
            back = IDLE
            wait = IDLE if msg.startswith("empty") else 0.5
        except Exception as e:
            print("error:", e, flush=True)
            back = min(back * 2, 120)
            wait = back
        end = time.time() + wait
        while not _stop and time.time() < end:
            time.sleep(0.5)
    return 0


# ---------------------------------------------------------------- self-test

def self_test() -> int:
    ace = "ACE HARDWARE #441\n2026-10-0214:18\nREG 3CASHIER 14\n2in Pvc coupling  6.98\nTeflon tape  1.29\nHoseclamp  5.67\nSUBTOTAL  13.94\nTAX  0.84\nTOTAL  14.78\nCARD"
    office = "OFFICEDEP0T #2201\n2026-10-0516:55\nREG 3  CASHIER14\nCopy paper case  42.99\nSUBTOTAL  64.76\nTAX  3.89\nTOTAL  68.65\nCARD"
    lunch = "2026-10-08\nsoldtojob26-7164\n4 Box lunches $44.00\n4Tea$6.00\ntotal$50.00cash\nreceived Pat"
    f = parse(ace)
    assert f["vendor"] == "ACE HARDWARE #441", f
    assert f["date"] == "2026-10-02" and f["subtotal"] == 13.94 and f["tax"] == 0.84 and f["total"] == 14.78, f
    assert f["pay"] == "card" and f["kind"] == "printed", f
    assert gate(f, [0.9], ace)[1] is True
    f = parse(office)
    assert f["vendor"] == "OFFICEDEPOT #2201", f
    assert gate(f, [0.9], office)[1] is True
    f = parse(lunch)
    assert f["kind"] == "handwritten" and f["total"] == 50.0 and f["pay"] == "cash" and f["date"] == "2026-10-08", f
    assert f["subtotal"] == 50.0 and f["tax"] == 0.0, f
    conf, ok, why = gate(f, [0.9], lunch)
    assert not ok and why == ["vendor illegible"], why
    bad = dict(parse(ace), total=15.78)
    assert "subtotal+tax!=total" in gate(bad, [0.9], ace)[2]
    assert "low OCR conf 0.40" in gate(parse(ace), [0.4], ace)[2]
    assert clean_vendor("SHELL  4182BARDSTOWN") == "SHELL 4182 BARDSTOWN"
    assert iso_date("10/4/26") == "2026-10-04" and iso_date("2026-02-30") == ""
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
    assert not sideways(im), "upright slip read as sideways"
    assert sideways(im.rotate(90, expand=True)), "sideways slip not caught"
    assert sideways(im.rotate(-90, expand=True)), "sideways slip not caught"
    print("self-test ok")
    return 0


def main(argv: list[str]) -> int:
    if "--self-test" in argv:
        return self_test()
    if "--file" in argv:
        path = argv[argv.index("--file") + 1]
        print(json.dumps(read_receipt(open(path, "rb").read()), indent=2))
        return 0
    if not TOKEN:
        print("Set UPS_INGEST_TOKEN (in /etc/crok-ingest.env)")
        return 1
    if "--once" in argv:
        print(one_pass())
        return 0
    return loop()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

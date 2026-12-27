"""LAN photo desk: file picker -> Modalix VLM -> /api/expense."""
from __future__ import annotations

import json
import os
import re
import sys
import urllib.request
from html import escape as _esc
from pathlib import Path

_here = str(Path(__file__).resolve().parent)
if _here not in sys.path:
    sys.path.insert(0, _here)
import crok_http

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import HTMLResponse

router = APIRouter()


def _token() -> str:
    return (os.environ.get("UPS_INGEST_TOKEN") or os.environ.get("INGEST_TOKEN") or "").strip()


def _lan_only(request: Request) -> None:
    ip = (
        request.headers.get("x-real-ip")
        or (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
        or (request.client.host if request.client else "")
    )
    if ip.startswith(".".join(("192", "168", ""))) or ip.startswith("10.") or ip.startswith("127.") or ip in ("::1",):
        return
    raise HTTPException(403, "expense desk is LAN only")


def _jobs() -> list:
    from lan_expense import _find_job
    return _find_job("%")


def _vlm(image: bytes, filename: str, job: str) -> dict:
    """Receipt photos are not read here. The 4090 queue copies them."""
    raise HTTPException(409, "Photo receipts are read on the 4090. Leave the file queued.")


def _hang(facts: dict) -> dict:
    tok = _token()
    if not tok:
        raise HTTPException(503, "UPS_INGEST_TOKEN missing")
    req = crok_http.request(
        "http://127.0.0.1:8000/api/expense",
        data=json.dumps(facts).encode(),
        method="POST",
        headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json"},
        sender="lan-desk",
    )
    return json.loads(urllib.request.urlopen(req, timeout=20).read().decode())


def _page(msg: str = "", hang: dict | None = None) -> str:
    opts = "".join(
        "<option value='%s'>%s · %s</option>" % (_esc(j["number"]), _esc(j["number"]), _esc(j.get("name") or ""))
        for j in _jobs()
    )
    result = ""
    if hang:
        result = "<div class='ok'>Posted %s · $%s · job %s</div>" % (
            _esc(hang.get("vendor") or ""),
            _esc(str(hang.get("amount") or "")),
            _esc(hang.get("job") or ""),
        )
    if msg:
        result += "<div class='err'>%s</div>" % _esc(msg)
    return (
        "<!doctype html><html><head><meta charset='utf-8'>"
        "<meta name='viewport' content='width=device-width,initial-scale=1'>"
        "<title>Expense</title><style>"
        "body{font:15px/1.4 system-ui,sans-serif;background:#12141a;color:#e8eaef;margin:0;padding:24px}"
        "label{display:block;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#9aa3b2;margin:12px 0 6px}"
        "select,input,button{font:inherit;width:100%;max-width:28rem;box-sizing:border-box}"
        "select,input{background:#1c2028;color:#e8eaef;border:1px solid #3a4150;padding:.55rem .7rem}"
        "button{margin-top:16px;background:#d7a13a;color:#12141a;border:0;padding:.65rem 1rem;font-weight:700;cursor:pointer;max-width:12rem}"
        ".ok{margin-top:16px;color:#8fd18f}.err{margin-top:16px;color:#f0a0a0}"
        "h1{font-size:1.6rem;margin:0 0 .3rem}p{color:#9aa3b2;max-width:36rem}"
        "</style></head><body>"
        "<p>Receipts are read in CROK on the 4090.</p><h1>Expense to a job</h1>"
        "<p>The receipt you select in Browse is the file. No scp. No path typing.</p>"
        "<form method='post' action='/expense' enctype='multipart/form-data'>"
        "<label>Job this expense is to</label>"
        "<select name='job' required><option value=''>Select job</option>"
        + opts
        + "</select><label>Receipt (photo)</label>"
        "<input type='file' name='receipt' accept='image/*' required>"
        "<button type='submit'>Add</button></form>"
        + result
        + "</body></html>"
    )


@router.get("/expense")
def desk_get(request: Request):
    _lan_only(request)
    return HTMLResponse(_page())


@router.post("/expense")
async def desk_post(request: Request, job: str = Form(...), receipt: UploadFile = File(...)):
    _lan_only(request)
    raw = await receipt.read()
    if not raw:
        return HTMLResponse(_page("No file selected."), status_code=400)
    try:
        facts = _vlm(raw, receipt.filename or "receipt.jpg", job.strip())
        hang = _hang(facts)
    except HTTPException as e:
        return HTMLResponse(_page(str(e.detail)), status_code=e.status_code)
    except Exception as e:
        return HTMLResponse(_page(str(e)), status_code=500)
    return HTMLResponse(_page(hang=hang))


def mount_lan_desk(app) -> None:
    app.include_router(router)

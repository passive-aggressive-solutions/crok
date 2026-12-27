"""LAN expense door: Modalix JSON onto an estimate job."""
from __future__ import annotations

import base64
import json
import os
import re
import sys
from datetime import datetime
from html import escape as _esc
from pathlib import Path

_here = str(Path(__file__).resolve().parent)
if _here not in sys.path:
    sys.path.insert(0, _here)
import crok_http

from fastapi import APIRouter, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import HTMLResponse, JSONResponse

router = APIRouter()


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
        create table if not exists lan_expenses (
          id serial primary key,
          project_id int,
          job_number text not null default '',
          vendor text not null default '',
          amount double precision not null default 0,
          tax double precision not null default 0,
          spent_on date,
          invoice text not null default '',
          notes text not null default '',
          facts text not null default '{}',
          source text not null default 'edgekit',
          matched boolean not null default false,
          created_at timestamptz not null default now()
        )
        """
    )


def _money(v) -> float:
    if v is None or v == "":
        return 0.0
    s = re.sub(r"[^0-9.-]", "", str(v))
    try:
        return float(s)
    except ValueError:
        return 0.0


def _date(v):
    if not v:
        return None
    s = str(v).strip()
    for fmt in ("%Y-%m-%d", "%m/%d/%Y", "%m/%d/%y", "%B %d, %Y", "%b %d, %Y", "%d %B %Y"):
        try:
            return datetime.strptime(s.replace("  ", " "), fmt).date()
        except ValueError:
            continue
    return None


def _job_keys(body: dict) -> str:
    for k in ("job", "jobNumber", "job_number", "jobGuess", "number"):
        v = body.get(k)
        if v is not None and str(v).strip() and str(v).strip() not in ("1", "unknown"):
            return str(v).strip()
    return ""


def _project_table() -> str:
    from sqlalchemy import text
    with _engine().begin() as conn:
        rows = conn.execute(
            text(
                "select table_name from information_schema.tables "
                "where table_schema = 'public' and table_name in ('project','projects')"
            )
        ).fetchall()
    names = {r[0] for r in rows}
    if "project" in names:
        return "project"
    if "projects" in names:
        return "projects"
    return ""


def _find_job(q: str) -> list:
    tbl = _project_table()
    if not tbl or not q:
        return []
    like = "%" + q + "%"
    from sqlalchemy import text
    sql = (
        "select id, number, coalesce(name,'') as name "
        "from %s where number = :q or number ilike :like or coalesce(name,'') ilike :like "
        "order by id desc limit 8" % tbl
    )
    with _engine().begin() as conn:
        rows = conn.execute(text(sql), {"q": q, "like": like}).mappings().all()
    return [{"id": r["id"], "number": r["number"], "name": r["name"]} for r in rows]


def _save_expense(facts: dict) -> dict:
    _ensure()
    job = _job_keys(facts)
    hits = _find_job(job)
    exact = next((h for h in hits if h["number"] == job), hits[0] if len(hits) == 1 else None)
    vendor = str(facts.get("vendor") or "")[:200]
    amount = _money(facts.get("amount"))
    tax = _money(facts.get("tax"))
    spent = _date(facts.get("date") or facts.get("spentOn") or facts.get("spent_on"))
    invoice = str(facts.get("invoice") or "")[:120]
    notes = str(facts.get("notes") or facts.get("summary") or "")[:2000]
    payload = json.dumps(facts, default=str)
    pid = exact["id"] if exact else None
    matched = bool(exact)
    row = _exec(
        """
        insert into lan_expenses
          (project_id, job_number, vendor, amount, tax, spent_on, invoice, notes, facts, source, matched)
        values
          (:pid, :job, :vendor, :amount, :tax, :spent, :invoice, :notes, :facts, :src, :matched)
        returning id
        """,
        {
            "pid": pid,
            "job": job or (exact["number"] if exact else ""),
            "vendor": vendor,
            "amount": amount,
            "tax": tax,
            "spent": spent,
            "invoice": invoice,
            "notes": notes,
            "facts": payload,
            "src": str(facts.get("source") or "edgekit")[:32],
            "matched": matched,
        },
    )
    eid = row.scalar()
    return {
        "ok": True,
        "id": eid,
        "matched": matched,
        "projectId": pid,
        "job": exact["number"] if exact else job,
        "jobName": exact["name"] if exact else "",
        "vendor": vendor,
        "amount": amount,
        "candidates": hits[:5],
        "facts": facts,
    }


@router.post("/api/expense")
async def expense_post(request: Request, authorization: str | None = Header(default=None)):
    _auth(authorization)
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(400, "JSON object required")
    facts = body.get("facts") if isinstance(body.get("facts"), dict) else body
    return JSONResponse(_save_expense(facts))


@router.get("/api/expense")
def expense_list(job: str = "", authorization: str | None = Header(default=None)):
    _auth(authorization)
    _ensure()
    from sqlalchemy import text
    sql = "select id, project_id, job_number, vendor, amount, tax, spent_on, invoice, notes, matched, created_at from lan_expenses"
    params = {}
    if job:
        sql += " where job_number = :job or job_number ilike :like"
        params = {"job": job, "like": "%" + job + "%"}
    sql += " order by id desc limit 50"
    with _engine().begin() as conn:
        rows = conn.execute(text(sql), params).mappings().all()
    out = []
    for r in rows:
        rec = dict(r)
        if rec.get("spent_on") is not None:
            rec["spent_on"] = rec["spent_on"].isoformat()
        if rec.get("created_at") is not None:
            rec["created_at"] = rec["created_at"].isoformat()
        out.append(rec)
    return {"ok": True, "items": out}


@router.get("/api/expense/jobs")
def expense_jobs(q: str = Query(default=""), authorization: str | None = Header(default=None)):
    _auth(authorization)
    return {"ok": True, "items": _find_job(q.strip()) if q.strip() else _find_job("%")[:20]}


def _lan_only(request: Request) -> None:
    ip = (
        request.headers.get("x-real-ip")
        or (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
        or (request.client.host if request.client else "")
    )
    if ip.startswith(".".join(("192", "168", ""))) or ip.startswith("10.") or ip.startswith("127.") or ip in ("::1",):
        return
    raise HTTPException(403, "expense desk is LAN only")


def _vlm_read(image: bytes, filename: str, job: str) -> dict:
    """Receipt photos are not read here. The 4090 queue copies them."""
    raise HTTPException(409, "Photo receipts are read on the 4090. Leave the file queued.")


def _jobs_recent() -> list:
    tbl = _project_table()
    if not tbl:
        return []
    from sqlalchemy import text
    sql = "select id, number, coalesce(name,'') as name from %s order by id desc limit 40" % tbl
    with _engine().begin() as conn:
        rows = conn.execute(text(sql)).mappings().all()
    return [{"id": r["id"], "number": r["number"], "name": r["name"]} for r in rows]


def _desk_html(msg: str = "", hang: dict | None = None) -> str:
    jobs = _jobs_recent()
    opts = "\n".join(
        '<option value="%s">%s · %s</option>'
        % (_esc(j["number"]), _esc(j["number"]), _esc(j["name"]))
        for j in jobs
    )
    result = ""
    if hang:
        result = (
            '<div class="ok">Posted %s · id %s · $%s · job %s %s</div>'
            % (
                _esc(hang.get("vendor") or ""),
                _esc(str(hang.get("id") or "")),
                _esc(str(hang.get("amount") or "")),
                _esc(hang.get("job") or ""),
                "matched" if hang.get("matched") else "UNMATCHED",
            )
        )
    if msg:
        result += '<div class="err">%s</div>' % _esc(msg)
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
        "<p>Add a receipt to a job.</p>"
        "<h1>Expense</h1>"
        "<p>Receipts are read in CROK on the 4090. This page does not send the photo to the Modalix.</p>"
        "<form method='post' action='/expense' enctype='multipart/form-data'>"
        "<label>Job this expense is to</label>"
        "<select name='job' required><option value=''>Select job</option>"
        + opts
        + "</select>"
        "<label>Receipt (photo)</label>"
        "<input type='file' name='receipt' accept='image/*' required>"
        "<button type='submit'>Add</button></form>"
        + result
        + "</body></html>"
    )


@router.get("/expense", response_class=HTMLResponse)
def expense_desk(request: Request):
    _lan_only(request)
    return HTMLResponse(_desk_html())


@router.post("/expense", response_class=HTMLResponse)
async def expense_desk_post(
    request: Request,
    job: str = Form(...),
    receipt: UploadFile = File(...),
):
    _lan_only(request)
    raw = await receipt.read()
    if not raw:
        return HTMLResponse(_desk_html("No file selected."), status_code=400)
    if len(raw) > 8 * 1024 * 1024:
        return HTMLResponse(_desk_html("Receipt is over 8 MB."), status_code=400)
    try:
        facts = _vlm_read(raw, receipt.filename or "receipt.jpg", job.strip())
        hang = _save_expense(facts)
    except HTTPException as e:
        return HTMLResponse(_desk_html(str(e.detail)), status_code=e.status_code)
    except Exception as e:
        return HTMLResponse(_desk_html(str(e)), status_code=500)
    return HTMLResponse(_desk_html(hang=hang))


@router.post("/api/expense/read")
async def expense_read(request: Request, authorization: str | None = Header(default=None)):
    _auth(authorization)
    body = await request.json()
    if not isinstance(body, dict):
        raise HTTPException(400, "JSON object required")
    job = str(body.get("job") or "").strip()
    if not job:
        raise HTTPException(400, "job is required")
    b64 = str(body.get("image") or body.get("base64") or "")
    if not b64:
        raise HTTPException(400, "image base64 is required")
    try:
        raw = base64.b64decode(b64)
    except Exception:
        raise HTTPException(400, "bad image")
    facts = _vlm_read(raw, str(body.get("filename") or "receipt.jpg"), job)
    return JSONResponse(_save_expense(facts))


def mount_lan_expense(app) -> None:
    app.include_router(router)

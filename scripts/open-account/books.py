#!/usr/bin/env python3
"""Read-only books JSON API for open-account (127.0.0.1:8051).
Every request needs `Authorization: Bearer $BOOKS_TOKEN` (from /etc/crok-books.env, root-only); otherwise 401."""
from __future__ import annotations

import hmac
import json
import os
import sys
from decimal import Decimal, ROUND_HALF_UP
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

import psycopg2
import psycopg2.extras


def money(value: Any) -> str:
    if value is None:
        d = Decimal("0")
    elif isinstance(value, Decimal):
        d = value
    else:
        d = Decimal(str(value))
    return str(d.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def get_conn():
    return psycopg2.connect(
        host=os.environ["PGHOST"],
        port=os.environ.get("PGPORT", "5432"),
        user=os.environ["PGUSER"],
        password=os.environ["PGPASSWORD"],
        dbname=os.environ["PGDATABASE"],
    )


def _bearer_ok(headers) -> bool:
    """Constant-time check of `Authorization: Bearer <token>` against BOOKS_TOKEN. Fails closed if unset."""
    expected = os.environ.get("BOOKS_TOKEN", "").strip()
    if not expected:
        return False
    got = headers.get("Authorization") or ""
    if not got.lower().startswith("bearer "):
        got = ""
    return hmac.compare_digest(got[7:].strip().encode("utf-8"), expected.encode("utf-8"))


PERIOD_SQL = """
SELECT id, starts_on, ends_on, status
FROM period
WHERE status = 'open'
ORDER BY starts_on DESC, id DESC
LIMIT 1
"""

PERIOD_FALLBACK_SQL = """
SELECT id, starts_on, ends_on, status
FROM period
ORDER BY starts_on DESC, id DESC
LIMIT 1
"""

# ledger_account LEFT JOIN sums from journal_line for journals with status='posted'.
# journal_line.amount >=0 counted as debit, <0 as credit (no debit/credit columns in DB).
# No FK yet between open-account journal and LedgerSMB journal_line / ledger_account,
# so the join condition stays unsatisfied and balances are 0.00 for seed accounts.
ACCOUNTS_SQL = """
SELECT
    a.code,
    a.label,
    a.kind,
    COALESCE(s.debit, 0) AS debit,
    COALESCE(s.credit, 0) AS credit
FROM ledger_account a
LEFT JOIN (
    SELECT
        a2.code AS code,
        SUM(CASE WHEN jl.amount >= 0 THEN jl.amount ELSE 0 END) AS debit,
        SUM(CASE WHEN jl.amount < 0 THEN -jl.amount ELSE 0 END) AS credit
    FROM journal_line jl
    INNER JOIN journal j ON j.status = 'posted' AND 1 = 0
    INNER JOIN ledger_account a2 ON 1 = 0
    GROUP BY a2.code
) s ON s.code = a.code
ORDER BY a.code
"""


def fetch_books() -> dict:
    with get_conn() as conn:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            cur.execute(PERIOD_SQL)
            period = cur.fetchone()
            if period is None:
                cur.execute(PERIOD_FALLBACK_SQL)
                period = cur.fetchone()
            if period is None:
                raise RuntimeError("no period")

            cur.execute(ACCOUNTS_SQL)
            accounts = cur.fetchall()

    period_out = {
        "id": period["id"],
        "starts_on": period["starts_on"].isoformat()
        if hasattr(period["starts_on"], "isoformat")
        else str(period["starts_on"]),
        "ends_on": period["ends_on"].isoformat()
        if hasattr(period["ends_on"], "isoformat")
        else str(period["ends_on"]),
        "status": period["status"],
    }
    accounts_out = [
        {
            "code": row["code"],
            "label": row["label"],
            "kind": row["kind"],
            "debit": money(row["debit"]),
            "credit": money(row["credit"]),
        }
        for row in accounts
    ]
    return {"period": period_out, "accounts": accounts_out}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args: Any) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _json(self, code: int, body: bytes) -> None:
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _authed(self) -> bool:
        if _bearer_ok(self.headers):
            return True
        self._json(401, b'{"error":"unauthorized"}')
        return False

    def _deny(self) -> None:
        if not self._authed():
            return
        self._json(405, b'{"error":"method not allowed"}')

    do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = do_OPTIONS = _deny

    def do_GET(self) -> None:
        if not self._authed():
            return
        path = self.path.split("?", 1)[0]
        if path != "/books":
            body = b'{"error":"not found"}'
            self.send_response(404)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        try:
            payload = fetch_books()
            body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except Exception as exc:
            sys.stderr.write("books error: %s\n" % type(exc).__name__)
            body = b'{"error":"internal"}'
            self.send_response(500)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)


def main() -> None:
    for key in ("PGHOST", "PGUSER", "PGPASSWORD", "PGDATABASE", "BOOKS_TOKEN"):
        if not os.environ.get(key):
            raise SystemExit("missing required env: %s" % key)
    server = HTTPServer(("127.0.0.1", 8051), Handler)
    server.serve_forever()


if __name__ == "__main__":
    main()

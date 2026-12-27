#!/usr/bin/env python3
"""Open CRM shared client list: GET/POST /clients on 127.0.0.1:8061.
Connects using libpq PG* env vars (from /etc/open-crm.env via systemd EnvironmentFile).
Every request needs `Authorization: Bearer $CRM_TOKEN` (from /etc/crok-crm.env, root-only); otherwise 401."""
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg2

HOST, PORT = "127.0.0.1", 8061
FIELDS = ("company", "phone", "email")
MAX_BODY = 64 * 1024


def _bearer_ok(headers) -> bool:
    """Constant-time check of `Authorization: Bearer <token>` against CRM_TOKEN. Fails closed if unset."""
    expected = os.environ.get("CRM_TOKEN", "").strip()
    if not expected:
        return False
    got = headers.get("Authorization") or ""
    if not got.lower().startswith("bearer "):
        got = ""
    return hmac.compare_digest(got[7:].strip().encode("utf-8"), expected.encode("utf-8"))


def connect():
    return psycopg2.connect("", connect_timeout=5, application_name="crm-clients")


def row_to_obj(r):
    return {"id": str(r[0]), "number": r[1], "name": r[2], "company": r[3], "phone": r[4], "email": r[5]}


class Handler(BaseHTTPRequestHandler):
    server_version = "crm-clients/1"

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _authed(self):
        if _bearer_ok(self.headers):
            return True
        self._send(401, {"error": "unauthorized"})
        return False

    def _path_ok(self):
        return self.path.split("?", 1)[0].rstrip("/") == "/clients"

    def do_GET(self):
        if not self._authed():
            return
        if not self._path_ok():
            return self._send(404, {"error": "not found"})
        try:
            with connect() as conn, conn.cursor() as cur:
                cur.execute(
                    "select id, number, name, company, phone, email from client "
                    "order by lower(name), name"
                )
                rows = [row_to_obj(r) for r in cur.fetchall()]
            conn.close()
        except Exception:
            self.log_error("db error on GET")
            return self._send(500, {"error": "database error"})
        self._send(200, rows)

    def do_POST(self):
        if not self._authed():
            return
        if not self._path_ok():
            return self._send(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return self._send(400, {"error": "bad content-length"})
        if length <= 0 or length > MAX_BODY:
            return self._send(400, {"error": "body required"})
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            return self._send(400, {"error": "invalid json"})
        if not isinstance(data, dict):
            return self._send(400, {"error": "json object required"})
        name = data.get("name")
        if not isinstance(name, str) or not name.strip():
            return self._send(400, {"error": "name is required"})
        vals = [name.strip()]
        for f in FIELDS:
            v = data.get(f, "")
            if v is None:
                v = ""
            if not isinstance(v, str):
                return self._send(400, {"error": f"{f} must be a string"})
            vals.append(v.strip())
        try:
            with connect() as conn, conn.cursor() as cur:
                cur.execute(
                    "insert into client (name, company, phone, email) values (%s, %s, %s, %s) "
                    "returning id, number, name, company, phone, email",
                    vals,
                )
                row = row_to_obj(cur.fetchone())
            conn.close()
        except Exception:
            self.log_error("db error on POST")
            return self._send(500, {"error": "database error"})
        self._send(201, row)

    def _deny(self):
        if not self._authed():
            return
        self._send(405, {"error": "method not allowed"})

    do_PUT = do_PATCH = do_DELETE = do_HEAD = do_OPTIONS = _deny


if __name__ == "__main__":
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()

#!/usr/bin/env python3
"""CROK Mail ingest: receives raw messages from the Cloudflare Email Worker
(through the tunnel, behind Access) and hands them to Stalwart on 127.0.0.1:25
so Stalwart's spam filter and delivery run as normal.

POST /ingest  headers: X-Crok-Ingest-Key, X-Mail-From, X-Rcpt-To   body: raw RFC 5322
Listens on 127.0.0.1:8025 only. Stdlib only. Status: sketch, lab-test before use.
"""
import hmac, os, smtplib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

KEY = os.environ["CROK_INGEST_KEY"]
DOMAIN = os.environ.get("CROK_MAIL_DOMAIN", "crok.us.com").lower()
MAX = 26 * 1024 * 1024

class H(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.path != "/ingest":
            return self.send_error(404)
        if not hmac.compare_digest(self.headers.get("X-Crok-Ingest-Key", ""), KEY):
            return self.send_error(401)
        n = int(self.headers.get("Content-Length", "0"))
        if n <= 0 or n > MAX:
            return self.send_error(413)
        raw = self.rfile.read(n)
        mail_from = self.headers.get("X-Mail-From", "")
        rcpt = self.headers.get("X-Rcpt-To", "").strip().lower()
        if not rcpt.endswith("@" + DOMAIN) and not rcpt.endswith("." + DOMAIN):
            return self.send_error(400, "recipient not ours")
        try:
            with smtplib.SMTP("127.0.0.1", 25, local_hostname="ingest.crok.local", timeout=30) as s:
                s.sendmail(mail_from, [rcpt], raw)
        except smtplib.SMTPRecipientsRefused:
            return self.send_error(550, "no such mailbox")
        except smtplib.SMTPResponseException as e:
            return self.send_error(450 if e.smtp_code < 500 else 550, e.smtp_error.decode(errors="replace")[:200])
        self.send_response(202); self.end_headers()

    def log_message(self, fmt, *args):
        pass  # no message metadata in logs

ThreadingHTTPServer(("127.0.0.1", 8025), H).serve_forever()

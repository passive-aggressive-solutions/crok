#!/usr/bin/env python3
"""Loopback-only forwarder on node1: adds the CROK GPU gateway token to the host
workers' Ollama calls so the scripts need no code change.

Listens on 127.0.0.1 only (refuses any other bind). Every request is sent to
FWD_UPSTREAM with "Authorization: Bearer $GPU_GATEWAY_TOKEN" and
"X-Priority: batch". The token never appears in URLs, logs or error bodies.
An https upstream is verified against FWD_CA only (the gateway's own CA is pinned;
the system trust store is not used). Plain http is refused unless FWD_ALLOW_PLAINTEXT=1.
Env: FWD_UPSTREAM, FWD_CA, GPU_GATEWAY_TOKEN, FWD_LISTEN (default 127.0.0.1:11436).
"""
import http.client
import ipaddress
import json
import os
import ssl
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

UP = urllib.parse.urlsplit(os.environ.get("FWD_UPSTREAM", "").rstrip("/"))
CA = os.environ.get("FWD_CA", "")
CTX = None
TOKEN = os.environ.get("GPU_GATEWAY_TOKEN", "")
HOST, _, PORT = os.environ.get("FWD_LISTEN", "127.0.0.1:11436").rpartition(":")
HOP = {"connection", "keep-alive", "transfer-encoding", "te", "trailer", "upgrade",
       "proxy-authorization", "proxy-authenticate", "host", "authorization", "x-priority"}


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s\n" % (fmt % args))

    def _err(self, code, msg):
        b = json.dumps({"error": msg}).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def _go(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n) if n > 0 else None
        hdrs = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        hdrs["Authorization"] = "Bearer " + TOKEN
        hdrs["X-Priority"] = "batch"
        try:
            if UP.scheme == "https":
                c = http.client.HTTPSConnection(UP.hostname, UP.port, timeout=900, context=CTX)
            else:
                c = http.client.HTTPConnection(UP.hostname, UP.port, timeout=900)
            c.request(self.command, (UP.path or "") + self.path, body=body, headers=hdrs)
            r = c.getresponse()
        except ssl.SSLError as e:
            return self._err(502, "GPU gateway TLS check failed (%s)" % (getattr(e, "reason", None) or type(e).__name__))
        except OSError as e:
            return self._err(502, "GPU gateway unreachable (%s)" % type(e).__name__)
        self.send_response(r.status, r.reason)
        for k, v in r.getheaders():
            if k.lower() not in HOP and k.lower() != "content-length":
                self.send_header(k, v)
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        try:
            while True:
                chunk = r.read1(65536)
                if not chunk:
                    break
                self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                self.wfile.flush()
            self.wfile.write(b"0\r\n\r\n")
        finally:
            c.close()

    do_GET = do_POST = do_PUT = do_DELETE = _go


def _loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def main():
    global CTX
    if HOST not in ("127.0.0.1", "::1", "localhost"):
        sys.exit("refusing to listen on non-loopback address %r" % HOST)
    if not TOKEN or not UP.hostname:
        sys.exit("FWD_UPSTREAM and GPU_GATEWAY_TOKEN are required")
    if _loopback(UP.hostname):
        sys.exit("FWD_UPSTREAM must be the gateway, not this host (loop)")
    if UP.scheme == "https":
        if not CA:
            sys.exit("FWD_CA (the gateway CA to pin) is required for https")
        CTX = ssl.create_default_context(cafile=CA)  # only this CA; the IP/name must match the cert SAN
        CTX.minimum_version = ssl.TLSVersion.TLSv1_2
    elif os.environ.get("FWD_ALLOW_PLAINTEXT") != "1":
        sys.exit("plain http would send the token in clear; use https (FWD_ALLOW_PLAINTEXT=1 only for rollback)")
    ThreadingHTTPServer.daemon_threads = True
    ThreadingHTTPServer((HOST, int(PORT)), H).serve_forever()


if __name__ == "__main__":
    main()
